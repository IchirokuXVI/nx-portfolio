import {
  BulkOperationErrorCode,
  ItemSourceMatch,
  PriceSourceKind,
  SourceEntryStatus,
  UnitOfMeasure,
  type ApplySourceEntryDecisionsRequest,
  type ItemView,
  type SourceEntryDecisionOperation,
  type SourceEntryObserved,
  type SourceEntryPriceWithheld,
} from '@portfolio/luna-shopper/contracts';
import {
  ForbiddenException,
  ValidationException,
} from '@portfolio/luna-shopper/platform';
import type { FindOperator, Repository } from 'typeorm';
import type { SourceCatalogEntry, SourceEntryPrice } from '../entities';
import type { CatalogClient } from './catalog-client.service';
import { fakeCategoryTree } from './category-tree.fake';
import type { PlatformAdminService } from './platform-admin.service';
import type { SourceEntryAvailabilityWriter } from './source-entry-availability';
import { SourceEntryBatchService } from './source-entry-batch.service';
import type { SourceEntryPriceWriter } from './source-entry-write';
import type { SupermarketSourceService } from './supermarket-source.service';

/**
 * A whole decisions file, applied in one call (plan 0100).
 *
 * The four things worth asserting are the four steps, and each one is a rule a
 * wrong implementation would look correct without:
 *
 * - a clean file lands whole, binding every row and writing every price;
 * - **one bad `expect` refuses the whole file with zero writes**, which is the
 *   entire reason this route exists rather than a loop over the per row ones;
 * - a bind that fails after the products were created deletes them, and names
 *   the ones it could not delete;
 * - a price write that fails skips **that row's prices only**, leaves its bind
 *   standing, and says so. Step four is the one place this is not atomic, and
 *   nothing else may quietly become non atomic beside it.
 */

const ADMIN = 'owner-1';
const CHAIN = 'chain-mercadona';
const SEEN = new Date('2026-09-10T09:00:00.000Z');

function price(overrides: Partial<SourceEntryPrice> = {}): SourceEntryPrice {
  return {
    id: 'sep-1',
    entryId: 'e-1',
    priceScopeId: 'scope-national',
    price: 0.89,
    currency: 'EUR',
    unitPrice: 0.89,
    unitPriceLabel: '€/L',
    validFrom: null,
    validUntil: null,
    details: null,
    observedAt: SEEN,
    runId: 'run-monday',
    createdAt: SEEN,
    updatedAt: SEEN,
    ...overrides,
  } as SourceEntryPrice;
}

function entry(
  overrides: Partial<SourceCatalogEntry> = {}
): SourceCatalogEntry {
  return {
    id: 'e-1',
    supermarketId: CHAIN,
    externalId: '4241',
    sourceKind: PriceSourceKind.OFFICIAL_API,
    name: 'Leche semidesnatada Hacendado',
    brand: 'Hacendado',
    ean: null,
    unitSize: 1,
    sizeFormat: '1 L',
    categoryPath: ['Huevos, leche y mantequilla', 'Leche y bebidas vegetales'],
    url: null,
    extra: null,
    timesSeen: 3,
    firstSeenAt: SEEN,
    lastSeenAt: SEEN,
    firstRunId: 'run-monday',
    lastRunId: 'run-monday',
    itemId: null,
    candidateEntryId: null,
    status: SourceEntryStatus.UNRESOLVED,
    matchedBy: null,
    confidence: 0,
    decidedAt: null,
    prices: [price()],
    createdAt: SEEN,
    updatedAt: SEEN,
    ...overrides,
  } as SourceCatalogEntry;
}

function item(id: string): ItemView {
  return {
    id,
    name: { es: 'Leche' },
    brand: null,
    ean: null,
    unitSize: null,
    imageUrl: null,
    sku: null,
    defaultUnit: UnitOfMeasure.LITER,
  } as unknown as ItemView;
}

