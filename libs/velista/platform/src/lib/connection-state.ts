import {
  computed,
  DestroyRef,
  effect,
  inject,
  Injectable,
  signal,
  untracked,
  type Signal,
} from '@angular/core';
import { AppResumed } from './app-resumed';
import { BrowserFacade } from './browser-facade';

/**
 * How long the app has to stay {@link ConnectionState.impaired} before the blocking
 * screen covers the page (plan 0214, D2 and D3).
 *
 * A phone that wakes needs a few seconds to find its network, and one failed request in
 * that window is a suspicion, not a verdict. Five seconds is past a socket that comes
 * back within a second and a half of a wake, and past a wifi that has to associate
 * again, and short enough that nobody shops for long from a dead list.
 */
export const COVER_AFTER_MS = 5_000;

/**
 * Whether the app currently believes it can reach the backend.
 *
 * Two inputs, and the second is the one that makes this work at all
 * (plan 0004, section 8):
 *
 * - `BrowserFacade.onLine`, fed by the window `online` and `offline` events.
 * - Requests that got no response, reported by the gateway interceptor.
 *
 * `navigator.onLine` describes the **network interface**, not whether anything is
 * reachable, so a phone attached to a captive portal reports online while nothing
 * works. That is a completely ordinary situation in a supermarket, which is where
 * this product is used, so a failed request has to be able to say "offline" over the
 * top of a browser insisting otherwise.
 *
 * From those inputs it tells three things apart (plan 0214, target 1): {@link impaired}
 * the moment either input says so, {@link offline} once that has held for
 * {@link COVER_AFTER_MS}, and {@link recoveries}, the edge on which the stores read
 * again.
 *
 * This service holds state and nothing else. It does no HTTP, because it lives in
 * `platform` so that `ui` can read it without importing `data-access` (section 3.2).
 * The recovery probe that clears `_requestsFailing` lives in `data-access`.
 */
@Injectable({ providedIn: 'root' })
export class ConnectionState {
  private readonly _browser = inject(BrowserFacade);
  private readonly _resumed = inject(AppResumed);

  /** Set when a request came back with no response, cleared when one succeeds. */
  private readonly _requestsFailing = signal(false);

  /** Set when the app has been impaired for {@link COVER_AFTER_MS} without a break. */
  private readonly _coverDue = signal(false);

  private readonly _recoveries = signal(0);

  private _timer: ReturnType<typeof setTimeout> | null = null;

  /**
   * The resume count the effect below has already reacted to. It starts level with
   * the counter, so the effect's own first run is never read as a resume.
   */
  private _seenResumes: number;

  /**
   * True when the app cannot reach the backend, by either measure, from the first
   * moment either says so.
   *
   * `ConnectionRecovery` probes on this. Nothing draws from it: one failed request on a
   * phone that has just woken is too early to cover a page over (plan 0214, D2).
   */
  readonly impaired: Signal<boolean> = computed(
    () => !this._browser.onLine() || this._requestsFailing()
  );

  /**
   * True when {@link impaired} has held for {@link COVER_AFTER_MS} without a break.
   *
   * `0003` section 3.1 renders a blocking screen on this, and `BackendReadiness` leaves
   * `ready` on it. It falls the moment {@link impaired} falls: a cover that lingers
   * after the connection is back blocks a page that works.
   */
  readonly offline: Signal<boolean> = computed(
    () => this.impaired() && this._coverDue()
  );

  /**
   * How many times the connection has come back. Zero until the first time.
   *
   * A counter for the reason `AppResumed.resumes` is one: a recovery is an **edge**,
   * and each store that holds server state reads again on it (plan 0214, D1). It rises
   * when the failing flag clears, which is a response after a request had none, and
   * when the cover drops. One event that does both rises once. A flip of
   * `navigator.onLine` during which no request failed and no cover showed is not a
   * recovery, because nothing was missed.
   */
  readonly recoveries: Signal<number> = this._recoveries.asReadonly();

  constructor() {
    this._seenResumes = untracked(() => this._resumed.resumes());

    // The browser's own `online` and `offline` events reach `impaired` through a
    // signal, so only an effect sees them. The requests reach it through the two
    // report methods below, which settle at once.
    effect(() => {
      this.impaired();
      const resumes = this._resumed.resumes();

      untracked(() => {
        const resumed = resumes !== this._seenResumes;
        this._seenResumes = resumes;

        // A timer does not run while the page is frozen, so one started before the
        // freeze would cover the page the moment it wakes, before the phone has
        // found its network. A cover already showing stays: dropping it here would
        // count a recovery that has not happened.
        if (resumed && !this._coverDue()) {
          this._clearTimer();
        }

        if (this._settle()) {
          this._recover();
        }
      });
    });

    inject(DestroyRef).onDestroy(() => this._clearTimer());
  }

  /**
   * Called by the gateway interceptor when a request produced no response.
   *
   * Deliberately not called for an HTTP error status. A 500 means the server is
   * there and answering, which is a different problem with a different screen.
   */
  reportNetworkFailure(): void {
    this._requestsFailing.set(true);
    // Impaired by definition now, so the clock starts without asking the browser.
    this._startClock();
  }

  /**
   * Called when any request completes, whatever its status.
   *
   * A 503 from a deploying backend still proves the network works, so this clears
   * the failing flag. Treating a 503 as "still offline" would strand the user on the
   * blocking screen through an ordinary deploy (plan 0004, section 8).
   */
  reportReachable(): void {
    const wasFailing = untracked(() => this._requestsFailing());
    this._requestsFailing.set(false);

    const dropped = this._settle();
    if (wasFailing || dropped) {
      this._recover();
    }
  }

  /**
   * Bring the cover clock in line with {@link impaired}. Returns whether the cover
   * dropped, which is one of the two causes of a recovery.
   */
  private _settle(): boolean {
    return untracked(() => {
      if (!this.impaired()) {
        this._clearTimer();
        if (this._coverDue()) {
          this._coverDue.set(false);
          return true;
        }
        return false;
      }

      this._startClock();
      return false;
    });
  }

  /** Start the cover clock, unless it runs already or the cover is up. */
  private _startClock(): void {
    // A server render has no one to show a cover to, and a timer there would keep
    // the render waiting for it (`LiveConnection` does the same).
    if (
      untracked(() => this._coverDue()) ||
      this._timer !== null ||
      !this._browser.isBrowser
    ) {
      return;
    }

    this._timer = setTimeout(() => {
      this._timer = null;
      if (untracked(() => this.impaired())) {
        this._coverDue.set(true);
      }
    }, COVER_AFTER_MS);
  }

  private _recover(): void {
    this._recoveries.update((count) => count + 1);
  }

  private _clearTimer(): void {
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }
}
