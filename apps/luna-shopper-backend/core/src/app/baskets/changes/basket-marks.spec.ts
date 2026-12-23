import {
  BasketRowMark,
  BasketRowState,
  BUY_CHANGE_KINDS,
  LineApprovalStatus,
  LineChangeKind,
  SettlementOutcome,
} from '@portfolio/luna-shopper/contracts';
import { BasketLineKeys } from '../basket-line-keys';
import type { BasketSettlementRow } from '../basket-read.sql';
import type { ChangeLineRow, MarkedChangeRow } from './basket-changes.sql';
import {
  foldMarks,
  foldRemoved,
  type LineKeyAs,
  type LineKeyOf,
} from './basket-marks.reader';
import { removedRows } from './basket-removed-rows';

/**
 * How changes become a mark per row, and a row per removal (plan 0138, section
 * 7; plan 0203, sections 6 and 7).
 *
 * The two folds are pure, so the table of section 7 is stated here as a table.
 * What needs a database is which changes are still **marked** for one viewer,
 * and which change removed a line inside the window. Both are comparisons of
 * database times and are proven against Postgres.
 */

let seq = 0;

function line(over: Partial<ChangeLineRow> = {}): ChangeLineRow {
  seq += 1;
  return {
    id: `ll-${seq}`,
    listId: 'list-a',
    content: 'Milk',
    quantity: 2,
    version: 1,
    itemSetHash: null,
    favoriteItemId: null,
    preferredSupermarketId: null,
    approvalStatus: LineApprovalStatus.APPROVED,
    createdAt: new Date(2026, 0, seq),
    ...over,
  };
}

/**
 * The key of a line that holds no product, which is its normalized name.
 *
 * A caller hands the folds its own keys since plan 0201, because the key is
 * the product a line counts as and only the caller read the products. A line
 * these keys were never handed falls to its text, which is every line of the
 * cases that are not about a product.
 */
const textKey: LineKeyOf = new BasketLineKeys().keyOf;
const textKeyAs: LineKeyAs = new BasketLineKeys().keyAs;

/** No line of these cases stores a category (plan 0298). */
const noCategory = () => null;

/** The keys of lines that hold products, as a read with no picks keys them. */
function keysWith(
  products: Record<string, string[]>,
  lines: ChangeLineRow[],
  trip: Record<string, string> = {}
) {
  return new BasketLineKeys().add(
    lines.map((row) => ({
      lineId: row.id,
      content: row.content,
      itemIds: products[row.id] ?? [],
      favoriteItemId: row.favoriteItemId,
      tripItemId: trip[row.id] ?? null,
      unit: 'UNIT' as const,
    }))
  );
}

function change(
  over: Partial<MarkedChangeRow> & Pick<MarkedChangeRow, 'lineId' | 'kind'>
): MarkedChangeRow {
  seq += 1;
  return {
    id: `ch-${seq}`,
    createdAt: new Date(2026, 1, seq),
    listId: 'list-a',
    contentBefore: null,
    contentAfter: null,
    quantityBefore: null,
    quantityAfter: null,
    approvalBefore: null,
    approvalAfter: null,
    categoryIdBefore: null,
    categoryIdAfter: null,
    mergedIntoLineId: null,
    stoodAs: null,
    survivorStoodAs: null,
    becameAs: null,
    unseen: true,
    ...over,
  };
}

/** A rename of a line that stood in the basket, as the statement answers it. */
function rename(
  lineId: string,
  from: string,
  to: string,
  over: Partial<MarkedChangeRow> = {}
): MarkedChangeRow {
  return change({
    lineId,
    kind: LineChangeKind.RENAMED,
    contentBefore: from,
    contentAfter: to,
    stoodAs: { content: from, unit: 'UNIT', categoryId: null },
    becameAs: { content: to, unit: 'UNIT', categoryId: null },
    ...over,
  });
}

/**
 * Both folds over one set of changes, newest first, as the reads answer them.
 *
 * The removals are the changes that the statement would select: not a merge and
 * not a buy. Each is marked when it is unseen, which is the case of a viewer
 * who acknowledged nothing.
 */
