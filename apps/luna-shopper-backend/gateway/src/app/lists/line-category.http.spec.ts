import { Test } from '@nestjs/testing';
import {
  BASKET_PATTERNS,
  CATEGORY_PATTERNS,
  ITEM_PATTERNS,
  LINE_PATTERNS,
  LineChangeKind,
  ParticipantKind,
  UnitOfMeasure,
  type GetItemsRequest,
} from '@portfolio/luna-shopper/contracts';
import {
  createValidationPipe,
  ERROR_CODES,
  GlobalExceptionFilter,
} from '@portfolio/luna-shopper/platform';
import type { AddressInfo } from 'node:net';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { BasketCatalogService } from '../baskets/basket-catalog.service';
import { BasketController } from '../baskets/basket.controller';
import { ParticipantThrottlerGuard } from '../baskets/participant-throttler.guard';
import { ParticipantGuard } from '../baskets/participant.guard';
import { SettlePriceService } from '../baskets/settle-price.service';
import { NatsClient } from '../messaging/nats-client';
import { CommentTranscriptionService } from './comment-transcription.service';
import { LinesController, ListsController } from './list.controller';
import { VoiceRecordingInterceptor } from './voice-recording.interceptor';

/**
 * The category of a line on the four routes that take it, over real HTTP
 * (backend plan 0297, target 4).
 *
 * The gateway is the one place that can refuse an id core would store, so what
 * is asserted is which messages leave it: the tree is read only for a stated
 * id, and a refused write never reaches core.
 */

const ID = 'cf000000-0000-4000-a000-0000000000a1';
const ROOT = 'cf000000-0000-4000-a000-0000000000b1';
const OTHER_ROOT = 'cf000000-0000-4000-a000-0000000000b2';
const CHILD = 'cf000000-0000-4000-a000-0000000000b3';
const UNKNOWN = 'cf000000-0000-4000-a000-0000000000b4';

const TREE = {
  categories: [
    { id: ROOT, parentId: null },
    { id: OTHER_ROOT, parentId: null },
    { id: CHILD, parentId: ROOT },
  ],
};

/** A product as catalog answers its size fields (plan 0299). */
const SIZED = {
  id: 'cf000000-0000-4000-a000-0000000000c1',
  defaultUnit: UnitOfMeasure.KILOGRAM,
  unitSize: null,
  approxWeight: null,
};

/** The history row that a category edit writes, as core answers it (D3). */
const CATEGORY_CHANGE = {
  id: 'change-1',
  kind: LineChangeKind.CATEGORY_CHANGED,
  categoryIdBefore: ROOT,
  categoryIdAfter: null,
  actor: { participantId: 'p-1' },
};

