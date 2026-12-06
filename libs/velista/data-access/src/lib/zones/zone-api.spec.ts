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
import {
  provideFakeBrowserFacade,
  StorageKeys,
} from '@portfolio/velista/platform';
import { TokenStore } from '../auth/token-store';
import { VELISTA_DATA_ACCESS_PROVIDERS } from '../data-access-providers';
import { gatewayInterceptor } from '../gateway-interceptor';
import { ZoneApi } from './zone-api';

const GATEWAY = 'https://gateway.example';
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function jwt(exp: number): string {
  const encode = (value: object) =>
    btoa(JSON.stringify(value))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  return `${encode({ alg: 'RS256' })}.${encode({ exp, sub: 'u1' })}.sig`;
}

const fresh = () => jwt(Math.floor(Date.now() / 1000) + 3600);
const stale = () => jwt(Math.floor(Date.now() / 1000) - 3600);

describe('ZoneApi', () => {
  let api: ZoneApi;
  let httpMock: HttpTestingController;
  let tokens: TokenStore;
  let storage: Map<string, string>;

  beforeEach(() => {
    storage = new Map<string, string>();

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
        provideFakeBrowserFacade(storage),
        // Rule D5: these read `APP_API_CONFIG`, so the app injector owns them and a
        // spec has to install them the same way the app does.
        ...VELISTA_DATA_ACCESS_PROVIDERS,
        ZoneApi,
      ],
    });

    api = TestBed.inject(ZoneApi);
    httpMock = TestBed.inject(HttpTestingController);
    tokens = TestBed.inject(TokenStore);
    TestBed.inject(HttpClient);
  });

  afterEach(() => httpMock.verify());

  describe('rule D3: the optional auth routes', () => {
    it('refuses to create a zone when a guest session cannot be refreshed', async () => {
      // The gateway treats an expired token as anonymous and mints a NEW guest
      // account, orphaning the groups on the old one with no way back in. The request
      // must never leave the client.
      tokens.set({
        userId: 'u1',
        kind: 'TEMPORARY',
        accessToken: stale(),
        refreshToken: 'spent',
      });

      const result = api.createZone('Flat 3B');
      await tick();

      httpMock
        .expectOne(`${GATEWAY}/v1/auth/refresh`)
        .flush(
          { code: 'unauthorized' },
          { status: 401, statusText: 'Unauthorized' }
        );

      expect(await result).toEqual({ state: 'guest-account-lost' });
      // The important half: no zone was created.
      httpMock.expectNone(`${GATEWAY}/v1/zones`);
    });

    it('refuses to create a zone for a session it could not prove', async () => {
      // Plan 0067, section 4, and the same data loss as the test above by a different
      // road. The refresh is not refused here, it is unanswerable: auth is restarting.
      // The session survives that, so the caller still has an account, and creating a
      // zone anonymously now would give them a second one and strand the first.
      tokens.set({
        userId: 'u1',
        kind: 'TEMPORARY',
        accessToken: stale(),
        refreshToken: 'refresh-1',
      });

      const result = api.createZone('Flat 3B');
      await tick();

      httpMock
        .expectOne(`${GATEWAY}/v1/auth/refresh`)
        .flush(null, { status: 503, statusText: 'Service Unavailable' });

      await expect(result).rejects.toThrow();
      // Neither half of the loss happened: no zone, and the account is still here.
      httpMock.expectNone(`${GATEWAY}/v1/zones`);
      expect(tokens.tokens()?.refreshToken).toBe('refresh-1');
    });

    it('refuses to join a zone for a session it could not prove', async () => {
      tokens.set({
        userId: 'u1',
        kind: 'REGISTERED',
        accessToken: stale(),
        refreshToken: 'refresh-1',
      });

      const result = api.joinZone('tok_abc123');
      await tick();

      httpMock
        .expectOne(`${GATEWAY}/v1/auth/refresh`)
        .flush(null, { status: 500, statusText: 'Internal Server Error' });

      await expect(result).rejects.toThrow();
      httpMock.expectNone(`${GATEWAY}/v1/zones/join`);
      expect(tokens.tokens()?.refreshToken).toBe('refresh-1');
    });

    it('proceeds anonymously when there was no session to lose', async () => {
      const result = api.createZone('Flat 3B');
      await tick();

      const req = httpMock.expectOne(`${GATEWAY}/v1/zones`);
      expect(req.request.headers.has('Authorization')).toBe(false);
      req.flush({
        tokens: {
          userId: 'u9',
          kind: 'TEMPORARY',
          accessToken: fresh(),
          refreshToken: 'r9',
        },
        data: { id: 'z9', name: 'Flat 3B', status: 'ACTIVE' },
      });

      expect(await result).toMatchObject({ state: 'created' });
    });

    it('persists the tokens minted for a brand new guest', async () => {
      // Missing this is how a guest ends up holding no credential for the zone they
      // just created.
      const result = api.createZone('Flat 3B');
      await tick();

      httpMock.expectOne(`${GATEWAY}/v1/zones`).flush({
        tokens: {
          userId: 'u9',
          kind: 'TEMPORARY',
          accessToken: fresh(),
          refreshToken: 'r9',
        },
        data: { id: 'z9', name: 'Flat 3B', status: 'ACTIVE' },
      });
      await result;

      expect(tokens.tokens()?.userId).toBe('u9');
      expect(tokens.tokens()?.kind).toBe('TEMPORARY');
    });

    it('leaves an existing session alone when the response carries no tokens', async () => {
      // `tokens` is present only when a guest was just minted. Its absence is normal.
      tokens.set({
        userId: 'u1',
        kind: 'REGISTERED',
        accessToken: fresh(),
        refreshToken: 'r1',
      });

      const result = api.createZone('Flat 3B');
      await tick();

      httpMock
        .expectOne(`${GATEWAY}/v1/zones`)
        .flush({ data: { id: 'z9', name: 'Flat 3B', status: 'ACTIVE' } });
      await result;

      expect(tokens.tokens()?.userId).toBe('u1');
      expect(tokens.tokens()?.kind).toBe('REGISTERED');
    });

    it('applies the same gate to joining', async () => {
      tokens.set({
        userId: 'u1',
        kind: 'TEMPORARY',
        accessToken: stale(),
        refreshToken: 'spent',
      });

      const result = api.joinZone('tok_flat3b');
      await tick();

      httpMock
        .expectOne(`${GATEWAY}/v1/auth/refresh`)
        .flush(
          { code: 'unauthorized' },
          { status: 401, statusText: 'Unauthorized' }
        );

      expect(await result).toEqual({ state: 'guest-account-lost' });
      httpMock.expectNone(`${GATEWAY}/v1/zones/join`);
    });
  });

  /**
   * Velista `0213`, section 2.6: the gateway serves a request with no token on these
   * two routes only when the body asks for that, and the gate's `anonymous` result is
   * where the client reads it from.
   */
  describe('saying that nobody is signed in', () => {
    it('says so on a join from somebody with no session', async () => {
      const result = api.joinZone('tok_flat3b');
      await tick();

      const req = httpMock.expectOne(`${GATEWAY}/v1/zones/join`);
      expect(req.request.headers.has('Authorization')).toBe(false);
      expect(req.request.body).toEqual({
        inviteToken: 'tok_flat3b',
        anonymous: true,
      });
      req.flush({
        data: { id: 'm1', zoneId: 'z9', userId: 'u9', status: 'PENDING' },
      });
      await result;
    });

    it('leaves the property out of a join that carries a bearer', async () => {
      tokens.set({
        userId: 'u1',
        kind: 'REGISTERED',
        accessToken: fresh(),
        refreshToken: 'r1',
      });

      const result = api.joinZone('tok_flat3b');
      await tick();

      const req = httpMock.expectOne(`${GATEWAY}/v1/zones/join`);
      expect(req.request.headers.has('Authorization')).toBe(true);
      expect(req.request.body).toEqual({ inviteToken: 'tok_flat3b' });
      req.flush({
        data: { id: 'm1', zoneId: 'z9', userId: 'u1', status: 'PENDING' },
      });
      await result;
    });
  });

  /** Velista `0216`, backend `0288`: the preview and what a join says about the door. */
  describe('invite links', () => {
    it('reads the preview of a token, and maps it', async () => {
      const result = api.previewInviteLink('tok_9f3a2c');

      httpMock.expectOne(`${GATEWAY}/v1/invite-links/tok_9f3a2c`).flush({
        zoneName: 'Casa',
        invitedBy: 'Marta',
        requiresApproval: true,
        viewer: null,
      });

      expect(await result).toEqual({
        zoneName: 'Casa',
        invitedBy: 'Marta',
        requiresApproval: true,
        viewer: null,
        zoneId: null,
      });
    });

    it('rejects with the 404 a dead link answers', async () => {
      const result = api.previewInviteLink('HK7M2QPD');

      httpMock
        .expectOne(`${GATEWAY}/v1/invite-links/HK7M2QPD`)
        .flush(
          { code: 'invite_link_not_found' },
          { status: 404, statusText: 'Not Found' }
        );

      await expect(result).rejects.toMatchObject({ status: 404 });
    });

    for (const [waitReason, status, expected] of [
      [null, 'APPROVED', null],
      ['LINK', 'PENDING', 'LINK'],
      ['KICKED', 'PENDING', 'KICKED'],
      ['REJECTED', 'PENDING', 'REJECTED'],
      // Unknown or missing beside a membership that waits: the plain wait.
      ['SOMETHING_NEW', 'PENDING', 'LINK'],
      [undefined, 'PENDING', 'LINK'],
    ] as const) {
      it(`answers waitReason ${String(expected)} for ${String(waitReason)} on ${status}`, async () => {
        const result = api.joinZone('tok_9f3a2c');
        await tick();

        httpMock.expectOne(`${GATEWAY}/v1/zones/join`).flush({
          data: {
            id: 'm1',
            zoneId: 'z9',
            userId: 'u9',
            status,
            ...(waitReason === undefined ? {} : { waitReason }),
          },
        });

        expect(await result).toMatchObject({
          state: 'joined',
          waitReason: expected,
        });
      });
    }
  });

  describe('the version of the terms (velista 0173)', () => {
    const minted = {
      tokens: {
        userId: 'u9',
        kind: 'TEMPORARY',
        accessToken: fresh(),
        refreshToken: 'r9',
      },
      data: { id: 'z9', name: 'Flat 3B', status: 'ACTIVE' },
    };

    it('sends it on a create that makes an account', async () => {
      const result = api.createZone('Flat 3B', undefined, '2026-10-29');
      await tick();

      const req = httpMock.expectOne(`${GATEWAY}/v1/zones`);
      expect(req.request.body).toEqual({
        name: 'Flat 3B',
        acceptedTermsVersion: '2026-10-29',
        anonymous: true,
      });
      req.flush(minted);
      await result;
    });

    it('sends it on a join that makes an account', async () => {
      const result = api.joinZone('tok_flat3b', undefined, '2026-10-29');
      await tick();

      const req = httpMock.expectOne(`${GATEWAY}/v1/zones/join`);
      expect(req.request.body).toEqual({
        inviteToken: 'tok_flat3b',
        acceptedTermsVersion: '2026-10-29',
        anonymous: true,
      });
      req.flush({
        tokens: minted.tokens,
        data: { id: 'm1', zoneId: 'z9', userId: 'u9', status: 'PENDING' },
      });
      await result;
    });

    it('leaves it out for a caller who holds a session', async () => {
      // The gateway records nothing for a caller it knows, and would still refuse a
      // stale version from one.
      tokens.set({
        userId: 'u1',
        kind: 'REGISTERED',
        accessToken: fresh(),
        refreshToken: 'r1',
      });

      const result = api.createZone('Flat 3B', undefined, '2026-10-29');
      await tick();

      const req = httpMock.expectOne(`${GATEWAY}/v1/zones`);
      expect(req.request.body).toEqual({ name: 'Flat 3B' });
      req.flush({ data: { id: 'z9', name: 'Flat 3B', status: 'ACTIVE' } });
      await result;
    });

    it('leaves it out when there is none to send', async () => {
      const result = api.createZone('Flat 3B', undefined, null);
      await tick();

      const req = httpMock.expectOne(`${GATEWAY}/v1/zones`);
      expect(req.request.body).toEqual({ name: 'Flat 3B', anonymous: true });
      req.flush(minted);
      await result;
    });
  });

  /**
   * The gate above reads the only thing a client can read, which is whether the access
   * token has expired. A pair can be perfectly fresh and still name nobody, and the
   * case that produced these tests is the blunt one: the API's database was reset,
   * every user in it with it, under a phone still holding the pair it was given before.
   *
   * The stored pair then survives every attempt. It is not expired, so nothing
   * refreshes it and nothing questions it; it is sent, the server cannot find the user
   * it names, and before the gateway answered that with a 401 it was a 404 `not_found`
   * that the client had no way to read as being about the credential. Creating a group
   * failed, joining one failed, and trying again did the same thing forever.
   */
  describe('an account the server no longer has', () => {
    /** The pair on the phone: unexpired, well formed, and naming a deleted user. */
    const survivor = () => ({
      userId: 'u1',
      kind: 'TEMPORARY' as const,
      accessToken: fresh(),
      refreshToken: 'r1',
    });

    it('creating a group ends the session and reports the account lost', async () => {
      tokens.set(survivor());

      const result = api.createZone('Flat 3B');
      await tick();

      // Sent, because from here there was nothing wrong with it.
      const create = httpMock.expectOne(`${GATEWAY}/v1/zones`);
      expect(create.request.headers.get('Authorization')).toBe(
        `Bearer ${tokens.tokens()?.accessToken}`
      );
      create.flush(
        { code: 'unauthorized' },
        { status: 401, statusText: 'Unauthorized' }
      );
      await tick();

      // One attempt to save the session. The refresh token named the same deleted
      // user, so it is refused as well.
      httpMock
        .expectOne(`${GATEWAY}/v1/auth/refresh`)
        .flush(
          { code: 'unauthorized' },
          { status: 401, statusText: 'Unauthorized' }
        );

      expect(await result).toEqual({ state: 'guest-account-lost' });
      // The half this whole change is about: the dead credentials are gone from the
      // browser, so the next attempt goes out anonymously and mints a working guest
      // instead of presenting the same rejected identity again.
      expect(tokens.tokens()).toBeNull();
      expect(storage.has(StorageKeys.session)).toBe(false);
    });

    it('joining a group does the same', async () => {
      tokens.set(survivor());

      const result = api.joinZone('tok_flat3b');
      await tick();

      httpMock
        .expectOne(`${GATEWAY}/v1/zones/join`)
        .flush(
          { code: 'unauthorized' },
          { status: 401, statusText: 'Unauthorized' }
        );
      await tick();

      httpMock
        .expectOne(`${GATEWAY}/v1/auth/refresh`)
        .flush(
          { code: 'unauthorized' },
          { status: 401, statusText: 'Unauthorized' }
        );

      expect(await result).toEqual({ state: 'guest-account-lost' });
      expect(storage.has(StorageKeys.session)).toBe(false);
    });

    it('the attempt after it is anonymous, and works', async () => {
      // Signing out is only half a fix. What makes the person unstuck is that the very
      // next tap succeeds, which it can only do once the pair is out of storage.
      tokens.set(survivor());

      const refused = api.createZone('Flat 3B');
      await tick();
      httpMock
        .expectOne(`${GATEWAY}/v1/zones`)
        .flush(
          { code: 'unauthorized' },
          { status: 401, statusText: 'Unauthorized' }
        );
      await tick();
      httpMock
        .expectOne(`${GATEWAY}/v1/auth/refresh`)
        .flush(
          { code: 'unauthorized' },
          { status: 401, statusText: 'Unauthorized' }
        );
      await refused;

      const retry = api.createZone('Flat 3B');
      await tick();

      const create = httpMock.expectOne(`${GATEWAY}/v1/zones`);
      expect(create.request.headers.has('Authorization')).toBe(false);
      create.flush({
        tokens: {
          userId: 'u9',
          kind: 'TEMPORARY',
          accessToken: fresh(),
          refreshToken: 'r9',
        },
        data: { id: 'z9', name: 'Flat 3B', status: 'ACTIVE' },
      });

      expect(await retry).toMatchObject({ state: 'created' });
      expect(tokens.tokens()?.userId).toBe('u9');
    });

    it('does not sign anybody out over a link that no longer works', async () => {
      // The hazard this fix introduces, so it is pinned here. `not_found` on a join
      // is the ordinary case of an ended link, and it is the reason the client cannot
      // treat a 404 as news about the credential: doing so would sign a person out
      // for an old link.
      tokens.set(survivor());

      const result = api.joinZone('tok_ended');
      await tick();

      httpMock
        .expectOne(`${GATEWAY}/v1/zones/join`)
        .flush({ code: 'not_found' }, { status: 404, statusText: 'Not Found' });

      await expect(result).rejects.toMatchObject({ code: 'not_found' });
      expect(tokens.tokens()?.userId).toBe('u1');
      expect(storage.has(StorageKeys.session)).toBe(true);
    });

    it('leaves a registered caller to sign back in rather than showing the guest screen', async () => {
      // Same failure, different person. `AccountLostPanel` says the account on this
      // phone is unreachable and offers a fresh start, which is true for a guest and
      // wrong for somebody who can simply sign in again, so this one surfaces as an
      // error the sheet keys its own copy from.
      tokens.set({
        userId: 'u1',
        kind: 'REGISTERED',
        accessToken: fresh(),
        refreshToken: 'r1',
      });

      const result = api.createZone('Flat 3B');
      await tick();

      httpMock
        .expectOne(`${GATEWAY}/v1/zones`)
        .flush(
          { code: 'unauthorized' },
          { status: 401, statusText: 'Unauthorized' }
        );
      await tick();

      httpMock
        .expectOne(`${GATEWAY}/v1/auth/refresh`)
        .flush(
          { code: 'unauthorized' },
          { status: 401, statusText: 'Unauthorized' }
        );

      await expect(result).rejects.toMatchObject({ code: 'unauthorized' });
      // Signed out all the same. Whose screen comes next is the only difference.
      expect(storage.has(StorageKeys.session)).toBe(false);
    });
  });

  describe('listing', () => {
    it('maps the page through the model mappers', async () => {
      tokens.set({
        userId: 'u1',
        kind: 'REGISTERED',
        accessToken: fresh(),
        refreshToken: 'r1',
      });

      const result = api.listMyZones({ limit: 20, order: 'recent' });

      const req = httpMock.expectOne((r) => r.url === `${GATEWAY}/v1/zones`);
      expect(req.request.params.get('limit')).toBe('20');
      expect(req.request.params.get('order')).toBe('recent');
      req.flush({
        items: [
          { id: 'z1', name: 'Flat', myRole: 'OWNER', myStatus: 'APPROVED' },
          { name: 'no id, dropped' },
        ],
        nextCursor: null,
      });

      const page = await result;
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({ id: 'z1', myRole: 'OWNER' });
    });

    it('clamps a limit rather than letting the gateway 400 it', async () => {
      // The gateway validates limit to [1, 100] and rejects anything outside it.
      tokens.set({
        userId: 'u1',
        kind: 'REGISTERED',
        accessToken: fresh(),
        refreshToken: 'r1',
      });

      const result = api.listMyZones({ limit: 5000 });

      const req = httpMock.expectOne((r) => r.url === `${GATEWAY}/v1/zones`);
      expect(req.request.params.get('limit')).toBe('100');
      req.flush({ items: [], nextCursor: null });
      await result;
    });
  });
});
