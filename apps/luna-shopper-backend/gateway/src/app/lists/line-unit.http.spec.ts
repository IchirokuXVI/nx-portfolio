import { Test } from '@nestjs/testing';
import {
  ITEM_PATTERNS,
  LINE_PATTERNS,
  UnitOfMeasure,
  type GetItemsRequest,
  type LineUnit,
} from '@portfolio/luna-shopper/contracts';
import {
  createValidationPipe,
  ERROR_CODES,
  GlobalExceptionFilter,
  LINE_UNIT_DIFFERS_ADD_VARIANT,
  LineUnitDiffersException,
  LineUnitMismatchException,
} from '@portfolio/luna-shopper/platform';
import type { AddressInfo } from 'node:net';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { BasketController } from '../baskets/basket.controller';
import type { AddBasketLineDto } from '../baskets/basket.dto';
import { SettlePriceService } from '../baskets/settle-price.service';
import { NatsClient } from '../messaging/nats-client';
import { CommentTranscriptionService } from './comment-transcription.service';
import { LinesController, ListsController } from './list.controller';
import { VoiceRecordingInterceptor } from './voice-recording.interceptor';

/**
 * The unit of a line over real HTTP (plan 0246, sections 3.2 and 4.1; plan
 * 0299, sections 1, 5.2 and 6).
 *
 * Over HTTP because the validation pipe refuses a delta with no unit and an
 * estimate that is not one before core hears of it. A delta in another unit is
 * core's refusal, and this proves it reaches the client as a 409 with its
 * code. No unit is refused for the products of a line.
 */

const LIST = 'cf000000-0000-4000-a000-0000000000c1';
const LINE = 'cf000000-0000-4000-a000-0000000000c2';
/** A product sold by the kilo, with no size and no weight (plan 0244). */
const LOOSE = 'cf000000-0000-4000-a000-0000000000c3';
/** A pack of 500 g, which serves pieces and grams. */
const BAG = 'cf000000-0000-4000-a000-0000000000c4';
/** A box of six eggs, which serves pieces alone. */
const EGGS = 'cf000000-0000-4000-a000-0000000000c5';
/** A line of several products that counts pieces and holds LOOSE (plan 0260). */
const MIXED = 'cf000000-0000-4000-a000-0000000000c6';

/** A line view as core answers it, enough of one for a client to draw. */
const lineView = (
  id: string,
  content: string,
  quantity: number,
  unit: string
) => ({ id, listId: LIST, content, quantity, unit, version: 7 });

/** Core's refusal of a product add met only in another unit (plan 0260). */
const unitDiffers = (index: number | null) =>
  new LineUnitDiffersException('"Fruta" counts in another unit', {
    details: {
      line: { lineId: MIXED, content: 'Fruta', unit: 'UNIT', quantity: 2 },
      unit: 'GRAM',
      index,
    },
    messageArgs: { content: 'Fruta', variant: LINE_UNIT_DIFFERS_ADD_VARIANT },
  });

/** What catalog knows of each product's size. */
const SIZES: Record<
  string,
  {
    defaultUnit: UnitOfMeasure;
    unitSize: number | null;
    approxWeight: number | null;
  }
> = {
  [LOOSE]: {
    defaultUnit: UnitOfMeasure.KILOGRAM,
    unitSize: null,
    approxWeight: null,
  },
  [BAG]: { defaultUnit: UnitOfMeasure.GRAM, unitSize: 500, approxWeight: null },
  [EGGS]: { defaultUnit: UnitOfMeasure.UNIT, unitSize: 6, approxWeight: null },
};

