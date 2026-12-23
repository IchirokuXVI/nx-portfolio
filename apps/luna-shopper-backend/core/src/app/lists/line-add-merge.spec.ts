import {
  LINE_ADD_CHOICE_MAX,
  LINE_QUANTITY_MAX,
  LineApprovalStatus,
  LineItemSource,
  ListPermission,
  MembershipStatus,
  RealtimeEvent,
  SettlementOutcome,
  UnitOfMeasure,
  ZoneRole,
  type LineAddNeedsChoiceDetails,
  type LineUnit,
  type LineView,
  type PieceEstimate,
  type ProductSizing,
} from '@portfolio/luna-shopper/contracts';
import {
  ConflictException,
  ERROR_CODES,
  ForbiddenException,
  LINE_UNIT_DIFFERS_ADD_VARIANT,
  LineAddNeedsChoiceException,
  LineCategoryTakenException,
  LineUnitDiffersException,
  NotFoundException,
  ValidationException,
} from '@portfolio/luna-shopper/platform';
import type { DataSource, EntityManager } from 'typeorm';
import { fakeBasketAnnouncer } from '../baskets/basket-announcer.fake';
import { fakeLineClaims } from '../baskets/line-claims.fake';
import type { ListAccess, ShoppingList } from '../entities';
import {
  LineSettlement,
  ListLine,
  ListLineGroupRemoval,
  ListLineItem,
} from '../entities';
import type { CoreEventsPublisher } from '../events/core-events.publisher';
import { ZoneAuthzService } from '../zones/zone-authz.service';
import { fakeLineChanges } from './changes/line-change.fake';
import { itemSetHash } from './item-set-hash';
import { fakeGroupRemovals, fakeLineItems } from './line-items.fake';
import { LineMergeService } from './line-merge.service';
import { fakeLineSettlements } from './line-settlements.fake';
import { LineService } from './line.service';
import { ListAccessService } from './list-access.service';

/**
 * Plan 0139 gave this service a basket announcer, and the last describe in this
 * file is what it announces. Fresh per test, because the assertions there are
 * about how many announcements one write makes.
 */
let announcer = fakeBasketAnnouncer();
beforeEach(() => {
  announcer = fakeBasketAnnouncer();
});

/**
 * A zone list holds one line per name and product combination (plan 0091, and
 * the rule under "a name shared by two products is two lines" below).
 *
 * Somebody types "Milk" into a list that already has a Milk and the list gets a
 * second one, from the list page, from the assistant and from a basket sending a
 * line home. The household then has two quantities, two histories and two things
 * to delete for one thing they buy. So an add of a name the list already carries
 * raises that line and creates nothing.
 *
 * Two halves are asserted here and they are equally load bearing: **which line an
 * add lands on**, which is the fold and the rejected line it skips, and **what a
 * merge is allowed to change**, which is the quantity and nothing else. The
 * second is where the plan spends its argument, because a merge that also wrote
 * the request's products or reopened the line's approval would be a change
 * nobody asked for, made on the strength of a name.
 *
 * The one thing this file cannot prove is that two adds in the same second
 * produce one line, because a mocked repository has no row to lock. That is
 * `line-quantity-delta.integration.spec.ts`, against real Postgres.
 */

const LIST_ID = 'l1';
const ZONE_ID = 'z1';
const ADDER = 'u-adder';
const AUTHOR = 'u-author';

/** Two products that share the name "Milk", and two groups a line may follow. */
const WHOLE = '3f1a0c5e-2b7d-4a6f-8c91-000000000001';
const OAT = '3f1a0c5e-2b7d-4a6f-8c91-000000000002';
const GROUP = '7c2b4d1a-8e35-4f90-b6a2-1d4c7e9b0f52';
const OTHER_GROUP = '7c2b4d1a-8e35-4f90-b6a2-1d4c7e9b0f53';

/** A caller the quantity route lets change an approved line (plan 0300). */
const DECIDER = [
  ListPermission.READ,
  ListPermission.WRITE,
  ListPermission.DECIDE,
];

/**
 * Line ids that `intoLineId` names (plan 0228), as uuids, because core refuses
 * any other shape before it reads.
 */
const WHOLE_LINE = '5d8e2a14-6c3b-4f71-9a0e-00000000000a';
const OAT_LINE = '5d8e2a14-6c3b-4f71-9a0e-00000000000b';
const ELSEWHERE_LINE = '5d8e2a14-6c3b-4f71-9a0e-00000000000c';
const REJECTED_LINE = '5d8e2a14-6c3b-4f71-9a0e-00000000000d';
const GONE_LINE = '5d8e2a14-6c3b-4f71-9a0e-00000000000e';

interface Seed {
  id: string;
  content: string;
  quantity?: number;
  /**
   * Its place on the list, 1 at the top. The harness writes it to `position`
   * and turns it into a `joinedAt`, a lower place a newer join, so these specs
   * kept their meaning when the list's order became `joinedAt` (backend plan
   * 0296, target 7): the line that was first by position is first on the list.
   */
  position?: number;
  approvalStatus?: LineApprovalStatus;
  productGroupId?: string | null;
  /** The flag of plan 0207. Named when absent, as the column defaults. */
  named?: boolean;
  /** Another list's line, which an add to this one must never reach. */
  listId?: string;
  /** What its quantity counts (plan 0246). `UNIT` when absent. */
  unit?: LineUnit;
  /** What one piece of it is (plan 0299). Nothing when absent. */
  pieceEstimate?: PieceEstimate;
  /** The category it stores (plan 0297), none when absent. */
  categoryId?: string | null;
}

/** The `joinedAt` of a seed at this place on the list, 1 at the top. */
function placeJoinedAt(place: number): Date {
  return new Date(Date.parse('2026-01-01T00:00:00.000Z') - place * 1000);
}

interface Harness {
  service: LineService;
  /** The transaction the service opens, for a method that takes its manager. */
  transaction: DataSource['transaction'];
  saved: Partial<ListLine>[];
  events: { event: RealtimeEvent; line: LineView }[];
  items: ReturnType<typeof fakeLineItems>;
  /** The change records the add wrote (plan 0138). */
  recorded: ReturnType<typeof fakeLineChanges>['recorded'];
}

function build(options: {
  /** What the list already holds. */
  holds?: Seed[];
  permissions?: ListPermission[];
  autoApproveLines?: boolean;
  /** Products already on a held line, which a merge must leave alone. */
  products?: { lineId: string; itemId: string; position: number }[];
  /** Purchases already recorded against a held line. */
  settled?: { lineId: string; quantity: number }[];
  /**
   * Lines that a read with no lock still finds and a locked read no longer
   * does, as a delete between the two leaves them.
   */
  goneBeforeLock?: string[];
  /**
   * Lines that the read of a few columns still finds and any whole read of
   * one line no longer does, locked or not, as a delete between them leaves
   * them.
   */
  goneAfterFind?: string[];
  /** What a locked read finds changed since the read that took no lock. */
  changedBeforeLock?: Record<string, Partial<ListLine>>;
  /**
   * The category each of these lines stores on any whole read, locked or not,
   * after the read of a few columns found it with another: an edit between the
   * two, which takes the lock of the line and not of the list.
   */
  recategorized?: Record<string, string | null>;
}): Harness {
  const list = {
    id: LIST_ID,
    zoneId: ZONE_ID,
    name: 'Groceries',
    createdByUserId: AUTHOR,
    autoApproveLines: options.autoApproveLines ?? false,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  } as ShoppingList;

  const held = (options.holds ?? []).map(
    (seed, index) =>
      ({
        id: seed.id,
        listId: seed.listId ?? LIST_ID,
        content: seed.content,
        named: seed.named ?? true,
        quantity: seed.quantity ?? 1,
        unit: seed.unit ?? 'UNIT',
        pieceEstimate: seed.pieceEstimate?.amount ?? null,
        pieceEstimateUnit: seed.pieceEstimate?.unit ?? null,
        // The digest of the products seeded onto the line, as the service
        // stamps it, since it is half of what an add compares.
        itemSetHash: itemSetHash(
          (options.products ?? [])
            .filter((row) => row.lineId === seed.id)
            .map((row) => row.itemId)
        ),
        productGroupId: seed.productGroupId ?? null,
        categoryId: seed.categoryId ?? null,
        position: seed.position ?? index + 1,
        joinedAt: placeJoinedAt(seed.position ?? index + 1),
        approvalStatus: seed.approvalStatus ?? LineApprovalStatus.APPROVED,
        createdByUserId: AUTHOR,
        approvedByUserId:
          (seed.approvalStatus ?? LineApprovalStatus.APPROVED) ===
          LineApprovalStatus.APPROVED
            ? AUTHOR
            : null,
        version: 4,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      }) as ListLine
  );

  const saved: Partial<ListLine>[] = [];
  const events: { event: RealtimeEvent; line: LineView }[] = [];

  const lineRepo = {
    // By id, because a merge reads its target back whole and locked, and more
    // than one line is held in most cases here.
    findOne: async ({
      where,
      lock,
    }: {
      where: { id: string };
      lock?: unknown;
    }) => {
      const found =
        (lock !== undefined && options.goneBeforeLock?.includes(where.id)) ||
        options.goneAfterFind?.includes(where.id)
          ? null
          : (held.find((row) => row.id === where.id) ?? null);
      if (found !== null && lock !== undefined) {
        Object.assign(found, options.changedBeforeLock?.[where.id]);
      }
      const edited = options.recategorized?.[where.id];
      return found && edited !== undefined
        ? { ...found, categoryId: edited }
        : found;
    },
    // What the add folds over to decide whether the name is already on the list.
    // In list order, newest join first, as the query asks for, which is what
    // decides the target when the list already holds two lines of one name.
    // The fit of a row with no product asks for several lists at once (`In`).
    find: async ({
      where,
    }: {
      where: { listId: string | { value: string[] } };
    }) =>
      held
        .filter((row) =>
          typeof where.listId === 'string'
            ? row.listId === where.listId
            : where.listId.value.includes(row.listId)
        )
        .sort(
          (a, b) =>
            b.joinedAt.getTime() - a.joinedAt.getTime() ||
            (a.id < b.id ? 1 : -1)
        )
        .map((row) => ({ ...row })),
    create: (data: Partial<ListLine>) => ({ ...data }),
    // A reorder writes its two columns and reads nothing back (plan 0294).
    update: async () => ({ affected: 1 }),
    save: async (row: Partial<ListLine>) => {
      const stored = {
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-02T00:00:00.000Z'),
        ...row,
        id: row.id ?? `li-new-${saved.length}`,
      } as ListLine;
      saved.push(stored);
      return stored;
    },
    createQueryBuilder: () => {
      const qb = {
        select: () => qb,
        where: () => qb,
        andWhere: () => qb,
        getRawOne: async () => ({
          max: held.reduce((max, row) => Math.max(max, row.position), 0),
        }),
      };
      return qb;
    },
  };

  const memberships = {
    findOne: async () =>
      ({
        id: 'm1',
        zoneId: ZONE_ID,
        userId: ADDER,
        role: ZoneRole.MEMBER,
        status: MembershipStatus.APPROVED,
      }) as never,
  };

  const accessRepo = {
    findOne: async () =>
      ({
        id: 'a1',
        listId: LIST_ID,
        membershipId: 'm1',
        permissions: options.permissions ?? [
          ListPermission.READ,
          ListPermission.WRITE,
        ],
      }) as ListAccess,
  };

  const listAccess = new ListAccessService(
    { findOne: async () => list } as never,
    accessRepo as never,
    lineRepo as never,
    new ZoneAuthzService(memberships as never)
  );

  const items = fakeLineItems(
    (options.products ?? []).map((row) => ({
      ...row,
      source: LineItemSource.USER,
    }))
  );
  const groupRemovals = fakeGroupRemovals();
  const settlements = fakeLineSettlements(
    (options.settled ?? []).map((row, index) => ({
      id: `s${index}`,
      lineId: row.lineId,
      listId: LIST_ID,
      quantity: row.quantity,
      outcome: SettlementOutcome.BOUGHT,
      settledByUserId: AUTHOR,
      settledAt: new Date('2026-01-02T00:00:00.000Z'),
      revertedAt: null,
    }))
  );

  const dataSource = {
    // The covering baskets a raise reads (plan 0276): none here.
    query: async () => [],
    transaction: async <T>(run: (m: EntityManager) => Promise<T>) =>
      run({
        // The covering baskets a raise reads (plan 0276): none here.
        query: async () => [],
        getRepository: (entity: unknown) => {
          if (entity === ListLineGroupRemoval) {
            return groupRemovals.repo;
          }
          if (entity === ListLineItem) {
            return items.repo;
          }
          if (entity === LineSettlement) {
            return settlements.repo;
          }
          if (entity === ListLine) {
            return lineRepo;
          }
          // The list's own row, which the add locks for the length of its
          // transaction so that two adds of one name cannot both create.
          return { findOne: async () => list };
        },
      } as unknown as EntityManager),
  } as unknown as DataSource;

  const publisher = {
    emit: (event: RealtimeEvent, _zoneId: string, payload: LineView) =>
      events.push({ event, line: payload }),
  } as unknown as CoreEventsPublisher;

  const changes = fakeLineChanges();
  const service = new LineService(
    dataSource,
    lineRepo as never,
    items.repo as never,
    groupRemovals.repo as never,
    settlements.repo as never,
    listAccess,
    fakeLineClaims().service,
    publisher,
    {} as never,
    new LineMergeService(changes.recorder),
    // What the add records (plan 0138). A stand in, because this file is about
    // which line an add lands on; the rows it writes are proven against Postgres.
    changes.recorder,
    announcer
  );

  return {
    service,
    transaction: dataSource.transaction,
    saved,
    events,
    items,
    recorded: changes.recorded,
  };
}

function add(
  harness: Harness,
  content: string,
  extra: {
    quantity?: number;
    unit?: LineUnit;
    itemIds?: string[];
    productGroupId?: string;
    named?: boolean;
    askIfAmbiguous?: boolean;
    intoLineId?: string;
    newLine?: boolean;
    sizing?: Record<string, ProductSizing>;
    categoryId?: string | null;
  } = {}
) {
  return harness.service.add({
    userId: ADDER,
    listId: LIST_ID,
    content,
    ...extra,
  });
}

