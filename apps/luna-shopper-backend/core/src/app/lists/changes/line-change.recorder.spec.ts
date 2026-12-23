import {
  LineApprovalStatus,
  LineChangeKind,
} from '@portfolio/luna-shopper/contracts';
import type { EntityManager } from 'typeorm';
import { ListLineChange, type ListLine } from '../../entities';
import {
  actorOf,
  LineChangeRecorder,
  movedBetween,
  operatorActor,
  snapshotOf,
  type LineSnapshot,
} from './line-change.recorder';

/**
 * What a change row says, stated rather than mocked (plan 0138, section 3).
 *
 * The derivation is pure, so it is asserted directly: the kind is decided by what
 * moved, in one order, and every caller of the eleven record sites gets the same
 * answer. What is **not** here is the insert reaching a table, which is an
 * integration spec's job, and the `createdAt` two rows of one act share, which is
 * a fact about a transaction.
 */

const LIST = { id: 'l-1', zoneId: 'z-1' };
const ACTOR = { userId: 'u-1', participantId: null, basketId: null };

function snapshot(over: Partial<LineSnapshot> = {}): LineSnapshot {
  return {
    content: 'Milk',
    quantity: 2,
    approvalStatus: LineApprovalStatus.APPROVED,
    ...over,
  };
}

/** A manager that keeps the rows it was asked to insert. */
function managerOver(rows: Record<string, unknown>[]): EntityManager {
  return {
    insert: async (entity: unknown, row: Record<string, unknown>) => {
      expect(entity).toBe(ListLineChange);
      rows.push(row);
      return { identifiers: [], generatedMaps: [], raw: [] };
    },
  } as unknown as EntityManager;
}

function lineFor(over: Partial<ListLine> = {}): ListLine {
  return {
    id: 'll-1',
    content: 'Milk',
    quantity: 2,
    approvalStatus: LineApprovalStatus.APPROVED,
    ...over,
  } as ListLine;
}

