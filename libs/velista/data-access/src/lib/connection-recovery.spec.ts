import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
  type TestRequest,
} from '@angular/common/http/testing';
import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { APP_API_CONFIG } from '@portfolio/velista/models';
import {
  AppResumed,
  BackendReadiness,
  ConnectionState,
  provideFakeBrowserFacade,
  ReloadBlocker,
} from '@portfolio/velista/platform';
import { ApiUrl } from './api-url';
import {
  ConnectionRecovery,
  RECOVERY_PROBE_GAPS_MS,
  RECOVERY_PROBE_TIMEOUT_MS,
} from './connection-recovery';

const GATEWAY = 'https://gateway.test';
const HEALTH = `${GATEWAY}/health/ready`;

/** Drain the microtask queue. These specs are zoneless, so `whenStable` is not used. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) {
    await Promise.resolve();
  }
}

describe('ConnectionRecovery', () => {
  let httpMock: HttpTestingController;
  let connection: ConnectionState;
  let readiness: BackendReadiness;
  let resumes: WritableSignal<number>;
  let onLine: WritableSignal<boolean>;
  let visible: WritableSignal<boolean>;
  let reloadWhenIdle: jest.Mock;
  let reload: jest.Mock;
  let replaceDocument: jest.Mock;
  let assignDocument: jest.Mock;

  function build(): ConnectionRecovery {
    const recovery = TestBed.inject(ConnectionRecovery);
    TestBed.tick();
    return recovery;
  }

  /** Report one request with no response, and let the effects see it. */
  function impair(): void {
    connection.reportNetworkFailure();
    TestBed.tick();
  }

  function noResponse(request: TestRequest): void {
    request.error(new ProgressEvent('error'), { status: 0 });
  }

  function serviceUnavailable(request: TestRequest): void {
    request.flush('unhealthy', {
      status: 503,
      statusText: 'Service Unavailable',
    });
  }

  /** Move the clock on, then let the probe that fired register its request. */
  async function wait(ms: number): Promise<void> {
    jest.advanceTimersByTime(ms);
    TestBed.tick();
    await settle();
  }

  beforeEach(() => {
    jest.useFakeTimers();

    resumes = signal(0);
    onLine = signal(true);
    visible = signal(true);
    reloadWhenIdle = jest.fn();
    reload = jest.fn();
    replaceDocument = jest.fn();
    assignDocument = jest.fn();

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideFakeBrowserFacade(undefined, {
          onLine,
          visible,
          reload,
          replaceDocument,
          assignDocument,
        }),
        {
          provide: APP_API_CONFIG,
          useValue: {
            gatewayBaseUrl: GATEWAY,
            realtimeBaseUrl: 'https://realtime.test',
          },
        },
        { provide: AppResumed, useValue: { resumes } },
        { provide: ReloadBlocker, useValue: { reloadWhenIdle } },
        ApiUrl,
        ConnectionRecovery,
      ],
    });

    httpMock = TestBed.inject(HttpTestingController);
    connection = TestBed.inject(ConnectionState);
    readiness = TestBed.inject(BackendReadiness);
  });

  afterEach(() => {
    // Plan 0214, target 2: no document reload and no navigation on any path.
    expect(reloadWhenIdle).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(replaceDocument).not.toHaveBeenCalled();
    expect(assignDocument).not.toHaveBeenCalled();

    httpMock.verify();
    jest.useRealTimers();
  });

  it('probes nothing while the app can reach the backend', async () => {
    build();

    resumes.set(1);
    TestBed.tick();
    await wait(60_000);

    // A resume that was never impaired must not probe: nothing was lost, so there is
    // nothing to find again.
    httpMock.expectNone(HEALTH);
  });

  it('probes at once on the first failure, then on the schedule', async () => {
    build();
    impair();

    noResponse(httpMock.expectOne(HEALTH));
    await settle();

    // 1 s, 2 s, 5 s, then every 10 s. Each gap is waited out to the millisecond
    // before it, where nothing may have gone yet.
    for (const gap of [...RECOVERY_PROBE_GAPS_MS, 10_000, 10_000]) {
      await wait(gap - 1);
      httpMock.expectNone(HEALTH);

      await wait(1);
      noResponse(httpMock.expectOne(HEALTH));
      await settle();
    }
  });

  it('probes once, at once, when a resume finds the app impaired', async () => {
    // Plan 0035, section 4.2. An app picked up outside the lift should not wait out
    // the gap it was put down in.
    build();
    impair();
    noResponse(httpMock.expectOne(HEALTH));
    await settle();
    await wait(1_000);
    noResponse(httpMock.expectOne(HEALTH));
    await settle();

    resumes.set(1);
    TestBed.tick();
    await settle();

    noResponse(httpMock.expectOne(HEALTH));
    await settle();

    // And the schedule starts again from its first gap.
    await wait(1_000);
    noResponse(httpMock.expectOne(HEALTH));
    await settle();
  });

  it('probes at once on the browser online edge while impaired', async () => {
    build();
    onLine.set(false);
    impair();
    noResponse(httpMock.expectOne(HEALTH));
    await settle();
    await wait(RECOVERY_PROBE_GAPS_MS[0]);
    noResponse(httpMock.expectOne(HEALTH));
    await settle();

    // Still impaired by the request that failed, so the edge asks at once rather than
    // waiting out the next gap.
    onLine.set(true);
    TestBed.tick();
    await settle();

    httpMock.expectOne(HEALTH).flush('ok');
    await settle();
  });

  it('gives up on a probe that never answers, and probes again', async () => {
    build();
    impair();

    const hanging = httpMock.expectOne(HEALTH);
    await wait(RECOVERY_PROBE_TIMEOUT_MS - 1);
    expect(hanging.cancelled).toBe(false);

    await wait(1);
    expect(hanging.cancelled).toBe(true);

    // The deadline frees the probe, so the schedule goes on from there.
    await wait(RECOVERY_PROBE_GAPS_MS[0]);
    httpMock.expectOne(HEALTH).flush('ok');
    await settle();
  });

  it('never probes while the page is hidden', async () => {
    build();
    visible.set(false);
    TestBed.tick();

    impair();
    await wait(60_000);
    httpMock.expectNone(HEALTH);

    // Coming back to the page asks at once.
    visible.set(true);
    TestBed.tick();
    await settle();
    httpMock.expectOne(HEALTH).flush('ok');
    await settle();
  });

  it('stops asking once hidden, until the page is shown again', async () => {
    build();
    impair();
    noResponse(httpMock.expectOne(HEALTH));
    await settle();

    visible.set(false);
    TestBed.tick();
    await wait(60_000);
    httpMock.expectNone(HEALTH);

    visible.set(true);
    TestBed.tick();
    await settle();
    httpMock.expectOne(HEALTH).flush('ok');
    await settle();
  });

  it('reports a 2xx as reachable and ready, and stops', async () => {
    const ready = jest.spyOn(readiness, 'reportReady');
    build();
    impair();

    httpMock.expectOne(HEALTH).flush('ok');
    await settle();
    TestBed.tick();

    expect(connection.impaired()).toBe(false);
    expect(ready).toHaveBeenCalledTimes(1);

    await wait(60_000);
    httpMock.expectNone(HEALTH);
  });

  it('reports a 503 as reachable but not ready', async () => {
    // A 503 comes from a backend that is there and deploying. Reading it as still
    // offline strands the user on the blocking screen through an ordinary deploy, and
    // reading it as ready would tell the gate the gateway can serve the app.
    readiness.reportReady();
    const ready = jest.spyOn(readiness, 'reportReady');
    build();
    impair();

    serviceUnavailable(httpMock.expectOne(HEALTH));
    await settle();
    TestBed.tick();

    expect(connection.impaired()).toBe(false);
    expect(ready).not.toHaveBeenCalled();

    // Readiness never left `ready`, so the network answering is the whole recovery.
    await wait(60_000);
    httpMock.expectNone(HEALTH);
  });

  it('goes on probing while readiness is unreachable, until a 2xx', async () => {
    build();
    impair();
    readiness.reportUnreachable();

    serviceUnavailable(httpMock.expectOne(HEALTH));
    await settle();
    TestBed.tick();
    expect(connection.impaired()).toBe(false);

    await wait(RECOVERY_PROBE_GAPS_MS[0]);
    serviceUnavailable(httpMock.expectOne(HEALTH));
    await settle();

    await wait(RECOVERY_PROBE_GAPS_MS[1]);
    httpMock.expectOne(HEALTH).flush('ok');
    await settle();
    TestBed.tick();

    expect(readiness.state()).toBe('ready');

    await wait(60_000);
    httpMock.expectNone(HEALTH);
  });

  it('treats any answer as proof the network works, a 503 included', async () => {
    const recovery = build();
    const probing = recovery.probe();

    serviceUnavailable(httpMock.expectOne(HEALTH));

    await expect(probing).resolves.toBe(true);
  });
});