async function boot() {
  const sent: { subject: unknown; payload: Record<string, unknown> }[] = [];
  const catalog = { down: false };
  const sized: string[] = [];

  const allow = { canActivate: () => true };
  const nest = (
    await Test.createTestingModule({
      controllers: [ListsController, LinesController, BasketController],
      providers: [
        {
          provide: NatsClient,
          useValue: {
            send: async (subject: unknown, payload: unknown) => {
              // The size fields of an add's products (plan 0299). Not a write.
              if (subject === ITEM_PATTERNS.getMany) {
                if (catalog.down) {
                  throw new Error('timeout');
                }
                sized.push(...(payload as GetItemsRequest).ids);
                return { items: [SIZED] };
              }
              // What the broker carries: JSON, so `undefined` keys are gone.
              sent.push({
                subject,
                payload: JSON.parse(JSON.stringify(payload)),
              });
              if (subject === CATEGORY_PATTERNS.tree) {
                if (catalog.down) {
                  throw new Error('timeout');
                }
                return TREE;
              }
              if (subject === BASKET_PATTERNS.changesList) {
                return { items: [CATEGORY_CHANGE], nextCursor: null };
              }
              return { id: ID };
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
            participantId: 'p-1',
            basketId: ID,
            kind: ParticipantKind.OWNER,
            userId: 'user-1',
          };
          return true;
        },
      })
      .overrideGuard(ParticipantThrottlerGuard)
      .useValue(allow)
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

  return { nest, sent, sized, catalog, origin: `http://127.0.0.1:${port}` };
}

type Fields = Record<string, unknown>;

/** The four writes, and where each one puts the category in core's message. */
const ROUTES = [
  {
    name: 'POST /v1/lists/:id/lines',
    method: 'POST',
    path: `lists/${ID}/lines`,
    body: (fields: Fields) => ({ content: 'Bread', ...fields }),
    ok: 201,
    subject: LINE_PATTERNS.add,
    line: (payload: Fields) => payload,
  },
  {
    name: 'POST /v1/lists/:id/lines/batch',
    method: 'POST',
    path: `lists/${ID}/lines/batch`,
    // The stated category is on the second item, so a check of the first alone
    // would miss it.
    body: (fields: Fields) => ({
      items: [{ content: 'Eggs' }, { content: 'Bread', ...fields }],
    }),
    ok: 201,
    subject: LINE_PATTERNS.addMany,
    line: (payload: Fields) => (payload['items'] as Fields[])[1],
  },
  {
    name: 'PATCH /v1/lines/:id',
    method: 'PATCH',
    path: `lines/${ID}`,
    body: (fields: Fields) => fields,
    ok: 200,
    subject: LINE_PATTERNS.update,
    line: (payload: Fields) => payload,
  },
  {
    name: 'POST /v1/baskets/:id/lines',
    method: 'POST',
    path: `baskets/${ID}/lines`,
    body: (fields: Fields) => ({
      targetListId: ID,
      content: 'Bread',
      ...fields,
    }),
    ok: 201,
    subject: BASKET_PATTERNS.lineAdd,
    line: (payload: Fields) => payload,
  },
];

describe('the category of a line over HTTP (backend plan 0297)', () => {
  let app: Awaited<ReturnType<typeof boot>>;

  beforeAll(async () => {
    app = await boot();
  });

  afterAll(async () => {
    await app.nest.close();
  });

  beforeEach(() => {
    app.sent.length = 0;
    app.sized.length = 0;
    app.catalog.down = false;
  });

  const subjects = () => app.sent.map(({ subject }) => subject);

  describe.each(ROUTES)('$name', (route) => {
    const send = (fields: Fields) =>
      fetch(`${app.origin}/v1/${route.path}`, {
        method: route.method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(route.body(fields)),
      });

    it('sends a root category to core, after one read of the tree', async () => {
      const response = await send({ categoryId: ROOT });

      expect(response.status).toBe(route.ok);
      expect(subjects()).toEqual([CATEGORY_PATTERNS.tree, route.subject]);
      expect(app.sent[0].payload).toEqual({ userId: 'user-1' });
      expect(route.line(app.sent[1].payload)['categoryId']).toBe(ROOT);
    });

    it('takes a root category in upper case, and core receives it in lower case', async () => {
      const response = await send({ categoryId: ROOT.toUpperCase() });

      expect(response.status).toBe(route.ok);
      expect(route.line(app.sent[1].payload)['categoryId']).toBe(ROOT);
    });

    it.each([
      ['a child', CHILD],
      ['an unknown id', UNKNOWN],
    ])(
      'refuses %s as validation_failed, naming the field, and writes nothing',
      async (_, categoryId) => {
        const response = await send({ categoryId });

        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({
          code: ERROR_CODES.VALIDATION_FAILED,
          detail: expect.stringContaining('categoryId'),
        });
        expect(subjects()).toEqual([CATEGORY_PATTERNS.tree]);
      }
    );

    it.each([['bakery'], [''], [7], [true], [[ROOT]], [{ id: ROOT }]])(
      'refuses %j, which is not a uuid, before any catalog call',
      async (categoryId) => {
        const response = await send({ categoryId });

        expect(response.status).toBe(400);
        expect(app.sent).toEqual([]);
      }
    );

    it('answers 503 for a stated category while the catalog is down, and writes nothing', async () => {
      app.catalog.down = true;

      const response = await send({ categoryId: ROOT });

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        code: ERROR_CODES.CATALOG_UNAVAILABLE,
      });
      expect(subjects()).toEqual([CATEGORY_PATTERNS.tree]);
    });

    it('asks the catalog nothing for a write that states none, so it passes while the catalog is down', async () => {
      app.catalog.down = true;

      const response = await send({ quantity: 2 });

      expect(response.status).toBe(route.ok);
      expect(subjects()).toEqual([route.subject]);
      expect(route.line(app.sent[0].payload)).not.toHaveProperty('categoryId');
    });

    it('sends null to core as null, with no catalog call', async () => {
      app.catalog.down = true;

      const response = await send({ categoryId: null });

      expect(response.status).toBe(route.ok);
      expect(subjects()).toEqual([route.subject]);
      expect(route.line(app.sent[0].payload)['categoryId']).toBeNull();
    });
  });

  // What velista sends for "No category" with the catalog down (plan 0300,
  // rule 6; the owner, 2026-12-23).
  it.each(ROUTES.filter(({ method }) => method === 'POST'))(
    '$name takes a new line with no category while the catalog is down, with no catalog call',
    async (route) => {
      app.catalog.down = true;
      // The batch has no newLine: it never asks (plan 0300, rule 10).
      const batch = route.subject === LINE_PATTERNS.addMany;

      const response = await fetch(`${app.origin}/v1/${route.path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          route.body({ ...(batch ? {} : { newLine: true }), categoryId: null })
        ),
      });

      expect(response.status).toBe(201);
      expect(subjects()).toEqual([route.subject]);
      expect(route.line(app.sent[0].payload)).toMatchObject({
        ...(batch ? {} : { newLine: true }),
        categoryId: null,
      });
    }
  );

  it('reads the tree again for each write, and keeps none', async () => {
    const send = () =>
      fetch(`${app.origin}/v1/lists/${ID}/lines`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'Bread', categoryId: ROOT }),
      });

    await send();
    await send();

    expect(
      subjects().filter((subject) => subject === CATEGORY_PATTERNS.tree)
    ).toHaveLength(2);
  });

  it('serves a category edit in the history of a basket, as ids, with no catalog call', async () => {
    const response = await fetch(`${app.origin}/v1/baskets/${ID}/changes`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      items: [CATEGORY_CHANGE],
      nextCursor: null,
    });
    expect(subjects()).toEqual([BASKET_PATTERNS.changesList]);
  });

  describe.each(ROUTES.filter(({ method }) => method === 'POST'))(
    '$name with a product (plan 0299)',
    (route) => {
      const send = (categoryId: string) =>
        fetch(`${app.origin}/v1/${route.path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(
            route.body({ categoryId, itemIds: [SIZED.id], unit: 'UNIT' })
          ),
        });

      it('sends core the category and the size fields', async () => {
        expect((await send(ROOT)).status).toBe(route.ok);

        const { id, ...sizing } = SIZED;
        expect(route.line(app.sent[1].payload)).toMatchObject({
          categoryId: ROOT,
          sizing: { [id]: sizing },
        });
      });

      it('refuses a bad category before it reads any size', async () => {
        expect((await send(CHILD)).status).toBe(400);
        expect(app.sized).toEqual([]);
      });
    }
  );

  it('checks every item of a batch with one read of the tree', async () => {
    const batch = (categoryIds: string[]) =>
      fetch(`${app.origin}/v1/lists/${ID}/lines/batch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          items: categoryIds.map((categoryId, index) => ({
            content: `Line ${index}`,
            categoryId,
          })),
        }),
      });

    expect((await batch([ROOT, OTHER_ROOT])).status).toBe(201);
    expect(subjects()).toEqual([CATEGORY_PATTERNS.tree, LINE_PATTERNS.addMany]);

    app.sent.length = 0;
    expect((await batch([ROOT, CHILD])).status).toBe(400);
    expect(subjects()).toEqual([CATEGORY_PATTERNS.tree]);
  });
});