describe('the kind a change is (section 2)', () => {
  it('writes nothing at all when the values are as they were', () => {
    expect(movedBetween(snapshot(), snapshot())).toBeNull();
  });

  it('is RENAMED when the text moved, whatever else moved with it', () => {
    const moved = movedBetween(
      snapshot(),
      snapshot({
        content: 'Whole milk',
        quantity: 3,
        approvalStatus: LineApprovalStatus.PENDING,
      })
    );

    // The kind names the most significant thing, and the columns carry
    // everything: one row for an edit that did three things.
    expect(moved).toEqual({
      kind: LineChangeKind.RENAMED,
      contentBefore: 'Milk',
      contentAfter: 'Whole milk',
      quantityBefore: 2,
      quantityAfter: 3,
      unitBefore: 'UNIT',
      unitAfter: 'UNIT',
      approvalBefore: LineApprovalStatus.APPROVED,
      approvalAfter: LineApprovalStatus.PENDING,
    });
  });

  it('is QUANTITY_CHANGED when the text did not move and the number did', () => {
    // The unit pair rides beside the quantity pair (plan 0246, section 3.4).
    expect(movedBetween(snapshot(), snapshot({ quantity: 5 }))).toEqual({
      kind: LineChangeKind.QUANTITY_CHANGED,
      quantityBefore: 2,
      quantityAfter: 5,
      unitBefore: 'UNIT',
      unitAfter: 'UNIT',
    });
  });

  it('is QUANTITY_CHANGED with both units set and different for a unit change (plan 0246)', () => {
    expect(
      movedBetween(
        snapshot({ quantity: 2, unit: 'UNIT' }),
        snapshot({ quantity: 1000, unit: 'GRAM' })
      )
    ).toEqual({
      kind: LineChangeKind.QUANTITY_CHANGED,
      quantityBefore: 2,
      quantityAfter: 1000,
      unitBefore: 'UNIT',
      unitAfter: 'GRAM',
    });
    // A unit change at one number is still a change of the amount.
    expect(
      movedBetween(
        snapshot({ quantity: 1000, unit: 'GRAM' }),
        snapshot({ quantity: 1000, unit: 'MILLILITER' })
      )
    ).toMatchObject({
      kind: LineChangeKind.QUANTITY_CHANGED,
      unitBefore: 'GRAM',
      unitAfter: 'MILLILITER',
    });
  });

  it('is APPROVAL_CHANGED when only the decision moved', () => {
    expect(
      movedBetween(
        snapshot(),
        snapshot({ approvalStatus: LineApprovalStatus.REJECTED })
      )
    ).toEqual({
      kind: LineChangeKind.APPROVAL_CHANGED,
      approvalBefore: LineApprovalStatus.APPROVED,
      approvalAfter: LineApprovalStatus.REJECTED,
    });
  });

  describe('the category (backend plan 0297, D3)', () => {
    it.each([
      ['set from none', undefined, 'c-1', null, 'c-1'],
      ['changed', 'c-1', 'c-2', 'c-1', 'c-2'],
      ['cleared', 'c-1', null, 'c-1', null],
    ])('is CATEGORY_CHANGED when it is %s', (_, from, to, before, after) => {
      expect(
        movedBetween(
          snapshot({ categoryId: from }),
          snapshot({ categoryId: to })
        )
      ).toEqual({
        kind: LineChangeKind.CATEGORY_CHANGED,
        categoryIdBefore: before,
        categoryIdAfter: after,
      });
    });

    it.each([
      ['one category', 'c-1', 'c-1'],
      ['none, as null and as absent', undefined, null],
    ])('is nothing when both sides hold %s', (_, from, to) => {
      expect(
        movedBetween(
          snapshot({ categoryId: from }),
          snapshot({ categoryId: to })
        )
      ).toBeNull();
    });

    it('rides in the row of a stronger kind', () => {
      const moved = { categoryIdBefore: 'c-1', categoryIdAfter: 'c-2' };
      const before = snapshot({ categoryId: 'c-1' });
      expect(
        movedBetween(
          before,
          snapshot({ categoryId: 'c-2', content: 'Whole milk' })
        )
      ).toMatchObject({ kind: LineChangeKind.RENAMED, ...moved });
      expect(
        movedBetween(before, snapshot({ categoryId: 'c-2', quantity: 5 }))
      ).toMatchObject({ kind: LineChangeKind.QUANTITY_CHANGED, ...moved });
      expect(
        movedBetween(
          before,
          snapshot({
            categoryId: 'c-2',
            approvalStatus: LineApprovalStatus.PENDING,
          })
        )
      ).toMatchObject({ kind: LineChangeKind.APPROVAL_CHANGED, ...moved });
    });
  });

  it('counts a respelling as a rename, because a row draws the text', () => {
    // The list's own fold calls "jamon" and "Jamón" one name (plan 0091), and a
    // basket row draws the anchor's own text, so the screen does change.
    expect(
      movedBetween(
        snapshot({ content: 'jamon' }),
        snapshot({ content: 'Jamón' })
      )
    ).toMatchObject({ kind: LineChangeKind.RENAMED });
  });
});

