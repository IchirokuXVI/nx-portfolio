import { HttpClient } from '@angular/common/http';
import {
  DestroyRef,
  effect,
  inject,
  Injectable,
  untracked,
} from '@angular/core';
import {
  AppResumed,
  BackendReadiness,
  BrowserFacade,
  ConnectionState,
} from '@portfolio/velista/platform';
import { firstValueFrom, timeout } from 'rxjs';
import { ApiUrl } from './api-url';
import { anonymous } from './auth/http-context';
import { hasResponse } from './errors';

/**
 * How long one probe may go unanswered before it counts as no response (plan 0214,
 * target 2).
 *
 * `HttpClient` has no deadline of its own, so a request that is opened and never
 * answered would hold the probe in flight forever, and no later probe could start.
 */
export const RECOVERY_PROBE_TIMEOUT_MS = 4_000;

/**
 * The gaps between probes, in order, after the first one that goes at once. The last
 * gap repeats for as long as the probing goes on.
 *
 * Fast at first because the common case is a phone that has just found its network,
 * and slow afterwards because the uncommon case is a backend that is down and does not
 * benefit from being asked twice a second. The same curve `StartupProbe` uses.
 */
export const RECOVERY_PROBE_GAPS_MS = [1_000, 2_000, 5_000, 10_000] as const;

/** What one probe heard: a 2xx, another status, or nothing at all. */
type ProbeAnswer = 'ready' | 'answered' | 'none';

/**
 * Finds out when the backend can be reached again, and says so. Nothing more.
 *
 * It probes `GET /health/ready` from the moment `ConnectionState.impaired` turns true:
 * at once, then on {@link RECOVERY_PROBE_GAPS_MS}, and at once again on a resume, on
 * the browser's `online` edge and on the page becoming visible. It never probes while
 * the page is hidden. Any answer is reported to `ConnectionState`, which drops the
 * cover and raises its recovery edge, and each store that holds server state reads
 * again on that edge (plan 0214, D1 and D4).
 *
 * A 2xx is also reported to `BackendReadiness`, which is the only way it returns to
 * `ready` after a connection was lost. While readiness is `unreachable`, an answer that
 * is not a 2xx keeps the probes going on the same schedule until one is.
 *
 * **It never reloads the document and never navigates** (plan 0214, target 2). Plans
 * `0001` D6 and `0003` section 3.1 once reloaded here, and the reload threw away the
 * search, the scroll position and the open sheet of a page that was fine.
 *
 * It lives in `data-access` because it makes an HTTP request, while the state it
 * reports into lives in `platform` so that `ui` can render the blocking screen without
 * importing `data-access` (plan 0004, section 3.2).
 */
// Provided by the app layer, never root: rule D5, plan 0004 section 9. It reaches
// something only the app can supply, and the app injector is a child of the root one.
@Injectable()
export class ConnectionRecovery {
  private readonly _http = inject(HttpClient);
  private readonly _urls = inject(ApiUrl);
  private readonly _connection = inject(ConnectionState);
  private readonly _readiness = inject(BackendReadiness);
  private readonly _browser = inject(BrowserFacade);
  private readonly _resumed = inject(AppResumed);
  private readonly _destroyRef = inject(DestroyRef);

  private _probing = false;
  private _running = false;
  private _step = 0;
  private _timer: ReturnType<typeof setTimeout> | null = null;

  /**
   * What the effect below has already reacted to. Each starts level with its signal,
   * so the effect's own first run is never read as an edge.
   */
  private _seenResumes = 0;
  private _wasOnLine = true;
  private _wasVisible = true;