function fold(
  marked: MarkedChangeRow[],
  covered: ChangeLineRow[],
  extra: ChangeLineRow[] = [],
  keyOf: LineKeyOf = textKey,
  keyAs: LineKeyAs = textKeyAs
) {
  const lines = new Map([...covered, ...extra].map((row) => [row.id, row]));
  const newestFirst = [...marked].reverse();
  const removing = newestFirst
    .filter(
      (row) =>
        row.kind !== LineChangeKind.MERGED &&
        !BUY_CHANGE_KINDS.includes(row.kind)
    )
    .map(({ unseen, ...row }) => ({ ...row, marked: unseen }));
  return {
    byKey: foldMarks(newestFirst, covered, lines, keyOf, keyAs).byKey,
    removed: foldRemoved(removing, covered, lines, keyOf),
  };
}

const marksOf = (byKey: ReadonlyMap<string, BasketRowMark>) =>
  Object.fromEntries(byKey);

describe('a line that is still in the basket', () => {
  it('is CHANGED by a quantity that moved between two positive numbers', () => {
    const milk = line();

    const { byKey } = fold(
      [
        change({
          lineId: milk.id,
          kind: LineChangeKind.QUANTITY_CHANGED,
          quantityBefore: 2,
          quantityAfter: 3,
        }),
      ],
      [milk]
    );

    expect(byKey.get(textKey(milk))).toBe(BasketRowMark.CHANGED);
  });

  it('is ADDED when it was put on the list', () => {
    const milk = line();

    const { byKey } = fold(
      [change({ lineId: milk.id, kind: LineChangeKind.ADDED })],
      [milk]
    );

    expect(byKey.get(textKey(milk))).toBe(BasketRowMark.ADDED);
  });

  it('is ADDED when a quantity came back off zero', () => {
    // The line entered the coverage, which is a new thing to buy rather than a
    // number that moved: the shopper was never shown it before.
    const milk = line();

    const { byKey } = fold(
      [
        change({
          lineId: milk.id,
          kind: LineChangeKind.QUANTITY_CHANGED,
          quantityBefore: 0,
          quantityAfter: 2,
        }),
      ],
      [milk]
    );

    expect(byKey.get(textKey(milk))).toBe(BasketRowMark.ADDED);
  });

  it('is CHANGED when the category moved (backend plan 0297)', () => {
    const milk = line();

    const { byKey } = fold(
      [
        change({
          lineId: milk.id,
          kind: LineChangeKind.CATEGORY_CHANGED,
          categoryIdAfter: 'c-1',
        }),
      ],
      [milk]
    );

    expect(byKey.get(textKey(milk))).toBe(BasketRowMark.CHANGED);
  });

  it('is ADDED when a rejection was lifted', () => {
    const milk = line();

    const { byKey } = fold(
      [
        change({
          lineId: milk.id,
          kind: LineChangeKind.APPROVAL_CHANGED,
          approvalBefore: LineApprovalStatus.REJECTED,
          approvalAfter: LineApprovalStatus.PENDING,
        }),
      ],
      [milk]
    );

    expect(byKey.get(textKey(milk))).toBe(BasketRowMark.ADDED);
  });

  it('keeps ADDED when the line was added and then raised', () => {
    // One mark per row, and "new" is the more useful of the two things to say.
    const milk = line();

    const { byKey } = fold(
      [
        change({
          lineId: milk.id,
          kind: LineChangeKind.QUANTITY_CHANGED,
          quantityBefore: 1,
          quantityAfter: 4,
        }),
        change({ lineId: milk.id, kind: LineChangeKind.ADDED }),
      ],
      [milk]
    );

    expect(byKey.get(textKey(milk))).toBe(BasketRowMark.ADDED);
  });

  it('marks the row of a line another household shares the name with', () => {
    // Two lists' milk is one row, so a change to either marks the one row.
    const flat = line({ listId: 'list-a', content: 'Milk' });
    const parents = line({ listId: 'list-b', content: 'milk' });

    const { byKey } = fold(
      [
        change({
          lineId: parents.id,
          listId: 'list-b',
          kind: LineChangeKind.QUANTITY_CHANGED,
          quantityBefore: 1,
          quantityAfter: 2,
        }),
      ],
      [flat, parents]
    );

    expect(byKey.get(textKey(flat))).toBe(BasketRowMark.CHANGED);
    expect(byKey.size).toBe(1);
  });
});