describe('what the recorder inserts (section 3)', () => {
  const recorder = new LineChangeRecorder();

  it('fills the three after columns alone for an add', async () => {
    const rows: Record<string, unknown>[] = [];
    await recorder.added(managerOver(rows), LIST, lineFor(), ACTOR);

    expect(rows).toEqual([
      {
        zoneId: 'z-1',
        listId: 'l-1',
        lineId: 'll-1',
        kind: LineChangeKind.ADDED,
        contentBefore: null,
        contentAfter: 'Milk',
        quantityBefore: null,
        quantityAfter: 2,
        unitBefore: null,
        unitAfter: 'UNIT',
        approvalBefore: null,
        approvalAfter: LineApprovalStatus.APPROVED,
        categoryIdBefore: null,
        categoryIdAfter: null,
        mergedIntoLineId: null,
        survivorContentBefore: null,
        survivorQuantityBefore: null,
        survivorUnitBefore: null,
        survivorApprovalBefore: null,
        survivorCategoryIdBefore: null,
        survivorHeldProductBefore: null,
        actorUserId: 'u-1',
        actorParticipantId: null,
        basketId: null,
      },
    ]);
  });

  it('never names `createdAt`, so the database stamps it', async () => {
    // Every row one act writes shares the transaction's start, which is what lets
    // one acknowledgement cover a rename over three lists (section 2).
    const rows: Record<string, unknown>[] = [];
    await recorder.added(managerOver(rows), LIST, lineFor(), ACTOR);

    expect(Object.keys(rows[0])).not.toContain('createdAt');
  });

  it('inserts nothing for an edit that moved nothing', async () => {
    const rows: Record<string, unknown>[] = [];
    await recorder.edited(
      managerOver(rows),
      LIST,
      'll-1',
      snapshot(),
      snapshot(),
      ACTOR
    );

    expect(rows).toEqual([]);
  });

  it('fills the before columns alone for a delete', async () => {
    const rows: Record<string, unknown>[] = [];
    await recorder.deleted(managerOver(rows), LIST, lineFor(), ACTOR);

    expect(rows[0]).toMatchObject({
      kind: LineChangeKind.DELETED,
      contentBefore: 'Milk',
      contentAfter: null,
      quantityBefore: 2,
      quantityAfter: null,
      approvalBefore: LineApprovalStatus.APPROVED,
      approvalAfter: null,
      mergedIntoLineId: null,
    });
  });

  it('names the line that went and the one that stayed for a merge', async () => {
    const rows: Record<string, unknown>[] = [];
    await recorder.merged(
      managerOver(rows),
      LIST,
      { id: 'll-gone', ...snapshot({ content: 'Leche', quantity: 1 }) },
      lineFor({ id: 'll-stays', content: 'Milk', quantity: 3 }),
      snapshot({ content: 'Mlik', categoryId: 'c-1', holdsProduct: false }),
      ACTOR
    );

    // The absorbed line is what the change is **about**, and the survivor's
    // content is the name the row carries afterwards: a rename that caused the
    // merge rides here rather than in a second row.
    expect(rows[0]).toMatchObject({
      lineId: 'll-gone',
      mergedIntoLineId: 'll-stays',
      kind: LineChangeKind.MERGED,
      contentBefore: 'Leche',
      contentAfter: 'Milk',
      quantityBefore: 1,
      quantityAfter: 3,
      // What the survivor was, which no other column says (plan 0297, D9).
      survivorContentBefore: 'Mlik',
      survivorQuantityBefore: 2,
      survivorUnitBefore: 'UNIT',
      survivorApprovalBefore: LineApprovalStatus.APPROVED,
      survivorCategoryIdBefore: 'c-1',
      survivorHeldProductBefore: false,
    });
  });
});

describe('the category an add, a delete and a merge record (backend plan 0297)', () => {
  const recorder = new LineChangeRecorder();

  it('is the after of an add, the before of a delete, and both of a merge', async () => {
    const rows: Record<string, unknown>[] = [];
    const manager = managerOver(rows);
    const line = lineFor({ categoryId: 'c-1' });

    await recorder.added(manager, LIST, line, ACTOR);
    await recorder.deleted(manager, LIST, line, ACTOR);
    await recorder.merged(
      manager,
      LIST,
      { id: 'll-gone', ...snapshot({ categoryId: 'c-2' }) },
      line,
      snapshot(),
      ACTOR
    );

    expect(
      rows.map((row) => [
        row['kind'],
        row['categoryIdBefore'],
        row['categoryIdAfter'],
      ])
    ).toEqual([
      [LineChangeKind.ADDED, null, 'c-1'],
      [LineChangeKind.DELETED, 'c-1', null],
      [LineChangeKind.MERGED, 'c-2', 'c-1'],
    ]);
  });
});

