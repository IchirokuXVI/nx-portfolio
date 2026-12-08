import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import {
  AUTH_PATTERNS,
  UserKind,
  ZONE_PATTERNS,
} from '@portfolio/luna-shopper/contracts';
import {
  createValidationPipe,
  GlobalExceptionFilter,
} from '@portfolio/luna-shopper/platform';
import { generateKeyPairSync } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { AdminZonesController } from '../admin/admin-core.controller';
import { AdminJwtGuard } from '../admin/admin-jwt.guard';
import { AdminUserNamesService } from '../admin/admin-user-names.service';
import { ImpersonationGate } from '../auth/impersonation-gate';
import { JwtStrategy } from '../auth/jwt.strategy';
import { NatsClient } from '../messaging/nats-client';
import { ZoneController } from './zone.controller';

/**
 * The join code is gone (backend plan 0289, section 1), over real HTTP,
 * because the refusal of an unknown field lives in the global pipe and a
 * removed route is only absent when the router says so.
 *
 * - Spec 2: a join with `joinCode` in the body is a 400, and nothing reaches
 *   the broker, so no guest is minted.
 * - Spec 3: the three routes of the code answer 404.
 */

const TOKEN = 'k3Y9xQ2mVb7nP4wR8tL1sD6fG0hJ5aZc';
const ZONE = '0f6c3a2b-7d8e-4f90-a1b2-c3d4e5f60718';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const bearer = () =>
  new JwtService().sign(
    { sub: 'u1', kind: UserKind.REGISTERED },
    { privateKey, algorithm: 'RS256', expiresIn: '15m' }
  );

interface Sent {
  subject: string;
  payload: Record<string, unknown>;
}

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
    default:
      return { id: 'm1', status: 'APPROVED', waitReason: null };
  }
}

async function boot() {
  const sent: Sent[] = [];
  const nest = (
    await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [ZoneController, AdminZonesController],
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
        { provide: AdminUserNamesService, useValue: {} },
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: () => ({
              authJwtPublicKey: publicKey
                .export({ type: 'spki', format: 'pem' })
                .toString(),
            }),
          },
        },
      ],
    })
      .overrideGuard(AdminJwtGuard)
      .useValue({
        canActivate: (context: {
          switchToHttp(): { getRequest(): Record<string, unknown> };
        }) => {
          context.switchToHttp().getRequest()['user'] = {
            adminId: 'admin-1',
            token: 'token',
          };
          return true;
        },
      })
      .compile()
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

  const call = (
    method: string,
    path: string,
    body?: unknown,
    signedIn = true
  ) =>
    fetch(`${origin}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(signedIn ? { Authorization: `Bearer ${bearer()}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  return { sent, call, close: () => nest.close() };
}

describe('the join code is gone (backend plan 0289)', () => {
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

  describe('2. POST /v1/zones/join refuses a body with joinCode', () => {
    it.each([
      [
        'a code alone, with no session',
        { joinCode: 'ABCD1234', anonymous: true },
      ],
      [
        'a code beside a token, with no session',
        { joinCode: 'ABCD1234', inviteToken: TOKEN, anonymous: true },
      ],
    ])('%s: 400 and no guest is minted', async (_name, body) => {
      const res = await app.call('POST', '/v1/zones/join', body, false);

      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).toContain('joinCode');
      expect(app.sent.map((s) => s.subject)).not.toContain(
        AUTH_PATTERNS.createTemporaryUser
      );
      expect(app.sent.map((s) => s.subject)).not.toContain(ZONE_PATTERNS.join);
    });

    it('a code with a session: 400 and nothing joins', async () => {
      const res = await app.call('POST', '/v1/zones/join', {
        joinCode: 'ABCD1234',
      });

      expect(res.status).toBe(400);
      expect(app.sent).toEqual([]);
    });

    it('no token at all: 400 and nothing joins', async () => {
      const res = await app.call('POST', '/v1/zones/join', {});

      expect(res.status).toBe(400);
      expect(app.sent).toEqual([]);
    });

    it('a token alone joins', async () => {
      const res = await app.call('POST', '/v1/zones/join', {
        inviteToken: TOKEN,
      });

      expect(res.status).toBe(201);
      expect(app.sent.find((s) => s.subject === ZONE_PATTERNS.join)).toEqual({
        subject: ZONE_PATTERNS.join,
        payload: { userId: 'u1', inviteToken: TOKEN, username: 'Swift Sail' },
      });
    });
  });

  describe('3. the three routes of the code answer 404', () => {
    it.each([
      ['GET', '/v1/zones/by-code/ABCD1234'],
      ['POST', `/v1/zones/${ZONE}/regenerate-code`],
      ['POST', `/v1/admin/zones/${ZONE}/join-code`],
    ])('%s %s', async (method, path) => {
      const res = await app.call(
        method,
        path,
        method === 'POST' ? {} : undefined
      );

      expect(res.status).toBe(404);
      expect(app.sent).toEqual([]);
    });
  });
});