describe('a rename that moves a line to another row (plan 0297)', () => {
  it('marks the row the line left as a delete does, and the row it went to', () => {
    const flat = line({ listId: 'list-a', content: 'Leche' });
    const parents = line({ listId: 'list-b', content: 'Milk' });

    const renamed = fold(
      [rename(parents.id, 'Leche', 'Milk')],
      [flat, parents]
    );
    // The same line, deleted where it stood.
    const gone = { ...parents, content: 'Leche' };
    const deleted = fold(
      [change({ lineId: gone.id, kind: LineChangeKind.DELETED })],
      [flat],
      [gone]
    );

    expect(marksOf(renamed.byKey)).toEqual({
      'text:leche:UNIT': BasketRowMark.CHANGED,
      'text:milk:UNIT': BasketRowMark.CHANGED,
    });
    expect(renamed.byKey.get(textKey(flat))).toBe(
      deleted.byKey.get(textKey(flat))
    );
  });

  it('draws nothing for a row that no line carries any more', () => {
    // The line is still in the basket under its new name, so nothing left it.
    const milk = line({ content: 'Milk' });

    const { byKey, removed } = fold([rename(milk.id, 'Leche', 'Milk')], [milk]);

    expect(marksOf(byKey)).toEqual({
      'text:milk:UNIT': BasketRowMark.CHANGED,
    });
    expect(removed).toEqual([]);
  });

  it('leaves ADDED on the row the line left', () => {
    const flat = line({ listId: 'list-a', content: 'Leche' });
    const parents = line({ listId: 'list-b', content: 'Milk' });

    const { byKey } = fold(
      [
        change({ lineId: flat.id, kind: LineChangeKind.ADDED }),
        rename(parents.id, 'Leche', 'Milk'),
      ],
      [flat, parents]
    );

    expect(byKey.get(textKey(flat))).toBe(BasketRowMark.ADDED);
  });

  it('marks no old row for a line that was not in the basket before', () => {
    // A rename that also raised it off zero: the statement answers no old side.
    const flat = line({ listId: 'list-a', content: 'Leche' });
    const parents = line({ listId: 'list-b', content: 'Milk' });

    const { byKey } = fold(
      [
        rename(parents.id, 'Leche', 'Milk', {
          quantityBefore: 0,
          quantityAfter: 2,
          stoodAs: null,
          becameAs: null,
        }),
      ],
      [flat, parents]
    );

    expect(marksOf(byKey)).toEqual({
      'text:milk:UNIT': BasketRowMark.CHANGED,
    });
  });

  it('moves nothing by a respelling of one name', () => {
    // The line was renamed again since, by the viewer, whose change is not here.
    const flat = line({ listId: 'list-a', content: 'Milk' });
    const parents = line({ listId: 'list-b', content: 'Leche' });

    const { byKey } = fold(
      [rename(parents.id, 'milk', 'Milk')],
      [flat, parents]
    );

    expect(marksOf(byKey)).toEqual({
      'text:leche:UNIT': BasketRowMark.CHANGED,
    });
  });

  it('moves nothing for a line that counts as a product', () => {
    const flat = line({ listId: 'list-a', content: 'Leche' });
    const parents = line({ listId: 'list-b', content: 'Milk' });
    const keys = keysWith({ [parents.id]: ['i1'] }, [flat, parents]);

    const { byKey } = fold(
      [rename(parents.id, 'Leche', 'Milk')],
      [flat, parents],
      [],
      keys.keyOf,
      keys.keyAs
    );

    expect(marksOf(byKey)).toEqual({ 'item:i1:UNIT': BasketRowMark.CHANGED });
  });

  it('marks both rows when the rename also took the line off the basket', () => {
    const flat = line({ listId: 'list-a', content: 'Leche' });
    const milk = line({ listId: 'list-a', content: 'Milk' });
    const gone = line({ listId: 'list-b', content: 'Milk', quantity: 0 });

    const { byKey, removed } = fold(
      [
        rename(gone.id, 'Leche', 'Milk', {
          quantityBefore: 2,
          quantityAfter: 0,
        }),
      ],
      [flat, milk],
      [gone]
    );

    expect(marksOf(byKey)).toEqual({
      'text:leche:UNIT': BasketRowMark.CHANGED,
      'text:milk:UNIT': BasketRowMark.CHANGED,
    });
    expect(removed).toEqual([]);
  });
});

