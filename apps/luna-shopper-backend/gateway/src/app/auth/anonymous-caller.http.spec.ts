import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import {
  AUTH_PATTERNS,
  BASKET_SHARING_PATTERNS,
  UserKind,
  ZONE_PATTERNS,
} from '@portfolio/luna-shopper/contracts';
import {
  createValidationPipe,
  ERROR_CODES,
  GlobalExceptionFilter,
} from '@portfolio/luna-shopper/platform';
import { generateKeyPairSync } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { ShareLinkController } from '../baskets/basket-sharing.controller';
import { NatsClient } from '../messaging/nats-client';
import { ZoneController } from '../zones/zone.controller';
import { GoogleController } from './google.controller';
import { ImpersonationGate } from './impersonation-gate';
import { JwtStrategy } from './jwt.strategy';

/**
 * The five routes that create or decide an identity for a caller with no
 * token, over real HTTP (velista plan 0213, sections 3 and 4.3).
 *
 * With no token, the body has to say `anonymous: true`; without it the answer
 * is 401 `unauthorized` and nothing reaches the broker. With a token the
 * property changes nothing, and it is never forwarded to a service.
 *
 * Over HTTP because the checks live in three places at once: the optional
 * guard decides whether there is a caller, the global pipe decides what the
 * property was spelled as, and the handler decides what the pair means.
 */

const CHALLENGE = 'lgghW2CGVJuIAQbifjAcK_8CsFoeysR6G6EYjaO0E8c';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const jwt = new JwtService();
const bearer = () =>
  jwt.sign(
    { sub: 'u1', kind: UserKind.REGISTERED },
    { privateKey, algorithm: 'RS256', expiresIn: '15m' }
  );

interface Sent {
  subject: string;
  payload: Record<string, unknown>;
}

/** What each subject answers, enough for each route's ordinary answer. */
function answer(subject: string): unknown {
  switch (subject) {
    case AUTH_PATTERNS.createTemporaryUser:
      return {
        userId: 'guest',
        kind: UserKind.TEMPORARY,
        username: 'Quiet Lantern',
        accessToken: 'a',
        refreshToken: 'r',
      };
    case AUTH_PATTERNS.getProfile:
      return { userId: 'u1', username: 'Swift Sail' };
    case AUTH_PATTERNS.mintOAuthState:
      return { state: 'minted-state' };
    case AUTH_PATTERNS.mintGoogleNonce:
      return { nonce: 'minted-nonce', clientId: 'web-client' };
    case BASKET_SHARING_PATTERNS.join:
      return {
        basketId: 'b1',
        participant: { id: 'p1', kind: 'GUEST' },
        sessionSecret: 's1',
      };
    case AUTH_PATTERNS.mintParticipantToken:
      return { participantToken: 't1' };
    default:
      return { id: 'z1' };
  }
}

async function boot() {
  const sent: Sent[] = [];
  const nest = (
    await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [ZoneController, ShareLinkController, GoogleController],
      providers: [
        JwtStrategy,
        ImpersonationGate,
        {
          provide: NatsClient,
          useValue: {
            send: async (subject: string, payload: Record<string, unknown>) => {
              sent.push({ subject, payload });
              return answer(subject);
            },
          },
        },
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: () => ({
              appBaseUrl: 'https://app.example/{locale}/velista',
              google: { enabled: true },
              authJwtPublicKey: publicKey
                .export({ type: 'spki', format: 'pem' })
                .toString(),
            }),
          },
        },
      ],
    }).compile()
  ).createNestApplication();

  const logger = {
    setContext: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  };
  nest.useGlobalFilters(
    new GlobalExceptionFilter(
      logger as unknown as ConstructorParameters<
        typeof GlobalExceptionFilter
      >[0]
    )
  );
  nest.useGlobalPipes(createValidationPipe());
  nest.setGlobalPrefix('v1');
  await nest.init();
  await nest.listen(0);
  const { port } = nest.getHttpServer().address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;

  const post = (path: string, body: unknown, token?: string) =>
    fetch(`${origin}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
    });

  return { sent, post, close: () => nest.close() };
}

/** Each route, the body it otherwise accepts, and the subject that serves it. */
const ROUTES: ReadonlyArray<{
  path: string;
  body: Record<string, unknown>;
  serves: string;
}> = [
  { path: '/v1/zones', body: { name: 'Home' }, serves: ZONE_PATTERNS.create },
  {
    path: '/v1/zones/join',
    body: { inviteToken: 'k3Y9xQ2mVb7nP4wR8tL1sD6fG0hJ5aZc' },
    serves: ZONE_PATTERNS.join,
  },
  {
    path: '/v1/share-links/link-secret/join',
    body: { displayName: 'Dani' },
    serves: BASKET_SHARING_PATTERNS.join,
  },
  {
    path: '/v1/auth/google/state',
    body: { codeChallenge: CHALLENGE },
    serves: AUTH_PATTERNS.mintOAuthState,
  },
  {
    path: '/v1/auth/google/nonce',
    body: {},
    serves: AUTH_PATTERNS.mintGoogleNonce,
  },
];

describe('the five routes that serve a caller with no token (velista plan 0213)', () => {
  let app: Awaited<ReturnType<typeof boot>>;

  beforeAll(async () => {
    app = await boot();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    app.sent.length = 0;
  });

  const subjects = () => app.sent.map((s) => s.subject);
  const forwardedAnonymous = () =>
    app.sent.some((s) => 'anonymous' in s.payload);

  describe.each(ROUTES)('POST $path', ({ path, body, serves }) => {
    it('answers 401 unauthorized with no token and no property, and sends nothing', async () => {
      const res = await app.post(path, body);

      expect(res.status).toBe(401);
      expect((await res.json()).code).toBe(ERROR_CODES.UNAUTHORIZED);
      expect(app.sent).toEqual([]);
    });

    it('answers 401 unauthorized with no token and `anonymous: false`', async () => {
      const res = await app.post(path, { ...body, anonymous: false });

      expect(res.status).toBe(401);
      expect((await res.json()).code).toBe(ERROR_CODES.UNAUTHORIZED);
      expect(app.sent).toEqual([]);
    });

    it('refuses a property that is not a JSON boolean with 400', async () => {
      const res = await app.post(path, { ...body, anonymous: 'true' });

      expect(res.status).toBe(400);
      expect(app.sent).toEqual([]);
    });

    it('serves a caller with no token and `anonymous: true` as today', async () => {
      const res = await app.post(path, { ...body, anonymous: true });

      expect(res.status).toBe(201);
      expect(subjects()).toContain(serves);
      expect(subjects()).not.toContain(AUTH_PATTERNS.getProfile);
      expect(forwardedAnonymous()).toBe(false);
    });

    it.each([
      ['without the property', {}],
      ['with `anonymous: true`', { anonymous: true }],
    ])(
      'serves a caller with a token as that caller, %s',
      async (_label, extra) => {
        const res = await app.post(path, { ...body, ...extra }, bearer());

        expect(res.status).toBe(201);
        expect(subjects()).toContain(serves);
        expect(subjects()).not.toContain(AUTH_PATTERNS.createTemporaryUser);
        expect(forwardedAnonymous()).toBe(false);
      }
    );
  });
});