describe('an add states the unit of the line (plan 0246, sections 3.2 and 3.3)', () => {
  it('creates a line in the unit it names, and in UNIT without one', async () => {
    const w = build({});

    const weighed = await add(w, 'Bananas', {
      itemIds: [WHOLE],
      unit: 'GRAM',
      quantity: 1000,
    });
    const counted = await add(w, 'Bread');

    expect(weighed.merged).toBe(false);
    expect(weighed.line).toMatchObject({ unit: 'GRAM', quantity: 1000 });
    expect(counted.line).toMatchObject({ unit: 'UNIT', quantity: 1 });
    expect(w.saved.map((row) => row.unit)).toEqual(['GRAM', 'UNIT']);
  });

  it('creates a free text line in the unit it names, at one step of it (the owner, 2026-11-17)', async () => {
    // A free text line counts in any of the three units, and stores and
    // returns the one it was given. With no quantity it starts at
    // `defaultQuantityOf` that unit.
    const w = build({});

    const oil = await add(w, 'Olive oil', { unit: 'MILLILITER' });
    const flour = await add(w, 'Flour', { unit: 'GRAM', quantity: 500 });

    expect(oil).toMatchObject({
      outcome: 'CREATED',
      line: { unit: 'MILLILITER', quantity: 25, itemIds: [] },
    });
    expect(flour.line).toMatchObject({ unit: 'GRAM', quantity: 500 });
    expect(w.saved.map((row) => [row.unit, row.quantity])).toEqual([
      ['MILLILITER', 25],
      ['GRAM', 500],
    ]);
    expect(w.events.map((entry) => entry.line.unit)).toEqual([
      'MILLILITER',
      'GRAM',
    ]);
  });

  it('creates free text batch items in the units they name (the owner, 2026-11-17)', async () => {
    const w = build({});

    const results = await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [
        { content: 'Flour', unit: 'GRAM' },
        { content: 'Oil', unit: 'MILLILITER', quantity: 750 },
      ],
    });

    expect(
      results.map((result) => [result.line.unit, result.line.quantity])
    ).toEqual([
      ['GRAM', 25],
      ['MILLILITER', 750],
    ]);
    expect(w.saved.map((row) => row.unit)).toEqual(['GRAM', 'MILLILITER']);
  });

  it('refuses a unit that is not one of the three', async () => {
    const w = build({});

    await expect(
      add(w, 'Bananas', { unit: 'KILOGRAM' as LineUnit })
    ).rejects.toBeInstanceOf(ValidationException);
    expect(w.saved).toHaveLength(0);
  });

  it('meets a free text line of another unit by name and writes nothing (plan 0260 R4)', async () => {
    // Changed on purpose by plan 0260: this was the duplicate question of
    // plan 0228 naming the one line. A typed name is never refused or asked
    // about for a unit now, and the wanted line is left as it was.
    const w = build({
      holds: [{ id: 'li1', content: 'bananas', quantity: 500, unit: 'GRAM' }],
    });

    const result = await add(w, 'Bananas', { quantity: 2 });

    expect(result).toMatchObject({
      merged: true,
      outcome: 'ALREADY_ON_LIST',
      line: { id: 'li1', quantity: 500, unit: 'GRAM', version: 4 },
    });
    expect(result.alreadyOnList.map((line) => line.id)).toEqual(['li1']);
    expect(w.saved).toHaveLength(0);
    expect(w.events).toHaveLength(0);
    expect(w.recorded).toHaveLength(0);
  });

  it('meets the one product line of a typed name in another unit the same way (plan 0260 R4)', async () => {
    // Changed on purpose by plan 0260: this was the question too.
    const w = build({
      holds: [
        { id: WHOLE_LINE, content: 'Bananas', quantity: 750, unit: 'GRAM' },
      ],
      products: [{ lineId: WHOLE_LINE, itemId: WHOLE, position: 0 }],
    });

    const result = await add(w, 'bananas');

    expect(result).toMatchObject({
      outcome: 'ALREADY_ON_LIST',
      line: { id: WHOLE_LINE, quantity: 750, itemIds: [WHOLE] },
    });
    expect(w.saved).toHaveLength(0);
  });

  it('refuses a product add that meets only a line of another unit, and newLine on it as invalid (plan 0260 U2; the owner, 2026-11-16)', async () => {
    // Changed on purpose by plan 0260: this was the question, and `newLine:
    // true` then created a second line of one product in another unit. Since
    // 2026-11-16 `newLine` on a product add is a validation error of its own.
    const w = build({
      holds: [
        { id: WHOLE_LINE, content: 'Bananas', quantity: 750, unit: 'GRAM' },
      ],
      products: [{ lineId: WHOLE_LINE, itemId: WHOLE, position: 0 }],
    });
    const asks = jest.spyOn(
      w.service as unknown as { needsChoice: () => unknown },
      'needsChoice'
    );

    const refused = await add(w, 'Bananas', { itemIds: [WHOLE] }).catch(
      (error: unknown) => error
    );
    const answered = await add(w, 'Bananas', {
      itemIds: [WHOLE],
      newLine: true,
    }).catch((error: unknown) => error);

    expect(answered).toBeInstanceOf(ValidationException);
    expect((answered as ValidationException).messageArgs).toEqual({
      field: 'newLine',
    });
    for (const error of [refused]) {
      expect(error).toBeInstanceOf(LineUnitDiffersException);
      const exception = error as LineUnitDiffersException;
      expect(exception.code).toBe(ERROR_CODES.LINE_UNIT_DIFFERS);
      expect(exception.exposesDetails).toBe(true);
      // The add's own sentence, not the merge's (the owner, 2026-11-12).
      expect(exception.messageArgs).toEqual({
        content: 'Bananas',
        variant: LINE_UNIT_DIFFERS_ADD_VARIANT,
      });
      expect(exception.details).toEqual({
        line: {
          lineId: WHOLE_LINE,
          content: 'Bananas',
          unit: 'GRAM',
          quantity: 750,
        },
        unit: 'UNIT',
        index: null,
      });
    }
    expect(asks).not.toHaveBeenCalled();
    expect(w.saved).toHaveLength(0);
    expect(w.events).toHaveLength(0);
    expect(w.recorded).toHaveLength(0);
  });

  it('raises a chosen line of another unit by one step of its unit, kept or wanted (plan 0260 R4; plan 0300, rule 4)', async () => {
    // Changed on purpose by plan 0260: a chosen line of another unit was
    // `line_unit_differs`.
    const w = build({
      permissions: DECIDER,
      holds: [
        { id: WHOLE_LINE, content: 'Bananas', quantity: 0, unit: 'GRAM' },
        { id: OAT_LINE, content: 'Bananas', quantity: 750, unit: 'GRAM' },
      ],
      products: [
        { lineId: WHOLE_LINE, itemId: WHOLE, position: 0 },
        { lineId: OAT_LINE, itemId: OAT, position: 0 },
      ],
    });

    const raised = await add(w, 'Bananas', {
      intoLineId: WHOLE_LINE,
      quantity: 2,
    });
    const wanted = await add(w, 'Bananas', {
      intoLineId: OAT_LINE,
      quantity: 2,
    });

    expect(raised).toMatchObject({
      outcome: 'RAISED',
      merged: true,
      line: { id: WHOLE_LINE, quantity: 25, unit: 'GRAM' },
      alreadyOnList: [],
    });
    expect(wanted).toMatchObject({
      outcome: 'RAISED',
      merged: true,
      line: { id: OAT_LINE, quantity: 775, unit: 'GRAM' },
    });
    expect(w.saved.map((row) => row.id)).toEqual([WHOLE_LINE, OAT_LINE]);
  });

  it('starts an add with no quantity at one step of its unit (plan 0260 A2)', async () => {
    // Changed on purpose by plan 0260: 1000 g and 1000 ml (plan 0246 M4).
    const w = build({});

    const weighed = await add(w, 'Bananas', {
      itemIds: [WHOLE],
      unit: 'GRAM',
    });
    const poured = await add(w, 'Milk', {
      itemIds: [OAT],
      unit: 'MILLILITER',
    });
    const counted = await add(w, 'Bread');

    expect(weighed).toMatchObject({
      outcome: 'CREATED',
      merged: false,
      alreadyOnList: [],
      line: { unit: 'GRAM', quantity: 25 },
    });
    expect(poured.line).toMatchObject({ unit: 'MILLILITER', quantity: 25 });
    expect(counted.line).toMatchObject({ unit: 'UNIT', quantity: 1 });
  });

  it('raises a kept weight line by one step when the add names no quantity (plan 0260 R2)', async () => {
    // Changed on purpose by plan 0260: a wanted line was raised by 1000.
    const w = build({
      holds: [{ id: 'li1', content: 'bananas', quantity: 0, unit: 'GRAM' }],
    });

    const result = await add(w, 'Bananas', { unit: 'GRAM' });

    expect(result.outcome).toBe('RAISED');
    expect(result.line).toMatchObject({ unit: 'GRAM', quantity: 25 });
  });

  it('starts a batch item with no quantity at one step of its unit (plan 0260 A2)', async () => {
    const w = build({});

    const results = await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [
        { content: 'Cheese', itemIds: [WHOLE], unit: 'GRAM' },
        { content: 'Bread' },
      ],
    });

    expect(results[0].line).toMatchObject({ unit: 'GRAM', quantity: 25 });
    expect(results[1].line).toMatchObject({ unit: 'UNIT', quantity: 1 });
    expect(results.map((entry) => entry.outcome)).toEqual([
      'CREATED',
      'CREATED',
    ]);
  });

  it('leaves a wanted line of the same unit as it was, whatever the add states (plan 0260 A1)', async () => {
    // Changed on purpose by plan 0260: the line was raised to 750.
    const w = build({
      holds: [{ id: 'li1', content: 'bananas', quantity: 500, unit: 'GRAM' }],
    });

    const result = await add(w, 'Bananas', { unit: 'GRAM', quantity: 250 });

    expect(result.outcome).toBe('ALREADY_ON_LIST');
    expect(result.line).toMatchObject({ unit: 'GRAM', quantity: 500 });
    expect(w.saved).toHaveLength(0);
  });

  it('refuses two items of one product in two units as a validation error (plan 0260 R7)', async () => {
    // Changed on purpose by plan 0260: the two made two lines.
    const w = build({});

    await expect(
      w.service.addMany({
        userId: ADDER,
        listId: LIST_ID,
        items: [
          {
            content: 'Cheese',
            itemIds: [WHOLE, OAT],
            unit: 'GRAM',
            quantity: 300,
          },
          {
            content: 'Cheese',
            itemIds: [WHOLE, OAT],
            unit: 'UNIT',
            quantity: 2,
          },
        ],
      })
    ).rejects.toMatchObject({
      constructor: ValidationException,
      messageArgs: { field: 'items' },
    });
    expect(w.saved).toHaveLength(0);
    expect(w.events).toHaveLength(0);
  });

  it('refuses a rename onto a line of another unit with line_unit_differs', async () => {
    // Even with the merge confirmed: converting needs a product, and a merge
    // has none to prefer. The two lines stay.
    const w = build({
      holds: [
        { id: 'li1', content: 'Bananas', quantity: 500, unit: 'GRAM' },
        { id: 'li2', content: 'Plátanos', quantity: 2, unit: 'UNIT' },
      ],
    });

    await expect(
      w.service.update({
        userId: ADDER,
        lineId: 'li2',
        content: 'bananas',
        confirmMerge: true,
      })
    ).rejects.toMatchObject({ code: ERROR_CODES.LINE_UNIT_DIFFERS });
    expect(w.saved).toHaveLength(0);
    expect(w.events).toHaveLength(0);
  });

  it('meets the line of the add unit beside an earlier line of another unit, and writes nothing', async () => {
    // A (GRAM) sits first and B (UNIT) is a line of the add's unit made
    // before plan 0260. The add meets B and is not refused.
    const w = build({
      holds: [
        { id: WHOLE_LINE, content: 'Bananas', quantity: 750, unit: 'GRAM' },
        { id: OAT_LINE, content: 'Bananas', quantity: 1, unit: 'UNIT' },
      ],
      products: [
        { lineId: WHOLE_LINE, itemId: WHOLE, position: 0 },
        { lineId: OAT_LINE, itemId: WHOLE, position: 0 },
      ],
    });

    const result = await add(w, 'Bananas', { itemIds: [WHOLE], quantity: 2 });

    expect(result).toMatchObject({
      merged: true,
      outcome: 'ALREADY_ON_LIST',
      line: { id: OAT_LINE, unit: 'UNIT', quantity: 1 },
    });
    expect(w.saved).toHaveLength(0);
    expect(w.events).toHaveLength(0);
  });

  it('meets the GRAM line beside an earlier UNIT line of the same products', async () => {
    const w = build({
      holds: [
        { id: OAT_LINE, content: 'Bananas', quantity: 1, unit: 'UNIT' },
        { id: WHOLE_LINE, content: 'Bananas', quantity: 750, unit: 'GRAM' },
      ],
      products: [
        { lineId: OAT_LINE, itemId: WHOLE, position: 0 },
        { lineId: WHOLE_LINE, itemId: WHOLE, position: 0 },
      ],
    });

    const result = await add(w, 'Bananas', {
      itemIds: [WHOLE],
      unit: 'GRAM',
      quantity: 250,
    });

    expect(result.outcome).toBe('ALREADY_ON_LIST');
    expect(result.line).toMatchObject({ id: WHOLE_LINE, quantity: 750 });
    expect(w.saved).toHaveLength(0);
  });

  it('meets a free text line of another unit with a free text batch item, and writes nothing (plan 0260 R4, R6)', async () => {
    // Changed on purpose by plan 0260: the item made a UNIT line beside the
    // weight line.
    const w = build({
      holds: [{ id: 'li1', content: 'bananas', quantity: 500, unit: 'GRAM' }],
    });

    const [result] = await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [{ content: 'Bananas', quantity: 3 }],
    });

    expect(result).toMatchObject({
      merged: true,
      outcome: 'ALREADY_ON_LIST',
      line: { id: 'li1', unit: 'GRAM', quantity: 500 },
    });
    expect(result.alreadyOnList.map((line) => line.id)).toEqual(['li1']);
    expect(w.saved).toHaveLength(0);
    expect(w.events).toHaveLength(0);
    expect(announcer.calls.linesChanged).toEqual([]);
  });

  it('raises the earliest kept free text line of the name for a batch item, of any unit (plan 0260 R4)', async () => {
    const w = build({
      holds: [
        { id: 'li1', content: 'bananas', quantity: 0, unit: 'GRAM' },
        { id: 'li2', content: 'Bananas', quantity: 2, unit: 'UNIT' },
      ],
    });

    const [result] = await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [{ content: 'Bananas', quantity: 3 }],
    });

    // The earliest line of the name is li1, at zero, so it is raised by one
    // step of its own unit: the 3 was said in pieces.
    expect(result).toMatchObject({
      merged: true,
      outcome: 'RAISED',
      line: { id: 'li1', quantity: 25 },
    });
    expect(w.saved.map((row) => row.id)).toEqual(['li1']);
  });
});