describe('a category edit that moves a line to another row (plan 0298)', () => {
  const edit = (lineId: string, from: string | null, to: string | null) =>
    change({
      lineId,
      kind: LineChangeKind.CATEGORY_CHANGED,
      categoryIdBefore: from,
      categoryIdAfter: to,
      stoodAs: { content: 'Milk', unit: 'UNIT', categoryId: from },
      becameAs: { content: 'Milk', unit: 'UNIT', categoryId: to },
    });

  it.each([
    ['set', null, 'c-1'],
    ['changed', 'c-1', 'c-2'],
    ['cleared', 'c-1', null],
  ])(
    'marks the row the line left and the row it went to when it is %s',
    (_label, from, to) => {
      const flat = line({ listId: 'list-a', categoryId: from });
      const parents = line({ listId: 'list-b', categoryId: to });

      const { byKey } = fold([edit(parents.id, from, to)], [flat, parents]);

      expect(byKey.size).toBe(2);
      expect(byKey.get(textKey(flat))).toBe(BasketRowMark.CHANGED);
      expect(byKey.get(textKey(parents))).toBe(BasketRowMark.CHANGED);
    }
  );

  it('draws nothing for a row that no line carries any more', () => {
    const milk = line({ categoryId: 'c-1' });

    const { byKey, removed } = fold([edit(milk.id, null, 'c-1')], [milk]);

    expect([...byKey.keys()]).toEqual([textKey(milk)]);
    expect(removed).toEqual([]);
  });

  it('moves nothing for a line that counts as a product', () => {
    const flat = line({ listId: 'list-a' });
    const parents = line({ listId: 'list-b', categoryId: 'c-1' });
    const keys = keysWith({ [parents.id]: ['i1'] }, [flat, parents]);

    const { byKey } = fold(
      [edit(parents.id, null, 'c-1')],
      [flat, parents],
      [],
      keys.keyOf,
      keys.keyAs
    );

    expect([...byKey.keys()]).toEqual(['item:i1:UNIT']);
  });
});

describe('a buy and a taken back buy (plan 0203, section 7)', () => {
  it('is CHANGED on the row that holds the line', () => {
    const milk = line({ quantity: 0 });

    const { byKey, removed } = fold(
      [
        change({
          lineId: milk.id,
          kind: LineChangeKind.BOUGHT,
          quantityBefore: 2,
          quantityAfter: 0,
        }),
      ],
      [milk]
    );

    expect(byKey.get(textKey(milk))).toBe(BasketRowMark.CHANGED);
    expect(removed).toEqual([]);
  });

  it('is CHANGED when the units came back off zero, and not ADDED', () => {
    // A quantity raised off zero by an edit is a new thing to buy. A buy taken
    // back is the same row with its units again.
    const milk = line();

    const { byKey } = fold(
      [
        change({
          lineId: milk.id,
          kind: LineChangeKind.BUY_REVERTED,
          quantityBefore: 0,
          quantityAfter: 2,
        }),
      ],
      [milk]
    );

    expect(byKey.get(textKey(milk))).toBe(BasketRowMark.CHANGED);
  });

  it('leaves ADDED on a row that was added and then bought', () => {
    const milk = line();

    const { byKey } = fold(
      [
        change({
          lineId: milk.id,
          kind: LineChangeKind.BOUGHT,
          quantityBefore: 2,
          quantityAfter: 1,
        }),
        change({ lineId: milk.id, kind: LineChangeKind.ADDED }),
      ],
      [milk]
    );

    expect(byKey.get(textKey(milk))).toBe(BasketRowMark.ADDED);
  });

  it('says nothing about a line that is no row any more', () => {
    // The outside buy left its window, so the line is not covered. A buy never
    // removes a row, and it marks no neighbour either.
    const flat = line({ listId: 'list-a', content: 'Milk' });
    const parents = line({
      id: 'll-bought',
      listId: 'list-b',
      content: 'Milk',
      quantity: 0,
    });

    const { byKey, removed } = fold(
      [
        change({
          lineId: parents.id,
          listId: 'list-b',
          kind: LineChangeKind.BOUGHT,
          quantityBefore: 1,
          quantityAfter: 0,
        }),
      ],
      [flat],
      [parents]
    );

    expect(byKey.size).toBe(0);
    expect(removed).toEqual([]);
  });
});

