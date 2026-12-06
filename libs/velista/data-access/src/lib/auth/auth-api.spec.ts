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
import { APP_API_CONFIG } from '@portfolio/velista/models';
import { provideFakeBrowserFacade } from '@portfolio/velista/platform';
import { VELISTA_DATA_ACCESS_PROVIDERS } from '../data-access-providers';
import { GatewayError } from '../errors';
import { gatewayInterceptor } from '../gateway-interceptor';
import { AuthApi } from './auth-api';
import { TokenStore } from './token-store';

const GATEWAY = 'https://gateway.example';

function jwt(exp: number): string {
  const encode = (value: object) =>
    btoa(JSON.stringify(value))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  return `${encode({ alg: 'RS256' })}.${encode({ exp, sub: 'u1' })}.sig`;
}

const fresh = () => jwt(Math.floor(Date.now() / 1000) + 3600);

/** What the gateway answers on a successful register, login or upgrade. */
function pair(userId = 'u1', kind = 'REGISTERED') {
  return {
    userId,
    kind,
    username: 'dani',
    accessToken: fresh(),
    refreshToken: 'refresh-1',
  };
}

describe('AuthApi', () => {
  let api: AuthApi;
  let httpMock: HttpTestingController;
  let tokens: TokenStore;

  beforeEach(() => {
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
        { provide: RokuTranslatorService, useValue: { getLocale: () => 'en' } },
        provideFakeBrowserFacade(new Map()),
        // Rule D5: these read `APP_API_CONFIG`, so the app injector owns them and a
        // spec has to install them the same way the app does.
        ...VELISTA_DATA_ACCESS_PROVIDERS,
        AuthApi,
      ],
    });

    api = TestBed.inject(AuthApi);
    httpMock = TestBed.inject(HttpTestingController);
    tokens = TestBed.inject(TokenStore);
    TestBed.inject(HttpClient);
  });

  afterEach(() => httpMock.verify());

  describe('signing in', () => {
    it('sends the pair anonymously and stores what comes back', async () => {
      const result = api.login('marta@example.com', 'password123');

      const request = httpMock.expectOne(`${GATEWAY}/v1/auth/login`);
      expect(request.request.body).toEqual({
        email: 'marta@example.com',
        password: 'password123',
      });
      // No bearer: there is nothing to send, and a 401 from this route means the
      // credentials were wrong rather than that a session lapsed.
      expect(request.request.headers.has('Authorization')).toBe(false);
      request.flush(pair());

      await result;

      // Signing in means the app is signed in afterwards. Leaving that to the page
      // would make forgetting it look like a successful sign in that did nothing.
      expect(tokens.tokens()?.userId).toBe('u1');
    });

    it('does not try to refresh when the credentials are rejected', async () => {
      const result = api.login('marta@example.com', 'wrong');

      httpMock
        .expectOne(`${GATEWAY}/v1/auth/login`)
        .flush(
          { code: 'unauthorized', correlationId: 'c1' },
          { status: 401, statusText: 'Unauthorized' }
        );

      await expect(result).rejects.toBeInstanceOf(GatewayError);
      // A refresh here would spend the caller's refresh token on their behalf over a
      // typo. `httpMock.verify()` in `afterEach` is what proves none was sent.
    });
  });

  describe('registering', () => {
    it('sends two fields and never a display name', async () => {
      // The backend generates a username regardless of what is sent, and the display
      // name is not the public cross zone handle (section 5.1).
      const result = api.register('marta@example.com', 'password123', null);

      const request = httpMock.expectOne(`${GATEWAY}/v1/auth/register`);
      expect(Object.keys(request.request.body as object)).toEqual([
        'email',
        'password',
      ]);
      request.flush(pair());

      await result;
    });

    it('sends the accepted version of the terms when there is one (velista 0173)', async () => {
      const result = api.register(
        'marta@example.com',
        'password123',
        '2026-10-29'
      );

      const request = httpMock.expectOne(`${GATEWAY}/v1/auth/register`);
      expect(request.request.body).toEqual({
        email: 'marta@example.com',
        password: 'password123',
        acceptedTermsVersion: '2026-10-29',
      });
      request.flush(pair());

      await result;
    });
  });

  describe('upgrading', () => {
    it('sends a bearer token and no user id in the body', async () => {
      // The user id comes from the token and never from the body, which is what makes
      // this safe to offer at all.
      tokens.set({
        userId: 'u-guest',
        kind: 'TEMPORARY',
        username: 'dani',
        accessToken: fresh(),
        refreshToken: 'refresh-0',
      });

      const result = api.upgrade(
        'marta@example.com',
        'password123',
        '2026-10-29'
      );

      const request = httpMock.expectOne(`${GATEWAY}/v1/auth/upgrade`);
      expect(request.request.headers.get('Authorization')).toBe(
        `Bearer ${tokens.tokens()?.accessToken}`
      );
      expect(request.request.body).toEqual({
        email: 'marta@example.com',
        password: 'password123',
        acceptedTermsVersion: '2026-10-29',
      });
      request.flush(pair('u-guest'));

      await result;
    });

    it('stores the pair, which is what stops the app still calling them a guest', async () => {
      tokens.set({
        userId: 'u-guest',
        kind: 'TEMPORARY',
        username: 'dani',
        accessToken: fresh(),
        refreshToken: 'refresh-0',
      });

      const result = api.upgrade('marta@example.com', 'password123', null);
      httpMock
        .expectOne(`${GATEWAY}/v1/auth/upgrade`)
        .flush(pair('u-guest', 'REGISTERED'));
      await result;

      // The same user id, and the kind flipped. Both matter: the id is what every
      // membership hangs off, and the kind is what takes the guest banner away.
      expect(tokens.tokens()?.userId).toBe('u-guest');
      expect(tokens.tokens()?.kind).toBe('REGISTERED');
    });
  });

  describe('confirming an email', () => {
    it('sends the token anonymously and answers a user id', async () => {
      const result = api.verifyEmail('raw-token');

      const request = httpMock.expectOne(`${GATEWAY}/v1/auth/verify-email`);
      expect(request.request.body).toEqual({ token: 'raw-token' });
      expect(request.request.headers.has('Authorization')).toBe(false);
      request.flush({ userId: 'u1' });

      await expect(result).resolves.toEqual({ userId: 'u1' });
    });

    it('does not sign anybody in', async () => {
      // Confirming an email is not a session. Minting one from a link in an inbox
      // would be the client inventing an identity.
      const result = api.verifyEmail('raw-token');
      httpMock
        .expectOne(`${GATEWAY}/v1/auth/verify-email`)
        .flush({ userId: 'u1' });
      await result;

      expect(tokens.tokens()).toBeNull();
    });
  });

  describe('asking for another confirmation email', () => {
    it('reads the wait out of the body on a refusal', async () => {
      // Rule C3, and the header route is closed: `enableCors` names no
      // `exposedHeaders`, so a browser cannot read `Retry-After` from this API cross
      // origin.
      tokens.set({
        userId: 'u1',
        kind: 'REGISTERED',
        username: 'dani',
        accessToken: fresh(),
        refreshToken: 'refresh-1',
      });

      const result = api.resendVerification();

      httpMock.expectOne(`${GATEWAY}/v1/auth/resend-verification`).flush(
        {
          code: 'rate_limited',
          correlationId: 'c1',
          retryAfterSeconds: 451,
        },
        { status: 429, statusText: 'Too Many Requests' }
      );

      await expect(result).resolves.toEqual({
        state: 'refused',
        waitSeconds: 451,
      });
    });

    it('reports no wait rather than inventing one', async () => {
      tokens.set({
        userId: 'u1',
        kind: 'REGISTERED',
        username: 'dani',
        accessToken: fresh(),
        refreshToken: 'refresh-1',
      });

      const result = api.resendVerification();

      httpMock
        .expectOne(`${GATEWAY}/v1/auth/resend-verification`)
        .flush(
          { code: 'rate_limited', correlationId: 'c1' },
          { status: 429, statusText: 'Too Many Requests' }
        );

      await expect(result).resolves.toEqual({
        state: 'refused',
        waitSeconds: null,
      });
    });

    it('reports a send with the wait until the next one is allowed', async () => {
      tokens.set({
        userId: 'u1',
        kind: 'REGISTERED',
        username: 'dani',
        accessToken: fresh(),
        refreshToken: 'refresh-1',
      });

      const result = api.resendVerification();
      httpMock
        .expectOne(`${GATEWAY}/v1/auth/resend-verification`)
        .flush({ retryAfterSeconds: 52 });

      await expect(result).resolves.toEqual({ state: 'sent', waitSeconds: 52 });
    });

    it('reports anything else as a failure rather than as a wait', async () => {
      tokens.set({
        userId: 'u1',
        kind: 'REGISTERED',
        username: 'dani',
        accessToken: fresh(),
        refreshToken: 'refresh-1',
      });

      const result = api.resendVerification();
      httpMock
        .expectOne(`${GATEWAY}/v1/auth/resend-verification`)
        .flush(
          { code: 'internal', correlationId: 'c1' },
          { status: 500, statusText: 'Server Error' }
        );

      await expect(result).resolves.toMatchObject({ state: 'failed' });
    });
  });

  describe('a reset link (velista 0148)', () => {
    /** The optional auth gate is async, so the request goes out a tick later. */
    const tick = () => new Promise((resolve) => setTimeout(resolve));

    function guest() {
      tokens.set({
        userId: 'u-guest',
        kind: 'TEMPORARY',
        username: 'dani',
        accessToken: fresh(),
        refreshToken: 'refresh-0',
      });
    }

    it('resets anonymously and stores the pair', async () => {
      const result = api.resetPassword('link-token', 'a new password');

      const request = httpMock.expectOne(`${GATEWAY}/v1/auth/reset-password`);
      expect(request.request.body).toEqual({
        token: 'link-token',
        password: 'a new password',
      });
      expect(request.request.headers.has('Authorization')).toBe(false);
      request.flush(pair('u-owner'));

      expect((await result).state).toBe('signed-in');
      expect(tokens.tokens()?.userId).toBe('u-owner');
    });

    it('reads a 400 on the password as the rule, and any other as the link', async () => {
      const short = api.resetPassword('link-token', 'short');
      httpMock.expectOne(`${GATEWAY}/v1/auth/reset-password`).flush(
        {
          code: 'validation_failed',
          correlationId: 'c1',
          errors: { password: ['too short'] },
        },
        { status: 400, statusText: 'Bad Request' }
      );
      expect(await short).toEqual({ state: 'password-rejected' });

      const dead = api.resetPassword('old-token', 'a new password');
      httpMock
        .expectOne(`${GATEWAY}/v1/auth/reset-password`)
        .flush(
          { code: 'validation_failed', correlationId: 'c2' },
          { status: 400, statusText: 'Bad Request' }
        );
      expect(await dead).toEqual({ state: 'link-dead' });
    });

    it('signs in with no bearer when nobody is signed in, and stores the pair', async () => {
      const result = api.recoverySignIn('link-token');
      await tick();

      const request = httpMock.expectOne(`${GATEWAY}/v1/auth/recovery-sign-in`);
      // `switchAccount` only goes as a JSON true, so it is left out here.
      expect(request.request.body).toEqual({ token: 'link-token' });
      expect(request.request.headers.has('Authorization')).toBe(false);
      request.flush({ outcome: 'SIGNED_IN', tokens: pair('u-owner') });

      expect((await result).state).toBe('signed-in');
      expect(tokens.tokens()?.userId).toBe('u-owner');
    });

    it('sends the bearer of this phone, and the switch when asked', async () => {
      guest();
      const result = api.recoverySignIn('link-token', { switchAccount: true });
      await tick();

      const request = httpMock.expectOne(`${GATEWAY}/v1/auth/recovery-sign-in`);
      expect(request.request.headers.get('Authorization')).toBe(
        `Bearer ${tokens.tokens()?.accessToken}`
      );
      expect(request.request.body).toEqual({
        token: 'link-token',
        switchAccount: true,
      });
      request.flush({ outcome: 'ALREADY_SIGNED_IN' });

      expect(await result).toEqual({ state: 'already-signed-in' });
      // Nothing to store: the owner was already here.
      expect(tokens.tokens()?.userId).toBe('u-guest');
    });

    it.each([
      ['recovery_other_account', 409, 'other-account'],
      ['impersonation_not_allowed', 403, 'refused-in-support'],
      ['validation_failed', 400, 'link-dead'],
    ])('reads %s as %s', async (code, status, state) => {
      guest();
      const result = api.recoverySignIn('link-token');
      await tick();

      httpMock
        .expectOne(`${GATEWAY}/v1/auth/recovery-sign-in`)
        .flush({ code, correlationId: 'c1' }, { status, statusText: 'No' });

      expect((await result).state).toBe(state);
      expect(tokens.tokens()?.userId).toBe('u-guest');
    });

    it('treats an answer it cannot read as a failure, and stores nothing (rule D4)', async () => {
      const result = api.recoverySignIn('link-token');
      await tick();

      httpMock
        .expectOne(`${GATEWAY}/v1/auth/recovery-sign-in`)
        .flush({ outcome: 'SOMETHING_NEW' });

      expect((await result).state).toBe('failed');
      expect(tokens.tokens()).toBeNull();
    });
  });

  describe('Google sign in (velista 0171)', () => {
    const guest = () =>
      tokens.set({
        userId: 'u-guest',
        kind: 'TEMPORARY',
        username: 'dani',
        accessToken: fresh(),
        refreshToken: 'refresh-0',
      });

    it('mints a state with the challenge, carrying the bearer of a guest', async () => {
      guest();
      const result = api.mintGoogleState('c'.repeat(43), '2026-10-29');

      const request = httpMock.expectOne(`${GATEWAY}/v1/auth/google/state`);
      expect(request.request.body).toEqual({
        codeChallenge: 'c'.repeat(43),
        acceptedTermsVersion: '2026-10-29',
      });
      expect(request.request.headers.get('Authorization')).toBe(
        `Bearer ${tokens.tokens()?.accessToken}`
      );
      request.flush({ state: 's1' });

      await expect(result).resolves.toBe('s1');
    });

    it('mints with no bearer when nobody is signed in, and says so', async () => {
      const result = api.mintGoogleState('c'.repeat(43), null);

      const request = httpMock.expectOne(`${GATEWAY}/v1/auth/google/state`);
      expect(request.request.headers.has('Authorization')).toBe(false);
      // No terms published, no version: the field is left out, never sent empty.
      // Velista `0213`: with no session the body asks for a stranger's answer.
      expect(request.request.body).toEqual({
        codeChallenge: 'c'.repeat(43),
        anonymous: true,
      });
      request.flush({ state: 's1' });

      await expect(result).resolves.toBe('s1');
    });

    it('rejects an answer with no state (rule D4)', async () => {
      const result = api.mintGoogleState('c'.repeat(43));
      httpMock.expectOne(`${GATEWAY}/v1/auth/google/state`).flush({ state: 7 });

      await expect(result).rejects.toThrow();
    });

    it('exchanges the code with the bearer, and hands the pair back unstored', async () => {
      guest();
      const result = api.exchangeGoogleCode('code-1', 'v'.repeat(43));

      const request = httpMock.expectOne(`${GATEWAY}/v1/auth/google/exchange`);
      expect(request.request.body).toEqual({
        code: 'code-1',
        codeVerifier: 'v'.repeat(43),
      });
      expect(request.request.headers.get('Authorization')).toBe(
        `Bearer ${tokens.tokens()?.accessToken}`
      );
      request.flush(pair('u-guest'));

      expect((await result).userId).toBe('u-guest');
      // The callback page stores it. This call only reads it.
      expect(tokens.tokens()?.refreshToken).toBe('refresh-0');
    });

    it('rejects a pair it could not map (rule D4)', async () => {
      const result = api.exchangeGoogleCode('code-1', 'v'.repeat(43));
      httpMock
        .expectOne(`${GATEWAY}/v1/auth/google/exchange`)
        .flush({ userId: 'u1' });

      await expect(result).rejects.toThrow();
    });
  });

  describe('Google sign in in the Android app (velista 0177, backend 0238)', () => {
    it('mints an interactive nonce with the terms version and the bearer of a guest', async () => {
      tokens.set(pair('u-guest', 'TEMPORARY'));
      const result = api.mintGoogleNonce({
        silent: false,
        acceptedTermsVersion: '2026-10-29',
      });

      const request = httpMock.expectOne(`${GATEWAY}/v1/auth/google/nonce`);
      expect(request.request.method).toBe('POST');
      expect(request.request.body).toEqual({
        silent: false,
        acceptedTermsVersion: '2026-10-29',
      });
      expect(request.request.headers.get('Authorization')).toBe(
        `Bearer ${tokens.tokens()?.accessToken}`
      );
      request.flush({ nonce: 'n1', clientId: 'web-client' });

      await expect(result).resolves.toEqual({
        nonce: 'n1',
        clientId: 'web-client',
      });
    });

    it('mints a silent nonce with no terms version, bare when nobody is signed in', async () => {
      // The server refuses a version on a silent nonce: nobody pressed anything.
      const result = api.mintGoogleNonce({
        silent: true,
        acceptedTermsVersion: '2026-10-29',
      });

      const request = httpMock.expectOne(`${GATEWAY}/v1/auth/google/nonce`);
      expect(request.request.body).toEqual({ silent: true, anonymous: true });
      expect(request.request.headers.has('Authorization')).toBe(false);
      request.flush({ nonce: 'n1', clientId: 'web-client' });

      await expect(result).resolves.toEqual({
        nonce: 'n1',
        clientId: 'web-client',
      });
    });

    it('says nobody is signed in on an interactive nonce too (velista 0213)', async () => {
      const result = api.mintGoogleNonce({
        silent: false,
        acceptedTermsVersion: '2026-10-29',
      });

      const request = httpMock.expectOne(`${GATEWAY}/v1/auth/google/nonce`);
      expect(request.request.body).toEqual({
        silent: false,
        acceptedTermsVersion: '2026-10-29',
        anonymous: true,
      });
      expect(request.request.headers.has('Authorization')).toBe(false);
      request.flush({ nonce: 'n1', clientId: 'web-client' });
      await result;
    });

    it('leaves the property out of a silent nonce that carries a bearer', async () => {
      tokens.set(pair('u-guest', 'TEMPORARY'));
      const result = api.mintGoogleNonce({
        silent: true,
        acceptedTermsVersion: null,
      });

      const request = httpMock.expectOne(`${GATEWAY}/v1/auth/google/nonce`);
      expect(request.request.body).toEqual({ silent: true });
      expect(request.request.headers.has('Authorization')).toBe(true);
      request.flush({ nonce: 'n1', clientId: 'web-client' });
      await result;
    });

    it('rejects a nonce answer without both strings (rule D4)', async () => {
      const result = api.mintGoogleNonce({
        silent: false,
        acceptedTermsVersion: null,
      });
      httpMock
        .expectOne(`${GATEWAY}/v1/auth/google/nonce`)
        .flush({ nonce: 'n1' });

      await expect(result).rejects.toThrow();
    });

    it('posts the ID token and hands the pair back unstored', async () => {
      tokens.set(pair('u-guest', 'TEMPORARY'));
      const result = api.signInWithGoogleIdToken('id-token-1');

      const request = httpMock.expectOne(`${GATEWAY}/v1/auth/google/id-token`);
      expect(request.request.method).toBe('POST');
      expect(request.request.body).toEqual({ idToken: 'id-token-1' });
      expect(request.request.headers.get('Authorization')).toBe(
        `Bearer ${tokens.tokens()?.accessToken}`
      );
      request.flush(pair('u-guest', 'REGISTERED'));

      expect((await result).kind).toBe('REGISTERED');
      // `GoogleSignIn` stores it, because only it knows whether the sign in still counts.
      expect(tokens.tokens()?.kind).toBe('TEMPORARY');
    });

    it('rejects a pair it could not map (rule D4)', async () => {
      const result = api.signInWithGoogleIdToken('id-token-1');
      httpMock
        .expectOne(`${GATEWAY}/v1/auth/google/id-token`)
        .flush({ userId: 'u1' });

      await expect(result).rejects.toThrow();
    });

    it('answers the refusal codes as gateway errors', async () => {
      const result = api.signInWithGoogleIdToken('id-token-1');
      httpMock
        .expectOne(`${GATEWAY}/v1/auth/google/id-token`)
        .flush(
          { code: 'google_sign_in_needs_consent' },
          { status: 409, statusText: 'Conflict' }
        );

      const error = await result.catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(GatewayError);
      expect((error as GatewayError).code).toBe('google_sign_in_needs_consent');
    });
  });

  describe('rule D4, on the token pair', () => {
    it('refuses to store a pair it could not map', async () => {
      // A half stored session is worse than none: the app would look signed in and
      // fail every request afterwards.
      const result = api.login('marta@example.com', 'password123');
      httpMock.expectOne(`${GATEWAY}/v1/auth/login`).flush({ userId: 'u1' });

      await expect(result).rejects.toThrow();
      expect(tokens.tokens()).toBeNull();
    });
  });
});