describe('an add into a line of another unit converts when it can (plan 0299, section 5)', () => {
  const sized = (
    defaultUnit: UnitOfMeasure,
    unitSize: number | null = null
  ): ProductSizing => ({ defaultUnit, unitSize, approxWeight: null });
  /** Onions by the kilo, and a pack of 500 g of rice. */
  const ONIONS = { [WHOLE]: sized(UnitOfMeasure.KILOGRAM) };
  const RICE = { [WHOLE]: sized(UnitOfMeasure.GRAM, 500) };
  const PIECE: PieceEstimate = { amount: 125, unit: 'GRAM' };

  const holding = (...holds: Seed[]) =>
    build({
      holds,
      products: holds.map((seed) => ({
        lineId: seed.id,
        itemId: WHOLE,
        position: 0,
      })),
    });
  const inGrams = (
    w: Harness,
    quantity: number | undefined,
    sizing: Record<string, ProductSizing> | undefined = ONIONS
  ) => add(w, 'Onions', { itemIds: [WHOLE], unit: 'GRAM', quantity, sizing });

  it('raises a kept line of pieces by the pieces the grams are', async () => {
    const w = holding({
      id: 'li1',
      content: 'Onions',
      quantity: 0,
      pieceEstimate: PIECE,
    });

    expect(await inGrams(w, 500)).toMatchObject({
      outcome: 'RAISED',
      line: { id: 'li1', unit: 'UNIT', quantity: 4, pieceEstimate: PIECE },
    });
    expect(w.saved.map((row) => row.quantity)).toEqual([4]);
  });

  it('keeps the category of the line it converts onto (plan 0297, target 11)', async () => {
    const w = holding({
      id: 'li1',
      content: 'Onions',
      quantity: 0,
      pieceEstimate: PIECE,
      categoryId: 'fresh',
    });

    const result = await add(w, 'Onions', {
      itemIds: [WHOLE],
      unit: 'GRAM',
      quantity: 500,
      sizing: ONIONS,
      categoryId: '02970297-1111-4000-a000-000000000001',
    });

    expect(result).toMatchObject({
      outcome: 'RAISED',
      line: { id: 'li1', quantity: 4, categoryId: 'fresh' },
    });
  });

  it('raises by one step when the add states no amount', async () => {
    const w = holding({
      id: 'li1',
      content: 'Onions',
      quantity: 0,
      pieceEstimate: { amount: 5, unit: 'GRAM' },
    });

    expect((await inGrams(w, undefined)).line?.quantity).toBe(1);
  });

  it('meets a wanted line and writes nothing', async () => {
    const w = holding({
      id: 'li1',
      content: 'Onions',
      quantity: 2,
      pieceEstimate: PIECE,
    });

    expect(await inGrams(w, 500)).toMatchObject({
      outcome: 'ALREADY_ON_LIST',
      line: { id: 'li1', quantity: 2 },
    });
    expect(w.saved).toEqual([]);
    expect(w.events).toEqual([]);
    expect(w.recorded).toEqual([]);
  });

  it.each([
    ['no estimate', undefined, ONIONS],
    ['no sizing', PIECE, undefined],
    ['an estimate in millilitres', { amount: 125, unit: 'MILLILITER' }, ONIONS],
    ['the sizing of another product', PIECE, { [OAT]: ONIONS[WHOLE] }],
  ] as [
    string,
    PieceEstimate | undefined,
    Record<string, ProductSizing> | undefined,
  ][])('refuses with %s', async (_name, pieceEstimate, sizing) => {
    const w = holding({
      id: 'li1',
      content: 'Onions',
      quantity: 0,
      pieceEstimate,
    });

    await expect(
      add(w, 'Onions', {
        itemIds: [WHOLE],
        unit: 'GRAM',
        quantity: 500,
        sizing,
      })
    ).rejects.toBeInstanceOf(LineUnitDiffersException);
    expect(w.saved).toEqual([]);
  });

  describe('asked between two lines of another unit (plan 0300, "The amount of a choice")', () => {
    const ONE = '02990299-3333-4000-a000-000000000001';
    const TWO = '02990299-3333-4000-a000-000000000002';
    // Pending, so a writer who cannot approve may raise them (rule 5).
    const approvalStatus = LineApprovalStatus.PENDING;
    const seeds: Seed[] = [
      {
        id: ONE,
        content: 'Onions',
        quantity: 2,
        approvalStatus,
        pieceEstimate: PIECE,
      },
      {
        id: TWO,
        content: 'Red onions',
        quantity: 1,
        approvalStatus,
        pieceEstimate: { amount: 250, unit: 'GRAM' },
      },
    ];
    const grams = (quantity: number) => ({
      itemIds: [WHOLE],
      unit: 'GRAM' as const,
      quantity,
      sizing: ONIONS,
    });

    it('says the converted amount on each line, and the choice writes it', async () => {
      const w = holding(...seeds);

      const refusal = await add(w, 'Onions', {
        ...grams(500),
        askIfAmbiguous: true,
      }).catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(LineAddNeedsChoiceException);
      expect(
        (
          (refusal as LineAddNeedsChoiceException)
            .details as unknown as LineAddNeedsChoiceDetails
        ).lines.map((line) => [
          line.lineId,
          line.outcome,
          line.resultingQuantity,
        ])
      ).toEqual([
        [ONE, 'RAISED', 6],
        [TWO, 'RAISED', 3],
      ]);
      expect(w.saved).toEqual([]);

      expect(
        await add(w, 'Onions', { ...grams(500), intoLineId: ONE })
      ).toMatchObject({
        outcome: 'RAISED',
        line: { id: ONE, unit: 'UNIT', quantity: 6 },
      });
    });

    // Zero stays zero in any unit (the owner, 2026-12-23).
    it.each([
      ['above zero', 2],
      ['at zero', 0],
    ])(
      'adds 0 for an add of quantity 0 onto a line %s, as its candidate said',
      async (_, quantity) => {
        const holds = [{ ...seeds[0], quantity }, seeds[1]];
        const w = holding(...holds);

        const refusal = await add(w, 'Onions', {
          ...grams(0),
          askIfAmbiguous: true,
        }).catch((error: unknown) => error);
        expect(refusal).toBeInstanceOf(LineAddNeedsChoiceException);
        expect(
          (
            (refusal as LineAddNeedsChoiceException)
              .details as unknown as LineAddNeedsChoiceDetails
          ).lines[0]
        ).toMatchObject({
          lineId: ONE,
          outcome: 'ALREADY_ON_LIST',
          resultingQuantity: quantity,
        });

        expect(
          await add(w, 'Onions', { ...grams(0), intoLineId: ONE })
        ).toMatchObject({
          outcome: 'ALREADY_ON_LIST',
          line: { id: ONE, unit: 'UNIT', quantity },
        });
        expect(w.saved).toEqual([]);
        expect(w.events).toEqual([]);
        expect(w.recorded).toEqual([]);
      }
    );
  });

  describe('when the estimate is cleared before the line is locked', () => {
    const cleared = (quantity: number, id = 'li1', content = 'Onions') =>
      build({
        holds: [{ id, content, quantity, pieceEstimate: PIECE }],
        products: [{ lineId: id, itemId: WHOLE, position: 0 }],
        permissions: DECIDER,
        changedBeforeLock: {
          [id]: { pieceEstimate: null, pieceEstimateUnit: null },
        },
      });
    // A line of another name that holds the product: the read that finds it
    // takes no lock, where a line of the add's own name is locked at once.
    const held = (quantity: number) =>
      cleared(quantity, WHOLE_LINE, 'Red onions');
    const choose = (w: Harness, quantity: number | undefined) =>
      add(w, 'Onions', {
        itemIds: [WHOLE],
        unit: 'GRAM',
        quantity,
        sizing: ONIONS,
        intoLineId: WHOLE_LINE,
      });

    // The question promised the amount converted (the owner, 2026-12-23).
    it.each([0, 2])(
      'refuses a choice that states an amount onto a line at %s, and writes nothing',
      async (quantity) => {
        const w = held(quantity);

        const refused = await choose(w, 500).catch((error: unknown) => error);

        expect(refused).toBeInstanceOf(LineUnitDiffersException);
        expect((refused as LineUnitDiffersException).details).toMatchObject({
          line: { lineId: WHOLE_LINE, unit: 'UNIT', quantity },
          unit: 'GRAM',
          index: null,
        });
        expect(w.saved).toEqual([]);
        expect(w.events).toEqual([]);
        expect(w.recorded).toEqual([]);
      }
    );

    it('refuses it the same when another line still converts', async () => {
      // The chosen line has the name of the add, so the read that finds it
      // already sees it with no estimate.
      const w = build({
        holds: [
          { id: WHOLE_LINE, content: 'Onions', quantity: 2 },
          {
            id: OAT_LINE,
            content: 'Red onions',
            quantity: 1,
            pieceEstimate: PIECE,
          },
        ],
        products: [WHOLE_LINE, OAT_LINE].map((lineId) => ({
          lineId,
          itemId: WHOLE,
          position: 0,
        })),
        permissions: DECIDER,
      });

      const refused = await choose(w, 500).catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(LineUnitDiffersException);
      expect((refused as LineUnitDiffersException).details).toMatchObject({
        line: { lineId: WHOLE_LINE, quantity: 2 },
      });
      expect(w.saved).toEqual([]);
    });

    // The other line of the question counts in grams by now, so the add meets
    // a line of its own unit and the chosen one is no match of it.
    describe('and another line now counts in the unit of the add', () => {
      const beside = (chosen: Partial<Seed>) =>
        build({
          holds: [
            { id: WHOLE_LINE, content: 'Onions', quantity: 2, ...chosen },
            {
              id: OAT_LINE,
              content: 'Red onions',
              quantity: 250,
              unit: 'GRAM',
            },
          ],
          products: [WHOLE_LINE, OAT_LINE].map((lineId) => ({
            lineId,
            itemId: WHOLE,
            position: 0,
          })),
          permissions: DECIDER,
        });

      it.each(['Onions', 'White onions'])(
        'refuses the chosen line "%s" by its unit, and writes nothing',
        async (content) => {
          const w = beside({ content });

          const refused = await choose(w, 500).catch((error: unknown) => error);

          expect(refused).toBeInstanceOf(LineUnitDiffersException);
          expect((refused as LineUnitDiffersException).details).toMatchObject({
            line: { lineId: WHOLE_LINE, unit: 'UNIT', quantity: 2 },
            unit: 'GRAM',
            index: null,
          });
          expect(w.saved).toEqual([]);
          expect(w.events).toEqual([]);
          expect(w.recorded).toEqual([]);
        }
      );

      // A line of another unit is a match only when none of the add's unit
      // holds the product (section 5.2).
      it('does not find a chosen line that still converts', async () => {
        const w = beside({ pieceEstimate: PIECE });

        await expect(choose(w, 500)).rejects.toBeInstanceOf(NotFoundException);
        expect(w.saved).toEqual([]);
      });

      it('does not find the chosen line for an add that states no amount', async () => {
        const w = beside({});

        await expect(choose(w, undefined)).rejects.toBeInstanceOf(
          NotFoundException
        );
        expect(w.saved).toEqual([]);
      });

      it('does not find a chosen line that is gone', async () => {
        const w = beside({});

        await expect(
          add(w, 'Onions', {
            itemIds: [WHOLE],
            unit: 'GRAM',
            quantity: 500,
            sizing: ONIONS,
            intoLineId: GONE_LINE,
          })
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(w.saved).toEqual([]);
      });
    });

    it('refuses a stated 0 too, which adds nothing where it converts', async () => {
      const w = held(2);

      await expect(choose(w, 0)).rejects.toBeInstanceOf(
        LineUnitDiffersException
      );
      expect(w.saved).toEqual([]);
    });

    // Where it converts, this caller is answered ALREADY_ON_LIST (plan 0300,
    // rule 5). The unit is asked first.
    it('refuses by the unit a line the caller may not edit', async () => {
      const choice = (changed: Partial<ListLine>) =>
        choose(
          build({
            holds: [
              {
                id: WHOLE_LINE,
                content: 'Red onions',
                quantity: 2,
                pieceEstimate: PIECE,
                approvalStatus: LineApprovalStatus.APPROVED,
              },
            ],
            products: [{ lineId: WHOLE_LINE, itemId: WHOLE, position: 0 }],
            changedBeforeLock: { [WHOLE_LINE]: changed },
          }),
          500
        );

      expect(await choice({})).toMatchObject({ outcome: 'ALREADY_ON_LIST' });
      await expect(
        choice({ pieceEstimate: null, pieceEstimateUnit: null })
      ).rejects.toBeInstanceOf(LineUnitDiffersException);
    });

    it('still adds one step for a choice that states no amount', async () => {
      const w = held(2);

      expect(await choose(w, undefined)).toMatchObject({
        outcome: 'RAISED',
        line: { id: WHOLE_LINE, unit: 'UNIT', quantity: 3 },
      });
    });

    it.each([0, 2])(
      'refuses a single add onto a line at %s, and raises nothing',
      async (quantity) => {
        const w = cleared(quantity);

        const refused = await inGrams(w, 500).catch((error: unknown) => error);

        expect(refused).toBeInstanceOf(LineUnitDiffersException);
        expect((refused as LineUnitDiffersException).details).toMatchObject({
          line: { lineId: 'li1' },
          unit: 'GRAM',
          index: null,
        });
        expect(w.saved).toEqual([]);
      }
    );

    it('refuses the batch, naming the item', async () => {
      const w = cleared(0);

      const refused = await w.service
        .addMany({
          userId: ADDER,
          listId: LIST_ID,
          items: [
            { content: 'Bread' },
            {
              content: 'Onions',
              itemIds: [WHOLE],
              unit: 'GRAM',
              quantity: 500,
              sizing: ONIONS,
            },
          ],
        })
        .catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(LineUnitDiffersException);
      expect((refused as LineUnitDiffersException).details).toMatchObject({
        line: { lineId: 'li1' },
        index: 1,
      });
      expect(w.saved).toEqual([]);
    });

    it('still raises by one step for a free text add, which is never refused for a unit', async () => {
      const w = build({
        holds: [
          { id: 'li1', content: 'Onions', quantity: 0, unit: 'MILLILITER' },
        ],
        products: [{ lineId: 'li1', itemId: WHOLE, position: 0 }],
      });

      expect(await add(w, 'Onions')).toMatchObject({
        outcome: 'RAISED',
        line: { id: 'li1' },
      });
    });
  });

  it('raises a line of grams by 500 for one pack of 500 g, with no estimate', async () => {
    const w = holding({
      id: 'li1',
      content: 'Rice',
      quantity: 0,
      unit: 'GRAM',
    });

    const answer = await add(w, 'Rice', {
      itemIds: [WHOLE],
      unit: 'UNIT',
      quantity: 1,
      sizing: RICE,
    });

    expect(answer).toMatchObject({
      outcome: 'RAISED',
      line: { unit: 'GRAM', quantity: 500 },
    });
  });

  it('prefers a line of its own unit, whatever comes first on the list', async () => {
    const w = holding(
      { id: 'li1', content: 'Onions', quantity: 0, pieceEstimate: PIECE },
      { id: 'li2', content: 'Onions', quantity: 0, unit: 'GRAM' }
    );

    expect(await inGrams(w, 500)).toMatchObject({
      outcome: 'RAISED',
      line: { id: 'li2', quantity: 500 },
      alreadyOnList: [],
    });
  });

  it('asks between two lines that convert, with what each would read', async () => {
    const w = holding(
      { id: WHOLE_LINE, content: 'Onions', quantity: 0, pieceEstimate: PIECE },
      {
        id: OAT_LINE,
        content: 'Onions',
        quantity: 0,
        pieceEstimate: { amount: 250, unit: 'GRAM' },
      }
    );

    const asked = await add(w, 'Onions', {
      itemIds: [WHOLE],
      unit: 'GRAM',
      quantity: 500,
      sizing: ONIONS,
      askIfAmbiguous: true,
    }).catch((error: unknown) => error);

    expect(asked).toBeInstanceOf(LineAddNeedsChoiceException);
    expect(
      (
        (asked as LineAddNeedsChoiceException)
          .details as LineAddNeedsChoiceDetails
      ).lines.map((line) => [line.lineId, line.resultingQuantity])
    ).toEqual([
      [WHOLE_LINE, 4],
      [OAT_LINE, 2],
    ]);
  });

  it('raises the line the person chose by the converted amount', async () => {
    const w = holding({
      id: WHOLE_LINE,
      content: 'Onions',
      quantity: 0,
      pieceEstimate: PIECE,
    });

    expect(
      await add(w, 'Onions', {
        itemIds: [WHOLE],
        unit: 'GRAM',
        quantity: 250,
        sizing: ONIONS,
        intoLineId: WHOLE_LINE,
      })
    ).toMatchObject({ outcome: 'RAISED', line: { quantity: 2 } });
  });

  describe('in a batch', () => {
    const batch = (
      w: Harness,
      items: Parameters<LineService['addMany']>[0]['items']
    ) => w.service.addMany({ userId: ADDER, listId: LIST_ID, items });
    const sizing = {
      [WHOLE]: sized(UnitOfMeasure.KILOGRAM),
      [OAT]: sized(UnitOfMeasure.KILOGRAM),
    };
    const two = (oatEstimate?: PieceEstimate) =>
      build({
        holds: [
          { id: 'li1', content: 'Onions', quantity: 0, pieceEstimate: PIECE },
          {
            id: 'li2',
            content: 'Garlic',
            quantity: 0,
            pieceEstimate: oatEstimate,
          },
        ],
        products: [
          { lineId: 'li1', itemId: WHOLE, position: 0 },
          { lineId: 'li2', itemId: OAT, position: 0 },
        ],
      });
    const items = [
      {
        content: 'Onions',
        itemIds: [WHOLE],
        unit: 'GRAM' as const,
        quantity: 500,
        sizing,
      },
      {
        content: 'Garlic',
        itemIds: [OAT],
        unit: 'GRAM' as const,
        quantity: 100,
        sizing,
      },
    ];

    it('takes two items that convert', async () => {
      const w = two({ amount: 50, unit: 'GRAM' });

      await batch(w, items);

      expect(w.saved.map((row) => [row.id, row.quantity]).sort()).toEqual([
        ['li1', 4],
        ['li2', 2],
      ]);
    });

    it('refuses all of it when one item converts and one does not', async () => {
      const w = two();

      const refused = await batch(w, items).catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(LineUnitDiffersException);
      expect((refused as LineUnitDiffersException).details).toMatchObject({
        index: 1,
      });
      expect(w.saved).toEqual([]);
    });

    it('meets a line the batch itself creates when the catalog converts', async () => {
      const w = build({});
      const rice = { content: 'Rice', itemIds: [WHOLE], sizing: RICE };

      const results = await batch(w, [
        { ...rice, unit: 'UNIT', quantity: 1 },
        { ...rice, unit: 'GRAM', quantity: 500 },
      ]);

      expect(w.saved.map((row) => [row.unit, row.quantity])).toEqual([
        ['UNIT', 1],
      ]);
      const made = w.saved[0].id;
      expect(results.map((entry) => [entry.outcome, entry.line.id])).toEqual([
        ['CREATED', made],
        ['ALREADY_ON_LIST', made],
      ]);
      expect(results[1].alreadyOnList.map((line) => line.id)).toEqual([made]);
    });

    it('refuses on items a pair of the batch that does not convert', async () => {
      const w = build({});
      const onions = { content: 'Onions', itemIds: [WHOLE], sizing: ONIONS };

      const refused = await batch(w, [
        { ...onions, unit: 'UNIT', quantity: 1 },
        { ...onions, unit: 'GRAM', quantity: 500 },
      ]).catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(ValidationException);
      expect((refused as ValidationException).messageArgs).toEqual({
        field: 'items',
      });
      expect(w.saved).toEqual([]);
    });
  });
});

describe('which line an add lands on (plan 0091, sections 1 and 3.1)', () => {
  it('meets the line already holding the name, and announces nothing (plan 0260 A1)', async () => {
    const w = build({ holds: [{ id: 'li1', content: 'milk', quantity: 2 }] });

    const result = await add(w, 'Milk');

    expect(result).toMatchObject({
      merged: true,
      outcome: 'ALREADY_ON_LIST',
      line: { id: 'li1', quantity: 2 },
    });
    expect(w.events).toEqual([]);
  });

  it('raises the line at zero holding the name, and announces an update', async () => {
    const w = build({ holds: [{ id: 'li1', content: 'milk', quantity: 0 }] });

    const result = await add(w, 'Milk');

    expect(result.merged).toBe(true);
    expect(result.outcome).toBe('RAISED');
    expect(result.line.id).toBe('li1');
    expect(result.line.quantity).toBe(1);
    // `line.updated`, never `line.added`: a raise is the existing row moving,
    // and an `added` would put a second row in front of every client drawing it.
    expect(w.events.map((e) => e.event)).toEqual([RealtimeEvent.LineUpdated]);
    expect(w.events[0].line.id).toBe('li1');
  });

  it('folds case and accents, and nothing else', async () => {
    // "Jamón" and "jamon" are one name. "milk" and "whole milk" are two, because
    // merging two things somebody meant separately is the worse failure: it loses
    // a purchase silently, where a duplicate is visible and takes one gesture.
    const w = build({
      holds: [
        { id: 'li1', content: 'jamon', quantity: 1, position: 1 },
        { id: 'li2', content: 'milk', quantity: 1, position: 2 },
      ],
    });

    const jamon = await add(w, '  JAMÓN  ');
    const whole = await add(w, 'whole milk');

    expect(jamon.merged).toBe(true);
    expect(jamon.line.id).toBe('li1');
    expect(whole.merged).toBe(false);
    expect(whole.line.content).toBe('whole milk');
  });

  it('creates beside a rejected line rather than raising it', async () => {
    // A rejection is a decision the household made. Asking again is a new
    // request they get to decide again, and merging into the rejected line would
    // raise a quantity on a line the list will never buy.
    const w = build({
      holds: [
        {
          id: 'li1',
          content: 'milk',
          approvalStatus: LineApprovalStatus.REJECTED,
        },
      ],
    });

    const result = await add(w, 'Milk');

    expect(result.merged).toBe(false);
    expect(result.line.id).not.toBe('li1');
    expect(w.events.map((e) => e.event)).toEqual([RealtimeEvent.LineAdded]);
  });

  it('lands on the earliest of two duplicates the list already held', async () => {
    // Plan 0091 section 5 migrates nothing: summing two existing lines would have
    // to pick a survivor and take the loser's settlements, comments and products
    // with it. So the next add lands on the earliest and the household deletes
    // the other when it notices.
    const w = build({
      holds: [
        { id: 'li-late', content: 'Milk', quantity: 1, position: 9 },
        { id: 'li-early', content: 'milk', quantity: 1, position: 2 },
      ],
    });

    const result = await add(w, 'MILK');

    expect(result.line.id).toBe('li-early');
  });
});

/**
 * The name is half of what a line is, and what it means by the name is the other
 * half.
 *
 * Two products can carry one name and differ in brand or in format. An add that
 * raised the line of the first when somebody picked the second lost a purchase
 * without saying so, which is the failure the fold was written to avoid. So an
 * add lands on a line only when the name **and** the products agree: the same
 * product group, or the same product set, or free text on both sides.
 */
describe('a name shared by two products is two lines', () => {
  it('creates beside a line of the same name that holds another product', async () => {
    const w = build({
      holds: [{ id: 'li1', content: 'Milk', quantity: 2 }],
      products: [{ lineId: 'li1', itemId: WHOLE, position: 0 }],
    });

    const result = await add(w, 'Milk', { itemIds: [OAT] });

    expect(result.merged).toBe(false);
    expect(result.line.id).not.toBe('li1');
    expect(result.line.itemIds).toEqual([OAT]);
    expect(result.line.quantity).toBe(1);
    expect(w.events.map((e) => e.event)).toEqual([RealtimeEvent.LineAdded]);
  });

  it('meets the line that holds the same name and the same product', async () => {
    const w = build({
      holds: [
        { id: 'li-whole', content: 'Milk', quantity: 2, position: 1 },
        { id: 'li-oat', content: 'Milk', quantity: 1, position: 2 },
      ],
      products: [
        { lineId: 'li-whole', itemId: WHOLE, position: 0 },
        { lineId: 'li-oat', itemId: OAT, position: 0 },
      ],
    });

    // The later of the two, because the earlier one is another product.
    const result = await add(w, 'milk', { itemIds: [OAT] });

    expect(result.merged).toBe(true);
    expect(result.outcome).toBe('ALREADY_ON_LIST');
    expect(result.line.id).toBe('li-oat');
    expect(result.line.quantity).toBe(1);
  });

  it('lands free text on the one line of its name that names a product (plan 0228)', async () => {
    // Plan 0091 kept the two apart, and plan 0228 joins them: a typed name
    // that one product line holds is that line. The line keeps its product.
    const w = build({
      holds: [{ id: 'li1', content: 'Milk' }],
      products: [{ lineId: 'li1', itemId: WHOLE, position: 0 }],
    });

    const typed = await add(w, 'milk');

    expect(typed.merged).toBe(true);
    expect(typed.line.id).toBe('li1');
    expect(typed.line.itemIds).toEqual([WHOLE]);
  });

  it('keeps a product apart from the free text line of its name', async () => {
    const w = build({ holds: [{ id: 'li1', content: 'Milk' }] });

    const picked = await add(w, 'Milk', { itemIds: [WHOLE] });

    expect(picked.merged).toBe(false);
    expect(picked.line.itemIds).toEqual([WHOLE]);
  });

  it('meets a line on its group, whatever products the group has since given it', async () => {
    // A line that follows a group takes the group's products as the catalog
    // syncs, so its set a week later is not the set the suggestion sent.
    const w = build({
      holds: [{ id: 'li1', content: 'Milk', productGroupId: GROUP }],
      products: [
        { lineId: 'li1', itemId: WHOLE, position: 0 },
        { lineId: 'li1', itemId: OAT, position: 1 },
      ],
    });

    const same = await add(w, 'Milk', {
      itemIds: [WHOLE],
      productGroupId: GROUP,
    });
    const other = await add(w, 'Milk', {
      itemIds: [WHOLE],
      productGroupId: OTHER_GROUP,
    });

    expect(same.merged).toBe(true);
    expect(same.line.id).toBe('li1');
    // Changed on purpose by plan 0260 R5: another group and another set, so
    // neither identity holds, and the line still holds the product.
    expect(other).toMatchObject({
      outcome: 'ALREADY_ON_LIST',
      line: { id: 'li1' },
    });
  });

  it('meets a line that follows a group on the products alone', async () => {
    // A basket's add names products and never a group, so the same suggestion
    // picked on a shopping list has to meet the line a list page made from it.
    const w = build({
      holds: [{ id: 'li1', content: 'Milk', productGroupId: GROUP }],
      products: [
        { lineId: 'li1', itemId: WHOLE, position: 0 },
        { lineId: 'li1', itemId: OAT, position: 1 },
      ],
    });

    const result = await add(w, 'Milk', { itemIds: [OAT, WHOLE] });

    expect(result.merged).toBe(true);
    expect(result.line.id).toBe('li1');
    expect(result.line.productGroupId).toBe(GROUP);
  });

  it('lands free text on the one group line of its name, even with no product (plan 0228)', async () => {
    // The identities still keep the two apart; the second lookup of plan 0228
    // counts a line that follows a group as a line that holds a product.
    const w = build({
      holds: [{ id: 'li1', content: 'Milk', productGroupId: GROUP }],
    });

    const typed = await add(w, 'milk');

    expect(typed.merged).toBe(true);
    expect(typed.line.id).toBe('li1');
    expect(typed.line.productGroupId).toBe(GROUP);
  });

  it('holds a batch to the same rule, and never sums (plan 0260 R6)', async () => {
    const w = build({});

    const results = await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [
        { content: 'Milk', itemIds: [WHOLE] },
        { content: 'Milk', itemIds: [OAT] },
        { content: 'milk', itemIds: [WHOLE], quantity: 2 },
      ],
    });

    // Two lines: the whole milk asked for twice, at the first item's amount,
    // and the oat one. Changed on purpose by plan 0260: the sum was 3.
    expect(results.map((entry) => entry.merged)).toEqual([false, false, true]);
    expect(results.map((entry) => entry.outcome)).toEqual([
      'CREATED',
      'CREATED',
      'ALREADY_ON_LIST',
    ]);
    expect(results[0].line.id).toBe(results[2].line.id);
    expect(results[0].line.id).not.toBe(results[1].line.id);
    expect(results[0].line.quantity).toBe(1);
    expect(results[2].alreadyOnList.map((line) => line.id)).toEqual([
      results[0].line.id,
    ]);
  });
});

