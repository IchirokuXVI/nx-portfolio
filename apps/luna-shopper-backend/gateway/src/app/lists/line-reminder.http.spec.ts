import { Test } from '@nestjs/testing';
import {
  LINE_PATTERNS,
  LIST_PATTERNS,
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
 * The two routes of a reminder, over real HTTP (plan 0301, section 5).
 *
 * Over HTTP because the claim is about what the validation pipe leaves on the
 * body: null and an absent key say two different things to core, and an
 * implicit conversion would read the string "false" as true. The message is
 * serialized as the broker serializes it, which is where an `undefined` key
 * disappears.
 */

const LIST = 'cf000000-0000-4000-a000-0000000000a1';
const LINE = 'cf000000-0000-4000-a000-0000000000a2';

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

describe('the reminder of a line over HTTP (plan 0301)', () => {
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
    it.each([
      { enabled: false },
      { days: 14 },
      { days: 1, amount: 99999 },
      { days: null },
      { enabled: true, days: 365, amount: null },
      {},
    ])('sends %j to core as it arrived', async (reminder) => {
      const response = await send('PATCH', `lines/${LINE}`, { reminder });

      expect(response.status).toBe(200);
      expect(app.sent).toHaveLength(1);
      expect(app.sent[0].subject).toBe(LINE_PATTERNS.update);
      expect(app.sent[0].payload).toEqual({
        userId: 'user-1',
        lineId: LINE,
        reminder,
      });
    });

    it('sends none when the body has none', async () => {
      await send('PATCH', `lines/${LINE}`, { content: 'Bread' });

      expect(app.sent[0].payload).not.toHaveProperty('reminder');
    });

    it.each([
      ['null', null],
      ['a number', 14],
      ['a list', [{ days: 14 }]],
      ['a switch of null', { enabled: null }],
      ['a switch in words', { enabled: 'false' }],
      ['zero days', { days: 0 }],
      ['more than a year', { days: 366 }],
      ['a part of a day', { days: 1.5 }],
      ['days in words', { days: '14' }],
      ['an amount of zero', { amount: 0 }],
      ['an amount past the ceiling', { amount: 100000 }],
      ['a field more', { days: 14, unit: 'GRAM' }],
    ])('refuses %s and sends nothing', async (_, reminder) => {
      const response = await send('PATCH', `lines/${LINE}`, { reminder });

      expect(response.status).toBe(400);
      expect(app.sent).toEqual([]);
    });
  });

  describe('GET /v1/lists/:id/lines/:lineId/reminder', () => {
    const get = (path: string) => fetch(`${app.origin}/v1/${path}`);

    it('asks core for the one line, as the caller', async () => {
      const response = await get(`lists/${LIST}/lines/${LINE}/reminder`);

      expect(response.status).toBe(200);
      expect(app.sent).toEqual([
        {
          subject: LIST_PATTERNS.lineReminder,
          payload: { userId: 'user-1', listId: LIST, lineId: LINE },
        },
      ]);
    });

    it('sends nothing for an id that is not a uuid', async () => {
      const response = await get(`lists/${LIST}/lines/milk/reminder`);

      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(app.sent).toEqual([]);
    });
  });
});