describe('who a change is attributed to (section 4)', () => {
  it('is the requesting account when no basket was involved', () => {
    expect(actorOf({ userId: 'u-1' })).toEqual({
      userId: 'u-1',
      participantId: null,
      basketId: null,
    });
  });

  it('is the participant and their own account for a basket write', () => {
    // **Not** `req.userId`, which on a delegated write is the basket's owner: the
    // person moving a household's demand may be somebody else entirely.
    expect(
      actorOf({
        userId: 'u-owner',
        via: { participantId: 'p-1', basketId: 'b-1', userId: 'u-shopper' },
      })
    ).toEqual({
      userId: 'u-shopper',
      participantId: 'p-1',
      basketId: 'b-1',
    });
  });

  it('has a participant and no account for a guest', () => {
    expect(
      actorOf({
        userId: 'u-owner',
        via: { participantId: 'p-2', basketId: 'b-1', userId: null },
      })
    ).toEqual({ userId: null, participantId: 'p-2', basketId: 'b-1' });
  });

  it('is the operator for an operator write', () => {
    // An operator's edit writes a change as well as its audit row (section 9),
    // and the change knows them as an account like anybody else.
    expect(operatorActor('u-admin')).toEqual({
      userId: 'u-admin',
      participantId: null,
      basketId: null,
    });
  });
});

describe('snapshotOf', () => {
  it('reads the values a change is ever about, and nothing else', () => {
    expect(snapshotOf(lineFor({ content: 'Bread', quantity: 4 }))).toEqual({
      content: 'Bread',
      quantity: 4,
      // And the unit since plan 0246, `UNIT` for a line built without one.
      unit: 'UNIT',
      approvalStatus: LineApprovalStatus.APPROVED,
      // And the category since backend plan 0297, null for a line with none.
      categoryId: null,
      holdsProduct: false,
    });
    expect(snapshotOf(lineFor({ categoryId: 'c-1' })).categoryId).toBe('c-1');
    expect(snapshotOf(lineFor({ itemSetHash: 'abc' })).holdsProduct).toBe(true);
  });
});

describe('a buy and a taken back buy (plan 0203, section 1)', () => {
  const VIA = { userId: null, participantId: 'p-1', basketId: 'b-1' };

  it('writes one BOUGHT row with the quantity pair and no other', async () => {
    const rows: Record<string, unknown>[] = [];

    const wrote = await new LineChangeRecorder().bought(
      managerOver(rows),
      LIST,
      'll-1',
      3,
      1,
      VIA
    );

    expect(wrote).toBe(true);
    expect(rows).toEqual([
      {
        zoneId: 'z-1',
        listId: 'l-1',
        lineId: 'll-1',
        kind: LineChangeKind.BOUGHT,
        contentBefore: null,
        contentAfter: null,
        quantityBefore: 3,
        quantityAfter: 1,
        // No unit was named, which is a caller before plan 0246.
        unitBefore: null,
        unitAfter: null,
        approvalBefore: null,
        approvalAfter: null,
        categoryIdBefore: null,
        categoryIdAfter: null,
        mergedIntoLineId: null,
        survivorContentBefore: null,
        survivorQuantityBefore: null,
        survivorUnitBefore: null,
        survivorApprovalBefore: null,
        survivorCategoryIdBefore: null,
        survivorHeldProductBefore: null,
        // A guest: a participant and a basket, and no account.
        actorUserId: null,
        actorParticipantId: 'p-1',
        basketId: 'b-1',
      },
    ]);
  });

  it('writes one BUY_REVERTED row with the quantity pair and no other', async () => {
    const rows: Record<string, unknown>[] = [];

    const wrote = await new LineChangeRecorder().buyReverted(
      managerOver(rows),
      LIST,
      'll-1',
      0,
      2,
      ACTOR
    );

    expect(wrote).toBe(true);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: LineChangeKind.BUY_REVERTED,
      quantityBefore: 0,
      quantityAfter: 2,
      contentBefore: null,
      approvalAfter: null,
      // A buy on the list page: an account and no basket.
      actorUserId: 'u-1',
      actorParticipantId: null,
      basketId: null,
    });
  });

  it('writes nothing when the two quantities are equal', async () => {
    const rows: Record<string, unknown>[] = [];
    const recorder = new LineChangeRecorder();

    // A buy of a line that was already at zero, and "they had none".
    expect(
      await recorder.bought(managerOver(rows), LIST, 'll-1', 0, 0, VIA)
    ).toBe(false);
    expect(
      await recorder.buyReverted(managerOver(rows), LIST, 'll-1', 2, 2, VIA)
    ).toBe(false);
    expect(rows).toEqual([]);
  });
});