describe('a product add merges by product (plan 0214, section 1)', () => {
  it('lands an unnamed add in English on the unnamed line made in Spanish', async () => {
    const w = build({
      holds: [{ id: 'li1', content: 'Huevos', quantity: 2, named: false }],
      products: [{ lineId: 'li1', itemId: WHOLE, position: 0 }],
    });

    const result = await add(w, 'Eggs', { itemIds: [WHOLE], named: false });

    expect(result.merged).toBe(true);
    expect(result.line).toMatchObject({
      id: 'li1',
      content: 'Huevos',
      named: false,
      quantity: 2,
    });
    expect(w.saved).toEqual([]);
  });

  it('lands an unnamed add on an unnamed line that follows the same group', async () => {
    const w = build({
      holds: [
        {
          id: 'li1',
          content: 'Leche',
          productGroupId: GROUP,
          named: false,
        },
      ],
      products: [
        { lineId: 'li1', itemId: WHOLE, position: 0 },
        { lineId: 'li1', itemId: OAT, position: 1 },
      ],
    });

    const result = await add(w, 'Milk', {
      itemIds: [WHOLE],
      productGroupId: GROUP,
      named: false,
    });

    expect(result.merged).toBe(true);
    expect(result.line.id).toBe('li1');
  });

  it('meets a line somebody named with an unnamed add of its products (plan 0260 R5)', async () => {
    // Changed on purpose by plan 0260 R5: the identities of plan 0214 still
    // keep the two apart, and the line holds every product of the add, so
    // the product is already on the list.
    const w = build({
      holds: [{ id: 'li1', content: 'Eggs', named: true }],
      products: [{ lineId: 'li1', itemId: WHOLE, position: 0 }],
    });

    const result = await add(w, 'Eggs', { itemIds: [WHOLE], named: false });

    expect(result).toMatchObject({
      outcome: 'ALREADY_ON_LIST',
      line: { id: 'li1', named: true },
    });
    expect(w.saved).toEqual([]);
  });

  it('meets an unnamed line of the same set with a named add (plan 0260 R5)', async () => {
    // Changed on purpose by plan 0260 R5, as above.
    const w = build({
      holds: [{ id: 'li1', content: 'Eggs', named: false }],
      products: [{ lineId: 'li1', itemId: WHOLE, position: 0 }],
    });

    const result = await add(w, 'Eggs', { itemIds: [WHOLE] });

    expect(result).toMatchObject({
      outcome: 'ALREADY_ON_LIST',
      line: { id: 'li1' },
    });
  });

  it('still merges a text add by its folded name', async () => {
    const w = build({ holds: [{ id: 'li1', content: 'jamon' }] });

    const result = await add(w, '  JAMÓN ', { named: false });

    expect(result.merged).toBe(true);
    expect(result.line.id).toBe('li1');
  });

  it('folds two unnamed items of one set in two languages in a batch', async () => {
    const w = build({});

    const results = await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [
        { content: 'Eggs', itemIds: [WHOLE], named: false },
        { content: 'Huevos', itemIds: [WHOLE], named: false },
        { content: 'Eggs', itemIds: [WHOLE] },
      ],
    });

    // One unnamed line at one, which the named Eggs meets too, because it
    // holds every product of the item (R5): three single adds in sequence
    // answer the same. Corrected in review round 1 of plan 0260, where the
    // batch made a second line for the third item.
    expect(results.map((entry) => entry.outcome)).toEqual([
      'CREATED',
      'ALREADY_ON_LIST',
      'ALREADY_ON_LIST',
    ]);
    expect(results.map((entry) => entry.line.id)).toEqual([
      results[0].line.id,
      results[0].line.id,
      results[0].line.id,
    ]);
    expect(results[0].line).toMatchObject({ content: 'Eggs', quantity: 1 });
    expect(results[2].alreadyOnList.map((line) => line.id)).toEqual([
      results[0].line.id,
    ]);
    expect(w.saved).toHaveLength(1);
  });
});

describe('the comment count of an add (plan 0214, section 2)', () => {
  it('carries commentCount null on the line.added payload', async () => {
    const w = build({});

    const { line } = await add(w, 'Eggs', { itemIds: [WHOLE] });

    expect(line.commentCount).toBeNull();
    expect(w.events).toEqual([
      {
        event: RealtimeEvent.LineAdded,
        line: expect.objectContaining({ commentCount: null }),
      },
    ]);
  });
});

describe('what a merge may change (plan 0091, section 3)', () => {
  it('keeps the line pending, and does not ask for approval again', async () => {
    // Plan 0047 section 7: a quantity change never re-triggers approval. Asking
    // for more of a thing has not changed what the household agreed to.
    const w = build({
      holds: [
        {
          id: 'li1',
          content: 'milk',
          quantity: 0,
          approvalStatus: LineApprovalStatus.PENDING,
        },
      ],
    });

    const result = await add(w, 'milk');

    expect(result.line.approvalStatus).toBe(LineApprovalStatus.PENDING);
    expect(result.line.quantity).toBe(1);
  });

  it('lets a plain writer raise an approved line, which an edit would refuse', async () => {
    // The add is authorized as an add. Routing the raise through the edit check
    // instead would refuse a writer adding milk to a list whose Milk is approved,
    // for a reason no screen could explain: they did not ask to change a number.
    const w = build({
      holds: [
        {
          id: 'li1',
          content: 'milk',
          quantity: 0,
          approvalStatus: LineApprovalStatus.APPROVED,
        },
      ],
      permissions: [ListPermission.READ, ListPermission.WRITE],
    });

    const result = await add(w, 'milk', { quantity: 4 });

    expect(result.line.approvalStatus).toBe(LineApprovalStatus.APPROVED);
    expect(result.line.approvedByUserId).toBe(AUTHOR);
    expect(result.line.quantity).toBe(4);
  });

  it('leaves the products of the line it raises exactly as they were', async () => {
    // A raise only happens onto a line that already means what the request
    // means, so there is nothing of the request's to write onto it.
    const w = build({
      holds: [{ id: 'li1', content: 'milk', productGroupId: null }],
      products: [
        { lineId: 'li1', itemId: WHOLE, position: 0 },
        { lineId: 'li1', itemId: OAT, position: 1 },
      ],
    });

    // The same set in another order, which is the same set.
    const result = await add(w, 'milk', { itemIds: [OAT, WHOLE] });

    expect(result.merged).toBe(true);
    expect(result.line.itemIds).toEqual([WHOLE, OAT]);
    expect(result.line.productGroupId).toBeNull();
    expect(w.items.rows.map((row) => row.itemId)).toEqual([WHOLE, OAT]);
  });

  it('raises a line at zero back off it, keeping what was bought', async () => {
    // Plan 0047 section 2.2: zero is "known about, not currently wanted", and a
    // line drawn as bought is a line whose purchases cover its quantity. Raising
    // it wants some again, and the count of what was bought is untouched, so the
    // indicator clears itself where it is drawn rather than being cleared here.
    const w = build({
      holds: [{ id: 'li1', content: 'milk', quantity: 0 }],
      settled: [{ lineId: 'li1', quantity: 2 }],
    });

    const result = await add(w, 'Milk', { quantity: 2 });

    expect(result.line.quantity).toBe(2);
    // One purchase still standing, reported exactly as a read would report it.
    expect(result.line.boughtCount).toBe(1);
    expect(result.line.lastSettlementOutcome).toBe(SettlementOutcome.BOUGHT);
  });

  it('leaves a line at the ceiling as it was instead of refusing the add', async () => {
    // A wanted line is never raised now (plan 0260 A1), so the add that used
    // to be capped here writes nothing.
    const w = build({
      holds: [{ id: 'li1', content: 'milk', quantity: LINE_QUANTITY_MAX }],
    });

    const result = await add(w, 'milk', { quantity: 5 });

    expect(result.outcome).toBe('ALREADY_ON_LIST');
    expect(result.line.quantity).toBe(LINE_QUANTITY_MAX);
  });

  it('bumps the version of a raise, as every quantity write does', async () => {
    const w = build({ holds: [{ id: 'li1', content: 'milk', quantity: 0 }] });

    const result = await add(w, 'milk');

    expect(result.line.version).toBe(5);
  });

  it('keeps the version of a line it only met (plan 0260, section 2)', async () => {
    const w = build({ holds: [{ id: 'li1', content: 'milk', quantity: 1 }] });

    const result = await add(w, 'milk');

    expect(result.line.version).toBe(4);
  });
});

describe('an add that creates still creates (plan 0091, section 4)', () => {
  it('says so, and announces the new line', async () => {
    const w = build({ holds: [{ id: 'li1', content: 'bread', position: 3 }] });

    const result = await add(w, 'Milk', { quantity: 2 });

    expect(result.merged).toBe(false);
    expect(result.line.content).toBe('Milk');
    expect(result.line.quantity).toBe(2);
    expect(result.line.position).toBe(4);
    expect(w.events.map((e) => e.event)).toEqual([RealtimeEvent.LineAdded]);
  });

  it('refuses a quantity outside the bounds before it looks for a match', async () => {
    const w = build({ holds: [{ id: 'li1', content: 'milk' }] });

    await expect(add(w, 'milk', { quantity: -1 })).rejects.toThrow(
      /at least 0/
    );
    expect(w.saved).toHaveLength(0);
    expect(w.events).toHaveLength(0);
  });

  it('refuses a caller who cannot write the list', async () => {
    const w = build({
      holds: [{ id: 'li1', content: 'milk' }],
      permissions: [ListPermission.READ],
    });

    await expect(add(w, 'milk')).rejects.toThrow(/write access/);
    expect(w.saved).toHaveLength(0);
  });
});

/**
 * Who hears an add, beyond the list room (plan 0139, section 3).
 *
 * Every write to a list line is a write to every basket that covers the list,
 * because since plan 0136 a basket stores no lines and reads the lines of the
 * lists it covers. Which baskets those are is `BasketAnnouncer`'s question and
 * is proven in its own spec; what is asserted here is that this service asks it,
 * once per write, naming the lines the write touched.
 */
describe('what an add tells the baskets', () => {
  it('announces once, naming the list and the line it created', async () => {
    const w = build({});

    const result = await add(w, 'Milk');

    expect(announcer.calls.linesChanged).toEqual([
      { listId: LIST_ID, lineIds: [result.line.id] },
    ]);
  });

  it('announces once for an add that raised a line already there', async () => {
    const w = build({ holds: [{ id: 'li1', content: 'milk', quantity: 0 }] });

    const result = await add(w, 'Milk', { quantity: 2 });

    // A raise is an update of a line already on the screen, and the basket
    // that holds that row needs telling exactly once either way.
    expect(result.merged).toBe(true);
    expect(announcer.calls.linesChanged).toEqual([
      { listId: LIST_ID, lineIds: ['li1'] },
    ]);
  });

  it('tells nobody about an add that met a wanted line (plan 0260 A1)', async () => {
    const w = build({ holds: [{ id: 'li1', content: 'milk', quantity: 1 }] });

    await add(w, 'Milk', { quantity: 2 });
    await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [{ content: 'milk' }],
    });

    expect(announcer.calls.linesChanged).toEqual([]);
  });

  it('tells nobody when the write was refused', async () => {
    const w = build({ permissions: [ListPermission.READ] });

    await expect(add(w, 'Milk')).rejects.toThrow(/write access/);

    // The announcement follows the commit, so a write that never happened
    // announces nothing.
    expect(announcer.calls.linesChanged).toEqual([]);
  });

  it('announces once for a whole batch, naming every line', async () => {
    const w = build({});

    const results = await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [{ content: 'Milk' }, { content: 'Bread' }, { content: 'Eggs' }],
    });

    // Three `line.added` events, because each carries a whole line and a client
    // applies them one at a time. One basket announcement, because a basket
    // reads again whatever it is told and three nudges would be three reads of
    // the same basket for one write.
    expect(w.events).toHaveLength(3);
    expect(announcer.calls.linesChanged).toEqual([
      { listId: LIST_ID, lineIds: results.map((entry) => entry.line.id) },
    ]);
  });

  it('announces nothing for a reorder', async () => {
    const w = build({
      holds: [
        { id: 'li1', content: 'milk' },
        { id: 'li2', content: 'bread' },
      ],
    });

    await w.service.reorder({
      userId: ADDER,
      listId: LIST_ID,
      orderedLineIds: ['li2', 'li1'],
    });

    // A basket computes its own order (plan 0141), so the order a list is drawn
    // in is not a fact any basket reads.
    expect(announcer.calls.linesChanged).toEqual([]);
  });
});

/**
 * A typed name meets the line that holds that product (plan 0228).
 *
 * The identities of plan 0091 keep a free text add apart from every line that
 * holds a product. Plan 0228 adds a second lookup after them, for a free text
 * add alone: the lines that hold a product or a group under the typed name. One
 * is raised, two or more are a question when the caller can ask one, and the
 * caller answers with the line it chose or with a new line.
 */