describe('a merge', () => {
  it('marks the survivor and never draws the absorbed line', () => {
    const survivor = line({ content: 'Milk' });
    const gone = line({ id: 'll-gone', content: 'Leche' });

    const { byKey, removed } = fold(
      [
        change({
          lineId: gone.id,
          kind: LineChangeKind.MERGED,
          mergedIntoLineId: survivor.id,
          contentBefore: 'Leche',
          contentAfter: 'Milk',
        }),
      ],
      [survivor],
      [gone]
    );

    expect(byKey.get(textKey(survivor))).toBe(BasketRowMark.CHANGED);
    // Its `lineId` names no row, so nothing says a thing left the basket.
    expect(removed).toEqual([]);
  });

  /** "Leche", in the basket, merged into another line. */
  const merge = (into: string) =>
    change({
      lineId: 'll-gone',
      kind: LineChangeKind.MERGED,
      mergedIntoLineId: into,
      contentBefore: 'Leche',
      contentAfter: 'Milk',
      stoodAs: { content: 'Leche', unit: 'UNIT', categoryId: null },
      becameAs: { content: 'Milk', unit: 'UNIT', categoryId: null },
    });

  it.each([
    ['is covered', true, ['text:leche:UNIT', 'text:milk:UNIT']],
    ['left the coverage since', false, ['text:leche:UNIT']],
  ])(
    'marks the row the absorbed line left when the survivor %s (plan 0297)',
    (_label, held, keys) => {
      const flat = line({ listId: 'list-a', content: 'Leche' });
      const survivor = line({ listId: 'list-b', content: 'Milk' });

      const { byKey, removed } = fold(
        [merge(survivor.id)],
        held ? [flat, survivor] : [flat],
        held ? [] : [survivor]
      );

      expect(marksOf(byKey)).toEqual(
        Object.fromEntries(keys.map((key) => [key, BasketRowMark.CHANGED]))
      );
      expect(removed).toEqual([]);
    }
  );

  it('marks no row it left when the survivor counts as a product, or is gone', () => {
    // No change records the products of the line that went.
    const flat = line({ listId: 'list-a', content: 'Leche' });
    const survivor = line({ listId: 'list-b', content: 'Milk' });
    const keys = keysWith({ [survivor.id]: ['i1'] }, [flat, survivor]);

    const product = fold(
      [merge(survivor.id)],
      [flat, survivor],
      [],
      keys.keyOf,
      keys.keyAs
    );
    expect([...product.byKey.keys()]).toEqual(['item:i1:UNIT']);
    expect(fold([merge('ll-later')], [flat]).byKey.size).toBe(0);
  });

  /** "Milk", at zero, merged into the line that was `from` and is "Milk" now. */
  const renamedSurvivor = (
    into: string,
    from: string | null,
    heldProduct = false
  ) =>
    change({
      lineId: 'll-gone',
      kind: LineChangeKind.MERGED,
      mergedIntoLineId: into,
      contentBefore: 'Milk',
      contentAfter: 'Milk',
      survivorStoodAs:
        from === null
          ? null
          : { content: from, unit: 'UNIT', categoryId: null, heldProduct },
      becameAs:
        from === null
          ? null
          : { content: 'Milk', unit: 'UNIT', categoryId: null },
    });

  it.each([
    ['moved', 'Leche', ['text:leche:UNIT', 'text:milk:UNIT']],
    ['did not move', 'mílk', ['text:milk:UNIT']],
    ['was in no basket, or is not recorded', null, ['text:milk:UNIT']],
  ])(
    'marks the row the survivor left only when it moved: it %s (plan 0297)',
    (_label, from, keys) => {
      const flat = line({ listId: 'list-a', content: 'Leche' });
      const survivor = line({ listId: 'list-b', content: 'Milk' });

      const { byKey, removed } = fold(
        [renamedSurvivor(survivor.id, from)],
        [flat, survivor]
      );

      expect(marksOf(byKey)).toEqual(
        Object.fromEntries(keys.map((key) => [key, BasketRowMark.CHANGED]))
      );
      expect(removed).toEqual([]);
    }
  );

  it('marks the row a survivor left when the merge gave it a category (plan 0298)', () => {
    const flat = line({ listId: 'list-a', content: 'Milk' });
    const survivor = line({
      listId: 'list-b',
      content: 'Milk',
      categoryId: 'dairy',
    });

    const { byKey } = fold(
      [
        change({
          lineId: 'll-gone',
          kind: LineChangeKind.MERGED,
          mergedIntoLineId: survivor.id,
          survivorStoodAs: { content: 'Milk', unit: 'UNIT', categoryId: null },
          becameAs: { content: 'Milk', unit: 'UNIT', categoryId: 'dairy' },
        }),
      ],
      [flat, survivor]
    );

    expect(marksOf(byKey)).toEqual({
      [textKey(flat)]: BasketRowMark.CHANGED,
      [textKey(survivor)]: BasketRowMark.CHANGED,
    });
    expect(textKey(flat)).not.toBe(textKey(survivor));
  });

  it.each([
    ['held it before', true, {}, ['item:i1:UNIT']],
    ['got it from the merge', false, {}, ['text:leche:UNIT', 'item:i1:UNIT']],
    [
      'was bought as it in this trip',
      false,
      { bought: 'i1' },
      ['item:i1:UNIT'],
    ],
  ])(
    'keys the row a survivor with a product left by what it held then: it %s (plan 0297)',
    (_label, heldProduct, trip: { bought?: string }, keysMarked) => {
      const flat = line({ listId: 'list-a', content: 'Leche' });
      const survivor = line({ listId: 'list-b', content: 'Milk' });
      const keys = keysWith(
        { [survivor.id]: ['i1'] },
        [flat, survivor],
        trip.bought ? { [survivor.id]: trip.bought } : {}
      );

      const { byKey } = fold(
        [renamedSurvivor(survivor.id, 'Leche', heldProduct)],
        [flat, survivor],
        [],
        keys.keyOf,
        keys.keyAs
      );
      expect([...byKey.keys()]).toEqual(keysMarked);
    }
  );

  it('says nothing at all when the survivor is not covered either', () => {
    // A chain of merges inside one window marks the last survivor and loses the
    // first hop, which the plan accepts.
    const gone = line({ id: 'll-gone' });
    const alsoGone = line({ id: 'll-also-gone' });

    const { byKey, removed } = fold(
      [
        change({
          lineId: gone.id,
          kind: LineChangeKind.MERGED,
          mergedIntoLineId: alsoGone.id,
        }),
      ],
      [],
      [gone, alsoGone]
    );

    expect(byKey.size).toBe(0);
    expect(removed).toEqual([]);
  });
});

