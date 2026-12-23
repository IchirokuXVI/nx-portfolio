import { Test } from '@nestjs/testing';
import {
  BASKET_PATTERNS,
  CATEGORY_PATTERNS,
  ITEM_PATTERNS,
  LINE_PATTERNS,
} from '@portfolio/luna-shopper/contracts';
import {
  createValidationPipe,
  GlobalExceptionFilter,
  LineAddNeedsChoiceException,
  LineCategoryTakenException,
} from '@portfolio/luna-shopper/platform';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { AddressInfo } from 'node:net';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { BasketCatalogService } from '../baskets/basket-catalog.service';
import { BasketController } from '../baskets/basket.controller';
import { AddBasketLineDto } from '../baskets/basket.dto';
import { ParticipantThrottlerGuard } from '../baskets/participant-throttler.guard';
import { ParticipantGuard } from '../baskets/participant.guard';
import { SettlePriceService } from '../baskets/settle-price.service';
import { NatsClient } from '../messaging/nats-client';
import { CommentTranscriptionService } from './comment-transcription.service';
import { LinesController, ListsController } from './list.controller';
import { VoiceRecordingInterceptor } from './voice-recording.interceptor';

/**
 * The question a typed name can raise, and its two answers, over real HTTP
 * (plan 0228, target 2).
 *
 * Over HTTP for the reason `line-named.http.spec.ts` gives: the claim is about
 * what the validation pipe leaves on the body. A JSON true or false reaches
 * core as it was sent, an absent field does not reach core at all, and a body
 * that sends `intoLineId` beside `newLine: true` is refused before core hears
 * of it.
 */

const LIST = 'cf000000-0000-4000-a000-0000000000b1';
const LINE = 'cf000000-0000-4000-a000-0000000000b2';
const ITEM = 'cf000000-0000-4000-a000-0000000000b3';
const BASKET = 'cf000000-0000-4000-a000-0000000000b6';
/** Two root categories (plan 0298). */
const DISH = 'cf000000-0000-4000-a000-0000000000b4';
const INGREDIENT = 'cf000000-0000-4000-a000-0000000000b5';

/** What core asks about "Sopa", held twice with no product (plan 0298). */
const SOPAS = {
  lines: [DISH, INGREDIENT].map((categoryId, index) => ({
    lineId: `li-${index}`,
    content: 'Sopa',
    named: false,
    quantity: 1,
    unit: 'UNIT',
    itemIds: [],
    productGroupId: null,
    categoryId,
    approvalStatus: 'APPROVED',
    outcome: 'RAISED',
    resultingQuantity: 2,
  })),
  newLineOffered: true,
};