describe('a typed name meets the line that holds that product (plan 0228)', () => {
  /** Two lines called "Leche entera", one per product. */
  const twoMilks = {
    holds: [
      { id: WHOLE_LINE, content: 'Leche entera', quantity: 2, position: 1 },
      {
        id: OAT_LINE,
        content: 'Leche entera',
        quantity: 1,
        position: 2,
        named: false,
        approvalStatus: LineApprovalStatus.PENDING,
      },
    ],
    products: [
      { lineId: WHOLE_LINE, itemId: WHOLE, position: 0 },
      { lineId: OAT_LINE, itemId: OAT, position: 0 },
    ],
  };
  /** The same two at zero, the first counting grams (plan 0260 R3). */
  const keptMilks = {
    holds: [
      { ...twoMilks.holds[0], quantity: 0, unit: 'GRAM' as LineUnit },
      { ...twoMilks.holds[1], quantity: 0 },
    ],
    products: twoMilks.products,
  };

  it('raises the one kept product line of that name, and announces an update', async () => {
    const w = build({
      holds: [{ id: 'li1', content: 'Leche entera', quantity: 0 }],
      products: [{ lineId: 'li1', itemId: WHOLE, position: 0 }],
    });

    const result = await add(w, '  leche ENTERA ', { quantity: 3 });

    expect(result.merged).toBe(true);
    expect(result.outcome).toBe('RAISED');
    expect(result.line).toMatchObject({
      id: 'li1',
      quantity: 3,
      itemIds: [WHOLE],
      content: 'Leche entera',
    });
    expect(w.saved.filter((row) => row.id !== 'li1')).toEqual([]);
    expect(w.events.map((e) => e.event)).toEqual([RealtimeEvent.LineUpdated]);
  });

  it('meets a line that is not named by the name it holds', async () => {
    const w = build({
      holds: [{ id: 'li1', content: 'Huevos', named: false }],
      products: [{ lineId: 'li1', itemId: WHOLE, position: 0 }],
    });

    const result = await add(w, 'huevos');

    expect(result.merged).toBe(true);
    expect(result.line).toMatchObject({ id: 'li1', named: false });
  });

  it('raises a bought line from zero to the amount added (D2)', async () => {
    const w = build({
      holds: [{ id: 'li1', content: 'Leche entera', quantity: 0 }],
      products: [{ lineId: 'li1', itemId: WHOLE, position: 0 }],
      settled: [{ lineId: 'li1', quantity: 2 }],
    });

    const result = await add(w, 'Leche entera');

    expect(result.merged).toBe(true);
    expect(result.line.id).toBe('li1');
    expect(result.line.quantity).toBe(1);
  });

  it('passes over a rejected product line', async () => {
    const w = build({
      holds: [
        {
          id: REJECTED_LINE,
          content: 'Leche entera',
          position: 1,
          approvalStatus: LineApprovalStatus.REJECTED,
        },
        { id: 'li1', content: 'Leche entera', position: 2 },
      ],
      products: [
        { lineId: REJECTED_LINE, itemId: OAT, position: 0 },
        { lineId: 'li1', itemId: WHOLE, position: 0 },
      ],
    });

    // One candidate, so no question although two rows carry the name.
    const result = await add(w, 'Leche entera', { askIfAmbiguous: true });

    expect(result.merged).toBe(true);
    expect(result.line.id).toBe('li1');
  });

  it('asks about the free text line beside a product line, and lands on it when nobody can be asked (plan 0300, D13)', async () => {
    const w = build({
      holds: [
        { id: 'li-product', content: 'Leche entera', position: 1 },
        { id: 'li-text', content: 'leche entera', quantity: 1, position: 2 },
      ],
      products: [{ lineId: 'li-product', itemId: WHOLE, position: 0 }],
    });

    const asked = await add(w, 'Leche entera', { askIfAmbiguous: true }).catch(
      (error: unknown) => error
    );
    const answered = await add(w, 'Leche entera');

    expect(asked).toBeInstanceOf(LineAddNeedsChoiceException);
    expect(
      (
        (asked as LineAddNeedsChoiceException)
          .details as unknown as LineAddNeedsChoiceDetails
      ).lines.map((line) => line.lineId)
    ).toEqual(['li-product', 'li-text']);
    expect(answered).toMatchObject({
      merged: true,
      outcome: 'ALREADY_ON_LIST',
      line: { id: 'li-text' },
    });
    expect(answered.alreadyOnList.map((line) => line.id)).toEqual([
      'li-product',
      'li-text',
    ]);
    expect(w.saved).toEqual([]);
  });

  it('lets the free text line of the name take a newLine answer too', async () => {
    // Somebody added the free text line between the question and the answer
    // (section 3): a list holds one free text line per name, so it takes it.
    const w = build({
      holds: [
        ...twoMilks.holds,
        { id: 'li-text', content: 'Leche entera', quantity: 1, position: 3 },
      ],
      products: twoMilks.products,
    });

    const result = await add(w, 'Leche entera', { newLine: true });

    expect(result.merged).toBe(true);
    expect(result.line.id).toBe('li-text');
  });

  it('creates a line on a newLine answer, beside the one product line', async () => {
    const w = build({
      holds: [{ id: 'li1', content: 'Leche entera' }],
      products: [{ lineId: 'li1', itemId: WHOLE, position: 0 }],
    });

    const result = await add(w, 'Leche entera', { newLine: true });

    expect(result.merged).toBe(false);
    expect(result.line.id).not.toBe('li1');
    expect(result.line.itemIds).toEqual([]);
    expect(w.events.map((e) => e.event)).toEqual([RealtimeEvent.LineAdded]);
  });

  it('asks which line, with the lines in details, when two kept lines hold a product and the caller can ask', async () => {
    const w = build({
      ...keptMilks,
      holds: [
        ...keptMilks.holds,
        {
          id: 'li-group',
          content: 'LECHE ENTERA',
          quantity: 0,
          position: 3,
          productGroupId: GROUP,
        },
      ],
    });

    const refused = await add(w, 'leche entera', {
      askIfAmbiguous: true,
    }).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(LineAddNeedsChoiceException);
    const exception = refused as LineAddNeedsChoiceException;
    expect(exception.code).toBe(ERROR_CODES.LINE_ADD_NEEDS_CHOICE);
    expect(exception.exposesDetails).toBe(true);
    expect(exception.messageArgs).toEqual({ content: 'leche entera' });
    expect(exception.details).toEqual({
      lines: [
        {
          lineId: WHOLE_LINE,
          content: 'Leche entera',
          named: true,
          quantity: 0,
          unit: 'GRAM',
          itemIds: [WHOLE],
          productGroupId: null,
          categoryId: null,
          approvalStatus: LineApprovalStatus.APPROVED,
          // The add said one piece and the line counts grams: one step of
          // grams (plan 0260 R4).
          outcome: 'RAISED',
          resultingQuantity: 25,
        },
        {
          lineId: OAT_LINE,
          content: 'Leche entera',
          named: false,
          quantity: 0,
          unit: 'UNIT',
          itemIds: [OAT],
          productGroupId: null,
          categoryId: null,
          approvalStatus: LineApprovalStatus.PENDING,
          outcome: 'RAISED',
          resultingQuantity: 1,
        },
        {
          lineId: 'li-group',
          content: 'LECHE ENTERA',
          named: true,
          quantity: 0,
          unit: 'UNIT',
          itemIds: [],
          productGroupId: GROUP,
          categoryId: null,
          approvalStatus: LineApprovalStatus.APPROVED,
          outcome: 'RAISED',
          resultingQuantity: 1,
        },
      ],
      // True for every typed name (plan 0300, D12).
      newLineOffered: true,
    });
    // Nothing written and nothing announced.
    expect(w.saved).toEqual([]);
    expect(w.events).toEqual([]);
    expect(announcer.calls.linesChanged).toEqual([]);
  });

  it('names the lines in list position order, at most LINE_ADD_CHOICE_MAX of them', async () => {
    const count = LINE_ADD_CHOICE_MAX + 2;
    const ids = Array.from({ length: count }, (_, i) => `li-${100 + i}`);
    const seeds = ids.map((id, i) => ({
      id,
      content: 'Leche',
      quantity: 0,
      position: i + 1,
    }));
    const w = build({
      // Seeded in reverse, so the order of the answer is the positions' own.
      holds: [...seeds].reverse(),
      products: ids.map((id) => ({ lineId: id, itemId: WHOLE, position: 0 })),
    });

    const refused = (await add(w, 'leche', { askIfAmbiguous: true }).catch(
      (error: unknown) => error
    )) as LineAddNeedsChoiceException;

    expect(refused).toBeInstanceOf(LineAddNeedsChoiceException);
    const details = refused.details as unknown as LineAddNeedsChoiceDetails;
    expect(details.lines.map((line) => line.lineId)).toEqual(
      ids.slice(0, LINE_ADD_CHOICE_MAX)
    );
  });

  it('asks about two wanted lines of the name, and answers both without the flag (the owner, 2026-11-16)', async () => {
    // Changed on purpose by the owner's ruling of 2026-11-16: R3 marked every
    // wanted line and asked nothing.
    const w = build({ ...twoMilks, permissions: DECIDER });

    const asked = await add(w, 'Leche entera', { askIfAmbiguous: true }).catch(
      (error: unknown) => error
    );
    const result = await add(w, 'Leche entera');

    expect(asked).toBeInstanceOf(LineAddNeedsChoiceException);
    expect(
      (
        (asked as LineAddNeedsChoiceException)
          .details as unknown as LineAddNeedsChoiceDetails
      ).lines.map(({ lineId, outcome, quantity, resultingQuantity }) => ({
        lineId,
        outcome,
        quantity,
        resultingQuantity,
      }))
    ).toEqual([
      {
        lineId: WHOLE_LINE,
        outcome: 'RAISED',
        quantity: 2,
        resultingQuantity: 3,
      },
      {
        lineId: OAT_LINE,
        outcome: 'RAISED',
        quantity: 1,
        resultingQuantity: 2,
      },
    ]);
    expect(result).toMatchObject({
      merged: true,
      outcome: 'ALREADY_ON_LIST',
      line: { id: WHOLE_LINE },
    });
    expect(result.alreadyOnList.map((line) => line.id)).toEqual([
      WHOLE_LINE,
      OAT_LINE,
    ]);
    expect(w.saved).toEqual([]);
    expect(w.events).toEqual([]);
    expect(w.recorded).toEqual([]);
    expect(announcer.calls.linesChanged).toEqual([]);
  });

  it('asks about a wanted line and a kept one alike, each with what choosing it does (the owner, 2026-11-16)', async () => {
    // Changed on purpose by the owner's ruling of 2026-11-16: R3 marked the
    // wanted line alone and asked nothing.
    const w = build({
      ...twoMilks,
      permissions: DECIDER,
      holds: [{ ...twoMilks.holds[0], quantity: 0 }, twoMilks.holds[1]],
    });

    const asked = await add(w, 'Leche entera', {
      askIfAmbiguous: true,
      quantity: 3,
    }).catch((error: unknown) => error);

    expect(asked).toBeInstanceOf(LineAddNeedsChoiceException);
    expect(
      (
        (asked as LineAddNeedsChoiceException)
          .details as unknown as LineAddNeedsChoiceDetails
      ).lines.map(({ lineId, outcome, quantity, resultingQuantity }) => ({
        lineId,
        outcome,
        quantity,
        resultingQuantity,
      }))
    ).toEqual([
      {
        lineId: WHOLE_LINE,
        outcome: 'RAISED',
        quantity: 0,
        resultingQuantity: 3,
      },
      {
        lineId: OAT_LINE,
        outcome: 'RAISED',
        quantity: 1,
        resultingQuantity: 4,
      },
    ]);
    expect(w.saved).toEqual([]);
    expect(w.events).toEqual([]);
  });

  it('raises the first of two kept product lines when the caller cannot ask (plan 0300, rule 9)', async () => {
    // Changed on purpose by plan 0300: both were answered and none was raised.
    const w = build(keptMilks);

    const result = await add(w, 'Leche entera');

    expect(result).toMatchObject({
      merged: true,
      outcome: 'RAISED',
      line: { id: WHOLE_LINE, quantity: 25 },
      alreadyOnList: [],
    });
    expect(w.saved.map((row) => row.id)).toEqual([WHOLE_LINE]);
  });

  it('creates a line when no line holds the name', async () => {
    const w = build({
      holds: [{ id: 'li1', content: 'Leche desnatada' }],
      products: [{ lineId: 'li1', itemId: WHOLE, position: 0 }],
    });

    const result = await add(w, 'Leche entera', { askIfAmbiguous: true });

    expect(result.merged).toBe(false);
  });

  it('creates a line when the one candidate is deleted before it is locked', async () => {
    // The candidate read takes no lock and a delete does not take the list
    // lock, so the only line of the name can be gone by the locked read.
    const w = build({
      holds: [{ id: 'li1', content: 'Leche entera', quantity: 0 }],
      products: [{ lineId: 'li1', itemId: WHOLE, position: 0 }],
      goneBeforeLock: ['li1'],
    });

    const result = await add(w, 'Leche entera');

    expect(result.merged).toBe(false);
    expect(result.line.id).not.toBe('li1');
    expect(result.line).toMatchObject({ content: 'Leche entera', itemIds: [] });
    expect(w.saved.map((row) => row.id)).toEqual([result.line.id]);
    expect(w.events.map((e) => e.event)).toEqual([RealtimeEvent.LineAdded]);
  });

  it('raises the kept line the person chose among the matches', async () => {
    const w = build({
      ...twoMilks,
      holds: [
        twoMilks.holds[0],
        { ...twoMilks.holds[1], quantity: 0 },
        { id: 'li-text', content: 'Leche entera', quantity: 1, position: 3 },
      ],
    });

    // Chosen over the free text line of the name, because the person picked
    // it (target 1.1).
    const result = await add(w, 'Leche entera', {
      intoLineId: OAT_LINE,
      quantity: 2,
    });

    expect(result.merged).toBe(true);
    expect(result).toMatchObject({
      outcome: 'RAISED',
      line: { id: OAT_LINE, quantity: 2 },
    });
    expect(w.saved.map((row) => row.id)).toEqual([OAT_LINE]);
  });

  it('refuses a chosen line the add does not meet (the owner, 2026-11-16)', async () => {
    // Changed on purpose by the owner's ruling of 2026-11-16: a chosen line
    // need not have carried the typed name (target 4).
    const w = build({
      ...twoMilks,
      holds: [twoMilks.holds[0], { ...twoMilks.holds[1], quantity: 0 }],
    });

    await expect(
      add(w, 'Leche', { intoLineId: OAT_LINE, quantity: 2 })
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(w.saved).toEqual([]);
    expect(w.events).toEqual([]);
  });

  it('adds a step to the wanted product line the person chose (plan 0300, D3)', async () => {
    const w = build({ ...twoMilks, permissions: DECIDER });

    const result = await add(w, 'Leche entera', { intoLineId: OAT_LINE });

    expect(result).toMatchObject({
      outcome: 'RAISED',
      merged: true,
      line: { id: OAT_LINE, quantity: 2, itemIds: [OAT] },
      alreadyOnList: [],
    });
    expect(w.saved.map((row) => row.id)).toEqual([OAT_LINE]);
  });

  it('refuses a chosen line of another list, and never creates instead', async () => {
    const w = build({
      holds: [
        ...twoMilks.holds,
        { id: ELSEWHERE_LINE, content: 'Leche entera', listId: 'l2' },
      ],
      products: twoMilks.products,
    });

    await expect(
      add(w, 'Leche entera', { intoLineId: ELSEWHERE_LINE })
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(w.saved).toEqual([]);
    expect(w.events).toEqual([]);
  });

  it('refuses a chosen line that is rejected, or that does not exist', async () => {
    const w = build({
      holds: [
        {
          id: REJECTED_LINE,
          content: 'Leche entera',
          approvalStatus: LineApprovalStatus.REJECTED,
        },
      ],
    });

    await expect(
      add(w, 'Leche entera', { intoLineId: REJECTED_LINE })
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      add(w, 'Leche entera', { intoLineId: GONE_LINE })
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(w.saved).toEqual([]);
  });

  it('refuses intoLineId beside newLine true as a validation error', async () => {
    const w = build(twoMilks);

    await expect(
      add(w, 'Leche entera', { intoLineId: OAT_LINE, newLine: true })
    ).rejects.toBeInstanceOf(ValidationException);
    expect(w.saved).toEqual([]);
  });

  it('refuses an intoLineId that is not a uuid as a validation error', async () => {
    const w = build(twoMilks);

    await expect(
      add(w, 'Leche entera', { intoLineId: 'li-oat' })
    ).rejects.toMatchObject({
      constructor: ValidationException,
      messageArgs: { field: 'intoLineId' },
    });
    expect(w.saved).toEqual([]);
  });

  it('reads the fields on a product add too, by its own matches (the owner, 2026-11-16)', async () => {
    // Changed on purpose by the owner's ruling of 2026-11-16: a product add
    // ignored the three fields.
    const w = build(twoMilks);

    // A third product meets no line: the flag asks nothing, and a chosen
    // line that is not a match is refused.
    const third = await add(w, 'Leche entera', {
      itemIds: [GROUP],
      askIfAmbiguous: true,
    });
    const chosenElsewhere = await add(w, 'Leche entera', {
      itemIds: [GROUP],
      intoLineId: WHOLE_LINE,
    }).catch((error: unknown) => error);
    // The product of one line of the name is one match: no question.
    const same = await add(w, 'Leche entera', {
      itemIds: [WHOLE],
      askIfAmbiguous: true,
      newLine: false,
    });

    expect(third.merged).toBe(false);
    expect(third.line.itemIds).toEqual([GROUP]);
    expect(chosenElsewhere).toBeInstanceOf(NotFoundException);
    expect(same).toMatchObject({ merged: true, outcome: 'ALREADY_ON_LIST' });
    expect(same.line.id).toBe(WHOLE_LINE);
  });

  it('meets the product line of a typed name in a batch too (plan 0260, section 4)', async () => {
    // Changed on purpose by plan 0260: a batch item created beside it.
    const w = build({
      holds: [{ id: 'li1', content: 'Leche entera' }],
      products: [{ lineId: 'li1', itemId: WHOLE, position: 0 }],
    });

    const [result] = await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [{ content: 'Leche entera' }],
    });

    expect(result).toMatchObject({
      merged: true,
      outcome: 'ALREADY_ON_LIST',
      line: { id: 'li1' },
    });
    expect(w.saved).toEqual([]);
  });
});

/**
 * An add that meets a line already on the list adds nothing (plan 0260).
 *
 * The cases of section 7.1 not already asserted above, where the describes of
 * plans 0091, 0228 and 0246 now read the new rule.
 */
describe('an add that meets a line already on the list adds nothing (plan 0260)', () => {
  /** A line of several products (velista 0183) that holds WHOLE and OAT. */
  const several = (quantity: number, unit: LineUnit) => ({
    holds: [{ id: 'li-mix', content: 'Leche', quantity, unit }],
    products: [
      { lineId: 'li-mix', itemId: WHOLE, position: 0 },
      { lineId: 'li-mix', itemId: OAT, position: 1 },
    ],
  });

  it('writes nothing, records nothing and emits nothing for a product add of its wanted line', async () => {
    const w = build({
      holds: [{ id: 'li1', content: 'Plátanos', quantity: 750, unit: 'GRAM' }],
      products: [{ lineId: 'li1', itemId: WHOLE, position: 0 }],
    });

    const result = await add(w, 'Plátanos', {
      itemIds: [WHOLE],
      unit: 'GRAM',
    });

    expect(result).toEqual({
      line: expect.objectContaining({
        id: 'li1',
        quantity: 750,
        unit: 'GRAM',
        version: 4,
        itemIds: [WHOLE],
      }),
      merged: true,
      outcome: 'ALREADY_ON_LIST',
      alreadyOnList: [expect.objectContaining({ id: 'li1', version: 4 })],
    });
    // `saved` is every call of the repository's `save`.
    expect(w.saved).toEqual([]);
    expect(w.recorded).toEqual([]);
    expect(w.events).toEqual([]);
    expect(announcer.calls.linesChanged).toEqual([]);
  });

  it('raises the same line at zero to one step, 25 in GRAM and 1 in UNIT, and answers RAISED', async () => {
    const weighed = build({
      holds: [{ id: 'li1', content: 'Plátanos', quantity: 0, unit: 'GRAM' }],
      products: [{ lineId: 'li1', itemId: WHOLE, position: 0 }],
    });
    const counted = build({
      holds: [{ id: 'li1', content: 'Plátanos', quantity: 0 }],
      products: [{ lineId: 'li1', itemId: WHOLE, position: 0 }],
    });

    const grams = await add(weighed, 'Plátanos', {
      itemIds: [WHOLE],
      unit: 'GRAM',
    });
    const pieces = await add(counted, 'Plátanos', { itemIds: [WHOLE] });

    expect(grams).toMatchObject({
      outcome: 'RAISED',
      merged: true,
      alreadyOnList: [],
      line: { id: 'li1', quantity: 25, version: 5 },
    });
    expect(pieces).toMatchObject({
      outcome: 'RAISED',
      line: { id: 'li1', quantity: 1 },
    });
    expect(weighed.recorded.map((entry) => entry.kind)).toEqual(['edited']);
    expect(weighed.events.map((entry) => entry.event)).toEqual([
      RealtimeEvent.LineUpdated,
    ]);
  });

  it('meets a wanted line of several products that holds the product (R5)', async () => {
    const w = build(several(500, 'GRAM'));

    const result = await add(w, 'Leche entera', {
      itemIds: [WHOLE],
      unit: 'GRAM',
    });

    expect(result).toMatchObject({
      outcome: 'ALREADY_ON_LIST',
      line: { id: 'li-mix', quantity: 500, itemIds: [WHOLE, OAT] },
    });
    expect(w.saved).toEqual([]);
  });

  it('raises a kept line of several products that holds the product (R5)', async () => {
    const w = build(several(0, 'GRAM'));

    const result = await add(w, 'Leche entera', {
      itemIds: [OAT],
      unit: 'GRAM',
    });

    expect(result).toMatchObject({
      outcome: 'RAISED',
      line: { id: 'li-mix', quantity: 25, itemIds: [WHOLE, OAT] },
    });
    // The line keeps its products: nothing of the add's is written onto it.
    expect(w.items.rows.map((row) => row.itemId)).toEqual([WHOLE, OAT]);
  });

  it('refuses a product held only by a line of several products in another unit (R5)', async () => {
    const w = build(several(3, 'UNIT'));

    const refused = await add(w, 'Leche entera', {
      itemIds: [WHOLE],
      unit: 'GRAM',
    }).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(LineUnitDiffersException);
    expect((refused as LineUnitDiffersException).details).toEqual({
      line: { lineId: 'li-mix', content: 'Leche', unit: 'UNIT', quantity: 3 },
      unit: 'GRAM',
      index: null,
    });
    expect(w.saved).toEqual([]);
    expect(w.events).toEqual([]);
  });

  // The owner's ruling of 2026-11-12: an add lands on a line of its own unit
  // that holds the product, and is refused "only" when no line of its unit
  // holds it, even when its identity line counts in another unit.
  describe('a line of its own unit wins over an earlier identity line of another unit (2026-11-12)', () => {
    /** "Leche" counts 2 pieces of WHOLE; "Desayuno" holds WHOLE and OAT in ml. */
    const breakfast = (quantity: number) => ({
      holds: [
        { id: 'li-leche', content: 'Leche', quantity: 2, position: 1 },
        {
          id: 'li-desayuno',
          content: 'Desayuno',
          quantity,
          unit: 'MILLILITER' as LineUnit,
          position: 3,
        },
      ],
      products: [
        { lineId: 'li-leche', itemId: WHOLE, position: 0 },
        { lineId: 'li-desayuno', itemId: WHOLE, position: 0 },
        { lineId: 'li-desayuno', itemId: OAT, position: 1 },
      ],
    });

    it('meets the wanted line of its unit, and writes nothing', async () => {
      const w = build(breakfast(500));

      const result = await add(w, 'Leche', {
        itemIds: [WHOLE],
        unit: 'MILLILITER',
      });

      expect(result).toMatchObject({
        outcome: 'ALREADY_ON_LIST',
        line: { id: 'li-desayuno', content: 'Desayuno', quantity: 500 },
      });
      expect(result.alreadyOnList.map((line) => line.id)).toEqual([
        'li-desayuno',
      ]);
      expect(w.saved).toEqual([]);
      expect(w.events).toEqual([]);
    });

    it('raises the kept line of its unit by the add amount', async () => {
      const w = build(breakfast(0));

      const result = await add(w, 'Leche', {
        itemIds: [WHOLE],
        unit: 'MILLILITER',
      });

      expect(result).toMatchObject({
        outcome: 'RAISED',
        line: { id: 'li-desayuno', quantity: 25, unit: 'MILLILITER' },
      });
      expect(w.saved.map((row) => row.id)).toEqual(['li-desayuno']);
    });

    it('still refuses, naming the earliest line, when no line of its unit holds it', async () => {
      const w = build(breakfast(500));

      const refused = await add(w, 'Leche', {
        itemIds: [WHOLE],
        unit: 'GRAM',
      }).catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(LineUnitDiffersException);
      expect((refused as LineUnitDiffersException).details).toEqual({
        line: {
          lineId: 'li-leche',
          content: 'Leche',
          unit: 'UNIT',
          quantity: 2,
        },
        unit: 'GRAM',
        index: null,
      });
    });

    it.each([
      ['wanted', 500, 'ALREADY_ON_LIST', 500],
      ['kept', 0, 'RAISED', 25],
    ] as const)(
      'holds a batch to the same rule, %s',
      async (_, quantity, outcome, after) => {
        const w = build(breakfast(quantity));

        const results = await w.service.addMany({
          userId: ADDER,
          listId: LIST_ID,
          items: [
            { content: 'Bread' },
            { content: 'Leche', itemIds: [WHOLE], unit: 'MILLILITER' },
          ],
        });

        expect(results[1]).toMatchObject({
          outcome,
          line: { id: 'li-desayuno', quantity: after },
        });
        expect(results[0].outcome).toBe('CREATED');
      }
    );

    it('refuses a batch with details.index when no line of its unit holds it', async () => {
      const w = build(breakfast(500));

      const refused = await w.service
        .addMany({
          userId: ADDER,
          listId: LIST_ID,
          items: [{ content: 'Leche', itemIds: [WHOLE], unit: 'GRAM' }],
        })
        .catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(LineUnitDiffersException);
      expect((refused as LineUnitDiffersException).details).toMatchObject({
        line: { lineId: 'li-leche' },
        index: 0,
      });
      expect(w.saved).toEqual([]);
    });
  });

  it('creates beside a line of several products that does not hold every product', async () => {
    const w = build({
      holds: [{ id: 'li-mix', content: 'Leche', quantity: 1 }],
      products: [{ lineId: 'li-mix', itemId: WHOLE, position: 0 }],
    });

    const result = await add(w, 'Leche', { itemIds: [WHOLE, OAT] });

    expect(result.outcome).toBe('CREATED');
    expect(result.line.id).not.toBe('li-mix');
  });

  it('raises the one kept GRAM candidate of a typed name to 25, whatever the add stated (R4)', async () => {
    for (const extra of [{}, { quantity: 3, unit: 'UNIT' as LineUnit }]) {
      const w = build({
        holds: [{ id: 'li1', content: 'Plátanos', quantity: 0, unit: 'GRAM' }],
        products: [{ lineId: 'li1', itemId: WHOLE, position: 0 }],
      });
      const asks = jest.spyOn(
        w.service as unknown as { needsChoice: () => unknown },
        'needsChoice'
      );

      const result = await add(w, 'plátanos', extra);

      expect(result).toMatchObject({
        outcome: 'RAISED',
        line: { id: 'li1', quantity: 25, unit: 'GRAM' },
      });
      expect(asks).not.toHaveBeenCalled();
    }
  });

  it('meets a wanted line in a batch, and writes nothing for that item', async () => {
    const w = build({
      holds: [{ id: 'li1', content: 'Plátanos', quantity: 750, unit: 'GRAM' }],
      products: [{ lineId: 'li1', itemId: WHOLE, position: 0 }],
    });

    const results = await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [
        { content: 'Plátanos', itemIds: [WHOLE], unit: 'GRAM' },
        { content: 'Bread' },
      ],
    });

    expect(results[0]).toMatchObject({
      merged: true,
      outcome: 'ALREADY_ON_LIST',
      line: { id: 'li1', quantity: 750, version: 4 },
    });
    expect(results[1].outcome).toBe('CREATED');
    expect(w.saved.map((row) => row.content)).toEqual(['Bread']);
    expect(w.events.map((entry) => entry.line.id)).toEqual([
      results[1].line.id,
    ]);
    expect(announcer.calls.linesChanged).toEqual([
      { listId: LIST_ID, lineIds: [results[1].line.id] },
    ]);
  });

  it('meets a line an earlier item of the batch raised, and adds nothing more (R6)', async () => {
    const w = build({ holds: [{ id: 'li1', content: 'milk', quantity: 0 }] });

    const results = await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [
        { content: 'Milk', quantity: 2 },
        { content: 'MILK', quantity: 5 },
      ],
    });

    expect(results.map((entry) => entry.outcome)).toEqual([
      'RAISED',
      'ALREADY_ON_LIST',
    ]);
    expect(results.map((entry) => entry.line.quantity)).toEqual([2, 2]);
    expect(w.saved).toHaveLength(1);
  });

  it('refuses the whole batch with details.index for a product item met only in another unit (R7)', async () => {
    const w = build({
      holds: [{ id: 'li1', content: 'Plátanos', quantity: 3 }],
      products: [{ lineId: 'li1', itemId: WHOLE, position: 0 }],
    });

    const refused = await w.service
      .addMany({
        userId: ADDER,
        listId: LIST_ID,
        items: [
          { content: 'Bread' },
          { content: 'Plátanos', itemIds: [WHOLE], unit: 'GRAM' },
        ],
      })
      .catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(LineUnitDiffersException);
    expect((refused as LineUnitDiffersException).details).toEqual({
      line: {
        lineId: 'li1',
        content: 'Plátanos',
        unit: 'UNIT',
        quantity: 3,
      },
      unit: 'GRAM',
      index: 1,
    });
    expect(w.saved).toEqual([]);
    expect(w.recorded).toEqual([]);
    expect(w.events).toEqual([]);
    expect(announcer.calls.linesChanged).toEqual([]);
  });

  // Review round 1: a batch meets what it has itself raised or planned to
  // create the way a single add meets those lines once they are written.
  it('meets the candidate an earlier item raised, and raises no earlier kept one (R6)', async () => {
    const w = build({
      holds: [
        { id: 'li-k', content: 'Leche', quantity: 0, position: 1 },
        { id: 'li-l', content: 'Leche', quantity: 0, position: 2 },
      ],
      products: [
        { lineId: 'li-k', itemId: WHOLE, position: 0 },
        { lineId: 'li-l', itemId: OAT, position: 0 },
      ],
    });

    const results = await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [{ content: 'Leche', itemIds: [OAT] }, { content: 'leche' }],
    });

    // The raise put li-l at the top of the list, so the second item lands on it
    // as a single add after it would (plan 0300, rule 10).
    expect(results.map((entry) => entry.outcome)).toEqual([
      'RAISED',
      'ALREADY_ON_LIST',
    ]);
    expect(results[1].line.id).toBe('li-l');
    expect(results[1].alreadyOnList.map((line) => line.id)).toEqual([
      'li-k',
      'li-l',
    ]);
    expect(w.saved.map((row) => row.id)).toEqual(['li-l']);
  });

  it('answers both kept lines that hold a product in a batch, and raises neither (R5; the owner, 2026-11-16)', async () => {
    const w = build({
      holds: [
        { id: 'li-k', content: 'Café con leche', quantity: 0, position: 1 },
        { id: 'li-l', content: 'Avena', quantity: 0, position: 2 },
      ],
      products: [
        { lineId: 'li-k', itemId: WHOLE, position: 0 },
        { lineId: 'li-k', itemId: OAT, position: 1 },
        { lineId: 'li-l', itemId: OAT, position: 0 },
      ],
    });

    const results = await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [
        { content: 'Avena', itemIds: [OAT] },
        { content: 'Oat drink', itemIds: [OAT] },
      ],
    });

    // The first item meets li-l by its identity and li-k by holding OAT: two
    // matches, so nothing is raised for it (the owner, 2026-11-16). The
    // second meets the same two and is answered with both.
    expect(results.map((entry) => entry.outcome)).toEqual([
      'ALREADY_ON_LIST',
      'ALREADY_ON_LIST',
    ]);
    expect(results[1].alreadyOnList.map((line) => line.id)).toEqual([
      'li-k',
      'li-l',
    ]);
    expect(w.saved).toEqual([]);
  });

  it('meets a product line this batch creates with a later item of its name (R6)', async () => {
    const w = build({});

    const results = await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [{ content: 'Leche', itemIds: [WHOLE] }, { content: 'leche' }],
    });

    expect(results.map((entry) => entry.outcome)).toEqual([
      'CREATED',
      'ALREADY_ON_LIST',
    ]);
    expect(results[1].line.id).toBe(results[0].line.id);
    expect(results[1].alreadyOnList.map((line) => line.id)).toEqual([
      results[0].line.id,
    ]);
    expect(w.saved).toHaveLength(1);
  });

  it('raises the kept candidate of a typed name when every wanted one is gone', async () => {
    const w = build({
      holds: [
        { id: 'li-w', content: 'Leche', quantity: 2, position: 1 },
        { id: 'li-k', content: 'Leche', quantity: 0, position: 2 },
      ],
      products: [
        { lineId: 'li-w', itemId: WHOLE, position: 0 },
        { lineId: 'li-k', itemId: OAT, position: 0 },
      ],
      goneAfterFind: ['li-w'],
    });

    const result = await add(w, 'leche');

    expect(result).toMatchObject({
      outcome: 'RAISED',
      line: { id: 'li-k', quantity: 1 },
    });
    expect(w.saved.map((row) => row.id)).toEqual(['li-k']);
  });

  it('raises the kept candidate in a batch too when every wanted one is gone', async () => {
    const w = build({
      holds: [
        { id: 'li-w', content: 'Leche', quantity: 2, position: 1 },
        { id: 'li-k', content: 'Leche', quantity: 0, position: 2 },
      ],
      products: [
        { lineId: 'li-w', itemId: WHOLE, position: 0 },
        { lineId: 'li-k', itemId: OAT, position: 0 },
      ],
      goneAfterFind: ['li-w'],
    });

    const [result] = await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [{ content: 'leche' }],
    });

    expect(result).toMatchObject({
      outcome: 'RAISED',
      line: { id: 'li-k', quantity: 1 },
    });
    expect(w.saved.map((row) => row.id)).toEqual(['li-k']);
  });
});