describe('a line that left the basket', () => {
  it('is one disabled row when no covered row carries its name', () => {
    const gone = line({ id: 'll-gone', content: 'Olives' });

    const { byKey, removed } = fold(
      [
        change({
          lineId: gone.id,
          kind: LineChangeKind.DELETED,
          contentBefore: 'Olives',
          quantityBefore: 2,
        }),
      ],
      [],
      [gone]
    );

    expect(removed).toEqual([
      {
        key: textKey(gone),
        rowKey: gone.id,
        content: 'Olives',
        unit: 'UNIT',
        lineIds: [gone.id],
        marked: true,
      },
    ]);
    expect(byKey.size).toBe(0);
  });

  it('is still a row after its mark is gone', () => {
    // Six hours from the change, whatever the viewer acknowledged (plan 0203,
    // section 6). The fold is handed a removal that is no longer marked.
    const gone = line({ id: 'll-gone', content: 'Olives' });

    const { removed } = fold(
      [
        change({
          lineId: gone.id,
          kind: LineChangeKind.DELETED,
          contentBefore: 'Olives',
          unseen: false,
        }),
      ],
      [],
      [gone]
    );

    expect(removed).toHaveLength(1);
    expect(removed[0].marked).toBe(false);
  });

  it('is no removed row when the line is covered again', () => {
    // Taken to zero and raised since: an ordinary row.
    const back = line({ content: 'Olives', quantity: 1 });

    const { removed } = fold(
      [
        change({
          lineId: back.id,
          kind: LineChangeKind.QUANTITY_CHANGED,
          quantityBefore: 2,
          quantityAfter: 0,
        }),
      ],
      [back]
    );

    expect(removed).toEqual([]);
  });

  it('marks the covered row instead when one shares its name', () => {
    // One of the row's entries went and its `left` fell. The thing is still in
    // the basket, because another household still asks for it.
    const flat = line({ listId: 'list-a', content: 'Milk' });
    const parents = line({ id: 'll-gone', listId: 'list-b', content: 'Milk' });

    const { byKey, removed } = fold(
      [
        change({
          lineId: parents.id,
          listId: 'list-b',
          kind: LineChangeKind.DELETED,
          contentBefore: 'Milk',
        }),
      ],
      [flat],
      [parents]
    );

    expect(removed).toEqual([]);
    expect(byKey.get(textKey(flat))).toBe(BasketRowMark.CHANGED);
  });

  it('folds two households leaving one thing into one row, the earliest named', () => {
    const first = line({
      id: 'll-first',
      listId: 'list-a',
      content: 'Olives',
      createdAt: new Date(2026, 0, 1),
    });
    const second = line({
      id: 'll-second',
      listId: 'list-b',
      content: 'olives',
      createdAt: new Date(2026, 0, 5),
    });

    const { removed } = fold(
      [
        change({
          lineId: second.id,
          listId: 'list-b',
          kind: LineChangeKind.DELETED,
          contentBefore: 'olives',
        }),
        change({
          lineId: first.id,
          kind: LineChangeKind.DELETED,
          contentBefore: 'Olives',
        }),
      ],
      [],
      [first, second]
    );

    expect(removed).toHaveLength(1);
    expect(removed[0].rowKey).toBe(first.id);
    expect(removed[0].content).toBe('Olives');
    expect(removed[0].lineIds.sort()).toEqual([first.id, second.id]);
  });

  it('takes the text from the line when the change recorded none', () => {
    // A demand taken to zero moves no text, and the row still has to be called
    // something.
    const gone = line({ id: 'll-gone', content: 'Capers' });

    const { removed } = fold(
      [
        change({
          lineId: gone.id,
          kind: LineChangeKind.QUANTITY_CHANGED,
          quantityBefore: 2,
          quantityAfter: 0,
        }),
      ],
      [],
      [gone]
    );

    expect(removed[0].content).toBe('Capers');
  });

  it('is dropped when the line is gone from the database entirely', () => {
    const { byKey, removed } = fold(
      [change({ lineId: 'll-vanished', kind: LineChangeKind.DELETED })],
      []
    );

    expect(byKey.size).toBe(0);
    expect(removed).toEqual([]);
  });
});