async function boot() {
  const sent: { subject: unknown; payload: Record<string, unknown> }[] = [];

  const nest = (
    await Test.createTestingModule({
      controllers: [ListsController, LinesController, BasketController],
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
              // The category check's read (plan 0297). Not a write either.
              if (subject === CATEGORY_PATTERNS.tree) {
                return {
                  categories: [DISH, INGREDIENT].map((id) => ({
                    id,
                    parentId: null,
                  })),
                };
              }
              // What the broker carries: JSON, so `undefined` keys are gone.
              sent.push({
                subject,
                payload: JSON.parse(JSON.stringify(payload)),
              });
              const body = payload as {
                content?: string;
                categoryId?: string | null;
                newLine?: boolean;
              };
              if (body.newLine && body.categoryId === null) {
                throw new LineCategoryTakenException('Taken', {
                  details: { lineId: LINE, categoryId: null },
                  messageArgs: { content: 'Sopa' },
                });
              }
              if (body.content === 'Sopa' && !body.categoryId) {
                throw new LineAddNeedsChoiceException('Which "Sopa"?', {
                  details: SOPAS,
                  messageArgs: { content: 'Sopa' },
                });
              }
              return { line: { id: LINE }, merged: true };
            },
          },
        },
        { provide: CommentTranscriptionService, useValue: {} },
        { provide: SettlePriceService, useValue: {} },
        { provide: BasketCatalogService, useValue: {} },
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
      .overrideGuard(ParticipantGuard)
      .useValue({
        canActivate: (context: {
          switchToHttp(): { getRequest(): Record<string, unknown> };
        }) => {
          context.switchToHttp().getRequest()['participant'] = {
            participantId: 'participant-1',
            basketId: BASKET,
            userId: 'user-1',
          };
          return true;
        },
      })
      .overrideGuard(ParticipantThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideInterceptor(VoiceRecordingInterceptor)
      .useValue({
        intercept: (_: unknown, next: { handle(): unknown }) => next.handle(),
      })
      .compile()
  ).createNestApplication();

  nest.useGlobalPipes(createValidationPipe());
  nest.setGlobalPrefix('v1');
  // The filter of the real app, so a refusal is read as a client reads it.
  const logger = {
    setContext: () => undefined,
    debug: () => undefined,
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

  await nest.init();
  await nest.listen(0);
  const { port } = nest.getHttpServer().address() as AddressInfo;

  return { nest, sent, origin: `http://127.0.0.1:${port}` };
}

describe('POST /v1/lists/:id/lines asks which line (plan 0228)', () => {
  let app: Awaited<ReturnType<typeof boot>>;

  const post = (body: unknown) =>
    fetch(`${app.origin}/v1/lists/${LIST}/lines`, {
      method: 'POST',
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

  it('sends the three fields to core as the body spelled them', async () => {
    const asks = await post({ content: 'Leche entera', askIfAmbiguous: true });
    const chose = await post({ content: 'Leche entera', intoLineId: LINE });
    const fresh = await post({
      content: 'Leche entera',
      askIfAmbiguous: false,
      newLine: true,
    });

    expect([asks.status, chose.status, fresh.status]).toEqual([201, 201, 201]);
    expect(app.sent.map((entry) => entry.subject)).toEqual([
      LINE_PATTERNS.add,
      LINE_PATTERNS.add,
      LINE_PATTERNS.add,
    ]);
    expect(app.sent.map((entry) => entry.payload)).toEqual([
      {
        userId: 'user-1',
        listId: LIST,
        content: 'Leche entera',
        askIfAmbiguous: true,
      },
      {
        userId: 'user-1',
        listId: LIST,
        content: 'Leche entera',
        intoLineId: LINE,
      },
      {
        userId: 'user-1',
        listId: LIST,
        content: 'Leche entera',
        askIfAmbiguous: false,
        newLine: true,
      },
    ]);
  });

  it('sends none of them when the body has none, so an older client asks nothing', async () => {
    await post({ content: 'Bread' });

    expect(app.sent[0].payload).not.toHaveProperty('askIfAmbiguous');
    expect(app.sent[0].payload).not.toHaveProperty('intoLineId');
    expect(app.sent[0].payload).not.toHaveProperty('newLine');
  });

  it('answers the question with the category of each line, and says that a new line is on offer (plan 0300)', async () => {
    const response = await post({ content: 'Sopa', askIfAmbiguous: true });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'line_add_needs_choice',
      details: SOPAS,
    });
  });

  it('sends a stated category to core beside askIfAmbiguous (plan 0298)', async () => {
    const response = await post({
      content: 'Sopa',
      categoryId: DISH,
      askIfAmbiguous: true,
    });

    expect(response.status).toBe(201);
    expect(app.sent[0].payload).toMatchObject({
      categoryId: DISH,
      askIfAmbiguous: true,
    });
  });

  it('answers a category that is taken with its own code and its line (plan 0300)', async () => {
    const response = await post({
      content: 'Sopa',
      newLine: true,
      categoryId: null,
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'line_category_taken',
      details: { lineId: LINE, categoryId: null },
    });
  });

  it('tells core a null category from an absent one beside newLine (plan 0300, rules 6 and 7)', async () => {
    await post({ content: 'Leche', newLine: true });
    await post({ content: 'Leche', newLine: true, categoryId: null });
    await post({ content: 'Leche', newLine: true, categoryId: DISH });

    expect(app.sent[0].payload).not.toHaveProperty('categoryId');
    expect(app.sent[1].payload).toHaveProperty('categoryId', null);
    expect(app.sent[2].payload).toHaveProperty('categoryId', DISH);
  });

  it('refuses intoLineId beside newLine true, and sends nothing', async () => {
    const response = await post({
      content: 'Leche entera',
      intoLineId: LINE,
      newLine: true,
    });

    expect(response.status).toBe(400);
    expect(app.sent).toEqual([]);
  });

  it('takes intoLineId beside newLine false', async () => {
    const response = await post({
      content: 'Leche entera',
      intoLineId: LINE,
      newLine: false,
    });

    expect(response.status).toBe(201);
  });

  // The pipe converts a body implicitly, and that conversion reads every one
  // of these as a boolean. "false" would arrive as true.
  it.each([
    ['askIfAmbiguous', 'false'],
    ['askIfAmbiguous', 1],
    ['newLine', 'true'],
    ['newLine', [true]],
  ])('refuses %s %j, which is not a JSON boolean', async (field, value) => {
    const response = await post({ content: 'Bread', [field]: value });

    expect(response.status).toBe(400);
    expect(app.sent).toEqual([]);
  });

  it('refuses an intoLineId that is not a uuid', async () => {
    const response = await post({ content: 'Bread', intoLineId: 'li-1' });

    expect(response.status).toBe(400);
    expect(app.sent).toEqual([]);
  });

  it('takes askIfAmbiguous and intoLineId beside a product, which core reads too (the owner, 2026-11-16)', async () => {
    const asks = await post({
      content: 'Leche entera',
      itemIds: [ITEM],
      askIfAmbiguous: true,
    });
    const chose = await post({
      content: 'Leche entera',
      itemIds: [ITEM],
      intoLineId: LINE,
    });

    expect([asks.status, chose.status]).toEqual([201, 201]);
    expect(app.sent[0].payload).toMatchObject({ askIfAmbiguous: true });
    expect(app.sent[1].payload).toMatchObject({ intoLineId: LINE });
  });

  it('refuses newLine true beside a product or a group under newLine, and sends nothing (the owner, 2026-11-16)', async () => {
    for (const extra of [{ itemIds: [ITEM] }, { productGroupId: ITEM }]) {
      const response = await post({
        content: 'Leche entera',
        ...extra,
        newLine: true,
      });

      expect(response.status).toBe(400);
      // This app installs no problem filter, so the pipe's own message names
      // the field.
      expect(JSON.stringify(await response.json())).toContain(
        'newLine true is an answer for a typed name alone'
      );
    }
    // False beside a product is no answer, and is taken.
    const plain = await post({
      content: 'Leche entera',
      itemIds: [ITEM],
      newLine: false,
    });
    expect(plain.status).toBe(201);
    expect(app.sent).toHaveLength(1);
  });

  it('takes newLine true beside a null group, which core reads as free text', async () => {
    const response = await post({
      content: 'leche',
      newLine: true,
      productGroupId: null,
    });

    expect(response.status).toBe(201);
    expect(app.sent[0].payload).toMatchObject({ newLine: true });
  });
});

describe('POST /v1/baskets/:id/lines hands the category on as it arrived (plan 0300, rules 6, 7 and 12)', () => {
  let app: Awaited<ReturnType<typeof boot>>;

  const post = (body: object) =>
    fetch(`${app.origin}/v1/baskets/${BASKET}/lines`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ targetListId: LIST, ...body }),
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

  it('tells core a null category from an absent one and from a stated one', async () => {
    await post({ content: 'Leche', newLine: true });
    await post({ content: 'Leche', newLine: true, categoryId: null });
    await post({ content: 'Leche', newLine: true, categoryId: DISH });

    expect(app.sent.map((entry) => entry.subject)).toEqual([
      BASKET_PATTERNS.lineAdd,
      BASKET_PATTERNS.lineAdd,
      BASKET_PATTERNS.lineAdd,
    ]);
    expect(app.sent[0].payload).not.toHaveProperty('categoryId');
    expect(app.sent[1].payload).toMatchObject({
      basketId: BASKET,
      participantId: 'participant-1',
      targetListId: LIST,
      newLine: true,
      categoryId: null,
    });
    expect(app.sent[2].payload).toHaveProperty('categoryId', DISH);
  });

  it('answers the refusal of a null category with its own code and its line', async () => {
    const response = await post({
      content: 'Sopa',
      newLine: true,
      categoryId: null,
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'line_category_taken',
      details: { lineId: LINE, categoryId: null },
    });
  });
});