/** What the chain EAN count query answers over these rows. */
function chainEanRows(
  rows: readonly SourceCatalogEntry[],
  eans: readonly string[]
): { supermarketId: string; ean: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.ean && eans.includes(row.ean)) {
      const key = `${row.supermarketId}|${row.ean}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return [...counts].map(([key, count]) => {
    const [supermarketId, ean] = key.split('|');
    return { supermarketId, ean, count };
  });
}

/** The ids an `In(...)` criterion names, whichever way TypeORM wrapped them. */
function idsOf(where: unknown): string[] {
  const id = (where as { id?: FindOperator<string> | string })?.id;
  if (typeof id === 'string') {
    return [id];
  }
  const value = (id as { value?: string[] })?.value;
  return Array.isArray(value) ? value : [];
}

function build(
  options: {
    rows?: SourceCatalogEntry[];
    /** Fail the save of this entry, which is a step three failure. */
    failSaveOf?: string;
    /** Prices the writer withheld for an entry (plan 0191), by entry id. */
    withheldFor?: Record<string, SourceEntryPriceWithheld[]>;
    /** Fail the price write for these entries, which is a step four skip. */
    failPricesOf?: string[];
    /** Fail the availability write, which is a step four skip of every row. */
    failAvailability?: boolean;
    /** Fail the cleanup delete, so the product is reported as an orphan. */
    failDelete?: boolean;
    createItems?: jest.Mock;
    /** Barcodes catalog already holds, and the product holding each. */
    takenEans?: Record<string, string>;
    /** Barcodes another product took between the check and the write. */
    teachHeldBy?: Record<string, string>;
    /** Fail the barcode write, which is a step four skip of those rows. */
    failTeach?: boolean;
    /** The chain's adapter, which decides what language its printed name is in. */
    adapterKey?: string | null;
  } = {}
) {
  const rows = options.rows ?? [entry()];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const saved: SourceCatalogEntry[] = [];

  const manager = {
    find: jest.fn(async (_target: unknown, opts: { where?: unknown }) =>
      idsOf(opts?.where)
        .map((id) => byId.get(id))
        .filter(Boolean)
    ),
    save: jest.fn(async (_target: unknown, row: SourceCatalogEntry) => {
      if (options.failSaveOf === row.id) {
        throw new Error('deadlock detected');
      }
      saved.push({ ...row });
      return row;
    }),
    transaction: jest.fn(async (work: (m: unknown) => Promise<unknown>) =>
      work(manager)
    ),
  };

  const entries = {
    manager,
    find: jest.fn(async (opts: { where?: unknown }) =>
      idsOf(opts?.where)
        .map((id) => byId.get(id))
        .filter(Boolean)
    ),
    // How many rows of each chain print each EAN (plan 0185), counted over
    // the rows the test holds, as the real query counts the table.
    query: jest.fn(async (_sql: string, [eans]: [string[]]) =>
      chainEanRows(rows, eans)
    ),
  } as unknown as Repository<SourceCatalogEntry>;

  const createItems =
    options.createItems ??
    jest.fn(async (inputs: unknown[]) => ({
      items: inputs.map((_input, index) => item(`item-new-${index + 1}`)),
    }));
  const deleteItem = jest.fn(async (itemId: string) => {
    if (options.failDelete) {
      throw new Error('catalog said no');
    }
    return { id: itemId };
  });
  const findItemsByEans = jest.fn(async (eans: string[]) => ({
    items: eans.flatMap((ean) => {
      const holder = options.takenEans?.[ean];
      return holder ? [{ ...item(holder), ean }] : [];
    }),
  }));
  const categoryTree = jest.fn(async () => fakeCategoryTree());
  // Plan 0185: the barcodes the accepted rows give their products, in one
  // call. It answers what catalog would for barcodes nobody holds, unless a
  // test names the ones it refuses or makes the call fail.
  const teachItemEans = jest.fn(
    async (pairs: { itemId: string; ean: string }[]) => {
      if (options.failTeach) {
        throw new Error('catalog is away');
      }
      const refused = pairs
        .filter((pair) => options.teachHeldBy?.[pair.ean])
        .map((pair) => ({
          ...pair,
          reason: 'HELD' as const,
          heldBy: options.teachHeldBy?.[pair.ean] as string,
        }));
      return { added: pairs.length - refused.length, refused };
    }
  );
  // Plan 0198: the photo each bound row states, as a link in catalog.
  const linkItemImages = jest.fn(
    async (links: { sourceEntryId: string }[]) => ({
      linked: links.length,
      moved: 0,
      unchanged: 0,
      rejected: [] as { sourceEntryId: string; reason: string }[],
    })
  );
  const catalog = {
    createItems,
    categoryTree,
    deleteItem,
    findItemsByEans,
    teachItemEans,
    linkItemImages,
  } as unknown as CatalogClient;

  const write = jest.fn(async (row: SourceCatalogEntry) => {
    if (options.failPricesOf?.includes(row.id)) {
      throw new Error('scope is gone');
    }
    return (row.prices ?? []).length;
  });
  // The bulk route reads the named answer since plan 0191. `write` stays the
  // spy every test below asserts on.
  const prices = {
    writeNamed: async (row: SourceCatalogEntry) => ({
      written: await write(row),
      withheld: options.withheldFor?.[row.id] ?? [],
    }),
  } as unknown as SourceEntryPriceWriter;

  // The availability half of step four (plan 0182). What it sends is its own
  // spec; what matters here is when it is called, with which rows, and what a
  // failure does to the answer.
  const writeAvailability = jest.fn(
    async (_bound: readonly SourceCatalogEntry[]) => {
      if (options.failAvailability) {
        throw new Error('catalog is away');
      }
      return { written: 0, shops: 0, conflicts: [], pricelessOffers: 0 };
    }
  );
  const availability = {
    writeForEntries: writeAvailability,
  } as unknown as SourceEntryAvailabilityWriter;

  const admin = {
    requireAdmin: jest.fn(async (credential: { userId: string }) => {
      if (credential.userId !== ADMIN) {
        throw new ForbiddenException('nope');
      }
      return credential.userId;
    }),
  } as unknown as PlatformAdminService;

  // Every row in these files belongs to Mercadona, which prints Spanish, so a
  // row accepted with no name of its own files the printed string under `es`.
  // `in` rather than `??`, so a test can say `adapterKey: null` and mean it:
  // null is the chain whose printed language nothing knows, and `??` would read
  // it as "not provided" and hand back Mercadona.
  const adapterKey =
    'adapterKey' in options ? options.adapterKey : 'mercadona-api';
  const sources = {
    findBySupermarket: jest.fn(async () =>
      adapterKey === null ? null : { adapterKey }
    ),
  } as unknown as SupermarketSourceService;

  const service = new SourceEntryBatchService(
    entries,
    catalog,
    prices,
    admin,
    sources,
    availability
  );
  return {
    service,
    writeAvailability,
    saved,
    createItems,
    categoryTree,
    deleteItem,
    findItemsByEans,
    teachItemEans,
    linkItemImages,
    write,
    manager,
    admin,
  };
}

function request(
  operations: SourceEntryDecisionOperation[]
): ApplySourceEntryDecisionsRequest {
  return { userId: ADMIN, runId: 'session-1', operations };
}

const expectFresh = {
  status: SourceEntryStatus.UNRESOLVED,
  lastSeenAt: SEEN.toISOString(),
};

/**
 * A name in both languages, for the files whose name is not what the test is
 * about. A `createItem` with no English name is refused (plan 0184).
 */
const BOTH = { es: 'Leche', en: 'Milk' };

describe('SourceEntryBatchService', () => {
  it('refuses a caller who is not the platform admin', async () => {
    const { service } = build();
    await expect(
      service.applyDecisions({
        userId: 'someone-else',
        operations: [
          {
            op: 'accept',
            entryId: 'e-1',
            itemId: 'i-1',
            expect: expectFresh,
          },
        ],
      })
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses an empty file and one over the cap, before it reads a row', async () => {
    const { service, manager } = build();
    await expect(service.applyDecisions(request([]))).rejects.toBeInstanceOf(
      ValidationException
    );

    const tooMany = Array.from({ length: 1001 }, (_value, index) => ({
      op: 'accept' as const,
      entryId: `e-${index}`,
      itemId: 'i-1',
      expect: expectFresh,
    }));
    await expect(
      service.applyDecisions(request(tooMany))
    ).rejects.toBeInstanceOf(ValidationException);
    expect(manager.transaction).not.toHaveBeenCalled();
  });

  it('lands a clean file whole: binds every row and writes every price', async () => {
    const rows = [entry(), entry({ id: 'e-2', externalId: '4242' })];
    const { service, saved, createItems, write } = build({ rows });

    const result = await service.applyDecisions(
      request([
        {
          op: 'createItem',
          entryId: 'e-1',
          ref: 'milk',
          item: { name: { es: 'Leche semidesnatada', en: 'In English' } },
          expect: expectFresh,
        },
        // The second row of the same product, bound to the item the first
        // operation creates, before that item has an id.
        {
          op: 'accept',
          entryId: 'e-2',
          itemRef: 'milk',
          expect: expectFresh,
        },
      ])
    );

    expect(result.applied).toBe(true);
    expect(result.failedStep).toBeNull();
    // Echoed, so a report can be filed under the session that decided the file.
    expect(result.runId).toBe('session-1');
    expect(createItems).toHaveBeenCalledTimes(1);
    expect(saved.map((row) => row.id)).toEqual(['e-1', 'e-2']);
    expect(saved.every((row) => row.status === SourceEntryStatus.ACTIVE)).toBe(
      true
    );
    expect(saved.every((row) => row.matchedBy === ItemSourceMatch.MANUAL)).toBe(
      true
    );
    expect(saved.every((row) => row.confidence === 1)).toBe(true);
    // Both rows carry the id the one create answered.
    expect(new Set(saved.map((row) => row.itemId))).toEqual(
      new Set(['item-new-1'])
    );
    expect(result.results.every((outcome) => outcome.applied)).toBe(true);
    expect(result.results.map((outcome) => outcome.pricesWritten)).toEqual([
      1, 1,
    ]);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('never rewrites what the source printed, whatever the item is called', async () => {
    const { service, saved } = build();
    await service.applyDecisions(
      request([
        {
          op: 'createItem',
          entryId: 'e-1',
          ref: 'milk',
          item: {
            name: { es: 'Something else entirely', en: 'In English' },
            brand: 'Other',
          },
          expect: expectFresh,
        },
      ])
    );

    // Plan 0086, D8: the row keeps the source's own strings so the next run
    // that produces this key still resolves through it.
    expect(saved[0].name).toBe('Leche semidesnatada Hacendado');
    expect(saved[0].brand).toBe('Hacendado');
    expect(saved[0].sizeFormat).toBe('1 L');
  });

  /**
   * The name a created product gets, over the same four cases the one at a time
   * route is tested on (plan 0111, section 6 and section 12).
   *
   * The two routes are tested separately and deliberately: they drifted once
   * already, the batch copy silently required Spanish the way the other one did,
   * and the only difference between them that is meant to exist is the English
   * fetch, which this route does not pay for.
   */
  describe('the pack count a created product gets (plan 0162)', () => {
    async function created(
      item: Record<string, unknown>,
      row: Partial<SourceCatalogEntry>
    ) {
      const { service, createItems } = build({ rows: [entry(row)] });
      await service.applyDecisions(
        request([
          {
            op: 'createItem',
            entryId: 'e-1',
            ref: 'milk',
            item,
            expect: expectFresh,
          },
        ])
      );
      return createItems;
    }

    it("takes the row's count when the operation names none", async () => {
      const createItems = await created(
        { name: { es: 'Leche entera', en: 'In English' } },
        { sizeFormat: 'pack de 6 unidades de 1 l.', packCount: 6 }
      );
      expect(createItems).toHaveBeenCalledWith([
        expect.objectContaining({ packCount: 6 }),
      ]);
    });

    it('takes the count the operation names over the row', async () => {
      const createItems = await created(
        { name: { es: 'Leche entera', en: 'In English' }, packCount: 4 },
        { sizeFormat: 'pack de 6 unidades de 1 l.', packCount: 6 }
      );
      expect(createItems).toHaveBeenCalledWith([
        expect.objectContaining({ packCount: 4 }),
      ]);
    });

    it('creates none from a row that is not a pack', async () => {
      const createItems = await created(
        { name: { es: 'Leche', en: 'In English' } },
        {}
      );
      expect(createItems).toHaveBeenCalledWith([
        expect.objectContaining({ packCount: null }),
      ]);
    });

    describe('the piece count a created product gets (plan 0285)', () => {
      it('sends the count the operation states', async () => {
        const createItems = await created(
          { name: BOTH, pieceCount: 50 },
          { unitSize: 35, sizeUnit: UnitOfMeasure.GRAM, sizeFormat: '35 g' }
        );
        expect(createItems).toHaveBeenCalledWith([
          expect.objectContaining({
            unitSize: 35,
            defaultUnit: UnitOfMeasure.GRAM,
            pieceCount: 50,
          }),
        ]);
      });

      it('sends null when the operation states none, since a row holds no piece count', async () => {
        const createItems = await created({ name: BOTH }, {});
        expect(createItems).toHaveBeenCalledWith([
          expect.objectContaining({ pieceCount: null }),
        ]);
      });

      it('sends it beside the pack count the row read', async () => {
        const createItems = await created(
          { name: BOTH, pieceCount: 100 },
          {
            unitSize: 70,
            sizeUnit: UnitOfMeasure.GRAM,
            sizeFormat: '70 g',
            packCount: 2,
          }
        );
        expect(createItems).toHaveBeenCalledWith([
          expect.objectContaining({ packCount: 2, pieceCount: 100 }),
        ]);
      });

      it('creates the product when one createItem states 50 pieces on a row of 35 g', async () => {
        const rows = [
          entry({
            unitSize: 35,
            sizeUnit: UnitOfMeasure.GRAM,
            sizeFormat: '35 g',
          }),
          entry({ id: 'e-2', externalId: '4242' }),
        ];
        const { service, createItems, saved } = build({ rows });

        const result = await service.applyDecisions(
          request([
            {
              op: 'createItem',
              entryId: 'e-1',
              ref: 'candy',
              item: { name: BOTH, pieceCount: 50 },
              expect: expectFresh,
            },
            {
              op: 'createItem',
              entryId: 'e-2',
              ref: 'milk',
              item: { name: BOTH },
              expect: expectFresh,
            },
          ])
        );

        expect(result.applied).toBe(true);
        expect(createItems).toHaveBeenCalledWith([
          expect.objectContaining({ pieceCount: 50 }),
          expect.objectContaining({ pieceCount: null }),
        ]);
        expect(saved.map((row) => row.id)).toEqual(['e-1', 'e-2']);
      });

      it('refuses the file at CREATE_ITEMS with catalog’s sentence when catalog refuses 50 pieces on a row sized 50 UNIT', async () => {
        // What catalog answers over NATS when `requirePiecesOnSizedProduct`
        // refuses an entry of the batch (plan 0278, section 2): a count unit
        // is already a count.
        const createItems = jest.fn(
          async (inputs: { pieceCount?: number | null }[]) => {
            const index = inputs.findIndex((input) => input.pieceCount != null);
            throw {
              type: 'https://errors.luna-shopper-backend/item_piece_count_not_allowed',
              title: 'item_piece_count_not_allowed',
              status: 400,
              code: 'item_piece_count_not_allowed',
              detail:
                'A piece count sits beside a size in GRAM or MILLILITER, and ' +
                'a UNIT size is already a count.',
              message:
                'A piece count sits beside a size in GRAM or MILLILITER.',
              details: { index },
              correlationId: 'c-1',
            };
          }
        );
        const rows = [
          entry({
            unitSize: 50,
            sizeUnit: UnitOfMeasure.UNIT,
            sizeFormat: '50 ud',
          }),
          entry({ id: 'e-2', externalId: '4242' }),
        ];
        const { service, saved, write } = build({ rows, createItems });

        const result = await service.applyDecisions(
          request([
            {
              op: 'createItem',
              entryId: 'e-1',
              ref: 'candy',
              item: { name: BOTH, pieceCount: 50 },
              expect: expectFresh,
            },
            {
              op: 'createItem',
              entryId: 'e-2',
              ref: 'milk',
              item: { name: BOTH },
              expect: expectFresh,
            },
          ])
        );

        expect(createItems).toHaveBeenCalledWith([
          expect.objectContaining({
            defaultUnit: UnitOfMeasure.UNIT,
            pieceCount: 50,
          }),
          expect.objectContaining({ pieceCount: null }),
        ]);
        // The route's rule for a product catalog refuses: the whole file is
        // refused at CREATE_ITEMS with catalog's sentence, and nothing lands.
        expect(result.applied).toBe(false);
        expect(result.failedStep).toBe('CREATE_ITEMS');
        expect(result.error).toContain('a UNIT size is already a count');
        expect(result.results.every((outcome) => !outcome.applied)).toBe(true);
        expect(saved).toEqual([]);
        expect(write).not.toHaveBeenCalled();
      });
    });

    describe('the unit of a created product (plan 0177)', () => {
      const wine = {
        unitSize: 750,
        sizeUnit: UnitOfMeasure.MILLILITER,
        sizeFormat: '75 cl',
      };

      it('takes the unit the row states its size in, not a guess from the text', async () => {
        // The text maps to no unit, and the size is already millilitres.
        const createItems = await created(
          { name: { es: 'Vino', en: 'In English' } },
          wine
        );
        expect(createItems).toHaveBeenCalledWith([
          expect.objectContaining({
            unitSize: 750,
            defaultUnit: UnitOfMeasure.MILLILITER,
          }),
        ]);
      });

      it('takes the unit the operation names over the row', async () => {
        const createItems = await created(
          {
            name: { es: 'Vino', en: 'In English' },
            defaultUnit: UnitOfMeasure.LITER,
          },
          wine
        );
        expect(createItems).toHaveBeenCalledWith([
          expect.objectContaining({ defaultUnit: UnitOfMeasure.LITER }),
        ]);
      });

      it('falls back to the printed text for a row with no unit, then to UNIT', async () => {
        expect(
          await created(
            { name: { es: 'Queso', en: 'In English' } },
            { unitSize: 0.5, sizeUnit: null, sizeFormat: 'kg' }
          )
        ).toHaveBeenCalledWith([
          // The text says kilograms, and a sized kilogram is written in grams
          // (plan 0183).
          expect.objectContaining({
            unitSize: 500,
            defaultUnit: UnitOfMeasure.GRAM,
          }),
        ]);
        expect(
          await created(
            { name: { es: 'Vino', en: 'In English' } },
            { unitSize: null, sizeUnit: null, sizeFormat: '75 cl' }
          )
        ).toHaveBeenCalledWith([
          expect.objectContaining({ defaultUnit: UnitOfMeasure.UNIT }),
        ]);
      });
    });

    describe('a created product is in a base unit (plan 0183)', () => {
      it('writes a row of 0.25 kg as 250 GRAM', async () => {
        expect(
          await created(
            { name: { es: 'Queso', en: 'In English' } },
            {
              unitSize: 0.25,
              sizeUnit: UnitOfMeasure.KILOGRAM,
              sizeFormat: 'kg',
            }
          )
        ).toHaveBeenCalledWith([
          expect.objectContaining({
            unitSize: 250,
            defaultUnit: UnitOfMeasure.GRAM,
          }),
        ]);
      });

      it('writes a row of 1.5 l as 1500 MILLILITER', async () => {
        expect(
          await created(
            { name: { es: 'Agua', en: 'In English' } },
            {
              unitSize: 1.5,
              sizeUnit: UnitOfMeasure.LITER,
              sizeFormat: '1,5 l',
            }
          )
        ).toHaveBeenCalledWith([
          expect.objectContaining({
            unitSize: 1500,
            defaultUnit: UnitOfMeasure.MILLILITER,
          }),
        ]);
      });

      it('keeps KILOGRAM for a row with no size, which is sold by weight', async () => {
        expect(
          await created(
            { name: { es: 'Bacon', en: 'In English' } },
            { unitSize: null, sizeUnit: null, sizeFormat: 'kg' }
          )
        ).toHaveBeenCalledWith([
          expect.objectContaining({
            unitSize: null,
            defaultUnit: UnitOfMeasure.KILOGRAM,
          }),
        ]);
      });

      describe('a row sold by weight (plan 0181)', () => {
        it('creates KILOGRAM with no size when the operation names no size', async () => {
          expect(
            await created(
              { name: { es: 'Queso semicurado', en: 'In English' } },
              {
                soldByWeight: true,
                unitSize: null,
                sizeUnit: null,
                sizeFormat: 'kg',
              }
            )
          ).toHaveBeenCalledWith([
            expect.objectContaining({
              unitSize: null,
              defaultUnit: UnitOfMeasure.KILOGRAM,
            }),
          ]);
        });

        it('does so whatever the row prints as its size', async () => {
          expect(
            await created(
              { name: { es: 'Solomillo de cerdo', en: 'In English' } },
              {
                soldByWeight: true,
                unitSize: null,
                sizeUnit: null,
                sizeFormat: 'pieza',
              }
            )
          ).toHaveBeenCalledWith([
            expect.objectContaining({
              unitSize: null,
              defaultUnit: UnitOfMeasure.KILOGRAM,
            }),
          ]);
        });

        it('reads a size named as null as no size named', async () => {
          expect(
            await created(
              {
                name: { es: 'Solomillo de cerdo', en: 'In English' },
                ...{ unitSize: null },
              },
              {
                soldByWeight: true,
                unitSize: null,
                sizeUnit: null,
                sizeFormat: 'pieza',
              }
            )
          ).toHaveBeenCalledWith([
            expect.objectContaining({
              unitSize: null,
              defaultUnit: UnitOfMeasure.KILOGRAM,
            }),
          ]);
        });

        it.each([
          UnitOfMeasure.KILOGRAM,
          UnitOfMeasure.GRAM,
          UnitOfMeasure.UNIT,
        ])(
          'takes a unit named alone as %p, with no size',
          async (defaultUnit) => {
            // The row holds no size to carry over, so only the unit is named.
            expect(
              await created(
                {
                  name: { es: 'Solomillo de cerdo', en: 'In English' },
                  ...{ defaultUnit },
                },
                {
                  soldByWeight: true,
                  unitSize: null,
                  sizeUnit: null,
                  sizeFormat: 'pieza',
                }
              )
            ).toHaveBeenCalledWith([
              expect.objectContaining({ unitSize: null, defaultUnit }),
            ]);
          }
        );

        it('lets an operation that names a size overrule it', async () => {
          expect(
            await created(
              { name: { es: 'Queso', en: 'In English' }, unitSize: 0.3 },
              {
                soldByWeight: true,
                unitSize: null,
                sizeUnit: null,
                sizeFormat: 'kg',
              }
            )
          ).toHaveBeenCalledWith([
            expect.objectContaining({
              unitSize: 300,
              defaultUnit: UnitOfMeasure.GRAM,
            }),
          ]);
        });
      });

      it('converts a size the operation names with the row unit', async () => {
        expect(
          await created(
            { name: { es: 'Queso', en: 'In English' }, unitSize: 0.5 },
            {
              unitSize: 0.25,
              sizeUnit: UnitOfMeasure.KILOGRAM,
              sizeFormat: 'kg',
            }
          )
        ).toHaveBeenCalledWith([
          expect.objectContaining({
            unitSize: 500,
            defaultUnit: UnitOfMeasure.GRAM,
          }),
        ]);
      });

      describe('an operation that names the unit and leaves the size as read', () => {
        const kilo = {
          unitSize: 0.25,
          sizeUnit: UnitOfMeasure.KILOGRAM,
          sizeFormat: 'kg',
        };

        it.each([
          [kilo, UnitOfMeasure.GRAM, 250],
          [
            { unitSize: 2.5, sizeUnit: UnitOfMeasure.GRAM, sizeFormat: 'g' },
            UnitOfMeasure.GRAM,
            2.5,
          ],
          [
            { unitSize: 1.5, sizeUnit: UnitOfMeasure.LITER, sizeFormat: 'l' },
            UnitOfMeasure.MILLILITER,
            1500,
          ],
          [
            {
              unitSize: 750,
              sizeUnit: UnitOfMeasure.MILLILITER,
              sizeFormat: '75 cl',
            },
            UnitOfMeasure.LITER,
            0.75,
          ],
        ])('expresses %p in %p as %p', async (row, defaultUnit, unitSize) => {
          expect(
            await created(
              { name: { es: 'Queso', en: 'In English' }, defaultUnit },
              row
            )
          ).toHaveBeenCalledWith([
            expect.objectContaining({ unitSize, defaultUnit }),
          ]);
        });

        it('keeps the number when the two units are of different kinds', async () => {
          expect(
            await created(
              {
                name: { es: 'Queso', en: 'In English' },
                defaultUnit: UnitOfMeasure.UNIT,
              },
              kilo
            )
          ).toHaveBeenCalledWith([
            expect.objectContaining({
              unitSize: 0.25,
              defaultUnit: UnitOfMeasure.UNIT,
            }),
          ]);
        });

        it('keeps the number when the row states no unit', async () => {
          expect(
            await created(
              {
                name: { es: 'Queso', en: 'In English' },
                defaultUnit: UnitOfMeasure.GRAM,
              },
              { unitSize: 0.25, sizeUnit: null, sizeFormat: 'kg' }
            )
          ).toHaveBeenCalledWith([
            expect.objectContaining({
              unitSize: 0.25,
              defaultUnit: UnitOfMeasure.GRAM,
            }),
          ]);
        });
      });

      it('writes a unit the operation names exactly as it was sent', async () => {
        expect(
          await created(
            {
              name: { es: 'Agua', en: 'In English' },
              unitSize: 1,
              defaultUnit: UnitOfMeasure.LITER,
            },
            {
              unitSize: 1.5,
              sizeUnit: UnitOfMeasure.LITER,
              sizeFormat: '1,5 l',
            }
          )
        ).toHaveBeenCalledWith([
          expect.objectContaining({
            unitSize: 1,
            defaultUnit: UnitOfMeasure.LITER,
          }),
        ]);
      });

      describe('a named KILOGRAM beside a size (plan 0237, section 3.3)', () => {
        const kilo = {
          unitSize: 0.25,
          sizeUnit: UnitOfMeasure.KILOGRAM,
          sizeFormat: 'kg',
        };

        it('refuses the file before any product is created, in the words of the product routes', async () => {
          const { service, createItems, saved } = build({
            rows: [entry(kilo)],
          });

          const result = await service.applyDecisions(
            request([
              {
                op: 'createItem',
                entryId: 'e-1',
                ref: 'queso',
                item: {
                  name: BOTH,
                  unitSize: 400,
                  defaultUnit: UnitOfMeasure.KILOGRAM,
                },
                expect: expectFresh,
              },
            ])
          );

          expect(result.applied).toBe(false);
          expect(result.failedStep).toBe('CREATE_ITEMS');
          expect(result.error).toContain('sold by the kilo has no size');
          expect(result.error).toContain('400000 GRAM');
          expect(createItems).not.toHaveBeenCalled();
          expect(saved).toEqual([]);
        });

        it('refuses KILOGRAM named alone over a row that states a size', async () => {
          const { service, createItems } = build({ rows: [entry(kilo)] });

          const result = await service.applyDecisions(
            request([
              {
                op: 'createItem',
                entryId: 'e-1',
                ref: 'queso',
                item: { name: BOTH, defaultUnit: UnitOfMeasure.KILOGRAM },
                expect: expectFresh,
              },
            ])
          );

          expect(result.applied).toBe(false);
          expect(result.failedStep).toBe('CREATE_ITEMS');
          expect(createItems).not.toHaveBeenCalled();
        });

        it('passes KILOGRAM with a null size, which is a product sold by weight', async () => {
          expect(
            await created(
              {
                name: { es: 'Queso', en: 'In English' },
                unitSize: null,
                defaultUnit: UnitOfMeasure.KILOGRAM,
              },
              kilo
            )
          ).toHaveBeenCalledWith([
            expect.objectContaining({
              unitSize: null,
              defaultUnit: UnitOfMeasure.KILOGRAM,
            }),
          ]);
        });
      });
    });
  });

  describe('the categories a created product gets (plan 0166, section 7)', () => {
    const rows = () => [
      entry({ id: 'e-1' }),
      entry({ id: 'e-2', externalId: '4242', categoryPath: ['Nada'] }),
    ];

    it('resolves every slug through one read of the tree for the whole file', async () => {
      const { service, createItems, categoryTree } = build({ rows: rows() });

      const result = await service.applyDecisions(
        request([
          {
            op: 'createItem',
            entryId: 'e-1',
            ref: 'milk',
            item: { name: { es: 'Leche', en: 'In English' } },
            expect: expectFresh,
          },
          {
            op: 'createItem',
            entryId: 'e-2',
            ref: 'cola',
            item: {
              name: { es: 'Refresco', en: 'In English' },
              categorySlugs: ['cola', 'orange'],
            },
            expect: expectFresh,
          },
        ])
      );

      expect(result.applied).toBe(true);
      expect(categoryTree).toHaveBeenCalledTimes(1);
      expect(createItems).toHaveBeenCalledWith([
        // The row's own path, through the Mercadona table.
        expect.objectContaining({ categoryIds: ['cat-milk'] }),
        // The override, in the order the file wrote it.
        expect.objectContaining({
          categoryIds: ['cat-cola', 'cat-orange'],
        }),
      ]);
    });

    it('files a path the table cannot place under uncategorised', async () => {
      const { service, createItems } = build({ rows: rows() });

      await service.applyDecisions(
        request([
          {
            op: 'createItem',
            entryId: 'e-2',
            ref: 'unknown',
            item: { name: { es: 'Algo', en: 'In English' } },
            expect: expectFresh,
          },
        ])
      );

      expect(createItems).toHaveBeenCalledWith([
        expect.objectContaining({ categoryIds: ['cat-uncategorised'] }),
      ]);
    });

    it('refuses the file at VALIDATE when a slug names no category, and creates nothing', async () => {
      const { service, createItems, saved } = build({ rows: rows() });

      const result = await service.applyDecisions(
        request([
          {
            op: 'createItem',
            entryId: 'e-1',
            ref: 'milk',
            item: {
              name: { es: 'Leche', en: 'In English' },
              categorySlugs: ['ice-creem'],
            },
            expect: expectFresh,
          },
          {
            op: 'createItem',
            entryId: 'e-2',
            ref: 'cola',
            item: { name: { es: 'Refresco', en: 'In English' } },
            expect: expectFresh,
          },
        ])
      );

      expect(result.applied).toBe(false);
      expect(result.failedStep).toBe('VALIDATE');
      expect(result.results[0].error).toEqual({
        code: BulkOperationErrorCode.NOT_FOUND,
        detail: expect.stringContaining('ice-creem'),
      });
      expect(result.results[1].error).toBeNull();
      expect(createItems).not.toHaveBeenCalled();
      expect(saved).toEqual([]);
    });

    it('reads no tree for a file that creates nothing', async () => {
      const { service, categoryTree } = build({
        rows: [entry({ id: 'e-1' })],
      });

      await service.applyDecisions(
        request([
          {
            op: 'reject',
            entryId: 'e-1',
            expect: expectFresh,
          },
        ])
      );

      expect(categoryTree).not.toHaveBeenCalled();
    });
  });

  describe('the name a created product gets', () => {
    /** The single `createItem` input this file produced. */
    async function nameFrom(
      item: Record<string, unknown>,
      options: Parameters<typeof build>[0] = {}
    ) {
      const { service, createItems } = build(options);
      const result = await service.applyDecisions(
        request([
          {
            op: 'createItem',
            entryId: 'e-1',
            ref: 'milk',
            item,
            expect: expectFresh,
          },
        ])
      );
      return { result, createItems };
    }

    /**
     * Plan 0184. This route translates nothing, so a product with no English
     * name is refused on its own operation, before a row is locked for the
     * bind or a product is created. 100 products of the first catalog had no
     * `en` key, and every one of them came through here with `{ es }` alone.
     */
    it('refuses a create with only Spanish, naming the code, and writes nothing', async () => {
      const { result, createItems } = await nameFrom({
        name: { es: 'Leche entera' },
      });

      expect(result.applied).toBe(false);
      expect(result.failedStep).toBe('VALIDATE');
      expect(result.results[0].error).toEqual({
        code: BulkOperationErrorCode.NAME_EN_MISSING,
        detail: expect.stringContaining('no English name'),
      });
      expect(createItems).not.toHaveBeenCalled();
    });

    it('reads a blank English name as no English name', async () => {
      const { result, createItems } = await nameFrom({
        name: { es: 'Leche entera', en: '   ' },
      });

      expect(result.results[0].error?.code).toBe(
        BulkOperationErrorCode.NAME_EN_MISSING
      );
      expect(createItems).not.toHaveBeenCalled();
    });

    it('refuses only the operation that lacks it, and still lands nothing', async () => {
      const rows = [entry(), entry({ id: 'e-2', externalId: '4242' })];
      const { service, createItems, saved } = build({ rows });

      const result = await service.applyDecisions(
        request([
          {
            op: 'createItem',
            entryId: 'e-1',
            ref: 'milk',
            item: { name: { es: 'Leche entera', en: 'Whole milk' } },
            expect: expectFresh,
          },
          {
            op: 'createItem',
            entryId: 'e-2',
            ref: 'cream',
            item: { name: { es: 'Nata' } },
            expect: expectFresh,
          },
        ])
      );

      expect(result.applied).toBe(false);
      expect(result.results[0].error).toBeNull();
      expect(result.results[1].error?.code).toBe(
        BulkOperationErrorCode.NAME_EN_MISSING
      );
      expect(createItems).not.toHaveBeenCalled();
      expect(saved).toEqual([]);
    });

    it('takes English alone, and writes no Spanish key', async () => {
      // The regression: the old rule read `item.name.es` and fell back to the
      // row's printed string, so an English only decision stored the chain's
      // Spanish name beside it. This route never fetches English, so what the
      // file said is the whole answer.
      const { createItems } = await nameFrom({ name: { en: 'Whole milk' } });

      expect(createItems).toHaveBeenCalledWith([
        expect.objectContaining({ name: { en: 'Whole milk' } }),
      ]);
      const [[[input]]] = createItems.mock.calls;
      expect(input.name).not.toHaveProperty('es');
    });

    it('takes both when the file gave both', async () => {
      const { createItems } = await nameFrom({
        name: { es: 'Leche entera', en: 'Whole milk' },
      });

      expect(createItems).toHaveBeenCalledWith([
        expect.objectContaining({
          name: { es: 'Leche entera', en: 'Whole milk' },
        }),
      ]);
    });

    it('refuses a file that names nothing for a chain that prints Spanish', async () => {
      // The fallback is the printed string under the language the chain
      // prints in, which is Spanish here, so the product would have no
      // English name. The file has to state one (plan 0184).
      const { result, createItems } = await nameFrom({});

      expect(result.results[0].error?.code).toBe(
        BulkOperationErrorCode.NAME_EN_MISSING
      );
      expect(createItems).not.toHaveBeenCalled();
    });

    it('refuses the file when nothing names the product', async () => {
      // A refusal here lands nothing at all, which is this route's whole point:
      // the throw happens before `createItems`, so no product exists to orphan.
      const { result, createItems } = await nameFrom(
        {},
        { rows: [entry({ name: '' })] }
      );

      expect(result.applied).toBe(false);
      expect(createItems).not.toHaveBeenCalled();
    });

    it('refuses the file when the chain names no language it prints in', async () => {
      const { result, createItems } = await nameFrom({}, { adapterKey: null });

      expect(result.applied).toBe(false);
      expect(createItems).not.toHaveBeenCalled();
    });
  });

  it('refuses the whole file for one stale expect, and writes nothing anywhere', async () => {
    const rows = [entry(), entry({ id: 'e-2', externalId: '4242' })];
    const { service, saved, createItems, writeAvailability } = build({ rows });

    const result = await service.applyDecisions(
      request([
        {
          op: 'createItem',
          entryId: 'e-1',
          ref: 'milk',
          item: { name: BOTH },
          expect: expectFresh,
        },
        {
          op: 'accept',
          entryId: 'e-2',
          itemId: 'item-9',
          // The row was observed again after the decision was made about it.
          expect: {
            status: SourceEntryStatus.UNRESOLVED,
            lastSeenAt: '2026-09-01T00:00:00.000Z',
          },
        },
      ])
    );

    expect(result.applied).toBe(false);
    expect(result.failedStep).toBe('VALIDATE');
    expect(saved).toEqual([]);
    // Step two never ran, so the catalog holds nothing this file created.
    expect(createItems).not.toHaveBeenCalled();
    // Nor step four: a refused file states no availability either (plan 0182).
    expect(writeAvailability).not.toHaveBeenCalled();
    expect(result.results[0].error).toBeNull();
    expect(result.results[0].applied).toBe(false);
    expect(result.results[1].error?.code).toBe(
      BulkOperationErrorCode.EXPECT_MISMATCH
    );
  });

  describe('an expect may carry what the row says (plan 0277)', () => {
    /** The default row's content, as the queue view prints it. */
    const observed: SourceEntryObserved = {
      name: 'Leche semidesnatada Hacendado',
      brand: 'Hacendado',
      ean: null,
      sizeFormat: '1 L',
      unitSize: 1,
      sizeUnit: null,
      packCount: null,
      soldByWeight: false,
      approxWeight: null,
      packaging: null,
    };
    const LATER = new Date('2026-09-17T09:00:00.000Z');

    function accept(
      expectation: SourceEntryDecisionOperation['expect'],
      entryId = 'e-1'
    ): SourceEntryDecisionOperation {
      return { op: 'accept', entryId, itemId: 'i-1', expect: expectation };
    }

    it('applies a decision on a row a later walk saw again, when it says the same', async () => {
      const rows = [entry({ lastSeenAt: LATER, lastRunId: 'run-tuesday' })];
      const { service, saved } = build({ rows });

      const result = await service.applyDecisions(
        request([accept({ status: SourceEntryStatus.UNRESOLVED, observed })])
      );

      expect(result.applied).toBe(true);
      expect(saved.map((row) => row.id)).toEqual(['e-1']);
    });

    it('refuses a row whose size text moved, naming the field and both values', async () => {
      const rows = [entry({ sizeFormat: '900 ml' })];
      const { service, saved, createItems } = build({ rows });

      const result = await service.applyDecisions(
        request([accept({ status: SourceEntryStatus.UNRESOLVED, observed })])
      );

      expect(result.applied).toBe(false);
      expect(result.failedStep).toBe('VALIDATE');
      expect(result.results[0].error).toEqual({
        code: BulkOperationErrorCode.EXPECT_MISMATCH,
        detail:
          'Source entry e-1 says something else now: sizeFormat was "1 L", ' +
          'is "900 ml".',
      });
      expect(saved).toEqual([]);
      expect(createItems).not.toHaveBeenCalled();
    });

    it('names every field that moved in one detail', async () => {
      const rows = [
        entry({ ean: '8410000000000', name: 'Leche entera Hacendado' }),
      ];
      const { service, saved } = build({ rows });

      const result = await service.applyDecisions(
        request([accept({ status: SourceEntryStatus.UNRESOLVED, observed })])
      );

      expect(result.failedStep).toBe('VALIDATE');
      expect(result.results[0].error?.code).toBe(
        BulkOperationErrorCode.EXPECT_MISMATCH
      );
      expect(result.results[0].error?.detail).toBe(
        'Source entry e-1 says something else now: ' +
          'name was "Leche semidesnatada Hacendado", is "Leche entera Hacendado"; ' +
          'ean was null, is "8410000000000".'
      );
      expect(saved).toEqual([]);
    });

    it('compares a numeric column as a number, so "53.0000" equals 53', async () => {
      const rows = [
        entry({ unitSize: '53.0000' as unknown as number, sizeFormat: '53 g' }),
      ];
      const { service } = build({ rows });

      const result = await service.applyDecisions(
        request([
          accept({
            status: SourceEntryStatus.UNRESOLVED,
            observed: { ...observed, unitSize: 53, sizeFormat: '53 g' },
          }),
        ])
      );

      expect(result.applied).toBe(true);
    });

    it('compares approxWeight as a number, so "250.5000" equals 250.5', async () => {
      // A piece sold by the kilo with a weight about it: the column is
      // numeric(12,4), so Postgres hands it back as a string with four places.
      const rows = [
        entry({
          unitSize: null,
          sizeFormat: null,
          soldByWeight: true,
          approxWeight: '250.5000' as unknown as number,
        }),
      ];
      const { service, saved } = build({ rows });

      const result = await service.applyDecisions(
        request([
          accept({
            status: SourceEntryStatus.UNRESOLVED,
            observed: {
              ...observed,
              unitSize: null,
              sizeFormat: null,
              soldByWeight: true,
              approxWeight: 250.5,
            },
          }),
        ])
      );

      expect(result.applied).toBe(true);
      expect(saved.map((row) => row.id)).toEqual(['e-1']);
    });

    it('refuses an operation with no expect at all, before it reads a row', async () => {
      const { service, manager } = build();

      const result = await service.applyDecisions(
        request([
          accept(
            undefined as unknown as SourceEntryDecisionOperation['expect']
          ),
        ])
      );

      expect(result.applied).toBe(false);
      expect(result.failedStep).toBe('VALIDATE');
      expect(result.results[0].error?.code).toBe(
        BulkOperationErrorCode.MALFORMED_OPERATION
      );
      expect(manager.transaction).not.toHaveBeenCalled();
    });

    it('refuses a row whose packaging alone changed, naming packaging (decision 154a)', async () => {
      // The matcher tells a can from a bottle of one name and size by the
      // container, so a decision made on "lata" does not hold for "botella".
      const rows = [entry({ packaging: 'botella' })];
      const { service, saved } = build({ rows });

      const result = await service.applyDecisions(
        request([
          accept({
            status: SourceEntryStatus.UNRESOLVED,
            observed: { ...observed, packaging: 'lata' },
          }),
        ])
      );

      expect(result.applied).toBe(false);
      expect(result.failedStep).toBe('VALIDATE');
      expect(result.results[0].error).toEqual({
        code: BulkOperationErrorCode.EXPECT_MISMATCH,
        detail:
          'Source entry e-1 says something else now: packaging was "lata", ' +
          'is "botella".',
      });
      expect(saved).toEqual([]);
    });

    it('refuses a row that gained a packaging the decision saw as null', async () => {
      const rows = [entry({ packaging: 'Brik' })];
      const { service, saved } = build({ rows });

      const result = await service.applyDecisions(
        request([accept({ status: SourceEntryStatus.UNRESOLVED, observed })])
      );

      expect(result.results[0].error?.detail).toBe(
        'Source entry e-1 says something else now: packaging was null, ' +
          'is "Brik".'
      );
      expect(saved).toEqual([]);
    });

    it('holds both when both are present', async () => {
      // A moved lastSeenAt refuses, however the content agrees.
      const seenAgain = build({ rows: [entry({ lastSeenAt: LATER })] });
      const both = await seenAgain.service.applyDecisions(
        request([accept({ ...expectFresh, observed })])
      );
      expect(both.failedStep).toBe('VALIDATE');
      expect(both.results[0].error?.code).toBe(
        BulkOperationErrorCode.EXPECT_MISMATCH
      );

      // An equal lastSeenAt does not excuse a field that moved.
      const moved = build({ rows: [entry({ brand: 'Pascual' })] });
      const result = await moved.service.applyDecisions(
        request([accept({ ...expectFresh, observed })])
      );
      expect(result.failedStep).toBe('VALIDATE');
      expect(result.results[0].error?.detail).toContain(
        'brand was "Hacendado", is "Pascual"'
      );
    });

    it('refuses an operation that expects neither, before it reads a row', async () => {
      const { service, manager } = build();

      const result = await service.applyDecisions(
        request([accept({ status: SourceEntryStatus.UNRESOLVED })])
      );

      expect(result.failedStep).toBe('VALIDATE');
      expect(result.results[0].error?.code).toBe(
        BulkOperationErrorCode.MALFORMED_OPERATION
      );
      expect(manager.transaction).not.toHaveBeenCalled();
    });

    it('refuses at BIND a row that changed while the products were created, and deletes them', async () => {
      const row = entry();
      // Step two is where a walk can rewrite the row: step one's lock is gone
      // and step three's is not taken yet.
      const createItems = jest.fn(async (inputs: unknown[]) => {
        row.sizeFormat = '900 ml';
        return {
          items: inputs.map((_input, index) => item(`item-new-${index + 1}`)),
        };
      });
      const { service, saved, deleteItem, write } = build({
        rows: [row],
        createItems,
      });

      const result = await service.applyDecisions(
        request([
          {
            op: 'createItem',
            entryId: 'e-1',
            ref: 'milk',
            item: { name: BOTH },
            expect: { status: SourceEntryStatus.UNRESOLVED, observed },
          },
        ])
      );

      expect(result.applied).toBe(false);
      expect(result.failedStep).toBe('BIND');
      expect(result.results[0].error?.code).toBe(
        BulkOperationErrorCode.EXPECT_MISMATCH
      );
      expect(deleteItem.mock.calls.map((call) => call[0])).toEqual([
        'item-new-1',
      ]);
      expect(saved).toEqual([]);
      expect(write).not.toHaveBeenCalled();
    });
  });

  it('refuses a row somebody else has already decided', async () => {
    const rows = [entry({ status: SourceEntryStatus.ACTIVE, itemId: 'i-9' })];
    const { service, saved } = build({ rows });

    const result = await service.applyDecisions(
      request([
        { op: 'accept', entryId: 'e-1', itemId: 'i-1', expect: expectFresh },
      ])
    );

    expect(result.applied).toBe(false);
    expect(result.results[0].error?.code).toBe(
      BulkOperationErrorCode.NOT_PENDING
    );
    expect(saved).toEqual([]);
  });

  it('refuses a file that contradicts itself, before it reads a row', async () => {
    const { service, manager } = build();

    const result = await service.applyDecisions(
      request([
        { op: 'accept', entryId: 'e-1', itemId: 'i-1', expect: expectFresh },
        // The same row decided twice, and an accept naming both alternatives.
        {
          op: 'accept',
          entryId: 'e-1',
          itemId: 'i-2',
          itemRef: 'milk',
          expect: expectFresh,
        },
      ])
    );

    expect(result.applied).toBe(false);
    expect(result.failedStep).toBe('VALIDATE');
    expect(result.results[1].error?.code).toBe(
      BulkOperationErrorCode.DUPLICATE_SUBJECT
    );
    expect(manager.transaction).not.toHaveBeenCalled();
  });

  it('refuses an accept naming a product no operation of the file creates', async () => {
    const { service } = build();

    const result = await service.applyDecisions(
      request([
        {
          op: 'accept',
          entryId: 'e-1',
          itemRef: 'ghost',
          expect: expectFresh,
        },
      ])
    );

    expect(result.results[0].error?.code).toBe(
      BulkOperationErrorCode.UNKNOWN_REFERENCE
    );
  });

  it('deletes the products it created when the bind fails, and names what would not go', async () => {
    const rows = [entry(), entry({ id: 'e-2', externalId: '4242' })];
    const { service, deleteItem, write } = build({
      rows,
      failSaveOf: 'e-2',
    });

    const result = await service.applyDecisions(
      request([
        {
          op: 'createItem',
          entryId: 'e-1',
          ref: 'milk',
          item: { name: BOTH },
          expect: expectFresh,
        },
        {
          op: 'createItem',
          entryId: 'e-2',
          ref: 'bread',
          item: { name: BOTH },
          expect: expectFresh,
        },
      ])
    );

    expect(result.applied).toBe(false);
    expect(result.failedStep).toBe('BIND');
    expect(deleteItem.mock.calls.map((call) => call[0])).toEqual([
      'item-new-1',
      'item-new-2',
    ]);
    expect(result.orphanedItemIds).toEqual([]);
    // Nothing was bound, so nothing may have written a price.
    expect(write).not.toHaveBeenCalled();
  });

  it('reports the products a failed cleanup left behind rather than swallowing them', async () => {
    const { service, deleteItem } = build({
      failSaveOf: 'e-1',
      failDelete: true,
    });

    const result = await service.applyDecisions(
      request([
        {
          op: 'createItem',
          entryId: 'e-1',
          ref: 'milk',
          item: { name: BOTH },
          expect: expectFresh,
        },
      ])
    );

    expect(result.applied).toBe(false);
    expect(deleteItem).toHaveBeenCalledTimes(1);
    expect(result.orphanedItemIds).toEqual(['item-new-1']);
  });

  describe('a row whose size is in doubt (plan 0249)', () => {
    const doubted = () =>
      entry({
        unitSize: 1,
        sizeUnit: UnitOfMeasure.LITER,
        sizeDoubtImplied: 100,
        sizeDoubtRatio: 0.1,
        sizeDoubtRunId: 'run-monday',
      });
    const named = { name: { es: 'Leche entera', en: 'Whole milk' } };

    it('refuses a create that names no size on its own operation, with both sizes', async () => {
      const { service, createItems, saved } = build({ rows: [doubted()] });

      const result = await service.applyDecisions(
        request([
          {
            op: 'createItem',
            entryId: 'e-1',
            ref: 'milk',
            item: named,
            expect: expectFresh,
          },
        ])
      );

      expect(result.applied).toBe(false);
      expect(result.failedStep).toBe('VALIDATE');
      expect(result.results[0].error).toEqual({
        code: BulkOperationErrorCode.MALFORMED_OPERATION,
        detail: expect.stringMatching(
          /"milk".*states 1 LITER.*imply 0\.1 LITER/
        ),
      });
      expect(createItems).not.toHaveBeenCalled();
      expect(saved).toHaveLength(0);
    });

    it('creates with the size the operation names', async () => {
      const { service, createItems } = build({ rows: [doubted()] });

      const result = await service.applyDecisions(
        request([
          {
            op: 'createItem',
            entryId: 'e-1',
            ref: 'milk',
            item: {
              ...named,
              unitSize: 100,
              defaultUnit: UnitOfMeasure.MILLILITER,
            },
            expect: expectFresh,
          },
        ])
      );

      expect(result.applied).toBe(true);
      expect(createItems).toHaveBeenCalled();
    });
  });

  describe('the photo a bound row states (plan 0198)', () => {
    const PHOTO = 'https://prod-mercadona.imgix.net/images/4241.jpg';
    const decide = [
      { op: 'accept', entryId: 'e-1', itemId: 'i-1', expect: expectFresh },
      { op: 'accept', entryId: 'e-2', itemId: 'i-2', expect: expectFresh },
    ] as const;
    const rows = () => [
      entry({ imageUrl: PHOTO }),
      // A row that states no photo sends nothing.
      entry({ id: 'e-2', externalId: '4242' }),
    ];

    it('sends one link message for the file, with the bound rows that state a photo', async () => {
      const { service, linkItemImages, createItems } = build({ rows: rows() });

      const result = await service.applyDecisions(request([...decide]));

      expect(result.applied).toBe(true);
      expect(linkItemImages).toHaveBeenCalledTimes(1);
      expect(linkItemImages).toHaveBeenCalledWith([
        {
          sourceEntryId: 'e-1',
          itemId: 'i-1',
          supermarketId: CHAIN,
          url: PHOTO,
          runId: 'run-monday',
        },
      ]);
      expect(result.priceSkips).toEqual([]);
      expect(createItems).not.toHaveBeenCalled();
    });

    it('creates a product with no photo of its own, whatever the row states', async () => {
      const { service, createItems, linkItemImages } = build({
        rows: [entry({ imageUrl: PHOTO })],
      });

      await service.applyDecisions(
        request([
          {
            op: 'createItem',
            entryId: 'e-1',
            ref: 'milk',
            item: { name: { es: 'Leche', en: 'Milk' } },
            expect: expectFresh,
          },
        ])
      );

      expect(createItems.mock.calls[0][0][0].imageUrl).toBeNull();
      expect(linkItemImages).toHaveBeenCalledTimes(1);
    });

    it('leaves every bind standing when the link message fails, and names the rows', async () => {
      const { service, linkItemImages, saved } = build({ rows: rows() });
      linkItemImages.mockRejectedValueOnce(new Error('catalog is away'));

      const result = await service.applyDecisions(request([...decide]));

      expect(result.applied).toBe(true);
      expect(saved).toHaveLength(2);
      expect(result.priceSkips).toEqual([
        {
          entryId: 'e-1',
          itemId: 'i-1',
          reason: 'Photo link: catalog is away',
        },
      ]);
    });

    it('names a link catalog would not save', async () => {
      const { service, linkItemImages } = build({ rows: rows() });
      linkItemImages.mockResolvedValueOnce({
        linked: 0,
        moved: 0,
        unchanged: 0,
        rejected: [{ sourceEntryId: 'e-1', reason: 'NOT_HTTPS' }],
      });

      const result = await service.applyDecisions(request([...decide]));

      expect(result.priceSkips).toEqual([
        {
          entryId: 'e-1',
          itemId: 'i-1',
          reason: 'Photo link: catalog did not save it (NOT_HTTPS).',
        },
      ]);
    });
  });

  it('skips only the failing row when a price write fails, and leaves its bind standing', async () => {
    const rows = [entry(), entry({ id: 'e-2', externalId: '4242' })];
    const { service, saved } = build({ rows, failPricesOf: ['e-1'] });

    const result = await service.applyDecisions(
      request([
        { op: 'accept', entryId: 'e-1', itemId: 'i-1', expect: expectFresh },
        { op: 'accept', entryId: 'e-2', itemId: 'i-2', expect: expectFresh },
      ])
    );

    // Step four is the one place this is not atomic, decided in review: prices
    // are recoverable and a cross service rollback is not worth a saga.
    expect(result.applied).toBe(true);
    expect(saved).toHaveLength(2);
    expect(result.results[0].applied).toBe(true);
    expect(result.results[0].pricesWritten).toBe(0);
    expect(result.results[1].pricesWritten).toBe(1);
    // Named once, in a list of its own, so a caller reads "these rows are bound
    // and still want their prices" rather than scanning every outcome.
    expect(result.priceSkips).toEqual([
      { entryId: 'e-1', itemId: 'i-1', reason: 'scope is gone' },
    ]);
  });

  /**
   * Plan 0191, decision 2A, reaches this route through the writer it shares
   * with the one row routes. The route itself is unchanged: the bind stands,
   * and a price that was not written is named where every such price is.
   */
  it('names a price the writer withheld because another row states another amount', async () => {
    const { service } = build({
      rows: [entry()],
      withheldFor: {
        'e-1': [
          { entryId: 'e-1', priceScopeId: 'scope-1', otherEntryIds: ['e-9'] },
        ],
      },
    });

    const result = await service.applyDecisions(
      request([
        { op: 'accept', entryId: 'e-1', itemId: 'i-1', expect: expectFresh },
      ])
    );

    expect(result.applied).toBe(true);
    expect(result.results[0].applied).toBe(true);
    expect(result.priceSkips).toEqual([
      {
        entryId: 'e-1',
        itemId: 'i-1',
        reason: expect.stringMatching(/scope-1.*e-9.*another amount/),
      },
    ]);
  });

  describe('the availability the bound rows are owed (plan 0182)', () => {
    const twoRows = () => [entry(), entry({ id: 'e-2', externalId: '4242' })];
    const twoAccepts = () =>
      request([
        { op: 'accept', entryId: 'e-1', itemId: 'i-1', expect: expectFresh },
        { op: 'accept', entryId: 'e-2', itemId: 'i-2', expect: expectFresh },
      ]);

    it('writes it once for the whole file, after every price, with the rows as bound', async () => {
      const { service, write, writeAvailability } = build({ rows: twoRows() });

      const result = await service.applyDecisions(twoAccepts());

      expect(result.applied).toBe(true);
      // One pass and not one per row: a DEZA row has no price and up to ten
      // shops, and a thousand of them a row at a time outlasts the route.
      expect(writeAvailability).toHaveBeenCalledTimes(1);
      const [bound] = writeAvailability.mock.calls[0];
      expect(bound.map((row) => [row.id, row.itemId])).toEqual([
        ['e-1', 'i-1'],
        ['e-2', 'i-2'],
      ]);
      // The rule the prices follow in this route: after the bind, in step four.
      expect(Math.max(...write.mock.invocationCallOrder)).toBeLessThan(
        writeAvailability.mock.invocationCallOrder[0]
      );
      expect(result.priceSkips).toEqual([]);
    });

    it('leaves every bind standing when it fails, and names the rows', async () => {
      const { service, saved } = build({
        rows: twoRows(),
        failAvailability: true,
      });

      const result = await service.applyDecisions(twoAccepts());

      expect(result.applied).toBe(true);
      expect(saved).toHaveLength(2);
      expect(result.results.map((outcome) => outcome.applied)).toEqual([
        true,
        true,
      ]);
      // The prices landed, and the answer still says so.
      expect(result.results.map((outcome) => outcome.pricesWritten)).toEqual([
        1, 1,
      ]);
      expect(result.priceSkips).toEqual([
        {
          entryId: 'e-1',
          itemId: 'i-1',
          reason: 'Availability: catalog is away',
        },
        {
          entryId: 'e-2',
          itemId: 'i-2',
          reason: 'Availability: catalog is away',
        },
      ]);
    });

    it('names a row once when its prices and the availability both fail', async () => {
      const { service } = build({
        rows: twoRows(),
        failPricesOf: ['e-1'],
        failAvailability: true,
      });

      const result = await service.applyDecisions(twoAccepts());

      expect(result.priceSkips).toEqual([
        { entryId: 'e-1', itemId: 'i-1', reason: 'scope is gone' },
        {
          entryId: 'e-2',
          itemId: 'i-2',
          reason: 'Availability: catalog is away',
        },
      ]);
    });
  });

  it('refuses a create whose barcode catalog holds, naming the row and the product', async () => {
    const rows = [entry(), entry({ id: 'e-2', externalId: '4242' })];
    const { service, saved, createItems } = build({
      rows,
      takenEans: { '8480000123459': 'item-held' },
    });

    const result = await service.applyDecisions(
      request([
        {
          op: 'createItem',
          entryId: 'e-1',
          ref: 'milk',
          item: { name: BOTH, ean: '8480000123459' },
          expect: expectFresh,
        },
        {
          op: 'createItem',
          entryId: 'e-2',
          ref: 'cream',
          item: { name: BOTH, ean: '8480000999993' },
          expect: expectFresh,
        },
      ])
    );

    expect(result.applied).toBe(false);
    expect(result.failedStep).toBe('VALIDATE');
    expect(result.results[0].error).toEqual({
      code: BulkOperationErrorCode.ALREADY_TAKEN,
      detail: expect.stringContaining(
        'Catalog already holds an item with EAN 8480000123459 (item-held)'
      ),
    });
    expect(result.results[1].error).toBeNull();
    expect(createItems).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
  });

  it('asks catalog about the barcode the row printed when the file names none', async () => {
    const { service, findItemsByEans } = build({
      rows: [entry({ ean: '8480000123459' })],
      takenEans: { '8480000123459': 'item-held' },
    });

    const result = await service.applyDecisions(
      request([
        {
          op: 'createItem',
          entryId: 'e-1',
          ref: 'milk',
          item: { name: BOTH },
          expect: expectFresh,
        },
      ])
    );

    expect(findItemsByEans).toHaveBeenCalledWith(['8480000123459']);
    expect(result.results[0].error?.code).toBe(
      BulkOperationErrorCode.ALREADY_TAKEN
    );
  });

  // One request per barcode made a file of a thousand products outlast the
  // gateway's route timeout, so the whole file is one question.
  it('asks catalog about every barcode of the file in one request', async () => {
    const rows = [
      entry(),
      entry({ id: 'e-2', externalId: '4242' }),
      entry({ id: 'e-3', externalId: '4243' }),
    ];
    const { service, findItemsByEans } = build({
      rows,
      takenEans: { '8480000999993': 'item-held' },
    });

    const result = await service.applyDecisions(
      request([
        {
          op: 'createItem',
          entryId: 'e-1',
          ref: 'milk',
          item: { name: BOTH, ean: '8480000123459' },
          expect: expectFresh,
        },
        {
          op: 'createItem',
          entryId: 'e-2',
          ref: 'cream',
          item: { name: BOTH, ean: '8480000999993' },
          expect: expectFresh,
        },
        {
          op: 'createItem',
          entryId: 'e-3',
          ref: 'butter',
          item: { name: BOTH, ean: '8480000123459' },
          expect: expectFresh,
        },
      ])
    );

    expect(findItemsByEans).toHaveBeenCalledTimes(1);
    expect(findItemsByEans).toHaveBeenCalledWith([
      '8480000123459',
      '8480000999993',
    ]);
    expect(result.results[0].error).toBeNull();
    expect(result.results[1].error?.code).toBe(
      BulkOperationErrorCode.ALREADY_TAKEN
    );
  });

  /**
   * Plan 0184: a product holds a real barcode or none, and the row keeps what
   * the chain printed.
   */
  describe('the EAN a created product gets (plan 0184)', () => {
    async function createdFrom(
      row: Partial<SourceCatalogEntry>,
      item: Record<string, unknown> = {}
    ) {
      const built = build({ rows: [entry(row)] });
      const result = await built.service.applyDecisions(
        request([
          {
            op: 'createItem',
            entryId: 'e-1',
            ref: 'cheese',
            item: { name: BOTH, ...item },
            expect: expectFresh,
          },
        ])
      );
      return { ...built, result };
    }

    it('creates a product with a null EAN from a row whose EAN starts with 2, and the row keeps its code', async () => {
      const { result, createItems, saved, findItemsByEans } = await createdFrom(
        { ean: '2204500000000' }
      );

      expect(result.applied).toBe(true);
      expect(createItems).toHaveBeenCalledWith([
        expect.objectContaining({ ean: null }),
      ]);
      // The row is the chain's own record: the matcher and the approximate
      // weight work both read the code it printed.
      expect(saved[0].ean).toBe('2204500000000');
      expect(saved[0].status).toBe(SourceEntryStatus.ACTIVE);
      // Nothing is asked about a code no product will hold.
      expect(findItemsByEans).not.toHaveBeenCalled();
    });

    it('does the same for an in-store code the file itself names', async () => {
      const { createItems } = await createdFrom(
        { ean: null },
        { ean: '2000000000008' }
      );

      expect(createItems).toHaveBeenCalledWith([
        expect.objectContaining({ ean: null }),
      ]);
    });

    it.each([
      ['an 11 digit code', '84100100012'],
      ['a wrong check digit', '8480000123456'],
    ])('creates a product with a null EAN from %s', async (_what, ean) => {
      const { createItems, saved } = await createdFrom({ ean });

      expect(createItems).toHaveBeenCalledWith([
        expect.objectContaining({ ean: null }),
      ]);
      expect(saved[0].ean).toBe(ean);
    });

    it('writes a real barcode as it is', async () => {
      const { createItems } = await createdFrom({ ean: '8480000123459' });

      expect(createItems).toHaveBeenCalledWith([
        expect.objectContaining({ ean: '8480000123459' }),
      ]);
    });
  });

  /**
   * Every decision is `MANUAL` (plan 0184, Target state 7, which was not
   * built). `unbindSharedEans` reopens an `ACTIVE` row stamped `EAN` when a
   * second row of the chain prints the same barcode, and it skips `MANUAL`
   * rows, so the stamp is what keeps a run from undoing a person's decision.
   */
  describe('what a bound row says matched it (plan 0184)', () => {
    it('stamps MANUAL on an accept, also when the product holds the row’s own real barcode', async () => {
      const { service, saved, teachItemEans } = build({
        rows: [entry({ ean: '8480000123459' })],
        takenEans: { '8480000123459': 'item-held' },
      });

      const result = await service.applyDecisions(
        request([
          {
            op: 'accept',
            entryId: 'e-1',
            itemId: 'item-held',
            expect: expectFresh,
          },
        ])
      );

      expect(result.applied).toBe(true);
      expect(saved[0].matchedBy).toBe(ItemSourceMatch.MANUAL);
      expect(saved[0].confidence).toBe(1);
      // The stamp does not depend on who holds the barcode. The file does
      // ask catalog who holds it since plan 0185, and the product that
      // already holds it is taught nothing.
      expect(teachItemEans).not.toHaveBeenCalled();
    });

    it('stamps MANUAL on an accept onto a product with no EAN, and for a row with an in-store code', async () => {
      const rows = [
        entry({ ean: '8480000123459' }),
        entry({ id: 'e-2', externalId: '4242', ean: '2204500000000' }),
      ];
      const { service, saved } = build({ rows });

      await service.applyDecisions(
        request([
          {
            op: 'accept',
            entryId: 'e-1',
            itemId: 'item-with-no-ean',
            expect: expectFresh,
          },
          {
            op: 'accept',
            entryId: 'e-2',
            itemId: 'item-with-no-ean',
            expect: expectFresh,
          },
        ])
      );

      expect(saved.map((row) => row.matchedBy)).toEqual([
        ItemSourceMatch.MANUAL,
        ItemSourceMatch.MANUAL,
      ]);
    });

    it('stamps MANUAL on a created product’s own row and on a second row with the same barcode', async () => {
      const rows = [
        entry({ ean: '8480000123459' }),
        entry({ id: 'e-2', externalId: '4242', ean: '8480000123459' }),
        entry({ id: 'e-3', externalId: '4243', ean: null }),
      ];
      // Catalog answers the product as it stored it, barcode included.
      const createItems = jest.fn(async (inputs: { ean: string | null }[]) => ({
        items: inputs.map((input, index) => ({
          ...item(`item-new-${index + 1}`),
          ean: input.ean,
        })),
      }));
      const { service, saved } = build({ rows, createItems });

      await service.applyDecisions(
        request([
          {
            op: 'createItem',
            entryId: 'e-1',
            ref: 'milk',
            item: { name: BOTH },
            expect: expectFresh,
          },
          {
            op: 'accept',
            entryId: 'e-2',
            itemRef: 'milk',
            expect: expectFresh,
          },
          {
            op: 'accept',
            entryId: 'e-3',
            itemRef: 'milk',
            expect: expectFresh,
          },
        ])
      );

      expect(createItems).toHaveBeenCalledWith([
        expect.objectContaining({ ean: '8480000123459' }),
      ]);
      expect(saved.map((row) => row.matchedBy)).toEqual([
        ItemSourceMatch.MANUAL,
        ItemSourceMatch.MANUAL,
        ItemSourceMatch.MANUAL,
      ]);
    });
  });

  /**
   * A NATS error arrives as the problem object catalog's filter built, not as
   * an `Error`, and used to reach the operator as "[object Object]" (plan
   * 0158). Catalog's 409 is now only the backstop for a barcode taken between
   * the check and the write, and its sentence is what the answer carries.
   */
  it('binds nothing when the products could not be created, and says why', async () => {
    const createItems = jest.fn(async () => {
      throw {
        type: 'https://errors.luna-shopper-backend/conflict',
        title: 'conflict',
        status: 409,
        code: 'conflict',
        detail:
          'A product of this batch carries EAN 8480000123459, which the ' +
          'catalog already holds, so none of them were created.',
        message: 'That conflicts with the current state.',
        correlationId: 'c-1',
      };
    });
    const { service, saved } = build({ createItems });

    const result = await service.applyDecisions(
      request([
        {
          op: 'createItem',
          entryId: 'e-1',
          ref: 'milk',
          item: { name: BOTH },
          expect: expectFresh,
        },
      ])
    );

    expect(result.applied).toBe(false);
    expect(result.failedStep).toBe('CREATE_ITEMS');
    expect(result.error).toContain('EAN 8480000123459');
    expect(result.error).not.toContain('[object Object]');
    expect(saved).toEqual([]);
  });
});