describe('a mark belongs to the product a line counts as (plan 0201)', () => {
  it('marks the one row of two lines that count as one product', () => {
    // Two households, two names and two sets, one carton. A change to either
    // marks the one row.
    const flat = line({ listId: 'list-a', content: 'Milk' });
    const parents = line({ listId: 'list-b', content: 'Leche' });
    const { keyOf } = keysWith(
      { [flat.id]: ['i1'], [parents.id]: ['i1', 'i2'] },
      [flat, parents]
    );

    const { byKey } = fold(
      [
        change({
          lineId: parents.id,
          listId: 'list-b',
          kind: LineChangeKind.QUANTITY_CHANGED,
          quantityBefore: 1,
          quantityAfter: 2,
        }),
      ],
      [flat, parents],
      [],
      keyOf
    );

    expect([...byKey]).toEqual([['item:i1:UNIT', BasketRowMark.CHANGED]]);
  });

  it('does not mark a row of the same name that counts as another product', () => {
    const pascual = line({ listId: 'list-a', content: 'Milk' });
    const puleva = line({ listId: 'list-b', content: 'Milk' });
    const { keyOf } = keysWith({ [pascual.id]: ['i1'], [puleva.id]: ['i2'] }, [
      pascual,
      puleva,
    ]);

    const { byKey } = fold(
      [change({ lineId: puleva.id, kind: LineChangeKind.ADDED })],
      [pascual, puleva],
      [],
      keyOf
    );

    expect([...byKey]).toEqual([['item:i2:UNIT', BasketRowMark.ADDED]]);
  });

  it('passes the mark of a line that left to the row its product is still on', () => {
    // The names differ, so before plan 0201 this was a disabled row.
    const flat = line({ listId: 'list-a', content: 'Milk' });
    const gone = line({ id: 'll-gone', listId: 'list-b', content: 'Leche' });
    const { keyOf } = keysWith({ [flat.id]: ['i1'], [gone.id]: ['i1'] }, [
      flat,
      gone,
    ]);

    const { byKey, removed } = fold(
      [
        change({
          lineId: gone.id,
          listId: 'list-b',
          kind: LineChangeKind.DELETED,
          contentBefore: 'Leche',
        }),
      ],
      [flat],
      [gone],
      keyOf
    );

    expect(removed).toEqual([]);
    expect(byKey.get('item:i1:UNIT')).toBe(BasketRowMark.CHANGED);
  });

  it('draws a disabled row for a line that left when only its name is still covered', () => {
    // The covered "Milk" counts as another product, so the thing that went is
    // no longer in the basket.
    const flat = line({ listId: 'list-a', content: 'Milk' });
    const gone = line({ id: 'll-gone', listId: 'list-b', content: 'Milk' });
    const { keyOf } = keysWith({ [flat.id]: ['i1'], [gone.id]: ['i2'] }, [
      flat,
      gone,
    ]);

    const { byKey, removed } = fold(
      [
        change({
          lineId: gone.id,
          listId: 'list-b',
          kind: LineChangeKind.DELETED,
          contentBefore: 'Milk',
        }),
      ],
      [flat],
      [gone],
      keyOf
    );

    expect(byKey.size).toBe(0);
    expect(removed).toEqual([
      {
        key: 'item:i2:UNIT',
        rowKey: gone.id,
        content: 'Milk',
        unit: 'UNIT',
        lineIds: [gone.id],
        marked: true,
      },
    ]);
  });
});

