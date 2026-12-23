import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import {
  CATEGORY_PATTERNS,
  LINE_PATTERNS,
  UserKind,
} from '@portfolio/luna-shopper/contracts';
import {
  createValidationPipe,
  GlobalExceptionFilter,
} from '@portfolio/luna-shopper/platform';
import { generateKeyPairSync } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { ImpersonationGate } from '../auth/impersonation-gate';
import { JwtStrategy } from '../auth/jwt.strategy';
import { SettlePriceService } from '../baskets/settle-price.service';
import { CatalogCategoriesController } from '../catalog/catalog.controller';
import { NatsClient } from '../messaging/nats-client';
import { CommentTranscriptionService } from './comment-transcription.service';
import { LinesController } from './list.controller';
import { VoiceRecordingInterceptor } from './voice-recording.interceptor';

/**
 * A guest of a zone picks a category (backend plan 0297): the read of the tree
 * that the sheet draws, then the edit of the line.
 *
 * The guard and the passport strategy are the real ones, over a signed token,
 * because the question is whether either refuses a guest. That a guest may
 * write the list is core's answer, which asks the membership and never the kind
 * of the account.
 */

const LINE = 'cf000000-0000-4000-a000-0000000000a1';
const ROOT = 'cf000000-0000-4000-a000-0000000000b1';
const TREE = {
  categories: [{ id: ROOT, parentId: null, name: { en: 'Dairy' } }],
};

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});

async function boot() {
  const sent: { subject: unknown; payload: unknown }[] = [];
  const nest = (
    await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [CatalogCategoriesController, LinesController],
      providers: [
        JwtStrategy,
        {
          provide: ImpersonationGate,
          useValue: {
            assertLive: async () => {
              throw new Error('no token here belongs to a support session');
            },
          },
        },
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
        {
          provide: NatsClient,
          useValue: {
            send: async (subject: unknown, payload: unknown) => {
              sent.push({ subject, payload });
              return subject === CATEGORY_PATTERNS.tree ? TREE : { id: LINE };
            },
          },
        },
        { provide: CommentTranscriptionService, useValue: {} },
        { provide: SettlePriceService, useValue: {} },
      ],
    })
      // The voice comment route of the same controller reads its limits from
      // configuration. This file never calls it.
      .overrideInterceptor(VoiceRecordingInterceptor)
      .useValue({
        intercept: (_: unknown, next: { handle(): unknown }) => next.handle(),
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
  return { nest, sent, origin: `http://127.0.0.1:${port}/v1` };
}

describe('a guest picks the category of a line over HTTP (backend plan 0297)', () => {
  let app: Awaited<ReturnType<typeof boot>>;
  const guest = `Bearer ${new JwtService().sign(
    { sub: 'guest-1', kind: UserKind.TEMPORARY, perms: [] },
    { privateKey, algorithm: 'RS256', expiresIn: '15m' }
  )}`;

  beforeAll(async () => {
    app = await boot();
  });

  afterAll(async () => {
    await app.nest.close();
  });

  beforeEach(() => {
    app.sent.length = 0;
  });

  it('reads the tree of categories', async () => {
    const response = await fetch(`${app.origin}/catalog/categories`, {
      headers: { authorization: guest },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(TREE);
    expect(app.sent).toEqual([
      { subject: CATEGORY_PATTERNS.tree, payload: { userId: 'guest-1' } },
    ]);
  });

  it('sets a category on a line, as itself', async () => {
    const response = await fetch(`${app.origin}/lines/${LINE}`, {
      method: 'PATCH',
      headers: { authorization: guest, 'content-type': 'application/json' },
      body: JSON.stringify({ categoryId: ROOT }),
    });

    expect(response.status).toBe(200);
    expect(app.sent.at(-1)).toEqual({
      subject: LINE_PATTERNS.update,
      payload: expect.objectContaining({
        userId: 'guest-1',
        lineId: LINE,
        categoryId: ROOT,
      }),
    });
  });

  it('is still refused with no token, so the guard is the real one', async () => {
    const response = await fetch(`${app.origin}/catalog/categories`);

    expect(response.status).toBe(401);
    expect(app.sent).toEqual([]);
  });
});