// Review round 3 of PR #984: a batch is the sequence of single adds it stands
// for, also where two of its items meet each other, and an answer of
// `ALREADY_ON_LIST` names every wanted line of the add's unit that holds the
// product.
describe('a batch as the sequence of its single adds (plan 0260 R7, review round 3)', () => {
  const batch = (
    w: Harness,
    items: {
      content: string;
      itemIds?: string[];
      unit?: LineUnit;
      named?: boolean;
    }[]
  ) =>
    w.service
      .addMany({ userId: ADDER, listId: LIST_ID, items })
      .catch((error: unknown) => error);

  it.each([
    [
      'two names of one product',
      [
        { content: 'Leche', itemIds: [WHOLE], unit: 'MILLILITER' as LineUnit },
        { content: 'Milk', itemIds: [WHOLE], unit: 'UNIT' as LineUnit },
      ],
    ],
    [
      'a named and an unnamed item of one product',
      [
        { content: 'Leche', itemIds: [WHOLE], unit: 'MILLILITER' as LineUnit },
        {
          content: 'Leche',
          itemIds: [WHOLE],
          unit: 'UNIT' as LineUnit,
          named: false,
        },
      ],
    ],
    [
      'a later item whose products an earlier one holds',
      [
        {
          content: 'Desayuno',
          itemIds: [WHOLE, OAT],
          unit: 'MILLILITER' as LineUnit,
        },
        { content: 'Leche', itemIds: [WHOLE], unit: 'UNIT' as LineUnit },
      ],
    ],
  ])(
    'refuses %s created in two units with the 400 on items',
    async (_, items) => {
      const w = build({});

      const refused = await batch(w, items);

      expect(refused).toBeInstanceOf(ValidationException);
      expect(refused).toMatchObject({ messageArgs: { field: 'items' } });
      expect((refused as Error).message).toBe(
        'items 0 and 1 name one product in two units'
      );
      expect(w.saved).toEqual([]);
      expect(w.events).toEqual([]);
      expect(announcer.calls.linesChanged).toEqual([]);
    }
  );

  it('creates both when the earlier line does not hold every product of the later one, as two single adds do', async () => {
    const w = build({});

    const results = (await batch(w, [
      { content: 'Leche', itemIds: [WHOLE], unit: 'MILLILITER' },
      { content: 'Desayuno', itemIds: [WHOLE, OAT], unit: 'UNIT' },
    ])) as { outcome: string }[];

    expect(results.map((entry) => entry.outcome)).toEqual([
      'CREATED',
      'CREATED',
    ]);
    expect(w.saved).toHaveLength(2);
  });

  it('lets two units of one product through when the list already holds a wanted line in each', async () => {
    const w = build({
      holds: [
        { id: 'li-ml', content: 'Leche', quantity: 500, unit: 'MILLILITER' },
        { id: 'li-ud', content: 'Leche', quantity: 2 },
      ],
      products: [
        { lineId: 'li-ml', itemId: WHOLE, position: 0 },
        { lineId: 'li-ud', itemId: WHOLE, position: 0 },
      ],
    });

    const results = (await batch(w, [
      { content: 'Leche', itemIds: [WHOLE], unit: 'MILLILITER' },
      { content: 'Leche', itemIds: [WHOLE], unit: 'UNIT' },
    ])) as { outcome: string; line: LineView }[];

    expect(results.map((entry) => [entry.outcome, entry.line.id])).toEqual([
      ['ALREADY_ON_LIST', 'li-ml'],
      ['ALREADY_ON_LIST', 'li-ud'],
    ]);
    expect(w.saved).toEqual([]);
  });

  it('lets them through when the list keeps a line in each, and raises both', async () => {
    const w = build({
      holds: [
        { id: 'li-ml', content: 'Leche', quantity: 0, unit: 'MILLILITER' },
        { id: 'li-ud', content: 'Leche', quantity: 0 },
      ],
      products: [
        { lineId: 'li-ml', itemId: WHOLE, position: 0 },
        { lineId: 'li-ud', itemId: WHOLE, position: 0 },
      ],
    });

    const results = (await batch(w, [
      { content: 'Leche', itemIds: [WHOLE], unit: 'MILLILITER' },
      { content: 'Leche', itemIds: [WHOLE], unit: 'UNIT' },
    ])) as { outcome: string; line: LineView }[];

    expect(
      results.map((entry) => [
        entry.outcome,
        entry.line.id,
        entry.line.quantity,
      ])
    ).toEqual([
      ['RAISED', 'li-ml', 25],
      ['RAISED', 'li-ud', 1],
    ]);
  });

  it('refuses the later item with line_unit_differs when only the earlier unit is on the list', async () => {
    const w = build({
      holds: [
        { id: 'li-ml', content: 'Leche', quantity: 500, unit: 'MILLILITER' },
      ],
      products: [{ lineId: 'li-ml', itemId: WHOLE, position: 0 }],
    });

    const refused = await batch(w, [
      { content: 'Leche', itemIds: [WHOLE], unit: 'MILLILITER' },
      { content: 'Leche', itemIds: [WHOLE], unit: 'UNIT' },
    ]);

    expect(refused).toBeInstanceOf(LineUnitDiffersException);
    expect((refused as LineUnitDiffersException).details).toMatchObject({
      line: { lineId: 'li-ml' },
      unit: 'UNIT',
      index: 1,
    });
    expect(w.saved).toEqual([]);
  });
});

