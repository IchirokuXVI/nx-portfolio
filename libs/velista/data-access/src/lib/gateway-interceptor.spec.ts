import {
  HttpClient,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { RokuTranslatorService } from '@portfolio/localization/rokutranslator-angular';
import {
  APP_API_CONFIG,
  APP_VERSION,
  type SessionTokens,
} from '@portfolio/velista/models';
import {
  AppUpdates,
  BackendReadiness,
  BrowserFacade,
  ConnectionState,
  provideFakeBrowserFacade,
  StorageKeys,
} from '@portfolio/velista/platform';
import { anonymous } from './auth/http-context';
import { TokenStore } from './auth/token-store';
import { VELISTA_DATA_ACCESS_PROVIDERS } from './data-access-providers';
import { GatewayError, NetworkError } from './errors';
import { gatewayInterceptor } from './gateway-interceptor';

const GATEWAY = 'https://gateway.example';

/**
 * Lets the refresh promise settle.
 *
 * Only the refresh path is asynchronous: a request holding a valid token is issued
 * synchronously, deliberately, so that nothing in the app is reordered by a token
 * lookup that had nothing to do.
 */
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A JWT whose exp is far in the future, so nothing refreshes proactively. */
function freshToken(): string {
  return jwt(Math.floor(Date.now() / 1000) + 3600);
}

/** A JWT that expired an hour ago. */
function staleToken(): string {
  return jwt(Math.floor(Date.now() / 1000) - 3600);
}

function jwt(exp: number): string {
  const encode = (value: object) =>
    btoa(JSON.stringify(value))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  return `${encode({ alg: 'RS256' })}.${encode({ exp, sub: 'u1' })}.sig`;
}

function pair(
  accessToken: string,
  kind: 'TEMPORARY' | 'REGISTERED' = 'REGISTERED'
): SessionTokens {
  return { userId: 'u1', kind, accessToken, refreshToken: 'refresh-1' };
}

describe('gatewayInterceptor', () => {
  let http: HttpClient;
  let httpMock: HttpTestingController;
  let tokens: TokenStore;
  let storage: Map<string, string>;
  let checkNow: jest.Mock;

  beforeEach(() => {
    storage = new Map();
    checkNow = jest.fn();

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([gatewayInterceptor])),
        provideHttpClientTesting(),
        {
          provide: APP_API_CONFIG,
          useValue: {
            gatewayBaseUrl: GATEWAY,
            realtimeBaseUrl: 'https://realtime.example',
          },
        },
        {
          provide: RokuTranslatorService,
          useValue: { getLocale: () => 'es' },
        },
        provideFakeBrowserFacade(storage),
        // A real release version, so the floor comparisons below are the ones a
        // deployed client would make rather than the "no opinion" path a
        // development build takes (plan 0034 D6).
        { provide: APP_VERSION, useValue: '1.4.0' },
        { provide: AppUpdates, useValue: { checkNow } },
        // Rule D5: these read `APP_API_CONFIG`, so the app injector owns them and a
        // spec has to install them the same way the app does.
        ...VELISTA_DATA_ACCESS_PROVIDERS,
      ],
    });

    http = TestBed.inject(HttpClient);
    httpMock = TestBed.inject(HttpTestingController);
    tokens = TestBed.inject(TokenStore);
  });

  afterEach(() => httpMock.verify());

  describe('scope', () => {
    it('never attaches a bearer token to a non gateway origin', async () => {
      // The interceptor is global. This is the only thing standing between the app
      // and leaking its token to a third party.
      tokens.set(pair(freshToken()));

      const done = firstValue(http.get('https://evil.test/collect'));
      const req = httpMock.expectOne('https://evil.test/collect');

      expect(req.request.headers.has('Authorization')).toBe(false);
      expect(req.request.headers.has('x-correlation-id')).toBe(false);
      req.flush({});
      await done;
    });

    it('does not match an origin that is only a prefix of the host', async () => {
      tokens.set(pair(freshToken()));

      const done = firstValue(http.get(`${GATEWAY}.evil.test/collect`));
      const req = httpMock.expectOne(`${GATEWAY}.evil.test/collect`);

      expect(req.request.headers.has('Authorization')).toBe(false);
      req.flush({});
      await done;
    });
  });

  describe('headers', () => {
    it('sets authorization, accept-language and a correlation id', async () => {
      const token = freshToken();
      tokens.set(pair(token));

      const done = firstValue(http.get(`${GATEWAY}/v1/zones`));
      const req = httpMock.expectOne(`${GATEWAY}/v1/zones`);

      expect(req.request.headers.get('Authorization')).toBe(`Bearer ${token}`);
      expect(req.request.headers.get('Accept-Language')).toBe('es');
      expect(req.request.headers.get('x-correlation-id')).toBeTruthy();
      req.flush({});
      await done;
    });

    it('omits authorization when there is no session', async () => {
      const done = firstValue(http.get(`${GATEWAY}/v1/zones`));
      const req = httpMock.expectOne(`${GATEWAY}/v1/zones`);

      expect(req.request.headers.has('Authorization')).toBe(false);
      expect(req.request.headers.get('x-correlation-id')).toBeTruthy();
      req.flush({});
      await done;
    });

    it('omits authorization on a request marked anonymous', async () => {
      tokens.set(pair(freshToken()));

      const done = firstValue(
        http.post(
          `${GATEWAY}/v1/auth/login`,
          {},
          { context: anonymous('auth.login') }
        )
      );
      const req = httpMock.expectOne(`${GATEWAY}/v1/auth/login`);

      expect(req.request.headers.has('Authorization')).toBe(false);
      req.flush({});
      await done;
    });
  });

  describe('errors', () => {
    it('maps a problem document to a GatewayError', async () => {
      const failure = expectFailure(http.get(`${GATEWAY}/v1/zones`));
      httpMock.expectOne(`${GATEWAY}/v1/zones`).flush(
        {
          code: 'conflict',
          status: 409,
          message: 'That request conflicts with the current state.',
          detail: 'join code already in use',
          correlationId: 'server-id',
        },
        { status: 409, statusText: 'Conflict' }
      );

      const error = (await failure) as GatewayError;
      expect(error).toBeInstanceOf(GatewayError);
      expect(error.code).toBe('conflict');
      expect(error.correlationId).toBe('server-id');
      expect(error.detail).toBe('join code already in use');
    });

    it('derives a code from the status when the body is not a problem document', async () => {
      // A proxy's HTML 502 still has to become something a page can switch on.
      const failure = expectFailure(http.get(`${GATEWAY}/v1/zones`));
      httpMock
        .expectOne(`${GATEWAY}/v1/zones`)
        .flush('<html>502 Bad Gateway</html>', {
          status: 502,
          statusText: 'Bad Gateway',
        });

      const error = (await failure) as GatewayError;
      expect(error.code).toBe('internal');
      expect(error.correlationId).toBeTruthy();
    });

    it('reads a 501 as not_configured rather than as something to retry', async () => {
      // Backend plan 0026: an install without the credential a feature needs boots,
      // keeps the route in the published document, and answers 501 forever. Google
      // sign in has done this since 0026 and the assistant does it since 0039.
      //
      // `not_configured` was missing from this app's hand synced `ERROR_CODES`, so it
      // used to fall back to `internal` and every screen said "try again" about the
      // one failure retrying cannot fix.
      const failure = expectFailure(http.get(`${GATEWAY}/v1/assistant`));
      httpMock
        .expectOne(`${GATEWAY}/v1/assistant`)
        .flush(
          { code: 'not_configured', correlationId: 'server-id' },
          { status: 501, statusText: 'Not Implemented' }
        );

      const error = (await failure) as GatewayError;
      expect(error.code).toBe('not_configured');
    });

    it('carries a merge refusal and its details, and drops details that are not a record', async () => {
      // Backend plan 0112, section 2: the refusal names the other line, and velista
      // plan 0083 asks the question from it.
      const failure = expectFailure(http.get(`${GATEWAY}/v1/lines/l1`));
      httpMock.expectOne(`${GATEWAY}/v1/lines/l1`).flush(
        {
          code: 'line_merge_required',
          correlationId: 'server-id',
          details: {
            otherLineId: 'l2',
            otherContent: 'Milk',
            otherQuantity: 2,
          },
        },
        { status: 409, statusText: 'Conflict' }
      );

      const error = (await failure) as GatewayError;
      expect(error.code).toBe('line_merge_required');
      expect(error.details).toEqual({
        otherLineId: 'l2',
        otherContent: 'Milk',
        otherQuantity: 2,
      });

      const malformed = expectFailure(http.get(`${GATEWAY}/v1/lines/l3`));
      httpMock
        .expectOne(`${GATEWAY}/v1/lines/l3`)
        .flush(
          { code: 'line_merge_too_many_products', details: [100] },
          { status: 409, statusText: 'Conflict' }
        );

      const other = (await malformed) as GatewayError;
      expect(other.code).toBe('line_merge_too_many_products');
      expect(other.details).toBeUndefined();
    });

    it('derives not_configured from a bare 501 as well', async () => {
      // A proxy's own 501, or a body this build could not read.
      const failure = expectFailure(http.get(`${GATEWAY}/v1/assistant`));
      httpMock.expectOne(`${GATEWAY}/v1/assistant`).flush('<html>501</html>', {
        status: 501,
        statusText: 'Not Implemented',
      });

      const error = (await failure) as GatewayError;
      expect(error.code).toBe('not_configured');
    });

    it('turns a no-response failure into a NetworkError and reports it', async () => {
      const connection = TestBed.inject(ConnectionState);

      const failure = expectFailure(http.get(`${GATEWAY}/v1/zones`));
      httpMock
        .expectOne(`${GATEWAY}/v1/zones`)
        .error(new ProgressEvent('error'), { status: 0 });

      const error = (await failure) as NetworkError;
      expect(error).toBeInstanceOf(NetworkError);
      expect(connection.impaired()).toBe(true);
    });

    /**
     * Velista `0159`: a dropped write may be sent again only when it never left, and
     * the moment it is handed on is the only one that can say so.
     */
    describe('whether the browser refused the request', () => {
      let online: boolean;

      beforeEach(() => {
        online = true;
        Object.assign(TestBed.inject(BrowserFacade), { onLine: () => online });
      });

      it('says so when the browser was offline as the request was handed on', async () => {
        online = false;

        const failure = expectFailure(http.get(`${GATEWAY}/v1/zones`));
        httpMock
          .expectOne(`${GATEWAY}/v1/zones`)
          .error(new ProgressEvent('error'), { status: 0 });

        const error = (await failure) as NetworkError;
        expect(error.neverApplied).toBe(true);
        expect(error.reason).toBe('no-response');
      });

      it('does not when the connection came back during a token refresh', async () => {
        // Offline when the call was made, but a stale token makes the request wait
        // for a refresh, and it left once the connection was back. Its answer may be
        // what was lost, so a second +1 could double the first.
        online = false;
        tokens.set(pair(staleToken()));

        const failure = expectFailure(http.get(`${GATEWAY}/v1/zones`));
        await tick();
        online = true;
        httpMock.expectOne(`${GATEWAY}/v1/auth/refresh`).flush({
          userId: 'u1',
          kind: 'REGISTERED',
          accessToken: freshToken(),
          refreshToken: 'refresh-2',
        });
        await tick();
        httpMock
          .expectOne(`${GATEWAY}/v1/zones`)
          .error(new ProgressEvent('error'), { status: 0 });

        const error = (await failure) as NetworkError;
        expect(error).toBeInstanceOf(NetworkError);
        expect(error.neverApplied).toBe(false);
      });

      it('does not when the browser cannot say', async () => {
        Object.assign(TestBed.inject(BrowserFacade), {
          onLine: () => {
            throw new Error('no navigator');
          },
        });

        const failure = expectFailure(http.get(`${GATEWAY}/v1/zones`));
        httpMock
          .expectOne(`${GATEWAY}/v1/zones`)
          .error(new ProgressEvent('error'), { status: 0 });

        expect(((await failure) as NetworkError).neverApplied).toBe(false);
      });
    });

    it('treats a 503 as reachable, so a deploy does not strand the user offline', async () => {
      const connection = TestBed.inject(ConnectionState);
      connection.reportNetworkFailure();

      const failure = expectFailure(http.get(`${GATEWAY}/v1/zones`));
      httpMock
        .expectOne(`${GATEWAY}/v1/zones`)
        .flush({}, { status: 503, statusText: 'Service Unavailable' });

      await failure;
      expect(connection.impaired()).toBe(false);
    });
  });

  describe('refresh', () => {
    it('refreshes proactively before sending an expired token', async () => {
      tokens.set(pair(staleToken()));
      const renewed = freshToken();

      const done = firstValue(http.get(`${GATEWAY}/v1/zones`));
      await tick();

      const refresh = httpMock.expectOne(`${GATEWAY}/v1/auth/refresh`);
      expect(refresh.request.body).toEqual({ refreshToken: 'refresh-1' });
      expect(refresh.request.headers.has('Authorization')).toBe(false);
      refresh.flush({
        userId: 'u1',
        kind: 'REGISTERED',
        accessToken: renewed,
        refreshToken: 'refresh-2',
      });
      await tick();

      const req = httpMock.expectOne(`${GATEWAY}/v1/zones`);
      expect(req.request.headers.get('Authorization')).toBe(
        `Bearer ${renewed}`
      );
      req.flush({});
      await done;
    });

    it('makes exactly one refresh call for two concurrent expired requests', async () => {
      // Refresh tokens rotate and are single use, so a second concurrent refresh
      // presents a token the first just revoked and signs the user out mid session.
      // `0003` loads zones and opens realtime on the same tick.
      tokens.set(pair(staleToken()));
      const renewed = freshToken();

      const first = firstValue(http.get(`${GATEWAY}/v1/zones`));
      const second = firstValue(http.get(`${GATEWAY}/v1/lists/l1/lines`));
      await tick();

      const refreshes = httpMock.match(`${GATEWAY}/v1/auth/refresh`);
      expect(refreshes).toHaveLength(1);

      refreshes[0].flush({
        userId: 'u1',
        kind: 'REGISTERED',
        accessToken: renewed,
        refreshToken: 'refresh-2',
      });
      await tick();

      httpMock.expectOne(`${GATEWAY}/v1/zones`).flush({});
      httpMock.expectOne(`${GATEWAY}/v1/lists/l1/lines`).flush({});
      await Promise.all([first, second]);
    });

    it('retries once after a 401 and then gives up', async () => {
      tokens.set(pair(freshToken()));
      const renewed = freshToken();

      const failure = expectFailure(http.get(`${GATEWAY}/v1/zones`));

      httpMock
        .expectOne(`${GATEWAY}/v1/zones`)
        .flush(
          { code: 'unauthorized' },
          { status: 401, statusText: 'Unauthorized' }
        );
      await tick();

      httpMock.expectOne(`${GATEWAY}/v1/auth/refresh`).flush({
        userId: 'u1',
        kind: 'REGISTERED',
        accessToken: renewed,
        refreshToken: 'refresh-2',
      });
      await tick();

      // Second 401 must end the request rather than start another refresh.
      httpMock
        .expectOne(`${GATEWAY}/v1/zones`)
        .flush(
          { code: 'unauthorized' },
          { status: 401, statusText: 'Unauthorized' }
        );

      const error = (await failure) as GatewayError;
      expect(error.code).toBe('unauthorized');
      // A pair issued between the two 401s and refused by the second one is not a
      // stale credential, it is a rejected identity. Keeping it would send it again.
      expect(tokens.tokens()).toBeNull();
      expect(storage.has(StorageKeys.session)).toBe(false);
    });

    it('tries no refresh for a support session that is over (velista 0133)', async () => {
      // A refresh does not revive it (backend 0194). In an ordinary tab nothing else
      // happens, because no ordinary token carries a session to be over.
      const held = pair(freshToken());
      tokens.set(held);

      const failure = expectFailure(http.get(`${GATEWAY}/v1/zones`));

      httpMock
        .expectOne(`${GATEWAY}/v1/zones`)
        .flush(
          { code: 'impersonation_ended' },
          { status: 401, statusText: 'Unauthorized' }
        );

      const error = (await failure) as GatewayError;
      expect(error.code).toBe('impersonation_ended');
      httpMock.expectNone(`${GATEWAY}/v1/auth/refresh`);
      expect(tokens.tokens()).toEqual(held);
    });

    it('keeps the session when a basket says the account is not a participant', async () => {
      // A member removed from a shared list reloads the basket. Their token is good;
      // the basket is what refuses them. Refreshing would be refused the same way,
      // and the second refusal used to sign them out of the whole app.
      const held = pair(freshToken());
      tokens.set(held);

      const failure = expectFailure(
        http.get(`${GATEWAY}/v1/baskets/g1/basket`)
      );

      httpMock
        .expectOne(`${GATEWAY}/v1/baskets/g1/basket`)
        .flush(
          { code: 'not_a_participant' },
          { status: 401, statusText: 'Unauthorized' }
        );

      const error = (await failure) as GatewayError;
      expect(error.status).toBe(401);
      expect(error.code).toBe('not_a_participant');
      httpMock.expectNone(`${GATEWAY}/v1/auth/refresh`);
      expect(tokens.tokens()).toEqual(held);
      expect(storage.has(StorageKeys.session)).toBe(true);
    });

    it('keeps a guest signed in when the gateway refuses the Google token it posted', async () => {
      // velista 0177: a guest who picks Google in the app posts the ID token with
      // their bearer. The 401 is about the Google token, so no refresh and no retry,
      // whose second refusal would read as a dead account and sign the guest out.
      const held = pair(freshToken(), 'TEMPORARY');
      tokens.set(held);

      const failure = expectFailure(
        http.post(`${GATEWAY}/v1/auth/google/id-token`, { idToken: 't' })
      );

      httpMock
        .expectOne(`${GATEWAY}/v1/auth/google/id-token`)
        .flush(
          { code: 'invalid_google_token' },
          { status: 401, statusText: 'Unauthorized' }
        );

      const error = (await failure) as GatewayError;
      expect(error.code).toBe('invalid_google_token');
      httpMock.expectNone(`${GATEWAY}/v1/auth/refresh`);
      expect(tokens.tokens()).toEqual(held);
      expect(storage.has(StorageKeys.session)).toBe(true);
    });

    it('deletes the stored credentials when a token that still looks valid is refused', async () => {
      // The database behind the API was reset under a client that is still holding a
      // pair from before it. Nothing about that pair looks wrong from here: the
      // signature verifies and the expiry is an hour out, so it is sent, and only the
      // server can say that the account it names no longer exists. It answers 401
      // rather than 404 precisely so this path is reachable.
      tokens.set(pair(freshToken(), 'TEMPORARY'));
      expect(storage.get(StorageKeys.session)).toBeDefined();

      const failure = expectFailure(
        http.post(`${GATEWAY}/v1/zones`, { name: 'Flat 3B' })
      );

      httpMock
        .expectOne(`${GATEWAY}/v1/zones`)
        .flush(
          { code: 'unauthorized' },
          { status: 401, statusText: 'Unauthorized' }
        );
      await tick();

      // The refresh token was in that database too, so there is no way back.
      httpMock
        .expectOne(`${GATEWAY}/v1/auth/refresh`)
        .flush(
          { code: 'unauthorized' },
          { status: 401, statusText: 'Unauthorized' }
        );

      const error = (await failure) as GatewayError;
      expect(error.code).toBe('unauthorized');
      // The whole point. Left in place, the next attempt presents the same dead pair
      // and fails identically, and so does every attempt after it.
      expect(tokens.tokens()).toBeNull();
      expect(storage.has(StorageKeys.session)).toBe(false);
    });

    it('clears the session and sends nothing when the refresh itself is rejected', async () => {
      // Velista `0213`, section 2.2: `ended`. The request is not dispatched and
      // fails with the 401 the retry builds, which moves the person off the page.
      tokens.set(pair(staleToken()));

      const failure = expectFailure(http.get(`${GATEWAY}/v1/zones`));
      await tick();

      httpMock
        .expectOne(`${GATEWAY}/v1/auth/refresh`)
        .flush(
          { code: 'unauthorized' },
          { status: 401, statusText: 'Unauthorized' }
        );

      const error = (await failure) as GatewayError;
      expect(error).toBeInstanceOf(GatewayError);
      expect(error.status).toBe(401);
      expect(error.code).toBe('unauthorized');
      httpMock.expectNone(`${GATEWAY}/v1/zones`);
      expect(tokens.tokens()).toBeNull();
    });

    it('keeps the session and sends nothing when the refresh could not be answered for', async () => {
      // Plan 0067, section 2. This is the shape of every deploy: the request that woke
      // the app finds its access token lapsed in the background, and the refresh
      // behind it meets an auth service that is still restarting. The request fails,
      // as it should, and never without its credential (velista `0213`). The account
      // must not fail with it.
      tokens.set(pair(staleToken(), 'TEMPORARY'));

      const failure = expectFailure(http.get(`${GATEWAY}/v1/zones`));
      await tick();

      httpMock
        .expectOne(`${GATEWAY}/v1/auth/refresh`)
        .flush(null, { status: 503, statusText: 'Service Unavailable' });

      const error = (await failure) as NetworkError;
      expect(error).toBeInstanceOf(NetworkError);
      expect(error.neverApplied).toBe(true);
      expect(error.reason).toBe('session-unproven');
      httpMock.expectNone(`${GATEWAY}/v1/zones`);
      expect(tokens.tokens()?.refreshToken).toBe('refresh-1');
      expect(storage.get(StorageKeys.session)).toContain('refresh-1');
    });
  });

  /**
   * Velista `0213`: a request that starts with a session held never leaves the device
   * without a credential. On 2026-12-04 a basket owner's waiting requests were sent
   * bare after a refresh got no answer, and the gateway refused her as not a
   * participant of her own basket.
   */
  describe('a held session that cannot be proven', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    /** Lets promises and due timers run, under the fake clock. */
    const advance = (ms = 0) => jest.advanceTimersByTimeAsync(ms);
    const REFRESH = `${GATEWAY}/v1/auth/refresh`;

    /** Each way a refresh can fail with the session kept, played out. */
    const failures: readonly (readonly [string, () => Promise<void>])[] = [
      [
        'no answer on both tries',
        async () => {
          httpMock
            .expectOne(REFRESH)
            .error(new ProgressEvent('error'), { status: 0 });
          await advance(500);
          httpMock
            .expectOne(REFRESH)
            .error(new ProgressEvent('error'), { status: 0 });
        },
      ],
      [
        'a 5xx',
        async () => {
          httpMock
            .expectOne(REFRESH)
            .flush(null, { status: 500, statusText: 'Internal Server Error' });
        },
      ],
      [
        'an unreadable 200',
        async () => {
          httpMock.expectOne(REFRESH).flush('<html>wifi login</html>');
        },
      ],
      [
        'a restart that is spent',
        async () => {
          // The other document rotates the pair under this one twice.
          storage.set(
            StorageKeys.session,
            JSON.stringify({ ...pair(staleToken()), refreshToken: 'refresh-3' })
          );
          httpMock
            .expectOne(REFRESH)
            .flush(
              { code: 'unauthorized' },
              { status: 401, statusText: 'Unauthorized' }
            );
          await advance();
          storage.set(
            StorageKeys.session,
            JSON.stringify({ ...pair(staleToken()), refreshToken: 'refresh-5' })
          );
          httpMock
            .expectOne(REFRESH)
            .flush(
              { code: 'unauthorized' },
              { status: 401, statusText: 'Unauthorized' }
            );
        },
      ],
    ];

    it.each(failures)(
      'sends none of the waiting requests after %s',
      async (_case, fail) => {
        tokens.set(pair(staleToken()));

        const first = expectFailure(
          http.get(`${GATEWAY}/v1/baskets/b1/basket`)
        );
        const second = expectFailure(
          http.post(`${GATEWAY}/v1/baskets/b1/rows/r1/settle`, {})
        );
        await advance();

        await fail();
        await advance();

        httpMock.expectNone(`${GATEWAY}/v1/baskets/b1/basket`);
        httpMock.expectNone(`${GATEWAY}/v1/baskets/b1/rows/r1/settle`);
        for (const failure of [first, second]) {
          const error = (await failure) as NetworkError;
          expect(error).toBeInstanceOf(NetworkError);
          expect(error.neverApplied).toBe(true);
          expect(error.reason).toBe('session-unproven');
        }
        expect(tokens.hasSession()).toBe(true);
        expect(storage.has(StorageKeys.session)).toBe(true);
      }
    );

    it('sends the waiting requests with the new bearer when the second try is answered', async () => {
      tokens.set(pair(staleToken()));
      const renewed = freshToken();

      const first = firstValue(http.get(`${GATEWAY}/v1/baskets/b1/basket`));
      const second = firstValue(http.get(`${GATEWAY}/v1/zones`));
      await advance();

      httpMock.expectOne(REFRESH).error(new ProgressEvent('error'), {
        status: 0,
      });
      await advance(500);
      httpMock.expectOne(REFRESH).flush({
        userId: 'u1',
        kind: 'REGISTERED',
        accessToken: renewed,
        refreshToken: 'refresh-2',
      });
      await advance();

      for (const url of [
        `${GATEWAY}/v1/baskets/b1/basket`,
        `${GATEWAY}/v1/zones`,
      ]) {
        const req = httpMock.expectOne(url);
        expect(req.request.headers.get('Authorization')).toBe(
          `Bearer ${renewed}`
        );
        req.flush({});
      }
      await Promise.all([first, second]);
    });

    it('sends a request that carries a participant secret without a bearer', async () => {
      // The secret is its credential, and `ParticipantGuard` reads it first. A guest
      // in a shop is not stopped by an account session the request does not need.
      tokens.set(pair(staleToken()));

      const done = firstValue(
        http.get(`${GATEWAY}/v1/baskets/b1/basket`, {
          headers: { 'x-participant-secret': 'the-secret' },
        })
      );
      await advance();
      httpMock
        .expectOne(REFRESH)
        .flush(null, { status: 503, statusText: 'Service Unavailable' });
      await advance();

      const req = httpMock.expectOne(`${GATEWAY}/v1/baskets/b1/basket`);
      expect(req.request.headers.has('Authorization')).toBe(false);
      expect(req.request.headers.get('x-participant-secret')).toBe(
        'the-secret'
      );
      req.flush({});
      await done;
    });

    it('sends nothing again after a 401 whose refresh could not be answered', async () => {
      // The first attempt was refused, so it was not applied either.
      tokens.set(pair(freshToken()));

      const failure = expectFailure(http.get(`${GATEWAY}/v1/zones`));
      httpMock
        .expectOne(`${GATEWAY}/v1/zones`)
        .flush(
          { code: 'unauthorized' },
          { status: 401, statusText: 'Unauthorized' }
        );
      await advance();
      httpMock
        .expectOne(REFRESH)
        .flush(null, { status: 503, statusText: 'Service Unavailable' });
      await advance();

      httpMock.expectNone(`${GATEWAY}/v1/zones`);
      const error = (await failure) as NetworkError;
      expect(error).toBeInstanceOf(NetworkError);
      expect(error.neverApplied).toBe(true);
      expect(error.reason).toBe('session-unproven');
      expect(tokens.hasSession()).toBe(true);
    });

    it('keeps the session when the retry is refused as not a participant', async () => {
      // A member really removed, whose first attempt was answered `unauthorized`.
      // The retry's refusal is about the basket, and used to sign them out.
      tokens.set(pair(freshToken()));
      const renewed = freshToken();

      const failure = expectFailure(
        http.get(`${GATEWAY}/v1/baskets/b1/basket`)
      );
      httpMock
        .expectOne(`${GATEWAY}/v1/baskets/b1/basket`)
        .flush(
          { code: 'unauthorized' },
          { status: 401, statusText: 'Unauthorized' }
        );
      await advance();
      httpMock.expectOne(REFRESH).flush({
        userId: 'u1',
        kind: 'REGISTERED',
        accessToken: renewed,
        refreshToken: 'refresh-2',
      });
      await advance();
      httpMock
        .expectOne(`${GATEWAY}/v1/baskets/b1/basket`)
        .flush(
          { code: 'not_a_participant' },
          { status: 401, statusText: 'Unauthorized' }
        );

      const error = (await failure) as GatewayError;
      expect(error.code).toBe('not_a_participant');
      expect(tokens.tokens()?.refreshToken).toBe('refresh-2');
      expect(storage.has(StorageKeys.session)).toBe(true);
    });
  });

  /**
   * The client end of velista plan 0034: state which build this is, and react when
   * the deployment says it is too old. Every reaction is a call to `checkNow` and
   * nothing else, per D7, because a reload taken on the server's word alone would
   * repeat forever in the window between a floor moving and the new bundle being
   * reachable.
   */
  describe('the client version', () => {
    it('states the build version on a gateway request', async () => {
      const done = firstValue(http.get(`${GATEWAY}/v1/zones`));
      const req = httpMock.expectOne(`${GATEWAY}/v1/zones`);

      expect(req.request.headers.get('x-client-version')).toBe('1.4.0');
      req.flush({});
      await done;
    });

    it('never states it to a non gateway origin', async () => {
      // Same reasoning as the bearer token: nothing about this app goes anywhere
      // that is not its own backend.
      const done = firstValue(http.get('https://evil.test/collect'));
      const req = httpMock.expectOne('https://evil.test/collect');

      expect(req.request.headers.has('x-client-version')).toBe(false);
      req.flush({});
      await done;
    });

    it('asks for an update when the advertised floor is above this build', async () => {
      const done = firstValue(http.get(`${GATEWAY}/v1/zones`));

      httpMock
        .expectOne(`${GATEWAY}/v1/zones`)
        .flush({}, { headers: { 'x-min-client-version': '1.5.0' } });
      await done;

      expect(checkNow).toHaveBeenCalled();
    });

    it('does nothing when the advertised floor is this build', async () => {
      const done = firstValue(http.get(`${GATEWAY}/v1/zones`));

      httpMock
        .expectOne(`${GATEWAY}/v1/zones`)
        .flush({}, { headers: { 'x-min-client-version': '1.4.0' } });
      await done;

      expect(checkNow).not.toHaveBeenCalled();
    });

    it('does nothing when no floor is advertised', async () => {
      // Both clusters, until somebody sets MIN_CLIENT_VERSION.
      const done = firstValue(http.get(`${GATEWAY}/v1/zones`));

      httpMock.expectOne(`${GATEWAY}/v1/zones`).flush({});
      await done;

      expect(checkNow).not.toHaveBeenCalled();
    });

    it('does nothing when the advertised floor is not a version', async () => {
      const done = firstValue(http.get(`${GATEWAY}/v1/zones`));

      httpMock
        .expectOne(`${GATEWAY}/v1/zones`)
        .flush({}, { headers: { 'x-min-client-version': 'newest' } });
      await done;

      expect(checkNow).not.toHaveBeenCalled();
    });

    it('asks for an update when the gateway refuses the build outright', async () => {
      const failure = expectFailure(http.get(`${GATEWAY}/v1/zones`));

      httpMock
        .expectOne(`${GATEWAY}/v1/zones`)
        .flush(
          { code: 'client_too_old', correlationId: 'c1' },
          { status: 426, statusText: 'Upgrade Required' }
        );

      // The error still reaches the caller: `checkNow` may find nothing, and the
      // page has to be able to say so.
      const error = (await failure) as GatewayError;
      expect(error).toBeInstanceOf(GatewayError);
      expect(error.code).toBe('client_too_old');
      expect(error.status).toBe(426);
      expect(checkNow).toHaveBeenCalled();
    });

    /**
     * Plan 0071, section 4. `MinClientVersionGuard` is a global `APP_GUARD`, so the
     * startup probe is refused like anything else, and this is how the gate learns
     * about it without reading a status code of its own.
     */
    it('puts the app into too-old when the gateway refuses the build', async () => {
      const failure = expectFailure(http.get(`${GATEWAY}/v1/zones`));

      httpMock
        .expectOne(`${GATEWAY}/v1/zones`)
        .flush(
          { code: 'client_too_old', correlationId: 'c1' },
          { status: 426, statusText: 'Upgrade Required' }
        );
      await failure;

      expect(TestBed.inject(BackendReadiness).state()).toBe('too-old');
    });

    // Plan 0180, row 12 of section 5. A request that asks for text gets its error body
    // as text, so the refusal arrives as a string and must still be read as one.
    it('reads a refusal whose problem document arrived as text', async () => {
      const failure = expectFailure(
        http.get(`${GATEWAY}/health/ready`, { responseType: 'text' })
      );

      httpMock
        .expectOne(`${GATEWAY}/health/ready`)
        .flush(
          JSON.stringify({ code: 'client_too_old', correlationId: 'c1' }),
          {
            status: 426,
            statusText: 'Upgrade Required',
            headers: {
              'content-type': 'application/problem+json; charset=utf-8',
            },
          }
        );

      const error = (await failure) as GatewayError;
      expect(error.code).toBe('client_too_old');
      expect(error.correlationId).toBe('c1');
      expect(checkNow).toHaveBeenCalled();
      expect(TestBed.inject(BackendReadiness).state()).toBe('too-old');
    });

    it('leaves a text body that does not say it is JSON unread', async () => {
      const failure = expectFailure(
        http.get(`${GATEWAY}/health/ready`, { responseType: 'text' })
      );

      httpMock
        .expectOne(`${GATEWAY}/health/ready`)
        .flush('{"code":"client_too_old"}', {
          status: 426,
          statusText: 'Upgrade Required',
          headers: { 'content-type': 'text/html' },
        });

      const error = (await failure) as GatewayError;
      expect(error.code).not.toBe('client_too_old');
      expect(checkNow).not.toHaveBeenCalled();
    });

    // A header is the server saying this build is old, which is worth a background
    // check. A refusal is the server saying it will not serve it, and only the second
    // one is worth a screen.
    it('does not put the app into too-old for an advertised floor alone', async () => {
      const done = firstValue(http.get(`${GATEWAY}/v1/zones`));

      httpMock
        .expectOne(`${GATEWAY}/v1/zones`)
        .flush({}, { headers: { 'x-min-client-version': '1.5.0' } });
      await done;

      expect(checkNow).toHaveBeenCalled();
      expect(TestBed.inject(BackendReadiness).state()).not.toBe('too-old');
    });

    it('does not ask for an update on an ordinary failure', async () => {
      const failure = expectFailure(http.get(`${GATEWAY}/v1/zones`));

      httpMock
        .expectOne(`${GATEWAY}/v1/zones`)
        .flush(
          { code: 'not_found', correlationId: 'c1' },
          { status: 404, statusText: 'Not Found' }
        );
      await failure;

      expect(checkNow).not.toHaveBeenCalled();
    });
  });

  describe('a build with no comparable version', () => {
    beforeEach(() => {
      // Every development build, and the staging fleet, which identifies itself
      // with an image tag rather than a release (plan 0034 D6).
      TestBed.resetTestingModule();
      checkNow = jest.fn();
      TestBed.configureTestingModule({
        providers: [
          provideHttpClient(withInterceptors([gatewayInterceptor])),
          provideHttpClientTesting(),
          {
            provide: APP_API_CONFIG,
            useValue: {
              gatewayBaseUrl: GATEWAY,
              realtimeBaseUrl: 'https://realtime.example',
            },
          },
          {
            provide: RokuTranslatorService,
            useValue: { getLocale: () => 'es' },
          },
          provideFakeBrowserFacade(new Map()),
          { provide: APP_VERSION, useValue: 'staging' },
          { provide: AppUpdates, useValue: { checkNow } },
          ...VELISTA_DATA_ACCESS_PROVIDERS,
        ],
      });
      http = TestBed.inject(HttpClient);
      httpMock = TestBed.inject(HttpTestingController);
    });

    it('states its version anyway, so the gateway can log it', async () => {
      const done = firstValue(http.get(`${GATEWAY}/v1/zones`));
      const req = httpMock.expectOne(`${GATEWAY}/v1/zones`);

      expect(req.request.headers.get('x-client-version')).toBe('staging');
      req.flush({});
      await done;
    });

    it('never considers itself stale, whatever floor is advertised', async () => {
      const done = firstValue(http.get(`${GATEWAY}/v1/zones`));

      httpMock
        .expectOne(`${GATEWAY}/v1/zones`)
        .flush({}, { headers: { 'x-min-client-version': '99.0.0' } });
      await done;

      expect(checkNow).not.toHaveBeenCalled();
    });
  });
});

function firstValue<T>(source: {
  subscribe: (o: {
    next: (v: T) => void;
    error: (e: unknown) => void;
  }) => unknown;
}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    source.subscribe({ next: resolve, error: reject });
  });
}

function expectFailure(source: {
  subscribe: (o: {
    next: (v: unknown) => void;
    error: (e: unknown) => void;
  }) => unknown;
}): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    source.subscribe({
      next: () => reject(new Error('expected the request to fail')),
      error: resolve,
    });
  });
}
