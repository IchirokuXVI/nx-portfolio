import { Test } from '@nestjs/testing';
import {
  ITEM_PATTERNS,
  LINE_PATTERNS,
} from '@portfolio/luna-shopper/contracts';
import { createValidationPipe } from '@portfolio/luna-shopper/platform';
import type { AddressInfo } from 'node:net';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { SettlePriceService } from '../baskets/settle-price.service';
import { NatsClient } from '../messaging/nats-client';
import { CommentTranscriptionService } from './comment-transcription.service';
import { LinesController, ListsController } from './list.controller';
import { VoiceRecordingInterceptor } from './voice-recording.interceptor';

/**
 * `allowSameName` on the rename and the merge of two lines by id, over real
 * HTTP (backend plan 0293).
 *
 * Over HTTP because the claims are about what the validation pipe leaves on
 * the body: only a JSON true counts, an absent flag never reaches core, and
 * the two flags together are refused before core is asked.
 */

const LIST = 'cf000000-0000-4000-a000-0000000000a1';
const LINE = 'cf000000-0000-4000-a000-0000000000a2';
const OTHER = 'cf000000-0000-4000-a000-0000000000a4';

async function boot() {
  const sent: { subject: unknown; payload: Record<string, unknown> }[] = [];

  const nest = (
    await Test.createTestingModule({
      controllers: [ListsController, LinesController],
      providers: [
        {
          provide: NatsClient,
          useValue: {
            send: async (subject: unknown, payload: unknown) => {
              // The unit check's catalog read (plan 0246), which knows none
              // of these products and so leaves `UNIT` offered. Not a write.
              if (subject === ITEM_PATTERNS.getMany) {
                return { items: [] };
              }
              // What the broker carries: JSON, so `undefined` keys are gone.
              sent.push({
                subject,
                payload: JSON.parse(JSON.stringify(payload)),
              });
              return { id: LINE };
            },
          },
        },
        { provide: CommentTranscriptionService, useValue: {} },
        { provide: SettlePriceService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: {
          switchToHttp(): { getRequest(): Record<string, unknown> };
        }) => {
          context.switchToHttp().getRequest()['user'] = { userId: 'user-1' };
          return true;
        },
      })
      // The voice comment route of the same controller reads its limits from
      // configuration. This file never calls it.
      .overrideInterceptor(VoiceRecordingInterceptor)
      .useValue({
        intercept: (_: unknown, next: { handle(): unknown }) => next.handle(),
      })
      .compile()
  ).createNestApplication();

  nest.useGlobalPipes(createValidationPipe());
  nest.setGlobalPrefix('v1');

  await nest.init();
  await nest.listen(0);
  const { port } = nest.getHttpServer().address() as AddressInfo;

  return { nest, sent, origin: `http://127.0.0.1:${port}` };
}

describe('a taken name and a merge by id over HTTP (plan 0293)', () => {
  let app: Awaited<ReturnType<typeof boot>>;

  const send = (method: string, path: string, body: unknown) =>
    fetch(`${app.origin}/v1/${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    app = await boot();
  });

  afterAll(async () => {
    await app.nest.close();
  });

  beforeEach(() => {
    app.sent.length = 0;
  });

  describe('PATCH /v1/lines/:id', () => {
    it('sends allowSameName true to core', async () => {
      const response = await send('PATCH', `lines/${LINE}`, {
        content: 'Milk',
        allowSameName: true,
      });

      expect(response.status).toBe(200);
      expect(app.sent).toEqual([
        {
          subject: LINE_PATTERNS.update,
          payload: {
            userId: 'user-1',
            lineId: LINE,
            content: 'Milk',
            allowSameName: true,
          },
        },
      ]);
    });

    it('sends no flag when the body has none, so an installed app still meets line_merge_required', async () => {
      await send('PATCH', `lines/${LINE}`, { content: 'Milk' });

      expect(app.sent[0].payload).not.toHaveProperty('allowSameName');
    });

    it.each([['true'], [1], [[true]], [{}]])(
      'refuses %j, which is not a JSON boolean, and sends nothing',
      async (allowSameName) => {
        const response = await send('PATCH', `lines/${LINE}`, {
          content: 'Milk',
          allowSameName,
        });

        expect(response.status).toBe(400);
        expect(app.sent).toHaveLength(0);
      }
    );

    it('refuses allowSameName beside confirmMerge true, and sends nothing', async () => {
      const response = await send('PATCH', `lines/${LINE}`, {
        content: 'Milk',
        allowSameName: true,
        confirmMerge: true,
      });

      expect(response.status).toBe(400);
      expect(await response.text()).toContain('allowSameName');
      expect(app.sent).toHaveLength(0);
    });

    it('accepts allowSameName false beside confirmMerge true, which asks for the merge alone', async () => {
      const response = await send('PATCH', `lines/${LINE}`, {
        content: 'Milk',
        allowSameName: false,
        confirmMerge: true,
      });

      expect(response.status).toBe(200);
      expect(app.sent[0].payload).toMatchObject({ confirmMerge: true });
    });
  });

  describe('POST /v1/lines/:id/merge', () => {
    it('answers 201 and sends both ids to core', async () => {
      const response = await send('POST', `lines/${LINE}/merge`, {
        otherLineId: OTHER,
      });

      expect(response.status).toBe(201);
      expect(app.sent).toEqual([
        {
          subject: LINE_PATTERNS.merge,
          payload: { userId: 'user-1', lineId: LINE, otherLineId: OTHER },
        },
      ]);
    });

    it.each([[{}], [{ otherLineId: 'milk' }], [{ otherLineId: OTHER, x: 1 }]])(
      'refuses the body %j, and sends nothing',
      async (body) => {
        const response = await send('POST', `lines/${LINE}/merge`, body);

        expect(response.status).toBe(400);
        expect(app.sent).toHaveLength(0);
      }
    );

    it('refuses a path that is not a uuid', async () => {
      const response = await send('POST', 'lines/milk/merge', {
        otherLineId: OTHER,
      });

      expect(response.status).toBe(400);
      expect(app.sent).toHaveLength(0);
    });
  });
});