describe('an add of a product meets every line of its unit that holds it, kept ones included (the owner, 2026-11-16)', () => {
  // Changed on purpose by the owner's ruling of 2026-11-16: this describe
  // named the wanted lines alone, and a kept identity line was raised before
  // any held line was looked at (section 1 step 3, review round 3).
  /**
   * "Desayuno" at position 1 holds WHOLE and OAT; "Leche" at 2 is the
   * identity line of WHOLE; "Merienda" at 3 holds both, kept; "Carton" at 4
   * holds WHOLE in pieces. All but the last count millilitres.
   */
  const shelf = {
    holds: [
      {
        id: 'li-desayuno',
        content: 'Desayuno',
        quantity: 300,
        unit: 'MILLILITER' as LineUnit,
      },
      {
        id: 'li-leche',
        content: 'Leche',
        quantity: 500,
        unit: 'MILLILITER' as LineUnit,
      },
      {
        id: 'li-merienda',
        content: 'Merienda',
        quantity: 0,
        unit: 'MILLILITER' as LineUnit,
      },
      { id: 'li-carton', content: 'Carton', quantity: 2 },
    ],
    products: [
      { lineId: 'li-desayuno', itemId: WHOLE, position: 0 },
      { lineId: 'li-desayuno', itemId: OAT, position: 1 },
      { lineId: 'li-leche', itemId: WHOLE, position: 0 },
      { lineId: 'li-merienda', itemId: WHOLE, position: 0 },
      { lineId: 'li-merienda', itemId: OAT, position: 1 },
      { lineId: 'li-carton', itemId: WHOLE, position: 0 },
    ],
  };
  const inItsUnit = ['li-desayuno', 'li-leche', 'li-merienda'];

  it('answers all of them on a single add that cannot ask, in position order', async () => {
    const w = build(shelf);

    const result = await add(w, 'Leche', {
      itemIds: [WHOLE],
      unit: 'MILLILITER',
    });

    expect(result.outcome).toBe('ALREADY_ON_LIST');
    expect(result.alreadyOnList.map((line) => line.id)).toEqual(inItsUnit);
    expect(result.line.id).toBe('li-desayuno');
    expect(w.saved).toEqual([]);
    expect(w.events).toEqual([]);
    expect(w.recorded).toEqual([]);
  });

  it('asks about all of them on a single add that can ask', async () => {
    const w = build({ ...shelf, permissions: DECIDER });

    const asked = await add(w, 'Leche', {
      itemIds: [WHOLE],
      unit: 'MILLILITER',
      askIfAmbiguous: true,
    }).catch((error: unknown) => error);

    expect(asked).toBeInstanceOf(LineAddNeedsChoiceException);
    expect(
      (
        (asked as LineAddNeedsChoiceException)
          .details as unknown as LineAddNeedsChoiceDetails
      ).lines.map(({ lineId, unit, outcome, resultingQuantity }) => ({
        lineId,
        unit,
        outcome,
        resultingQuantity,
      }))
    ).toEqual([
      {
        lineId: 'li-desayuno',
        unit: 'MILLILITER',
        outcome: 'RAISED',
        resultingQuantity: 325,
      },
      {
        lineId: 'li-leche',
        unit: 'MILLILITER',
        outcome: 'RAISED',
        resultingQuantity: 525,
      },
      {
        lineId: 'li-merienda',
        unit: 'MILLILITER',
        outcome: 'RAISED',
        resultingQuantity: 25,
      },
    ]);
    expect(w.saved).toEqual([]);
  });

  it('answers all of them in a batch, in position order', async () => {
    const w = build(shelf);

    const [result] = await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [{ content: 'Leche', itemIds: [WHOLE], unit: 'MILLILITER' }],
    });

    expect(result.outcome).toBe('ALREADY_ON_LIST');
    expect(result.alreadyOnList.map((line) => line.id)).toEqual(inItsUnit);
    expect(w.saved).toEqual([]);
  });

  it('raises a kept identity line no more than any other match', async () => {
    const w = build({
      ...shelf,
      holds: shelf.holds.map((seed) =>
        seed.id === 'li-leche' ? { ...seed, quantity: 0 } : seed
      ),
    });

    const result = await add(w, 'Leche', {
      itemIds: [WHOLE],
      unit: 'MILLILITER',
    });

    expect(result.outcome).toBe('ALREADY_ON_LIST');
    expect(result.alreadyOnList.map((line) => line.id)).toEqual(inItsUnit);
    expect(w.saved).toEqual([]);
  });

  it('raises the line chosen among them, kept or wanted (plan 0300, rule 13)', async () => {
    // `intoLineId` is a uuid, so three of the lines take one.
    const uuids: Record<string, string> = {
      'li-merienda': WHOLE_LINE,
      'li-desayuno': OAT_LINE,
      'li-carton': ELSEWHERE_LINE,
    };
    const idOf = (id: string) => uuids[id] ?? id;
    const w = build({
      permissions: DECIDER,
      holds: shelf.holds.map((seed) => ({ ...seed, id: idOf(seed.id) })),
      products: shelf.products.map((row) => ({
        ...row,
        lineId: idOf(row.lineId),
      })),
    });

    const raised = await add(w, 'Leche', {
      itemIds: [WHOLE],
      unit: 'MILLILITER',
      quantity: 200,
      intoLineId: WHOLE_LINE,
    });
    const wanted = await add(w, 'Leche', {
      itemIds: [WHOLE],
      unit: 'MILLILITER',
      intoLineId: OAT_LINE,
    });
    // A line of another unit that holds the product is no match.
    const other = await add(w, 'Leche', {
      itemIds: [WHOLE],
      unit: 'MILLILITER',
      intoLineId: ELSEWHERE_LINE,
    }).catch((error: unknown) => error);

    expect(raised).toMatchObject({
      outcome: 'RAISED',
      merged: true,
      line: { id: WHOLE_LINE, quantity: 200, unit: 'MILLILITER' },
      alreadyOnList: [],
    });
    expect(wanted).toMatchObject({
      outcome: 'RAISED',
      line: { id: OAT_LINE, quantity: 325 },
      alreadyOnList: [],
    });
    expect(other).toBeInstanceOf(NotFoundException);
    expect(w.saved.map((row) => row.id)).toEqual([WHOLE_LINE, OAT_LINE]);
  });

  it('refuses newLine on a product add under newLine, and on a group add (rule 7)', async () => {
    const w = build(shelf);

    for (const extra of [
      { itemIds: [WHOLE] },
      { productGroupId: GROUP },
    ] as const) {
      const refused = await add(w, 'Leche', {
        ...extra,
        unit: 'MILLILITER',
        newLine: true,
      }).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(ValidationException);
      expect((refused as ValidationException).messageArgs).toEqual({
        field: 'newLine',
      });
    }
    expect(w.saved).toEqual([]);
  });
});

describe('a typed batch item lands on one line of its name (plan 0300, rule 10)', () => {
  it('raises the kept free text line rather than the product line this batch raised', async () => {
    const w = build({
      holds: [
        { id: 'li-k', content: 'Leche', quantity: 0, position: 1 },
        { id: 'li-t', content: 'leche', quantity: 0, position: 2 },
      ],
      products: [{ lineId: 'li-k', itemId: WHOLE, position: 0 }],
    });

    const results = await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [
        // Meets li-k alone (its identity) and raises it.
        { content: 'Leche', itemIds: [WHOLE] },
        // Meets the free text line li-t and li-k by name, and lands on li-t.
        { content: 'LECHE' },
      ],
    });

    expect(results.map((entry) => entry.outcome)).toEqual(['RAISED', 'RAISED']);
    expect(results[1].line).toMatchObject({ id: 'li-t', quantity: 1 });
    expect(w.saved.map((row) => row.id)).toEqual(['li-k', 'li-t']);
    expect(announcer.calls.linesChanged).toEqual([
      { listId: LIST_ID, lineIds: ['li-k', 'li-t'] },
    ]);
  });
});

// Review of the choice rule, PR #984: the cap of an answer is taken after the
// deleted lines are dropped, and never cuts the line a batch itself made.
describe('the cap of an answer (plan 0260, review of the choice rule)', () => {
  /** Product id `n`, a uuid like the others of this file. */
  const product = (n: number) =>
    `3f1a0c5e-2b7d-4a6f-8c91-${String(100 + n).padStart(12, '0')}`;
  /** `count` product lines named "Leche", each of its own product, wanted. */
  const lecheLines = (count: number) => ({
    holds: Array.from({ length: count }, (_, i) => ({
      id: `li-${i + 1}`,
      content: 'Leche',
      quantity: 2,
      position: i + 1,
    })),
    products: Array.from({ length: count }, (_, i) => ({
      lineId: `li-${i + 1}`,
      itemId: product(i + 1),
      position: 0,
    })),
  });

  it('drops deleted lines before the cap, so a later match still counts as a match', async () => {
    const shelf = lecheLines(11);
    // The nine after the first are deleted since the read: two matches are
    // left, the first and the eleventh.
    const w = build({
      ...shelf,
      goneAfterFind: shelf.holds.slice(1, 10).map((line) => line.id),
    });

    const result = await add(w, 'leche');

    expect(result.outcome).toBe('ALREADY_ON_LIST');
    expect(result.alreadyOnList.map((line) => line.id)).toEqual([
      'li-1',
      'li-11',
    ]);
    expect(w.saved).toEqual([]);
  });

  it('names a line this batch created among the matches, past the cap', async () => {
    const w = build(lecheLines(LINE_ADD_CHOICE_MAX));

    const results = await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [
        // Its own product: meets nothing, and creates.
        { content: 'Leche', itemIds: [product(99)] },
        // Meets the ten lines on the list and the one just created.
        { content: 'leche' },
      ],
    });

    expect(results.map((entry) => entry.outcome)).toEqual([
      'CREATED',
      'ALREADY_ON_LIST',
    ]);
    const named = results[1].alreadyOnList.map((line) => line.id);
    expect(named).toHaveLength(LINE_ADD_CHOICE_MAX);
    expect(named).toContain(results[0].line.id);
  });

  it('names a line this batch raised among the matches, past the cap', async () => {
    const shelf = lecheLines(LINE_ADD_CHOICE_MAX + 1);
    // The last line is kept at 0, and the first item raises it.
    shelf.holds[LINE_ADD_CHOICE_MAX].quantity = 0;
    const w = build(shelf);

    const results = await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [
        { content: 'Leche', itemIds: [product(LINE_ADD_CHOICE_MAX + 1)] },
        { content: 'leche' },
      ],
    });

    expect(results.map((entry) => entry.outcome)).toEqual([
      'RAISED',
      'ALREADY_ON_LIST',
    ]);
    const named = results[1].alreadyOnList.map((line) => line.id);
    expect(named).toHaveLength(LINE_ADD_CHOICE_MAX);
    expect(named).toContain(`li-${LINE_ADD_CHOICE_MAX + 1}`);
  });
});

describe('a category edited between the read and the lock (plan 0298)', () => {
  const DISH = '9b1d4c7e-3a52-4f68-8d0b-000000000001';
  const INGREDIENT = '9b1d4c7e-3a52-4f68-8d0b-000000000002';
  const soup = (over: Partial<Seed> = {}): Seed => ({
    id: WHOLE_LINE,
    content: 'Sopa',
    ...over,
  });

  it.each([
    ['wanted', 2, 'ALREADY_ON_LIST'],
    ['kept', 0, 'RAISED'],
  ])(
    'picks again when the line of the stated category stores another by then, and lands on a %s one with none',
    async (_, quantity, outcome) => {
      const w = build({
        holds: [soup({ categoryId: DISH }), soup({ id: OAT_LINE, quantity })],
        recategorized: { [WHOLE_LINE]: INGREDIENT },
      });

      const result = await add(w, 'sopa', { categoryId: DISH });

      expect(result).toMatchObject({
        outcome,
        line: { id: OAT_LINE, categoryId: null },
      });
      expect(w.saved.map((row) => row.id)).not.toContain(WHOLE_LINE);
    }
  );

  it('raises a chosen line whatever category it stores by then', async () => {
    const w = build({
      permissions: DECIDER,
      holds: [soup()],
      recategorized: { [WHOLE_LINE]: INGREDIENT },
    });

    expect(
      await add(w, 'sopa', { categoryId: DISH, intoLineId: WHOLE_LINE })
    ).toMatchObject({
      outcome: 'RAISED',
      line: { id: WHOLE_LINE, quantity: 2, categoryId: INGREDIENT },
    });
  });

  it('creates a new line when the line of that category stores another by then', async () => {
    const w = build({
      holds: [soup({ categoryId: DISH })],
      recategorized: { [WHOLE_LINE]: INGREDIENT },
    });

    const result = await add(w, 'sopa', { categoryId: DISH, newLine: true });

    expect(result).toMatchObject({
      outcome: 'CREATED',
      line: { categoryId: DISH },
    });
  });

  it('meets the line when an add states no category, whatever it stores by then', async () => {
    const w = build({
      holds: [soup()],
      recategorized: { [WHOLE_LINE]: INGREDIENT },
    });

    expect(await add(w, 'sopa')).toMatchObject({
      outcome: 'ALREADY_ON_LIST',
      line: { id: WHOLE_LINE, categoryId: INGREDIENT },
    });
  });

  it('refuses a buy for the list rather than land it on that line', async () => {
    const w = build({
      holds: [soup({ quantity: 0, categoryId: DISH })],
      recategorized: { [WHOLE_LINE]: INGREDIENT },
    });
    const prepared = await w.service.prepareTextLineAtZero({
      userId: ADDER,
      listId: LIST_ID,
      content: 'Sopa',
      unit: 'UNIT',
      categoryId: DISH,
    });

    await expect(
      w.transaction((manager) =>
        w.service.textLineAtZeroWithin(manager, prepared)
      )
    ).rejects.toBeInstanceOf(ConflictException);
    expect(w.saved).toEqual([]);
  });
});

describe('a kept line is raised whatever its named flag (the owner, 2026-11-12, ruling 1)', () => {
  it.each([
    ['a named line by an unnamed add', true, false],
    ['an unnamed line by a named add', false, true],
  ])('raises %s', async (_, lineNamed, addNamed) => {
    const w = build({
      holds: [{ id: 'li-k', content: 'Leche', quantity: 0, named: lineNamed }],
      products: [{ lineId: 'li-k', itemId: WHOLE, position: 0 }],
    });

    const result = await add(w, 'Leche entera Hacendado', {
      itemIds: [WHOLE],
      named: addNamed,
    });

    expect(result).toMatchObject({
      outcome: 'RAISED',
      line: { id: 'li-k', quantity: 1 },
    });
    expect(w.saved.map((row) => row.id)).toEqual(['li-k']);
  });
});

/**
 * Plan 0300, section 1: what an add of a typed name does, row by row. "Sopa" is
 * a line with no product unless a test says otherwise.
 */