describe('POST /v1/baskets/:id/lines takes the same fields (plan 0228)', () => {
  const errors = async (body: object): Promise<string[]> =>
    (await validate(plainToInstance(AddBasketLineDto, body))).map(
      (failure) => failure.property
    );
  const base = { targetListId: LIST, content: 'Leche entera' };

  it('accepts each answer, and their absence', async () => {
    expect(await errors(base)).toEqual([]);
    expect(await errors({ ...base, askIfAmbiguous: true })).toEqual([]);
    expect(await errors({ ...base, intoLineId: LINE })).toEqual([]);
    expect(await errors({ ...base, newLine: true })).toEqual([]);
    expect(
      plainToInstance(AddBasketLineDto, { ...base, askIfAmbiguous: false })
        .askIfAmbiguous
    ).toBe(false);
  });

  it('keeps a null category apart from an absent one (plan 0300, rules 6 and 7)', () => {
    expect(
      plainToInstance(AddBasketLineDto, { ...base, categoryId: null })
        .categoryId
    ).toBeNull();
    expect(plainToInstance(AddBasketLineDto, base).categoryId).toBeUndefined();
  });

  it('refuses intoLineId beside newLine true', async () => {
    expect(await errors({ ...base, intoLineId: LINE, newLine: true })).toEqual([
      'intoLineId',
    ]);
  });

  it('refuses newLine true beside a product (the owner, 2026-11-16)', async () => {
    expect(
      await errors({ ...base, itemIds: [ITEM], unit: 'UNIT', newLine: true })
    ).toEqual(['newLine']);
    expect(
      await errors({ ...base, itemIds: [ITEM], unit: 'UNIT', newLine: false })
    ).toEqual([]);
  });

  it('takes newLine true beside a null group, as the list add does', async () => {
    expect(
      await errors({ ...base, productGroupId: null, newLine: true })
    ).toEqual([]);
  });

  it('refuses a flag that is not a boolean, and an id that is not a uuid', async () => {
    expect(await errors({ ...base, askIfAmbiguous: 'yes' })).toEqual([
      'askIfAmbiguous',
    ]);
    expect(await errors({ ...base, newLine: 0 })).toEqual(['newLine']);
    expect(await errors({ ...base, intoLineId: 'li-1' })).toEqual([
      'intoLineId',
    ]);
  });
});