async function boot() {
  const sent: { subject: unknown; payload: Record<string, unknown> }[] = [];
  /** What core says the line counts in. */
  const own: LineUnit = 'GRAM';
  /** Whether catalog answers a read of products. */
  let catalogUp = true;

  const nest = (
    await Test.createTestingModule({
      controllers: [ListsController, LinesController],
      providers: [
        {
          provide: NatsClient,
          useValue: {
            send: async (subject: unknown, payload: unknown) => {
              const body = JSON.parse(JSON.stringify(payload)) as Record<
                string,
                unknown
              >;
              sent.push({ subject, payload: body });
              if (subject === ITEM_PATTERNS.getMany) {
                if (!catalogUp) {
                  throw new Error('catalog is down');
                }
                const { ids } = body as unknown as GetItemsRequest;
                return {
                  items: ids
                    .filter((id) => SIZES[id])
                    .map((id) => ({ id, ...SIZES[id] })),
                };
              }
              // What core answers an add that meets a line (plan 0260): the
              // typed name of a wanted line, and a loose product that only a
              // line of pieces holds.
              if (subject === LINE_PATTERNS.add) {
                if (body['content'] === 'Platanos') {
                  const met = lineView(LINE, 'Platanos', 750, 'GRAM');
                  return {
                    line: met,
                    merged: true,
                    outcome: 'ALREADY_ON_LIST',
                    alreadyOnList: [met],
                  };
                }
                if (body['content'] === 'Fruta') {
                  throw unitDiffers(null);
                }
              }
              if (subject === LINE_PATTERNS.addMany) {
                const items = body['items'] as { content: string }[];
                if (items[0]?.content === 'Fruta') {
                  throw unitDiffers(0);
                }
                return items.map((item, index) => {
                  const view = lineView(`li-${index}`, item.content, 1, 'UNIT');
                  return index === 0
                    ? {
                        line: view,
                        merged: false,
                        outcome: 'CREATED',
                        alreadyOnList: [],
                      }
                    : {
                        line: view,
                        merged: true,
                        outcome: 'ALREADY_ON_LIST',
                        alreadyOnList: [view],
                      };
                });
              }
              if (
                subject === LINE_PATTERNS.addQuantity &&
                body['unit'] !== own
              ) {
                // Core's own refusal, as the broker hands it back.
                throw new LineUnitMismatchException(
                  'The line counts in another unit'
                );
              }
              return { id: LINE, line: { id: LINE }, merged: false };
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
      .overrideInterceptor(VoiceRecordingInterceptor)
      .useValue({
        intercept: (_: unknown, next: { handle(): unknown }) => next.handle(),
      })
      .compile()
  ).createNestApplication();

  nest.useGlobalPipes(createValidationPipe());
  nest.useGlobalFilters(
    new GlobalExceptionFilter({
      setContext: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    } as unknown as ConstructorParameters<typeof GlobalExceptionFilter>[0])
  );
  nest.setGlobalPrefix('v1');

  await nest.init();
  await nest.listen(0);
  const { port } = nest.getHttpServer().address() as AddressInfo;

  return {
    nest,
    sent,
    origin: `http://127.0.0.1:${port}`,
    setCatalogUp: (up: boolean) => {
      catalogUp = up;
    },
  };
}

describe('the unit of a line over HTTP (plan 0246)', () => {
  let app: Awaited<ReturnType<typeof boot>>;

  const send = (method: string, path: string, body: unknown) =>
    fetch(`${app.origin}/v1/${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const coreWrites = () =>
    app.sent.filter((entry) => entry.subject !== ITEM_PATTERNS.getMany);

  beforeAll(async () => {
    app = await boot();
  });

  afterAll(async () => {
    await app.nest.close();
  });

  beforeEach(() => {
    app.sent.length = 0;
    app.setCatalogUp(true);
  });

  describe('POST /v1/lines/:id/quantity', () => {
    it('answers 400 for a delta without a unit, and core hears nothing', async () => {
      const response = await send('POST', `lines/${LINE}/quantity`, {
        delta: -250,
      });

      expect(response.status).toBe(400);
      expect(app.sent).toEqual([]);
    });

    it('answers 409 line_unit_mismatch for a delta in another unit than the line', async () => {
      const response = await send('POST', `lines/${LINE}/quantity`, {
        delta: 1,
        unit: 'UNIT',
      });

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: ERROR_CODES.LINE_UNIT_MISMATCH,
      });
    });

    it('sends the unit to core with the delta', async () => {
      const response = await send('POST', `lines/${LINE}/quantity`, {
        delta: -250,
        unit: 'GRAM',
      });

      expect(response.status).toBe(201);
      expect(coreWrites()).toEqual([
        {
          subject: LINE_PATTERNS.addQuantity,
          payload: {
            userId: 'user-1',
            lineId: LINE,
            delta: -250,
            unit: 'GRAM',
          },
        },
      ]);
    });

    it('answers 400 for a unit that is not one of the three', async () => {
      const response = await send('POST', `lines/${LINE}/quantity`, {
        delta: 1,
        unit: 'KILOGRAM',
      });

      expect(response.status).toBe(400);
    });

    // Plan 0276, spec 15: any raise may ask for the report.
    it.each([true, false])(
      'passes reportExtra %s to core',
      async (reportExtra) => {
        const response = await send('POST', `lines/${LINE}/quantity`, {
          delta: 2,
          unit: 'GRAM',
          reportExtra,
        });

        expect(response.status).toBe(201);
        expect(coreWrites()).toEqual([
          {
            subject: LINE_PATTERNS.addQuantity,
            payload: {
              userId: 'user-1',
              lineId: LINE,
              delta: 2,
              unit: 'GRAM',
              reportExtra,
            },
          },
        ]);
      }
    );

    // Null too: it is not a JSON boolean, and passing it on would reach core,
    // whose schema refuses it with an error that is not this 400.
    it.each([1, '1', 'true', null])(
      'answers 400 for reportExtra %p, and core hears nothing',
      async (reportExtra) => {
        const response = await send('POST', `lines/${LINE}/quantity`, {
          delta: 2,
          unit: 'GRAM',
          reportExtra,
        });

        expect(response.status).toBe(400);
        expect(coreWrites()).toEqual([]);
      }
    );

    // Removed by plan 0276: an unknown field, refused before core hears it.
    it.each([true, false])(
      'answers 400 for countExtra %s, which no longer exists',
      async (countExtra) => {
        const response = await send('POST', `lines/${LINE}/quantity`, {
          delta: 2,
          unit: 'GRAM',
          countExtra,
        });

        expect(response.status).toBe(400);
        expect(coreWrites()).toEqual([]);
      }
    );
  });

  describe('POST /v1/lines/:id/extra (plan 0276, spec 16)', () => {
    it('answers 201 and passes the unit, the amount and expect to core', async () => {
      const response = await send('POST', `lines/${LINE}/extra`, {
        unit: 'GRAM',
        amount: 500,
        expect: 1500,
      });

      expect(response.status).toBe(201);
      expect(coreWrites()).toEqual([
        {
          subject: LINE_PATTERNS.countExtra,
          payload: {
            userId: 'user-1',
            lineId: LINE,
            unit: 'GRAM',
            amount: 500,
            expect: 1500,
          },
        },
      ]);
    });

    it('takes an amount equal to expect', async () => {
      const response = await send('POST', `lines/${LINE}/extra`, {
        unit: 'GRAM',
        amount: 2,
        expect: 2,
      });

      expect(response.status).toBe(201);
    });

    it.each([
      ['no amount', { unit: 'GRAM', expect: 2 }],
      ['no expect', { unit: 'GRAM', amount: 2 }],
      ['no unit', { amount: 2, expect: 2 }],
      ['an amount of 0', { unit: 'GRAM', amount: 0, expect: 2 }],
      ['a negative amount', { unit: 'GRAM', amount: -1, expect: 2 }],
      ['a fractional amount', { unit: 'GRAM', amount: 1.5, expect: 2 }],
      [
        'an amount past the ceiling',
        { unit: 'GRAM', amount: 100_000, expect: 200_000 },
      ],
      ['an amount above expect', { unit: 'GRAM', amount: 3, expect: 2 }],
      ['a negative expect', { unit: 'GRAM', amount: 1, expect: -1 }],
      ['a fractional expect', { unit: 'GRAM', amount: 1, expect: 2.5 }],
      [
        'an amount spelled as a string',
        { unit: 'GRAM', amount: '2', expect: 2 },
      ],
      [
        'an expect spelled as a string',
        { unit: 'GRAM', amount: 2, expect: '2' },
      ],
      [
        'a unit that is not one of the three',
        { unit: 'KILOGRAM', amount: 1, expect: 2 },
      ],
      ['an unknown field', { unit: 'GRAM', amount: 1, expect: 2, delta: 1 }],
    ])('answers 400 for %s, and core hears nothing', async (_, body) => {
      const response = await send('POST', `lines/${LINE}/extra`, body);

      expect(response.status).toBe(400);
      expect(coreWrites()).toEqual([]);
    });
  });

  describe('POST /v1/lists/:id/lines', () => {
    it.each(['UNIT', 'GRAM', 'MILLILITER', undefined])(
      'adds a product sold by the kilo in %s, with its size fields for core (plan 0299 E1)',
      async (unit) => {
        const response = await send('POST', `lists/${LIST}/lines`, {
          content: 'Bananas',
          itemIds: [LOOSE],
          unit,
        });

        expect(response.status).toBe(201);
        expect(coreWrites()).toEqual([
          {
            subject: LINE_PATTERNS.add,
            payload: {
              userId: 'user-1',
              listId: LIST,
              content: 'Bananas',
              ...(unit === undefined ? {} : { unit }),
              itemIds: [LOOSE],
              sizing: { [LOOSE]: SIZES[LOOSE] },
            },
          },
        ]);
      }
    );

    it('adds with no size fields when catalog fails (plan 0299, section 5.2)', async () => {
      app.setCatalogUp(false);

      const response = await send('POST', `lists/${LIST}/lines`, {
        content: 'Bananas',
        itemIds: [LOOSE],
        unit: 'UNIT',
      });

      expect(response.status).toBe(201);
      expect(coreWrites()).toHaveLength(1);
      expect(coreWrites()[0].payload).not.toHaveProperty('sizing');
    });

    it('answers 400 for a body that says the size fields itself, and core hears nothing', async () => {
      const response = await send('POST', `lists/${LIST}/lines`, {
        content: 'Bananas',
        itemIds: [LOOSE],
        sizing: { [LOOSE]: SIZES[BAG] },
      });

      expect(response.status).toBe(400);
      expect(app.sent).toEqual([]);
    });

    it('adds a loose product in grams and sends the unit to core', async () => {
      const response = await send('POST', `lists/${LIST}/lines`, {
        content: 'Bananas',
        itemIds: [LOOSE],
        unit: 'GRAM',
        quantity: 1000,
      });

      expect(response.status).toBe(201);
      expect(coreWrites()).toEqual([
        {
          subject: LINE_PATTERNS.add,
          payload: {
            userId: 'user-1',
            listId: LIST,
            content: 'Bananas',
            quantity: 1000,
            unit: 'GRAM',
            itemIds: [LOOSE],
            sizing: { [LOOSE]: SIZES[LOOSE] },
          },
        },
      ]);
    });

    it.each(['UNIT', 'GRAM', 'MILLILITER'])(
      'creates a free text line in %s, without asking catalog (the owner, 2026-11-17)',
      async (unit) => {
        const response = await send('POST', `lists/${LIST}/lines`, {
          content: 'Ham',
          unit,
          quantity: 300,
        });

        expect(response.status).toBe(201);
        expect(app.sent).toEqual([
          {
            subject: LINE_PATTERNS.add,
            payload: {
              userId: 'user-1',
              listId: LIST,
              content: 'Ham',
              quantity: 300,
              unit,
            },
          },
        ]);
      }
    );

    it('creates a free text line with no unit, which core reads as UNIT', async () => {
      const response = await send('POST', `lists/${LIST}/lines`, {
        content: 'Ham 300 g',
      });

      expect(response.status).toBe(201);
      expect(app.sent.map((entry) => entry.subject)).toEqual([
        LINE_PATTERNS.add,
      ]);
    });

    it('adds a product the catalog no longer names, with nothing known about it', async () => {
      const response = await send('POST', `lists/${LIST}/lines`, {
        content: 'Gone',
        itemIds: ['cf000000-0000-4000-a000-0000000000cf'],
        unit: 'GRAM',
      });

      expect(response.status).toBe(201);
      expect(coreWrites()[0].payload).not.toHaveProperty('sizing');
    });
  });

  describe('an add that meets a line already on the list (plan 0260)', () => {
    it('answers 201 with the outcome and the lines met on the list add', async () => {
      const response = await send('POST', `lists/${LIST}/lines`, {
        content: 'Platanos',
      });

      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({
        line: lineView(LINE, 'Platanos', 750, 'GRAM'),
        merged: true,
        outcome: 'ALREADY_ON_LIST',
        alreadyOnList: [lineView(LINE, 'Platanos', 750, 'GRAM')],
      });
    });

    it('answers 201 with an outcome per item on the batch add', async () => {
      const response = await send('POST', `lists/${LIST}/lines/batch`, {
        items: [{ content: 'Pan' }, { content: 'pan' }],
      });

      expect(response.status).toBe(201);
      const body = (await response.json()) as {
        outcome: string;
        alreadyOnList: unknown[];
      }[];
      expect(body.map((slot) => slot.outcome)).toEqual([
        'CREATED',
        'ALREADY_ON_LIST',
      ]);
      expect(body.map((slot) => slot.alreadyOnList.length)).toEqual([0, 1]);
    });

    it('answers 409 line_unit_differs with its details on the list add', async () => {
      const response = await send('POST', `lists/${LIST}/lines`, {
        content: 'Fruta',
        itemIds: [LOOSE],
        unit: 'GRAM',
      });

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: ERROR_CODES.LINE_UNIT_DIFFERS,
        status: 409,
        // The add's own sentence, not the merge's (the owner, 2026-11-12).
        message:
          '"Fruta" is already on this list in another unit. Change the amount on that line.',
        details: {
          line: { lineId: MIXED, content: 'Fruta', unit: 'UNIT', quantity: 2 },
          unit: 'GRAM',
          index: null,
        },
      });
    });

    it('answers 409 line_unit_differs naming the item on the batch add', async () => {
      const response = await send('POST', `lists/${LIST}/lines/batch`, {
        items: [{ content: 'Fruta', itemIds: [LOOSE], unit: 'GRAM' }],
      });

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: ERROR_CODES.LINE_UNIT_DIFFERS,
        details: { line: { lineId: MIXED }, unit: 'GRAM', index: 0 },
      });
    });
  });

  describe('POST /v1/lists/:id/lines/batch', () => {
    it('passes free text items in any unit to core, without asking catalog (the owner, 2026-11-17)', async () => {
      const response = await send('POST', `lists/${LIST}/lines/batch`, {
        items: [
          { content: 'Flour', unit: 'GRAM', quantity: 500 },
          { content: 'Oil', unit: 'MILLILITER' },
        ],
      });

      expect(response.status).toBe(201);
      expect(app.sent).toEqual([
        {
          subject: LINE_PATTERNS.addMany,
          payload: {
            userId: 'user-1',
            listId: LIST,
            items: [
              { content: 'Flour', unit: 'GRAM', quantity: 500 },
              { content: 'Oil', unit: 'MILLILITER' },
            ],
          },
        },
      ]);
    });

    it('passes every item in the unit it says, each with the size fields of its own products (plan 0299)', async () => {
      const response = await send('POST', `lists/${LIST}/lines/batch`, {
        items: [
          { content: 'Rice', itemIds: [BAG], unit: 'GRAM', quantity: 750 },
          { content: 'Bananas', itemIds: [LOOSE], unit: 'MILLILITER' },
          { content: 'Ham' },
        ],
      });

      expect(response.status).toBe(201);
      // One catalog read for the whole batch.
      expect(app.sent.map((entry) => entry.subject)).toEqual([
        ITEM_PATTERNS.getMany,
        LINE_PATTERNS.addMany,
      ]);
      expect(coreWrites()[0].payload['items']).toEqual([
        {
          content: 'Rice',
          itemIds: [BAG],
          unit: 'GRAM',
          quantity: 750,
          sizing: { [BAG]: SIZES[BAG] },
        },
        {
          content: 'Bananas',
          itemIds: [LOOSE],
          unit: 'MILLILITER',
          sizing: { [LOOSE]: SIZES[LOOSE] },
        },
        { content: 'Ham' },
      ]);
    });

    it('sends the batch with no size fields when catalog fails (plan 0299, section 5.2)', async () => {
      app.setCatalogUp(false);
      const items = [
        { content: 'Rice', itemIds: [BAG], unit: 'GRAM', quantity: 750 },
        { content: 'Bananas', itemIds: [LOOSE], unit: 'UNIT' },
      ];

      const response = await send('POST', `lists/${LIST}/lines/batch`, {
        items,
      });

      expect(response.status).toBe(201);
      expect(coreWrites()[0].payload['items']).toEqual(items);
    });

    it('answers 400 for an item that says the size fields itself, and core hears nothing', async () => {
      const response = await send('POST', `lists/${LIST}/lines/batch`, {
        items: [
          { content: 'Ham' },
          {
            content: 'Bananas',
            itemIds: [LOOSE],
            sizing: { [LOOSE]: SIZES[BAG] },
          },
        ],
      });

      expect(response.status).toBe(400);
      expect(app.sent).toEqual([]);
    });
  });

  describe('PATCH /v1/lines/:id', () => {
    // The two halves of plan 0299 E1: any products beside any unit the line
    // counts in, and any unit beside any products it holds.
    it.each([
      ['products alone', { itemIds: [EGGS] }],
      ['a unit alone', { unit: 'UNIT', quantity: 1 }],
      ['adopted products', { adoptItemIds: [LOOSE] }],
      ['both', { itemIds: [LOOSE], unit: 'MILLILITER', quantity: 1 }],
    ])(
      'passes an edit of %s to core and asks nothing else',
      async (_, body) => {
        const response = await send('PATCH', `lines/${LINE}`, body);

        expect(response.status).toBe(200);
        expect(app.sent).toEqual([
          {
            subject: LINE_PATTERNS.update,
            payload: { userId: 'user-1', lineId: LINE, ...body },
          },
        ]);
      }
    );

    it.each([
      { amount: 125, unit: 'GRAM' },
      { amount: 1, unit: 'MILLILITER' },
      { amount: 99999, unit: 'GRAM' },
      null,
    ])('passes the estimate %j to core (plan 0299 E4)', async (estimate) => {
      const response = await send('PATCH', `lines/${LINE}`, {
        pieceEstimate: estimate,
      });

      expect(response.status).toBe(200);
      expect(app.sent).toEqual([
        {
          subject: LINE_PATTERNS.update,
          payload: {
            userId: 'user-1',
            lineId: LINE,
            pieceEstimate: estimate,
          },
        },
      ]);
    });

    it.each([
      ['an amount of 0', { amount: 0, unit: 'GRAM' }],
      ['a fraction', { amount: 1.5, unit: 'GRAM' }],
      ['an amount past the ceiling', { amount: 100000, unit: 'GRAM' }],
      ['pieces of a piece', { amount: 2, unit: 'UNIT' }],
      ['no amount', { unit: 'GRAM' }],
      ['no unit', { amount: 125 }],
      ['a field more', { amount: 125, unit: 'GRAM', itemId: LOOSE }],
      ['a number alone', 125],
      ['a list', [{ amount: 125, unit: 'GRAM' }]],
    ])(
      'answers 400 validation_failed for an estimate with %s',
      async (_, pieceEstimate) => {
        const response = await send('PATCH', `lines/${LINE}`, {
          pieceEstimate,
        });

        expect(response.status).toBe(400);
        const body = await response.json();
        expect(body).toMatchObject({ code: ERROR_CODES.VALIDATION_FAILED });
        expect(JSON.stringify(body)).toContain('pieceEstimate');
        expect(app.sent).toEqual([]);
      }
    );

    it('passes a unit to core with its quantity', async () => {
      const response = await send('PATCH', `lines/${LINE}`, {
        unit: 'GRAM',
        quantity: 1000,
      });

      expect(response.status).toBe(200);
      expect(coreWrites()).toEqual([
        {
          subject: LINE_PATTERNS.update,
          payload: {
            userId: 'user-1',
            lineId: LINE,
            quantity: 1000,
            unit: 'GRAM',
          },
        },
      ]);
    });

    it('clears the products of a weighed line, which leaves a free text line in grams', async () => {
      const response = await send('PATCH', `lines/${LINE}`, { itemIds: [] });

      expect(response.status).toBe(200);
      expect(coreWrites()).toEqual([
        {
          subject: LINE_PATTERNS.update,
          payload: { userId: 'user-1', lineId: LINE, itemIds: [] },
        },
      ]);
    });

    it('asks nothing of core or catalog for an edit that names no unit and no product', async () => {
      const response = await send('PATCH', `lines/${LINE}`, { quantity: 3 });

      expect(response.status).toBe(200);
      expect(app.sent.map((entry) => entry.subject)).toEqual([
        LINE_PATTERNS.update,
      ]);
    });
  });

  describe('a line holds up to 99 999 of its unit (plan 0262, 2026-11-17)', () => {
    it('passes a delta of 99 000 g to core', async () => {
      const response = await send('POST', `lines/${LINE}/quantity`, {
        delta: 99000,
        unit: 'GRAM',
      });

      expect(response.status).toBe(201);
      expect(coreWrites()).toEqual([
        {
          subject: LINE_PATTERNS.addQuantity,
          payload: {
            userId: 'user-1',
            lineId: LINE,
            delta: 99000,
            unit: 'GRAM',
          },
        },
      ]);
    });

    it('answers 400 validation_failed on delta for a delta of 100 000', async () => {
      const response = await send('POST', `lines/${LINE}/quantity`, {
        delta: 100000,
        unit: 'GRAM',
      });

      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body).toMatchObject({ code: ERROR_CODES.VALIDATION_FAILED });
      expect(JSON.stringify(body)).toContain('delta');
      expect(app.sent).toEqual([]);
    });

    it('passes an edit to 99 999 to core', async () => {
      const response = await send('PATCH', `lines/${LINE}`, {
        quantity: 99999,
      });

      expect(response.status).toBe(200);
      expect(coreWrites()).toEqual([
        {
          subject: LINE_PATTERNS.update,
          payload: { userId: 'user-1', lineId: LINE, quantity: 99999 },
        },
      ]);
    });

    it('answers 400 validation_failed on quantity for an edit to 100 000', async () => {
      const response = await send('PATCH', `lines/${LINE}`, {
        quantity: 100000,
      });

      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body).toMatchObject({ code: ERROR_CODES.VALIDATION_FAILED });
      expect(JSON.stringify(body)).toContain('quantity');
      expect(app.sent).toEqual([]);
    });

    it('passes the edit down of a line stored at 100 000, which names it as `from`', async () => {
      const response = await send('PATCH', `lines/${LINE}`, {
        quantity: 99999,
        from: 100000,
      });

      expect(response.status).toBe(200);
      expect(coreWrites()).toEqual([
        {
          subject: LINE_PATTERNS.update,
          payload: {
            userId: 'user-1',
            lineId: LINE,
            quantity: 99999,
            from: 100000,
          },
        },
      ]);
    });
  });
});

describe('the basket add takes any unit too (plan 0246, section 3.2; plan 0299)', () => {
  /** A basket controller over a broker that answers catalog and records core. */
  function controller(catalogUp = true) {
    const sent: { subject: unknown; payload: Record<string, unknown> }[] = [];
    const nats = {
      send: async (subject: unknown, payload: unknown) => {
        const body = JSON.parse(JSON.stringify(payload)) as Record<
          string,
          unknown
        >;
        if (subject === ITEM_PATTERNS.getMany) {
          if (!catalogUp) {
            throw new Error('catalog is down');
          }
          const { ids } = body as unknown as GetItemsRequest;
          return {
            items: ids
              .filter((id) => SIZES[id])
              .map((id) => ({ id, ...SIZES[id] })),
          };
        }
        sent.push({ subject, payload: body });
        return { lines: [] };
      },
    };
    return {
      sent,
      basket: new BasketController(nats as never, {} as never, {} as never),
    };
  }
  const OWNER = { participantId: 'p-1', userId: 'user-1' } as never;
  const BASKET = 'cf000000-0000-4000-a000-0000000000d1';

  it('adds a product sold by the kilo in pieces, with its size fields for core', async () => {
    const w = controller();

    await w.basket.addLine(OWNER, BASKET, {
      targetListId: LIST,
      content: 'Bananas',
      itemIds: [LOOSE],
      unit: 'UNIT',
    } as AddBasketLineDto);

    expect(w.sent).toHaveLength(1);
    expect(w.sent[0].payload).toMatchObject({
      unit: 'UNIT',
      itemIds: [LOOSE],
      sizing: { [LOOSE]: SIZES[LOOSE] },
    });
  });

  it('adds with no size fields when catalog fails (plan 0299, section 5.2)', async () => {
    const w = controller(false);

    await w.basket.addLine(OWNER, BASKET, {
      targetListId: LIST,
      content: 'Bananas',
      itemIds: [LOOSE],
      unit: 'UNIT',
    } as AddBasketLineDto);

    expect(w.sent).toHaveLength(1);
    expect(w.sent[0].payload).toMatchObject({ itemIds: [LOOSE] });
    expect(w.sent[0].payload).not.toHaveProperty('sizing');
  });

  it('passes a free text add in grams to core, without asking catalog (the owner, 2026-11-17)', async () => {
    const w = controller();

    await w.basket.addLine(OWNER, BASKET, {
      targetListId: LIST,
      content: 'Ham',
      unit: 'GRAM',
      quantity: 300,
    } as AddBasketLineDto);

    expect(w.sent).toHaveLength(1);
    expect(w.sent[0].payload).toMatchObject({ unit: 'GRAM', quantity: 300 });
  });

  it('hands the unit to core beside the quantity', async () => {
    const w = controller();

    await w.basket.addLine(OWNER, BASKET, {
      targetListId: LIST,
      content: 'Bananas',
      itemIds: [LOOSE],
      unit: 'GRAM',
      quantity: 1000,
    } as AddBasketLineDto);

    expect(w.sent).toHaveLength(1);
    expect(w.sent[0].payload).toMatchObject({ unit: 'GRAM', quantity: 1000 });
  });

  it('answers the outcome core gave, and lets its refusal of a unit through (plan 0260)', async () => {
    const answered = {
      entries: [],
      progress: { boughtCount: 0, lineCount: 0 },
      addOutcome: 'ALREADY_ON_LIST',
    };
    const refusal = unitDiffers(null);
    let next: () => unknown = () => answered;
    const nats = {
      send: async (subject: unknown) =>
        subject === ITEM_PATTERNS.getMany ? { items: [] } : next(),
    };
    const basket = new BasketController(
      nats as never,
      {} as never,
      {} as never
    );
    const body = {
      targetListId: LIST,
      content: 'Platanos',
    } as AddBasketLineDto;

    expect(await basket.addLine(OWNER, BASKET, body)).toBe(answered);
    next = () => {
      throw refusal;
    };
    await expect(basket.addLine(OWNER, BASKET, body)).rejects.toBe(refusal);
  });
});