describe('a typed name that is on the list asks, and a choice adds (plan 0300)', () => {
  const SOUPS = '9b1d4c7e-3a52-4f68-8d0b-000000000001';
  const PASTA = '9b1d4c7e-3a52-4f68-8d0b-000000000002';
  const sopa = (over: Partial<Seed> = {}): Seed => ({
    id: WHOLE_LINE,
    content: 'Sopa',
    ...over,
  });
  const second = (over: Partial<Seed> = {}): Seed =>
    sopa({ id: OAT_LINE, ...over });
  const holdsWhole = [{ lineId: WHOLE_LINE, itemId: WHOLE, position: 0 }];

  const detailsOf = async (
    pending: Promise<unknown>
  ): Promise<LineAddNeedsChoiceDetails> => {
    const refused = await pending.catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(LineAddNeedsChoiceException);
    return (refused as LineAddNeedsChoiceException)
      .details as unknown as LineAddNeedsChoiceDetails;
  };
  const wroteNothing = (w: Harness) => {
    expect(w.saved).toEqual([]);
    expect(w.recorded).toEqual([]);
    expect(w.events).toEqual([]);
  };
  const batchOne = async (w: Harness, categoryId?: string) =>
    (
      await w.service.addMany({
        userId: ADDER,
        listId: LIST_ID,
        items: [{ content: 'sopa', categoryId }],
      })
    )[0];

  describe('a caller that can ask', () => {
    const ask = { askIfAmbiguous: true };

    it('creates a line when none has the name, in the category it states', async () => {
      const w = build({});
      expect(await add(w, 'Sopa', { ...ask, categoryId: SOUPS })).toMatchObject(
        { outcome: 'CREATED', line: { categoryId: SOUPS } }
      );
    });

    it.each([
      ['with no category', null],
      ['in a category', SOUPS],
    ])('is asked about one line %s', async (_, categoryId) => {
      const w = build({
        holds: [sopa({ categoryId })],
        permissions: DECIDER,
      });

      expect(await detailsOf(add(w, 'sopa', ask))).toEqual({
        lines: [
          expect.objectContaining({
            lineId: WHOLE_LINE,
            categoryId,
            quantity: 1,
            outcome: 'RAISED',
            resultingQuantity: 2,
          }),
        ],
        newLineOffered: true,
      });
      wroteNothing(w);
    });

    it('is asked about a line whatever category it states', async () => {
      const w = build({ holds: [sopa({ categoryId: SOUPS })] });
      const details = await detailsOf(
        add(w, 'sopa', { ...ask, categoryId: PASTA })
      );
      expect(details.lines).toHaveLength(1);
      wroteNothing(w);
    });

    it('is asked about one line at zero', async () => {
      const w = build({ holds: [sopa({ quantity: 0 })] });
      expect((await detailsOf(add(w, 'sopa', ask))).lines[0]).toMatchObject({
        outcome: 'RAISED',
        resultingQuantity: 1,
      });
      wroteNothing(w);
    });

    it('is not asked about one line that holds a product, wanted', async () => {
      const w = build({ holds: [sopa()], products: holdsWhole });
      expect(await add(w, 'sopa', ask)).toMatchObject({
        outcome: 'ALREADY_ON_LIST',
        line: { id: WHOLE_LINE, quantity: 1 },
      });
      wroteNothing(w);
    });

    it('is not asked about one line that holds a product, at zero', async () => {
      const w = build({ holds: [sopa({ quantity: 0 })], products: holdsWhole });
      expect(await add(w, 'sopa', ask)).toMatchObject({
        outcome: 'RAISED',
        line: { id: WHOLE_LINE, quantity: 1 },
      });
    });

    it('is asked about a product line and a plain line', async () => {
      const w = build({ holds: [sopa(), second()], products: holdsWhole });
      const details = await detailsOf(add(w, 'sopa', ask));
      expect(details.lines.map((line) => line.lineId)).toEqual([
        WHOLE_LINE,
        OAT_LINE,
      ]);
      expect(details.newLineOffered).toBe(true);
      wroteNothing(w);
    });

    it('is told one step of the unit of the line', async () => {
      const w = build({
        holds: [sopa({ quantity: 1000, unit: 'GRAM' })],
        permissions: DECIDER,
      });
      expect((await detailsOf(add(w, 'sopa', ask))).lines[0]).toMatchObject({
        quantity: 1000,
        unit: 'GRAM',
        resultingQuantity: 1025,
      });
      wroteNothing(w);
    });

    it('is told that a full line stays as it is, and one near the cap reaches it', async () => {
      const w = build({
        permissions: DECIDER,
        holds: [
          sopa({ quantity: LINE_QUANTITY_MAX }),
          second({ quantity: LINE_QUANTITY_MAX - 1, unit: 'GRAM' }),
        ],
      });
      const { lines } = await detailsOf(add(w, 'sopa', ask));
      expect(
        lines.map(({ outcome, resultingQuantity }) => [
          outcome,
          resultingQuantity,
        ])
      ).toEqual([
        ['ALREADY_ON_LIST', LINE_QUANTITY_MAX],
        ['RAISED', LINE_QUANTITY_MAX],
      ]);
    });

    it('is always told of the line with no category, past the cap too', async () => {
      const holds = Array.from({ length: LINE_ADD_CHOICE_MAX + 2 }, (_, i) =>
        sopa({
          id: `li-${100 + i}`,
          categoryId: i === LINE_ADD_CHOICE_MAX ? null : SOUPS,
        })
      );
      const { lines } = await detailsOf(add(build({ holds }), 'sopa', ask));
      expect(lines).toHaveLength(LINE_ADD_CHOICE_MAX);
      expect(lines.map((line) => line.lineId)).toEqual([
        ...holds.slice(0, LINE_ADD_CHOICE_MAX - 1).map((line) => line.id),
        `li-${100 + LINE_ADD_CHOICE_MAX}`,
      ]);
    });

    it('creates when the one line is deleted since the read', async () => {
      const w = build({ holds: [sopa()], goneBeforeLock: [WHOLE_LINE] });
      expect((await add(w, 'sopa', ask)).outcome).toBe('CREATED');
    });
  });

  describe('a choice', () => {
    it('adds one step to a wanted line and records it as an edit', async () => {
      const w = build({ holds: [sopa()], permissions: DECIDER });

      expect(await add(w, 'sopa', { intoLineId: WHOLE_LINE })).toMatchObject({
        outcome: 'RAISED',
        merged: true,
        line: {
          id: WHOLE_LINE,
          quantity: 2,
          version: 5,
          approvalStatus: LineApprovalStatus.APPROVED,
        },
        alreadyOnList: [],
      });
      expect(w.recorded).toHaveLength(1);
      expect(w.events.map((e) => e.event)).toEqual([RealtimeEvent.LineUpdated]);
    });

    it('writes nothing on a full line', async () => {
      const w = build({
        holds: [sopa({ quantity: LINE_QUANTITY_MAX })],
        permissions: DECIDER,
      });
      expect(await add(w, 'sopa', { intoLineId: WHOLE_LINE })).toMatchObject({
        outcome: 'ALREADY_ON_LIST',
        line: { id: WHOLE_LINE, quantity: LINE_QUANTITY_MAX, version: 4 },
      });
      wroteNothing(w);
    });

    it.each([
      ['wanted', 1],
      ['at zero', 0],
    ])(
      'of quantity 0 writes nothing on a line %s, as its candidate said',
      async (_, quantity) => {
        const holds = [sopa({ quantity })];
        const asked = await detailsOf(
          add(build({ holds, permissions: DECIDER }), 'sopa', {
            quantity: 0,
            askIfAmbiguous: true,
          })
        );
        expect(asked.lines[0]).toMatchObject({
          outcome: 'ALREADY_ON_LIST',
          resultingQuantity: quantity,
        });

        const w = build({ holds, permissions: DECIDER });
        expect(
          await add(w, 'sopa', { quantity: 0, intoLineId: WHOLE_LINE })
        ).toMatchObject({
          outcome: 'ALREADY_ON_LIST',
          line: { id: WHOLE_LINE, quantity, version: 4 },
        });
        wroteNothing(w);
      }
    );

    it('of quantity 0 in pieces still adds one step to a line of another unit', async () => {
      const w = build({
        holds: [sopa({ quantity: 1000, unit: 'GRAM' })],
        permissions: DECIDER,
      });
      expect(
        await add(w, 'sopa', { quantity: 0, intoLineId: WHOLE_LINE })
      ).toMatchObject({ outcome: 'RAISED', line: { quantity: 1025 } });
    });

    // The quantity route decides who raises a wanted line (rule 5; the owner,
    // 2026-12-23), so each case asks that route too, on the same line.
    describe('of a wanted line follows the quantity route', () => {
      const { READ, WRITE, DECIDE, MANAGE } = ListPermission;
      const { APPROVED, PENDING } = LineApprovalStatus;
      const callers: [string, ListPermission[]][] = [
        ['WRITE alone', [READ, WRITE]],
        ['DECIDE', [READ, WRITE, DECIDE]],
        ['MANAGE', [READ, WRITE, MANAGE]],
      ];
      const cases = callers.flatMap(([caller, permissions]) =>
        [APPROVED, PENDING].flatMap((approvalStatus) =>
          [false, true].map((autoApproveLines) => ({
            caller,
            permissions,
            approvalStatus,
            autoApproveLines,
            adds: caller !== 'WRITE alone' || approvalStatus === PENDING,
          }))
        )
      );

      it.each(cases)(
        '$caller on a line that is $approvalStatus, autoApproveLines $autoApproveLines: adds is $adds',
        async ({ permissions, approvalStatus, autoApproveLines, adds }) => {
          const harness = () =>
            build({
              holds: [sopa({ approvalStatus })],
              permissions,
              autoApproveLines,
            });

          const w = harness();
          const { lines } = await detailsOf(
            add(w, 'sopa', { quantity: 500, askIfAmbiguous: true })
          );
          expect(lines).toEqual([
            expect.objectContaining({
              lineId: WHOLE_LINE,
              quantity: 1,
              approvalStatus,
              outcome: adds ? 'RAISED' : 'ALREADY_ON_LIST',
              resultingQuantity: adds ? 501 : 1,
            }),
          ]);
          wroteNothing(w);

          const chosen = await add(w, 'sopa', {
            quantity: 500,
            intoLineId: WHOLE_LINE,
          });
          const step = harness().service.addQuantity({
            userId: ADDER,
            lineId: WHOLE_LINE,
            delta: 500,
            unit: 'UNIT',
          });
          if (adds) {
            const stepped = await step;
            expect(chosen).toMatchObject({
              outcome: 'RAISED',
              alreadyOnList: [],
              line: {
                quantity: stepped.quantity,
                approvalStatus: stepped.approvalStatus,
                version: stepped.version,
              },
            });
            expect(stepped).toMatchObject({ quantity: 501, approvalStatus });
            expect(w.recorded).toHaveLength(1);
          } else {
            await expect(step).rejects.toBeInstanceOf(ForbiddenException);
            expect(chosen).toMatchObject({
              outcome: 'ALREADY_ON_LIST',
              merged: true,
              line: { id: WHOLE_LINE, quantity: 1, version: 4, approvalStatus },
              alreadyOnList: [{ id: WHOLE_LINE }],
            });
            wroteNothing(w);
          }
        }
      );

      it('tells a plain writer of a product add the same, line by line', async () => {
        const w = build({
          holds: [
            sopa({ content: 'Leche' }),
            second({ content: 'Milk', approvalStatus: PENDING }),
          ],
          products: [
            ...holdsWhole,
            { lineId: OAT_LINE, itemId: WHOLE, position: 0 },
          ],
          permissions: [READ, WRITE],
        });
        const stated = { itemIds: [WHOLE], quantity: 3 };

        const { lines } = await detailsOf(
          add(w, 'Leche', { ...stated, askIfAmbiguous: true })
        );
        expect(
          lines.map((line) => [line.outcome, line.resultingQuantity])
        ).toEqual([
          ['ALREADY_ON_LIST', 1],
          ['RAISED', 4],
        ]);
        expect(
          await add(w, 'Leche', { ...stated, intoLineId: WHOLE_LINE })
        ).toMatchObject({ outcome: 'ALREADY_ON_LIST', line: { quantity: 1 } });
        wroteNothing(w);
        expect(
          await add(w, 'Leche', { ...stated, intoLineId: OAT_LINE })
        ).toMatchObject({ outcome: 'RAISED', line: { quantity: 4 } });
      });
    });

    it('raises a line at zero, approved, for a writer who cannot approve', async () => {
      const w = build({ holds: [sopa({ quantity: 0 })] });
      expect(await add(w, 'sopa', { intoLineId: WHOLE_LINE })).toMatchObject({
        outcome: 'RAISED',
        line: { quantity: 1, approvalStatus: LineApprovalStatus.APPROVED },
      });
    });

    it('leaves the category as it is, and does not read the one stated', async () => {
      const w = build({
        holds: [sopa({ categoryId: SOUPS })],
        permissions: DECIDER,
      });
      expect(
        await add(w, 'sopa', { intoLineId: WHOLE_LINE, categoryId: PASTA })
      ).toMatchObject({
        outcome: 'RAISED',
        line: { quantity: 2, categoryId: SOUPS },
      });
    });

    it('adds the amount a product add states, as its candidate said', async () => {
      const w = build({
        permissions: DECIDER,
        holds: [sopa({ content: 'Leche' }), second({ content: 'Milk' })],
        products: [
          ...holdsWhole,
          { lineId: OAT_LINE, itemId: WHOLE, position: 0 },
        ],
      });
      const stated = { itemIds: [WHOLE], quantity: 3 };

      const details = await detailsOf(
        add(w, 'Leche', { ...stated, askIfAmbiguous: true })
      );
      expect(details.newLineOffered).toBe(false);
      expect(
        details.lines.map(({ outcome, resultingQuantity }) => [
          outcome,
          resultingQuantity,
        ])
      ).toEqual([
        ['RAISED', 4],
        ['RAISED', 4],
      ]);
      expect(
        await add(w, 'Leche', { ...stated, intoLineId: OAT_LINE })
      ).toMatchObject({ outcome: 'RAISED', line: { quantity: 4 } });
    });
  });

  describe('a new line', () => {
    const takenBy = async (
      pending: Promise<unknown>,
      categoryId: string | null
    ) => {
      const refused = await pending.catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(LineCategoryTakenException);
      expect(refused).toMatchObject({
        code: ERROR_CODES.LINE_CATEGORY_TAKEN,
        exposesDetails: true,
        details: { lineId: WHOLE_LINE, categoryId },
        messageArgs: { content: 'sopa' },
      });
    };

    it.each([
      ['none', null, SOUPS],
      ['a category', SOUPS, null],
    ])(
      'is made beside a line that stores %s, in the one it states',
      async (_, stored, stated) => {
        const w = build({ holds: [sopa({ categoryId: stored })] });
        expect(
          await add(w, 'sopa', { newLine: true, categoryId: stated })
        ).toMatchObject({ outcome: 'CREATED', line: { categoryId: stated } });
      }
    );

    it.each([
      ['none', null, 1],
      ['none, at zero', null, 0],
      ['a category', SOUPS, 1],
    ])(
      'is refused where a line of the name already stores %s',
      async (_, categoryId, quantity) => {
        const w = build({ holds: [sopa({ categoryId, quantity })] });
        await takenBy(
          add(w, 'sopa', { newLine: true, categoryId }),
          categoryId
        );
        wroteNothing(w);
      }
    );

    it.each([null, SOUPS])(
      'is not refused for what a line that holds a product stores (%s)',
      async (categoryId) => {
        const w = build({
          holds: [sopa({ categoryId })],
          products: holdsWhole,
        });
        expect(
          (await add(w, 'sopa', { newLine: true, categoryId })).outcome
        ).toBe('CREATED');
      }
    );

    it('with no category field is made with none beside a line in a category', async () => {
      const w = build({ holds: [sopa({ categoryId: SOUPS })] });
      expect(await add(w, 'sopa', { newLine: true })).toMatchObject({
        outcome: 'CREATED',
        line: { categoryId: null },
      });
    });

    it.each([
      [1, 'ALREADY_ON_LIST', 0],
      [0, 'RAISED', 1],
    ])(
      'with no category field meets the line with none at %s',
      async (quantity, outcome, writes) => {
        const w = build({ holds: [sopa({ quantity })] });
        expect(await add(w, 'sopa', { newLine: true })).toMatchObject({
          outcome,
          line: { id: WHOLE_LINE, quantity: 1 },
        });
        expect(w.saved).toHaveLength(writes);
      }
    );

    it('is never asked about, also beside askIfAmbiguous', async () => {
      const w = build({ holds: [sopa({ categoryId: SOUPS }), second()] });
      expect(
        await add(w, 'sopa', { newLine: true, askIfAmbiguous: true })
      ).toMatchObject({ outcome: 'ALREADY_ON_LIST', line: { id: OAT_LINE } });
      expect(
        await add(w, 'sopa', {
          newLine: true,
          askIfAmbiguous: true,
          categoryId: PASTA,
        })
      ).toMatchObject({ outcome: 'CREATED', line: { categoryId: PASTA } });
    });
  });

  // The single add and the batch item follow one rule (rules 9 and 10).
  describe.each([
    [
      'a single add that cannot ask',
      (w: Harness, categoryId?: string) => add(w, 'sopa', { categoryId }),
    ],
    ['a batch item', batchOne],
  ])('%s', (_, send) => {
    const both = [WHOLE_LINE, OAT_LINE];

    it('lands on the line with no category', async () => {
      const w = build({ holds: [sopa({ categoryId: SOUPS }), second()] });
      const result = await send(w);
      expect(result).toMatchObject({
        outcome: 'ALREADY_ON_LIST',
        line: { id: OAT_LINE },
      });
      expect(result.alreadyOnList.map((line) => line.id)).toEqual(both);
      wroteNothing(w);
    });

    it('lands on the first in list order when every line stores a category', async () => {
      const w = build({
        holds: [sopa({ categoryId: SOUPS }), second({ categoryId: PASTA })],
      });
      expect(await send(w)).toMatchObject({
        outcome: 'ALREADY_ON_LIST',
        line: { id: WHOLE_LINE },
      });
      wroteNothing(w);
    });

    it('raises that first line when it is at zero', async () => {
      const w = build({
        holds: [
          sopa({ categoryId: SOUPS, quantity: 0 }),
          second({ categoryId: PASTA }),
        ],
      });
      expect(await send(w)).toMatchObject({
        outcome: 'RAISED',
        line: { id: WHOLE_LINE, quantity: 1, categoryId: SOUPS },
        alreadyOnList: [],
      });
      expect(w.saved.map((row) => row.id)).toEqual([WHOLE_LINE]);
    });

    it('meets that line and writes nothing when the same add is sent again', async () => {
      const w = build({
        holds: [
          sopa({ categoryId: SOUPS, quantity: 0 }),
          second({ categoryId: PASTA }),
        ],
      });
      await send(w);
      const again = await send(w);
      expect(again).toMatchObject({
        outcome: 'ALREADY_ON_LIST',
        line: { id: WHOLE_LINE, quantity: 1 },
      });
      expect(again.alreadyOnList.map((line) => line.id)).toEqual(both);
      expect(w.saved).toHaveLength(1);
    });

    it('lands on the line of the category it states', async () => {
      const w = build({
        holds: [second(), sopa({ categoryId: SOUPS })],
      });
      expect(await send(w, SOUPS)).toMatchObject({
        outcome: 'ALREADY_ON_LIST',
        line: { id: WHOLE_LINE },
      });
      wroteNothing(w);
    });

    it.each([
      [1, 'ALREADY_ON_LIST'],
      [0, 'RAISED'],
    ])(
      'never writes its category on a line at %s with none',
      async (quantity, outcome) => {
        const w = build({ holds: [sopa({ quantity })] });
        expect(await send(w, SOUPS)).toMatchObject({
          outcome,
          line: { id: WHOLE_LINE, categoryId: null },
        });
        if (outcome === 'ALREADY_ON_LIST') {
          wroteNothing(w);
        }
      }
    );

    it('prefers a plain line to an earlier line that holds a product (D13)', async () => {
      const w = build({
        holds: [sopa(), second({ categoryId: PASTA })],
        products: holdsWhole,
      });
      expect((await send(w)).line.id).toBe(OAT_LINE);
    });

    it('creates in the category it states when no line has the name', async () => {
      const w = build({});
      expect(await send(w, SOUPS)).toMatchObject({
        outcome: 'CREATED',
        line: { categoryId: SOUPS },
      });
    });

    it('names the line it lands on past the cap', async () => {
      const holds = Array.from({ length: LINE_ADD_CHOICE_MAX + 1 }, (_, i) =>
        sopa({
          id: `li-${100 + i}`,
          categoryId: i === LINE_ADD_CHOICE_MAX ? null : SOUPS,
        })
      );
      const result = await send(build({ holds }));
      expect(result.line.id).toBe(`li-${100 + LINE_ADD_CHOICE_MAX}`);
      expect(result.alreadyOnList).toHaveLength(LINE_ADD_CHOICE_MAX);
      expect(result.alreadyOnList.map((line) => line.id)).toContain(
        result.line.id
      );
    });
  });

  it('makes one line of two batch items of one name in two categories', async () => {
    const w = build({});
    const results = await w.service.addMany({
      userId: ADDER,
      listId: LIST_ID,
      items: [
        { content: 'Sopa', categoryId: SOUPS },
        { content: 'sopa', categoryId: PASTA },
      ],
    });
    expect(results.map((entry) => entry.outcome)).toEqual([
      'CREATED',
      'ALREADY_ON_LIST',
    ]);
    expect(results[1].line).toMatchObject({
      id: results[0].line.id,
      categoryId: SOUPS,
    });
    expect(w.saved).toHaveLength(1);
  });
});