  constructor() {
    // A server render has nobody to recover for, and a timer there would keep the
    // render waiting for it.
    if (!this._browser.isBrowser) {
      return;
    }

    this._seenResumes = untracked(() => this._resumed.resumes());
    this._wasOnLine = untracked(() => this._browser.onLine());
    this._wasVisible = untracked(() => this._browser.visible());

    effect(() => {
      this._connection.impaired();
      this._readiness.state();
      const resumes = this._resumed.resumes();
      const onLine = this._browser.onLine();
      const visible = this._browser.visible();

      untracked(() => {
        const resumed = resumes !== this._seenResumes;
        const cameOnline = onLine && !this._wasOnLine;
        const cameBack = visible && !this._wasVisible;
        this._seenResumes = resumes;
        this._wasOnLine = onLine;
        this._wasVisible = visible;

        if (!this._wanted()) {
          this._stop();
          return;
        }

        if (!this._running) {
          this._running = true;
          this._probeNow();
          return;
        }

        // Plan 0035, section 4.2. An app put down inside a lift and picked up outside
        // one should not wait for the schedule to come round. Only while impaired: a
        // resume of an app that never lost its connection asks nothing.
        if (resumed || cameOnline || cameBack) {
          this._probeNow();
        }
      });
    });

    this._destroyRef.onDestroy(() => this._stop());
  }

  /**
   * Ask the backend whether it is there.
   *
   * **The test is "did any HTTP response come back", not "was it a 200".**
   * `GET /health/ready` returns 503 when a dependency is unhealthy or during a
   * graceful shutdown, and a 503 proves the network works perfectly well. Treating one
   * as still offline would strand the user on the blocking screen through an ordinary
   * backend deploy, which is the opposite of what that screen is for.
   *
   * The endpoint is unversioned and unguarded
   * (`libs/luna-shopper/platform/src/lib/health/health.module.ts:64`), so this costs
   * nothing and needs no token.
   *
   * It is sent with `SKIP_AUTH` for the reason `StartupProbe` is (plan 0071 D10):
   * without it the interceptor refreshes the token first, so asking whether the
   * backend is back costs two serial round trips, the first of which is a refresh
   * sent at the exact moment the backend is least likely to answer.
   */
  async probe(): Promise<boolean> {
    return (await this._ask()) !== 'none';
  }

  private async _ask(): Promise<ProbeAnswer> {
    try {
      await firstValueFrom(
        this._http
          .get(this._urls.gateway('/health/ready'), {
            context: anonymous('connection-probe'),
            responseType: 'text',
          })
          .pipe(timeout(RECOVERY_PROBE_TIMEOUT_MS))
      );
      return 'ready';
    } catch (error) {
      return hasResponse(error) ? 'answered' : 'none';
    }
  }

  /**
   * Whether the probes should run: while the connection is impaired, and, once they
   * have started, for as long as readiness is `unreachable`, because only a 2xx brings
   * it back to `ready`.
   */
  private _wanted(): boolean {
    return untracked(
      () =>
        this._connection.impaired() ||
        (this._running && this._readiness.state() === 'unreachable')
    );
  }

  /** Probe now, and start the schedule again from its first gap. */
  private _probeNow(): void {
    this._clearTimer();
    this._step = 0;
    void this._tick();
  }

  private async _tick(): Promise<void> {
    // A hidden page asks nothing. Becoming visible again probes at once, from the
    // effect, so nothing is scheduled from here.
    if (this._probing || !untracked(() => this._browser.visible())) {
      return;
    }
    this._probing = true;

    try {
      const answer = await this._ask();
      if (answer !== 'none') {
        this._connection.reportReachable();
      }
      if (answer === 'ready') {
        this._readiness.reportReady();
      }
    } finally {
      this._probing = false;
    }

    if (!this._wanted()) {
      this._stop();
      return;
    }
    this._schedule();
  }

  private _schedule(): void {
    if (this._timer !== null) {
      return;
    }

    const last = RECOVERY_PROBE_GAPS_MS.length - 1;
    const gap = RECOVERY_PROBE_GAPS_MS[Math.min(this._step, last)];
    this._step += 1;

    this._timer = setTimeout(() => {
      this._timer = null;
      void this._tick();
    }, gap);
  }

  private _stop(): void {
    this._running = false;
    this._step = 0;
    this._clearTimer();
  }

  private _clearTimer(): void {
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }
}