describe('the disabled row itself', () => {
  const removed = [
    {
      key: 'text:olives:UNIT',
      unit: 'UNIT' as const,
      rowKey: 'll-1',
      content: 'Olives',
      lineIds: ['ll-1'],
      marked: true,
    },
  ];

  function settlement(over: Partial<BasketSettlementRow>): BasketSettlementRow {
    return {
      id: 's-1',
      lineId: 'll-1',
      outcome: SettlementOutcome.BOUGHT,
      quantity: 1,
      // Every unit met the ask unless a spec says otherwise (plan 0274).
      applied: over.quantity ?? 1,
      settledAt: new Date(2026, 0, 1, 10),
      settledByParticipantId: 'p-1',
      itemId: null,
      fresh: true,
      ...over,
    };
  }

  it('counts toward nothing and holds no entries', () => {
    const [row] = removedRows(removed, [], noCategory);

    expect(row).toMatchObject({
      rowKey: 'll-1',
      content: 'Olives',
      left: 0,
      bought: 0,
      asked: 0,
      state: BasketRowState.REMOVED,
      mark: BasketRowMark.REMOVED,
      awaitingApproval: false,
      note: null,
      entries: [],
      // A removed row holds no entries, so it counts as no product.
      productId: null,
    });
    expect(row).not.toHaveProperty('optionIds');
  });

  it('keeps its state and loses its mark when the removal is not marked', () => {
    const [row] = removedRows(
      [{ ...removed[0], marked: false }],
      [],
      noCategory
    );

    expect(row.state).toBe(BasketRowState.REMOVED);
    expect(row.mark).toBeNull();
  });

  it('keeps what the basket bought of the line that went', () => {
    const [row] = removedRows(
      removed,
      [
        settlement({ id: 's-1', quantity: 2 }),
        settlement({
          id: 's-2',
          quantity: 5,
          outcome: SettlementOutcome.NOT_AVAILABLE,
        }),
      ],
      noCategory
    );

    // The close contributes no units, as everywhere else.
    expect(row.bought).toBe(2);
    expect(row.asked).toBe(2);
  });

  it('says who last did something to it', () => {
    const [row] = removedRows(
      removed,
      [
        settlement({ id: 's-1', settledAt: new Date(2026, 0, 1, 9) }),
        settlement({
          id: 's-2',
          settledAt: new Date(2026, 0, 1, 11),
          settledByParticipantId: 'marta',
        }),
      ],
      noCategory
    );

    expect(row.touchedBy).toBe('marta');
    expect(row.touchedAt).toBe(new Date(2026, 0, 1, 11).toISOString());
  });

  it('ignores the purchases of lines it is not about', () => {
    const [row] = removedRows(
      removed,
      [settlement({ lineId: 'll-other', quantity: 9 })],
      noCategory
    );

    expect(row.bought).toBe(0);
    expect(row.touchedBy).toBeNull();
  });
});
