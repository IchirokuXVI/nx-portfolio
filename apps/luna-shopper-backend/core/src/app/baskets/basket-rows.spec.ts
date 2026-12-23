import {
  BASKET_RULE_ACT_SKIPPED,
  BASKET_RULE_STATES,
} from '@portfolio/luna-shopper/basket-rules';
import {
  BASKET_ACT_SKIPPED,
  BasketKind,
  BasketRowNote,
  BasketRowState,
  LineApprovalStatus,
  ListPermission,
  SettlementOutcome,
} from '@portfolio/luna-shopper/contracts';
import { canChangeDemand } from '../lists/list-acts';
import { BasketLineKeys } from './basket-line-keys';
import {
  allocateOldestFirst,
  boughtElsewhereOf,
  boughtOf,
  groupEntries as groupEntriesWith,
  newestSettlement,
  NO_BASKET_SKIPS,
  NO_ROW_MARKS,
  noteOf,
  progressOf,
  stateOf,
  toEntryPatch,
  toEntryView,
  toRowView,
  tripItemIdOf,
  walkItemIdsOf,
  type BasketEntry,
  type BasketFacts,
  type BasketSettlementFact,
  type BasketSkipFact,
  type EntryContext,
  type EntryReader,
} from './basket-rows';
import { NO_PICKS, type BasketPicks } from './line-dedup';

/**
 * The rules of a basket row, stated rather than mocked (plan 0136, section 13).
 *
 * Every function under test is pure, which is the whole reason they are free
 * functions: a basket's numbers are recomputed on every request now, so a wrong
 * grouping or a wrong state is a wrong screen for everybody rather than a wrong
 * row in a table somebody can go and look at.
 */

let seq = 0;

/**
 * The grouping as every caller with no prices asks it (plan 0201): a card, a
 * summary, a write answer. A test about the picks of the gateway names them.
 */
function groupEntries(
  entries: readonly BasketEntry[],
  picks: BasketPicks = NO_PICKS
) {
  return groupEntriesWith(entries, picks);
}

function entry(over: Partial<BasketEntry> = {}): BasketEntry {
  seq += 1;
  return {
    lineId: `line-${seq}`,
    listId: 'list-a',
    content: 'Milk',
    quantity: 1,
    unit: 'UNIT',
    version: 1,
    itemSetHash: null,
    favoriteItemId: null,
    preferredSupermarketId: null,
    approvalStatus: LineApprovalStatus.APPROVED,
    // Distinct and increasing, so `(createdAt, id)` has one answer.
    createdAt: new Date(2026, 0, 1, 0, 0, seq),
    itemIds: [],
    settlements: [],
    // Nothing bought in this trip names a product (plan 0201, section 1).
    tripItemId: null,
    // Nobody else bought it, which is every row before plan 0188.
    elsewhere: null,
    ...over,
  };
}

function bought(
  quantity: number,
  over: Partial<BasketSettlementFact> = {}
): BasketSettlementFact {
  seq += 1;
  return {
    id: `s-${seq}`,
    outcome: SettlementOutcome.BOUGHT,
    quantity,
    // Every unit met the ask unless a spec says otherwise (plan 0274), which
    // is what every buy written before that plan reads as.
    applied: over.quantity ?? quantity,
    settledAt: new Date(2026, 0, 1, 10, 0, seq),
    settledByParticipantId: 'p1',
    // A buy that named no product, which is a buy of a line with none.
    itemId: null,
    // The database answered it (plan 0137, section 4). These rules receive
    // booleans and never a clock, which is what lets a spec state "the window
    // ran out" without moving anybody's time.
    fresh: true,
    ...over,
  };
}

/** One line's standing skip, as the read hands it to these rules. */
function skip(over: Partial<BasketSkipFact> = {}): BasketSkipFact {
  seq += 1;
  return {
    skippedAt: new Date(2026, 0, 1, 11, 0, seq),
    skippedByParticipantId: 'p2',
    fresh: true,
    ...over,
  };
}

/** A `GENERATED` basket with these lines skipped and nothing else. */
function facts(
  skips: Record<string, BasketSkipFact> = {},
  kind: BasketKind = BasketKind.GENERATED
): BasketFacts {
  return { skips: new Map(Object.entries(skips)), kind };
}

/** Nothing skipped, on a trip. The state of a basket before plan 0137. */
const NO_FACTS: BasketFacts = {
  skips: NO_BASKET_SKIPS,
  kind: BasketKind.GENERATED,
};

function closed(over: Partial<BasketSettlementFact> = {}) {
  return bought(0, { outcome: SettlementOutcome.NOT_AVAILABLE, ...over });
}

/** Every list served, and the owner may move any demand. */
const OPEN_CONTEXT = {
  servedListIds: new Set(['list-a', 'list-b']),
  demandEditable: (row: BasketEntry) =>
    canChangeDemand(new Set([ListPermission.MANAGE]), row.approvalStatus),
  facts: NO_FACTS,
  // Nothing has changed since this reader looked (plan 0138). The marks have
  // their own file, where the fold that fills this map is stated as a table.
  marks: NO_ROW_MARKS,
};

describe('grouping (plan 0201, section 2)', () => {
  it('folds two lists’ lines that name one product into one row', () => {
    // The point of the feature: "Milk" on the flat's list and on the parents'
    // list is one thing to pick off one shelf. They merge on the **product**,
    // which is an identity rather than a spelling, so "leche" and "Milk" meet
    // here.
    const groups = groupEntries([
      entry({ listId: 'list-a', content: 'Milk', itemIds: ['i1'] }),
      entry({ listId: 'list-b', content: 'leche', itemIds: ['i1'] }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].productId).toBe('i1');
    expect(groups[0].key).toBe('item:i1:UNIT');
    expect(groups[0].entries.map((row) => row.listId)).toEqual([
      'list-a',
      'list-b',
    ]);
  });

  it('folds two lines with different sets that count as the same product', () => {
    // Before plan 0201 these were two rows, because the key was the whole set:
    // the same carton stood in the basket twice.
    const groups = groupEntries([
      entry({ content: 'Milk', itemIds: ['i1'], itemSetHash: 'h1' }),
      entry({ content: 'Milk', itemIds: ['i1', 'i2'], itemSetHash: 'h2' }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].productId).toBe('i1');
  });

  it('keeps two lines with the same set and different favourites apart', () => {
    const groups = groupEntries([
      entry({
        itemIds: ['i1', 'i2'],
        itemSetHash: 'h1',
        favoriteItemId: 'i1',
      }),
      entry({
        itemIds: ['i1', 'i2'],
        itemSetHash: 'h1',
        favoriteItemId: 'i2',
      }),
    ]);

    expect(groups.map((group) => group.productId)).toEqual(['i1', 'i2']);
  });

  it('counts a line with several products as its first, with no picks', () => {
    const [group] = groupEntries([entry({ itemIds: ['i2', 'i1'] })]);

    expect(group.productId).toBe('i2');
  });

  it('moves a line to the row of the pick of the gateway', () => {
    const fixed = entry({ itemIds: ['i2'] });
    const priced = entry({ itemIds: ['i1', 'i2'] });

    // With no prices the two are two rows. The gateway found `i2` cheapest for
    // the second line, so the read that carries that pick draws one.
    expect(groupEntries([fixed, priced])).toHaveLength(2);
    const groups = groupEntries(
      [fixed, priced],
      new Map([[priced.lineId, 'i2']])
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].productId).toBe('i2');
    expect(groups[0].anchor).toBe(fixed);
  });

  it('ignores a pick that is not a product of its line', () => {
    const only = entry({ itemIds: ['i1', 'i2'] });

    const [group] = groupEntries([only], new Map([[only.lineId, 'i9']]));
    expect(group.productId).toBe('i1');
  });

  it('lets the favourite win over a pick', () => {
    const only = entry({ itemIds: ['i1', 'i2'], favoriteItemId: 'i1' });

    const [group] = groupEntries([only], new Map([[only.lineId, 'i2']]));
    expect(group.productId).toBe('i1');
  });

  it('follows the product of the buy in this trip, also outside the line', () => {
    // A change "for this trip only": the line holds `i1` and was bought as
    // `i7`, so it stands in the row of `i7` until the trip ends.
    const swapped = entry({
      itemIds: ['i1'],
      favoriteItemId: 'i1',
      tripItemId: 'i7',
    });
    const other = entry({ itemIds: ['i7'] });

    const groups = groupEntries(
      [swapped, other],
      new Map([[swapped.lineId, 'i1']])
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].productId).toBe('i7');
  });

  it('keeps a line with a product and a line with none apart', () => {
    const groups = groupEntries([
      entry({ content: 'Milk', itemIds: ['i1'] }),
      entry({ content: 'Milk' }),
    ]);

    expect(groups.map((group) => group.key)).toEqual([
      'item:i1:UNIT',
      'text:milk:UNIT',
    ]);
    expect(groups[1].productId).toBeNull();
  });

  it('keeps two lines of one product in two units as two rows with two keys (plan 0246 M6)', () => {
    const grams = entry({ itemIds: ['i1', 'i2'], unit: 'GRAM', quantity: 500 });
    const pieces = entry({ itemIds: ['i1', 'i2'], unit: 'UNIT', quantity: 2 });

    const groups = groupEntries([grams, pieces], NO_PICKS);

    expect(groups.map((group) => group.key)).toEqual([
      'item:i1:GRAM',
      'item:i1:UNIT',
    ]);
    const context = {
      servedListIds: new Set(['list-a']),
      demandEditable: () => true,
      facts: NO_FACTS,
      marks: NO_ROW_MARKS,
    };
    const rows = groups.map((group) => toRowView(group, context));
    // Each row is one unit, and no sum adds grams to pieces.
    expect(rows.map((row) => [row.unit, row.left])).toEqual([
      ['GRAM', 500],
      ['UNIT', 2],
    ]);
  });

  it('counts only the buys in the unit of the entry (plan 0246, section 3.5)', () => {
    const changed = entry({
      unit: 'GRAM',
      quantity: 750,
      settlements: [bought(2, { unit: 'UNIT' }), bought(250, { unit: 'GRAM' })],
    });

    expect(boughtOf(changed)).toBe(250);
  });

  it('folds a free text pair by normalizeContent', () => {
    // The busiest kind of line in the product, and the reason the text rule
    // exists at all: no product set, so the fold is the normalized name.
    const groups = groupEntries([
      entry({ content: 'Jamón' }),
      entry({ content: 'jamon' }),
    ]);

    expect(groups).toHaveLength(1);
  });

  it('keeps two different products apart, whatever they are called', () => {
    const groups = groupEntries([
      entry({ content: 'Milk', itemIds: ['i1'] }),
      entry({ content: 'Milk', itemIds: ['i2'] }),
    ]);

    // A product id never collides with typed text, which is what the `item:`
    // and `text:` namespaces buy, and two products are two different things.
    expect(groups).toHaveLength(2);
  });

  it('names the product on the row view, and null for a row by name', () => {
    const [withProduct, byName] = groupEntries([
      entry({ content: 'Milk', itemIds: ['i1', 'i2'] }),
      entry({ content: 'Bread' }),
    ]);

    expect(toRowView(withProduct, OPEN_CONTEXT).productId).toBe('i1');
    expect(toRowView(byName, OPEN_CONTEXT).productId).toBeNull();
    expect(toRowView(withProduct, OPEN_CONTEXT)).not.toHaveProperty(
      'optionIds'
    );
  });

  it('anchors a row on its earliest line', () => {
    const older = entry({ content: 'Milk', createdAt: new Date(2026, 0, 1) });
    const newer = entry({ content: 'milk', createdAt: new Date(2026, 0, 2) });

    // `COVERED_LINES_SQL` orders by `(createdAt, id)`, so the oldest ask for a
    // thing is the first entry and therefore names the row.
    const [group] = groupEntries([older, newer]);
    expect(group.anchor).toBe(older);
    expect(toRowView(group, OPEN_CONTEXT).rowKey).toBe(older.lineId);
  });
});

describe('a row with no product is its name and its category (plan 0298)', () => {
  const context = {
    servedListIds: new Set<string>(),
    demandEditable: () => false,
    facts: facts(),
    marks: new Map(),
  };
  const drawn = (entries: BasketEntry[]) =>
    groupEntries(entries).map((group) => {
      const row = toRowView(group, context);
      return [row.categoryId, row.entries.map((one) => one.categoryId)];
    });
  const sopa = (
    categoryId: string | null,
    over: Partial<BasketEntry> = {}
  ): BasketEntry => entry({ content: 'Sopa', categoryId, ...over });

  it('draws two categories of one name as two rows', () => {
    expect(drawn([sopa('dish'), sopa('ingredient')])).toEqual([
      ['dish', ['dish']],
      ['ingredient', ['ingredient']],
    ]);
  });

  it('draws a third row for a line with none beside two categories', () => {
    expect(drawn([sopa('dish'), sopa(null), sopa('ingredient')])).toEqual([
      ['dish', ['dish']],
      [null, [null]],
      ['ingredient', ['ingredient']],
    ]);
  });

  it('keeps a line with none apart from the only category of its name', () => {
    expect(drawn([sopa(null), sopa('dish'), sopa(null)])).toEqual([
      [null, [null, null]],
      ['dish', ['dish']],
    ]);
  });

  it('gives a row with a product no category', () => {
    expect(drawn([sopa('dish', { itemIds: ['i1'] }), sopa(null)])).toEqual([
      [null, ['dish']],
      [null, [null]],
    ]);
  });

  it('groups by the keys the marks and the changes use', () => {
    const entries = [
      sopa('dish'),
      sopa(null),
      sopa('ingredient'),
      sopa(null, { unit: 'GRAM' }),
      entry({ content: 'Pan', categoryId: 'bakery' }),
      entry({ content: 'pan' }),
      entry({ itemIds: ['i1', 'i2'], categoryId: 'dish' }),
    ];
    const picks = new Map([[entries[6].lineId, 'i2']]);
    const keys = new BasketLineKeys(picks).add(entries);

    for (const group of groupEntries(entries, picks)) {
      for (const one of group.entries) {
        expect(keys.keyOf({ ...one, id: one.lineId })).toBe(group.key);
        expect(keys.categoryOf(one.lineId)).toBe(group.categoryId);
      }
    }
  });
});

describe('the states of a row (plan 0130, section 4)', () => {
  it('is WANTED with nothing bought', () => {
    expect(stateOf([entry({ quantity: 2 })], NO_FACTS)).toBe(
      BasketRowState.WANTED
    );
  });

  it('is PARTLY with both above zero', () => {
    expect(
      stateOf([entry({ quantity: 1, settlements: [bought(1)] })], NO_FACTS)
    ).toBe(BasketRowState.PARTLY);
  });

  it('is DONE at zero left with something bought', () => {
    expect(
      stateOf([entry({ quantity: 0, settlements: [bought(2)] })], NO_FACTS)
    ).toBe(BasketRowState.DONE);
  });

  it('is NOT_AVAILABLE when the newest act says so and units remain', () => {
    expect(
      stateOf([entry({ quantity: 2, settlements: [closed()] })], NO_FACTS)
    ).toBe(BasketRowState.NOT_AVAILABLE);
  });

  it('is DONE rather than NOT_AVAILABLE once nothing is left', () => {
    // The guard plan 0136 section 3.1 step 7 adds to the table's order. A
    // demand taken to zero after a close would otherwise leave the row claiming
    // the shop had none of something nobody is asking for.
    expect(
      stateOf(
        [entry({ quantity: 0, settlements: [bought(1), closed()] })],
        NO_FACTS
      )
    ).toBe(BasketRowState.DONE);
  });

  it('breaks a tie between two settlements of one act on the id', () => {
    // One `NOT_AVAILABLE` settle writes a row per entry with the same
    // `settledAt`. Without the tie break "what did the last act say" would have
    // no answer on the ordinary two household row.
    const at = new Date(2026, 0, 1, 12, 0, 0);
    const rows = [
      entry({ settlements: [bought(1, { id: 'a', settledAt: at })] }),
      entry({ settlements: [closed({ id: 'b', settledAt: at })] }),
    ];

    expect(newestSettlement(rows)?.id).toBe('b');
  });
});

describe('the arithmetic (plan 0130, section 4)', () => {
  it('sums a row from its entries and never stores asked', () => {
    const group = groupEntries([
      entry({ listId: 'list-a', content: 'Milk', quantity: 2 }),
      entry({
        listId: 'list-b',
        content: 'Milk',
        quantity: 1,
        settlements: [bought(1)],
      }),
    ])[0];

    const row = toRowView(group, OPEN_CONTEXT);
    expect(row.left).toBe(3);
    expect(row.bought).toBe(1);
    // Computed, every time, from the other two.
    expect(row.asked).toBe(row.bought + row.left);
    expect(row.state).toBe(BasketRowState.PARTLY);
  });

  it('counts only BOUGHT units toward bought', () => {
    // A row saying the shop did not have it is an outcome rather than a
    // quantity, so it carries no units to sum.
    expect(boughtOf(entry({ settlements: [closed(), bought(2)] }))).toBe(2);
  });

  it('counts a mixed basket', () => {
    const rows = [
      toRowView(
        groupEntries([entry({ content: 'a', quantity: 2 })])[0],
        OPEN_CONTEXT
      ),
      toRowView(
        groupEntries([
          entry({ content: 'b', quantity: 0, settlements: [bought(1)] }),
        ])[0],
        OPEN_CONTEXT
      ),
      toRowView(
        groupEntries([
          entry({ content: 'c', quantity: 1, settlements: [closed()] }),
        ])[0],
        OPEN_CONTEXT
      ),
    ];

    // `pending` is `total - done - unavailable` and means this count alone: a
    // row waiting for the household's approval is `awaitingApproval` instead.
    expect(progressOf(rows)).toEqual({
      done: 1,
      unavailable: 1,
      total: 3,
      pending: 1,
    });
  });

  it('says a row is awaiting approval when any entry is PENDING', () => {
    const group = groupEntries([
      entry({ content: 'Milk', approvalStatus: LineApprovalStatus.APPROVED }),
      entry({ content: 'Milk', approvalStatus: LineApprovalStatus.PENDING }),
    ])[0];

    expect(toRowView(group, OPEN_CONTEXT).awaitingApproval).toBe(true);
  });

  it('finds a row in the walk history under its product, then its sets', () => {
    // The wire lost `optionIds` (plan 0201). The walk order still asks under
    // every product of the lines: a shelf somebody settled under another
    // product of the same line is still the shelf of this row.
    const [group] = groupEntries([
      entry({ itemIds: ['i1', 'i2'], favoriteItemId: 'i2' }),
      entry({ itemIds: ['i2', 'i3'] }),
    ]);

    expect(group.productId).toBe('i2');
    expect(walkItemIdsOf(group)).toEqual(['i2', 'i1', 'i3']);
  });

  it('finds a row bought as a product outside its lines under that product first', () => {
    const [group] = groupEntries([
      entry({ itemIds: ['i1'], tripItemId: 'i7' }),
    ]);

    expect(walkItemIdsOf(group)).toEqual(['i7', 'i1']);
  });

  it('finds a row by name under no product', () => {
    const [group] = groupEntries([entry({ content: 'Bread' })]);

    expect(walkItemIdsOf(group)).toEqual([]);
  });
});

describe('the product of the latest buy in the trip (plan 0201, section 1)', () => {
  const early = new Date(2026, 0, 1, 9, 0, 0);
  const late = new Date(2026, 0, 1, 10, 0, 0);

  it('is null with no purchase', () => {
    expect(tripItemIdOf([])).toBeNull();
  });

  it('is the product of the newest buy', () => {
    expect(
      tripItemIdOf([
        bought(1, { itemId: 'i1', settledAt: early }),
        bought(1, { itemId: 'i2', settledAt: late }),
      ])
    ).toBe('i2');
    // The order of the input does not decide.
    expect(
      tripItemIdOf([
        bought(1, { itemId: 'i2', settledAt: late }),
        bought(1, { itemId: 'i1', settledAt: early }),
      ])
    ).toBe('i2');
  });

  it('breaks a tie of one instant on the id', () => {
    expect(
      tripItemIdOf([
        bought(1, { id: 'b', itemId: 'i2', settledAt: early }),
        bought(1, { id: 'a', itemId: 'i1', settledAt: early }),
      ])
    ).toBe('i2');
  });

  it('names nothing for "they had none"', () => {
    // A close carries no product that was bought, also when the row names one.
    expect(tripItemIdOf([closed({ itemId: 'i1' })])).toBeNull();
  });

  it('keeps the product of an earlier buy under a later close', () => {
    expect(
      tripItemIdOf([
        bought(1, { itemId: 'i1', settledAt: early }),
        closed({ itemId: null, settledAt: late }),
      ])
    ).toBe('i1');
  });

  it('skips a newer buy that named no product', () => {
    expect(
      tripItemIdOf([
        bought(1, { itemId: 'i1', settledAt: early }),
        bought(1, { itemId: null, settledAt: late }),
      ])
    ).toBe('i1');
  });

  it('falls back to the older buy once the newer one was taken back', () => {
    // A reverted buy is not in the input: the read hands over what stands.
    const standing = [bought(1, { itemId: 'i1', settledAt: early })];

    expect(tripItemIdOf(standing)).toBe('i1');
    expect(tripItemIdOf([])).toBeNull();
  });
});

describe('allocateOldestFirst (plan 0051, section 6.2)', () => {
  it('fills the oldest entry first', () => {
    const first = entry({ quantity: 2 });
    const second = entry({ quantity: 1 });

    const plan = allocateOldestFirst([first, second], 2);
    expect(plan.get(first)).toBe(2);
    expect(plan.get(second)).toBe(0);
  });

  it('puts the excess on the last entry', () => {
    // More bought than the row asked for is not an error (plan 0047, section
    // 4.2): the extra unit is real and belongs in the consumption history even
    // though it had no demand to satisfy.
    const first = entry({ quantity: 1 });
    const second = entry({ quantity: 1 });

    const plan = allocateOldestFirst([first, second], 5);
    expect(plan.get(first)).toBe(1);
    expect(plan.get(second)).toBe(4);
  });

  it('is the obvious answer on a row with one entry', () => {
    const only = entry({ quantity: 3 });
    expect(allocateOldestFirst([only], 2).get(only)).toBe(2);
  });
});

describe('redaction, per list (section 3.4)', () => {
  const group = groupEntries([
    entry({ listId: 'list-a', content: 'Milk' }),
    entry({ listId: 'list-b', content: 'Milk' }),
  ])[0];

  function servedBy(listIds: string[]) {
    return toRowView(group, {
      servedListIds: new Set(listIds),
      demandEditable: () => true,
      facts: NO_FACTS,
      marks: NO_ROW_MARKS,
    });
  }

  it('names every list for the owner', () => {
    // The owner writes every covered list by construction: coverage is defined
    // as the lists the owner can write.
    expect(servedBy(['list-a', 'list-b']).entries.map((e) => e.listId)).toEqual(
      ['list-a', 'list-b']
    );
  });

  it('names only the lists a registered reader writes themselves', () => {
    const entries = servedBy(['list-a']).entries;
    expect(entries[0].listId).toBe('list-a');
    // **Absent rather than null**, which is the whole shape of the rule: a
    // reader cannot tell "a list you may not see" from "no list", and nothing
    // downstream is trusted to hide a value it was handed.
    expect('listId' in entries[1]).toBe(false);
  });

  it('names no list for a guest, and still serves the entries', () => {
    const row = servedBy([]);
    expect(row.entries.every((e) => !('listId' in e))).toBe(true);
    // A guest sees that there are two entries and how much each asks for. That
    // a row comes from two households is already visible as a quantity two
    // settles reach, and it names nobody.
    expect(row.entries).toHaveLength(2);
    expect(row.left).toBe(2);
  });
});

describe('demandEditable is the owner’s answer (plan 0131)', () => {
  it('refuses an approved line to a WRITE holder and allows a pending one', () => {
    // The rule is asked of the **owner** and served because no client can
    // compute it: a reader never learns the owner's permissions, and a guest
    // has none of their own to ask about.
    const context = {
      servedListIds: new Set(['list-a']),
      demandEditable: (row: BasketEntry) =>
        canChangeDemand(new Set([ListPermission.WRITE]), row.approvalStatus),
      facts: NO_FACTS,
      marks: NO_ROW_MARKS,
    };
    const group = groupEntries([
      entry({ content: 'Milk', approvalStatus: LineApprovalStatus.APPROVED }),
      entry({ content: 'Milk', approvalStatus: LineApprovalStatus.PENDING }),
    ])[0];

    const entries = toRowView(group, context).entries;
    expect(entries[0].demandEditable).toBe(false);
    expect(entries[1].demandEditable).toBe(true);
  });
});

describe('the comments of an entry are the reader’s (plan 0281)', () => {
  const served = entry({ content: 'Milk', listId: 'list-a' });
  const readOnly = entry({ content: 'Milk', listId: 'list-b' });
  const hidden = entry({ content: 'Milk', listId: 'list-c' });
  const group = groupEntries([served, readOnly, hidden])[0];

  it('counts a readable line, names a list read and not written apart', () => {
    const entries = toRowView(group, {
      ...OPEN_CONTEXT,
      servedListIds: new Set(['list-a']),
      reader: {
        readableListIds: new Set(['list-a', 'list-b']),
        commentCounts: new Map([[readOnly.lineId, 3]]),
      },
    }).entries;

    // Served: its list in `listId`, and a line with no comment reads 0.
    expect(entries[0]).toMatchObject({ listId: 'list-a', commentCount: 0 });
    expect(entries[0]).not.toHaveProperty('commentListId');
    // Read, not written: `commentListId` and never `listId`.
    expect(entries[1]).toMatchObject({
      commentListId: 'list-b',
      commentCount: 3,
    });
    expect(entries[1]).not.toHaveProperty('listId');
    // Not readable: null, and neither list field.
    expect(entries[2].commentCount).toBeNull();
    expect(entries[2]).not.toHaveProperty('listId');
    expect(entries[2]).not.toHaveProperty('commentListId');
  });

  it('a read with no reader counts nothing', () => {
    for (const view of toRowView(group, OPEN_CONTEXT).entries) {
      expect(view.commentCount).toBeNull();
      expect(view).not.toHaveProperty('commentListId');
    }
  });
});

describe('what the row says about who touched it', () => {
  it('names the newest standing act and when', () => {
    const at = new Date(2026, 0, 1, 18, 30, 0);
    const group = groupEntries([
      entry({
        content: 'Milk',
        settlements: [
          bought(1, {
            settledByParticipantId: 'old',
            settledAt: new Date(2026, 0, 1, 9),
          }),
          bought(1, { settledByParticipantId: 'new', settledAt: at }),
        ],
      }),
    ])[0];

    const row = toRowView(group, OPEN_CONTEXT);
    expect(row.touchedBy).toBe('new');
    expect(row.touchedAt).toBe(at.toISOString());
  });

  it('says nothing about a row nobody has touched', () => {
    const group = groupEntries([entry()])[0];
    const row = toRowView(group, OPEN_CONTEXT);
    expect(row.touchedBy).toBeNull();
    expect(row.touchedAt).toBeNull();
    // A row nobody skipped carries no note, and `mark` arrives with plan 0138.
    expect(row.note).toBeNull();
    expect(row.noteAt).toBeNull();
    expect(row.mark).toBeNull();
  });
});

describe('a line skipped for now (plan 0137, section 10)', () => {
  /** A row of one entry, skipped or not, as the read would hand it over. */
  function rowOf(
    over: Partial<BasketEntry>,
    skips: Record<string, BasketSkipFact> = {},
    kind: BasketKind = BasketKind.GENERATED
  ) {
    const only = entry(over);
    const group = groupEntries([only])[0];
    const keyed = Object.fromEntries(
      Object.entries(skips).map(([, value]) => [only.lineId, value])
    );
    return {
      only,
      view: toRowView(group, { ...OPEN_CONTEXT, facts: facts(keyed, kind) }),
    };
  }

  // --- 1. every entry with something left has to be skipped ----------------

  it('is SKIPPED when the one entry asking for something is freshly skipped', () => {
    const { view } = rowOf({ quantity: 2 }, { it: skip() });
    expect(view.state).toBe(BasketRowState.SKIPPED);
    // The state already says it, so the note would say it twice.
    expect(view.note).toBeNull();
  });

  it('is WANTED with the note when one entry of two has no skip', () => {
    // A row of two lists' milk is skipped as one gesture. When a third
    // household asks for milk an hour later that entry carries no skip, and new
    // demand is a reason to look at the row again.
    const skipped = entry({ listId: 'list-a', content: 'Milk', quantity: 1 });
    const asking = entry({ listId: 'list-b', content: 'Milk', quantity: 1 });
    const group = groupEntries([skipped, asking])[0];

    const view = toRowView(group, {
      ...OPEN_CONTEXT,
      facts: facts({ [skipped.lineId]: skip() }),
    });

    expect(view.state).toBe(BasketRowState.WANTED);
    expect(view.note).toBe(BasketRowNote.SKIPPED_EARLIER);
    // The entry that was skipped still says so on its own.
    expect(view.entries[0].state).toBe(BasketRowState.SKIPPED);
    expect(view.entries[1].state).toBe(BasketRowState.WANTED);
  });

  // --- 2. the window, and the note it leaves behind -------------------------

  it('is WANTED with the note once the window has run out', () => {
    const at = new Date(2026, 0, 1, 7, 0, 0);
    const { view } = rowOf(
      { quantity: 2 },
      { it: skip({ fresh: false, skippedAt: at }) }
    );

    expect(view.state).toBe(BasketRowState.WANTED);
    expect(view.note).toBe(BasketRowNote.SKIPPED_EARLIER);
    expect(view.noteAt).toBe(at.toISOString());
  });

  it('carries no note when no skip stands', () => {
    const { view } = rowOf({ quantity: 2 });
    expect(view.note).toBeNull();
    expect(view.noteAt).toBeNull();
  });

  // --- 3. the five sequences of section 3.2 --------------------------------

  it('answers the five sequences of a skip beside a settlement', () => {
    // The read hands over what still stands, so each sequence is stated as the
    // facts it leaves behind rather than as a series of writes.
    const only = entry({ quantity: 2 });
    const state = (
      standing: BasketSkipFact | null,
      newest: BasketSettlementFact | null,
      bought = 0
    ) =>
      stateOf(
        [
          {
            ...only,
            quantity: 2 - bought,
            settlements: newest ? [newest] : [],
          },
        ],
        facts(standing ? { [only.lineId]: standing } : {})
      );

    // skip
    expect(state(skip(), null)).toBe(BasketRowState.SKIPPED);
    // skip, then the shop had none: the close ended the skip
    expect(state(null, closed())).toBe(BasketRowState.NOT_AVAILABLE);
    // the shop had none, then skip: the skip is the newer act
    expect(state(skip(), closed())).toBe(BasketRowState.SKIPPED);
    // skip, then bought in part: the purchase ended the skip
    expect(state(null, bought(1), 1)).toBe(BasketRowState.PARTLY);
    // skip, bought, purchase taken back: the skip stands again
    expect(state(skip(), null)).toBe(BasketRowState.SKIPPED);
  });

  // --- 4. the counts -------------------------------------------------------

  it('counts a skipped row in total and in pending and nowhere else', () => {
    const { view } = rowOf({ quantity: 2 }, { it: skip() });
    expect(progressOf([view])).toEqual({
      done: 0,
      unavailable: 0,
      total: 1,
      pending: 1,
    });
  });

  // --- 5. the close runs out on a LIVE basket alone ------------------------

  it('lets a LIVE basket close run out, and holds a GENERATED one', () => {
    const only = entry({
      quantity: 2,
      settlements: [closed({ fresh: false })],
    });

    expect(
      stateOf([only], {
        skips: NO_BASKET_SKIPS,
        kind: BasketKind.LIVE,
      })
    ).toBe(BasketRowState.WANTED);
    // A trip's close holds until the trip is finished (plan 0130, section 4).
    expect(stateOf([only], NO_FACTS)).toBe(BasketRowState.NOT_AVAILABLE);
  });

  it('leaves a run out LIVE close with no note', () => {
    // Plan 0137 section 9: plan 0130 defines one note, and `touchedBy` already
    // says who looked and when.
    const only = entry({
      quantity: 2,
      settlements: [closed({ fresh: false })],
    });
    const view = toRowView(groupEntries([only])[0], {
      ...OPEN_CONTEXT,
      facts: { skips: NO_BASKET_SKIPS, kind: BasketKind.LIVE },
    });

    expect(view.state).toBe(BasketRowState.WANTED);
    expect(view.note).toBeNull();
    expect(view.touchedBy).toBe('p1');
  });

  // --- who touched it ------------------------------------------------------

  it('names the skipper when the skip is the newest act on the row', () => {
    const at = new Date(2026, 0, 1, 20, 0, 0);
    const only = entry({
      quantity: 2,
      settlements: [
        bought(0, {
          outcome: SettlementOutcome.NOT_AVAILABLE,
          settledByParticipantId: 'earlier',
          settledAt: new Date(2026, 0, 1, 9),
        }),
      ],
    });
    const view = toRowView(groupEntries([only])[0], {
      ...OPEN_CONTEXT,
      facts: facts({
        [only.lineId]: skip({ skippedAt: at, skippedByParticipantId: 'marta' }),
      }),
    });

    // A skip is an act on the row, and "Marta, 20:00" under a skipped row is
    // the same answer to the same question a purchase gets.
    expect(view.touchedBy).toBe('marta');
    expect(view.touchedAt).toBe(at.toISOString());
  });

  it('leaves noteOf silent on a row that is done', () => {
    const only = entry({ quantity: 0 });
    expect(
      noteOf([only], BasketRowState.DONE, facts({ [only.lineId]: skip() }))
    ).toBeNull();
  });
});

/**
 * A line somebody bought through another basket (plan 0188).
 *
 * The read hands these rules a count and a time per line and never a person, so
 * what is stated here is arithmetic: what the row says, what state it is in and
 * whether a shopper's progress moves when somebody else does the buying.
 */
describe('bought through another basket (plan 0188)', () => {
  const at = new Date(2026, 0, 1, 12, 0, 0);
  const later = new Date(2026, 0, 1, 13, 0, 0);

  it('is BOUGHT_ELSEWHERE with nothing left and nothing bought here (plan 0203)', () => {
    const only = entry({
      quantity: 0,
      elsewhere: { quantity: 2, settledAt: at, throughBasket: true },
    });
    const view = toRowView(groupEntries([only])[0], OPEN_CONTEXT);

    // Plan 0188 called this row `DONE`. Plan 0203 gives it a state of its own.
    expect(view.state).toBe(BasketRowState.BOUGHT_ELSEWHERE);
    expect(view.boughtElsewhere).toBe(2);
    // This basket's own numbers keep their meaning: it bought none, and it
    // was never asked for the units somebody else took.
    expect(view.bought).toBe(0);
    expect(view.left).toBe(0);
    expect(view.asked).toBe(0);
    expect(view.note).toBe(BasketRowNote.BOUGHT_ON_ANOTHER_BASKET);
    expect(view.noteAt).toBe(at.toISOString());
    // Nobody of this basket touched the row, and nobody else is named on it.
    expect(view.touchedBy).toBeNull();
    expect(view.touchedAt).toBeNull();
    expect(view.entries[0]).toMatchObject({
      boughtElsewhere: 2,
      bought: 0,
      left: 0,
      state: BasketRowState.BOUGHT_ELSEWHERE,
    });
  });

  it('is DONE when this basket bought some and another bought the rest', () => {
    // The owner's answer 4: "instead of 3 now you only have to get 2". The row
    // asked for 3, this basket bought 2, and it reads "2 of 2".
    const only = entry({
      quantity: 0,
      settlements: [bought(2)],
      elsewhere: { quantity: 1, settledAt: at, throughBasket: true },
    });
    const view = toRowView(groupEntries([only])[0], OPEN_CONTEXT);

    expect(view.state).toBe(BasketRowState.DONE);
    expect(view.bought).toBe(2);
    expect(view.asked).toBe(2);
    expect(view.boughtElsewhere).toBe(1);
  });

  it('is BOUGHT_ELSEWHERE over several lines only when none is left and none was bought here', () => {
    const elsewhere = { quantity: 1, settledAt: at, throughBasket: true };
    const both = [
      entry({ quantity: 0, elsewhere }),
      entry({ quantity: 0, elsewhere }),
    ];
    const oneLeft = [entry({ quantity: 0, elsewhere }), entry({ quantity: 1 })];
    const oneBoughtHere = [
      entry({ quantity: 0, elsewhere }),
      entry({ quantity: 0, settlements: [bought(1)] }),
    ];

    expect(toRowView(groupEntries(both)[0], OPEN_CONTEXT).state).toBe(
      BasketRowState.BOUGHT_ELSEWHERE
    );
    expect(toRowView(groupEntries(oneLeft)[0], OPEN_CONTEXT).state).toBe(
      BasketRowState.WANTED
    );
    expect(toRowView(groupEntries(oneBoughtHere)[0], OPEN_CONTEXT).state).toBe(
      BasketRowState.DONE
    );
  });

  it('says BOUGHT_ON_THE_LIST when the newest outside buy had no basket', () => {
    const only = entry({
      quantity: 0,
      elsewhere: { quantity: 2, settledAt: at, throughBasket: false },
    });
    const view = toRowView(groupEntries([only])[0], OPEN_CONTEXT);

    expect(view.state).toBe(BasketRowState.BOUGHT_ELSEWHERE);
    expect(view.note).toBe(BasketRowNote.BOUGHT_ON_THE_LIST);
    expect(view.noteAt).toBe(at.toISOString());
  });

  it('takes the note from the newest outside buy over the entries', () => {
    const rows = [
      entry({
        quantity: 0,
        elsewhere: { quantity: 1, settledAt: at, throughBasket: false },
      }),
      entry({
        quantity: 0,
        elsewhere: { quantity: 1, settledAt: later, throughBasket: true },
      }),
    ];
    const view = toRowView(groupEntries(rows)[0], OPEN_CONTEXT);

    expect(view.note).toBe(BasketRowNote.BOUGHT_ON_ANOTHER_BASKET);
    expect(view.noteAt).toBe(later.toISOString());
  });

  it('keeps the note of the outside buy over a skip that still stands', () => {
    // Nothing is left to decide about the row, so the skip says nothing, as on
    // a row that is done.
    const only = entry({
      quantity: 0,
      elsewhere: { quantity: 1, settledAt: at, throughBasket: true },
    });
    const view = toRowView(groupEntries([only])[0], {
      ...OPEN_CONTEXT,
      facts: facts({ [only.lineId]: skip({ fresh: false }) }),
    });

    expect(view.state).toBe(BasketRowState.BOUGHT_ELSEWHERE);
    expect(view.note).toBe(BasketRowNote.BOUGHT_ON_ANOTHER_BASKET);
  });

  it('keeps the state of today while something is left, and adds the note', () => {
    const only = entry({
      quantity: 1,
      elsewhere: { quantity: 1, settledAt: at, throughBasket: true },
    });
    const view = toRowView(groupEntries([only])[0], OPEN_CONTEXT);

    // Another basket's purchase is not this basket's: nothing bought here and
    // one left is `WANTED`, exactly as the table of plan 0130 section 4 says.
    expect(view.state).toBe(BasketRowState.WANTED);
    expect(view.left).toBe(1);
    expect(view.bought).toBe(0);
    expect(view.boughtElsewhere).toBe(1);
    expect(view.note).toBe(BasketRowNote.BOUGHT_ON_ANOTHER_BASKET);
  });

  it('is PARTLY when this basket bought some too and something is left', () => {
    const only = entry({
      quantity: 1,
      settlements: [bought(1)],
      elsewhere: { quantity: 1, settledAt: at, throughBasket: true },
    });
    const view = toRowView(groupEntries([only])[0], OPEN_CONTEXT);

    expect(view.state).toBe(BasketRowState.PARTLY);
    expect(view.bought).toBe(1);
    expect(view.asked).toBe(2);
    expect(view.boughtElsewhere).toBe(1);
  });

  it('sums the entries and dates the note by the newest purchase', () => {
    const rows = [
      entry({
        quantity: 0,
        elsewhere: { quantity: 2, settledAt: at, throughBasket: true },
      }),
      entry({
        quantity: 0,
        elsewhere: { quantity: 3, settledAt: later, throughBasket: true },
      }),
      entry({ quantity: 1 }),
    ];
    const view = toRowView(groupEntries(rows)[0], OPEN_CONTEXT);

    expect(boughtElsewhereOf(rows)).toBe(5);
    expect(view.boughtElsewhere).toBe(5);
    expect(view.entries.map((row) => row.boughtElsewhere)).toEqual([2, 3, 0]);
    expect(view.noteAt).toBe(later.toISOString());
    // One household still asks for one, so the row is not done.
    expect(view.state).toBe(BasketRowState.WANTED);
  });

  it('lets SKIPPED_EARLIER win when both notes apply', () => {
    const only = entry({
      quantity: 1,
      elsewhere: { quantity: 1, settledAt: at, throughBasket: true },
    });
    const stale = skip({ fresh: false });
    const view = toRowView(groupEntries([only])[0], {
      ...OPEN_CONTEXT,
      facts: facts({ [only.lineId]: stale }),
    });

    expect(view.state).toBe(BasketRowState.WANTED);
    expect(view.note).toBe(BasketRowNote.SKIPPED_EARLIER);
    expect(view.noteAt).toBe(stale.skippedAt.toISOString());
    // The count is still on the row, so nothing about the purchase is lost.
    expect(view.boughtElsewhere).toBe(1);
  });

  it('says so on a row that is skipped now, where the skip has no note', () => {
    const only = entry({
      quantity: 1,
      elsewhere: { quantity: 1, settledAt: at, throughBasket: true },
    });
    const view = toRowView(groupEntries([only])[0], {
      ...OPEN_CONTEXT,
      facts: facts({ [only.lineId]: skip() }),
    });

    expect(view.state).toBe(BasketRowState.SKIPPED);
    expect(view.note).toBe(BasketRowNote.BOUGHT_ON_ANOTHER_BASKET);
  });

  it('says so on a row this basket finished itself', () => {
    const only = entry({
      quantity: 0,
      settlements: [bought(1)],
      elsewhere: { quantity: 1, settledAt: at, throughBasket: true },
    });
    const view = toRowView(groupEntries([only])[0], OPEN_CONTEXT);

    expect(view.state).toBe(BasketRowState.DONE);
    expect(view.bought).toBe(1);
    expect(view.note).toBe(BasketRowNote.BOUGHT_ON_ANOTHER_BASKET);
    // `touchedBy` stays about this basket's own act.
    expect(view.touchedBy).toBe('p1');
  });

  it('does not let another basket’s purchase hide that the shop had none', () => {
    const only = entry({
      quantity: 1,
      settlements: [closed()],
      elsewhere: { quantity: 1, settledAt: at, throughBasket: true },
    });
    const view = toRowView(groupEntries([only])[0], OPEN_CONTEXT);

    expect(view.state).toBe(BasketRowState.NOT_AVAILABLE);
    expect(view.note).toBe(BasketRowNote.BOUGHT_ON_ANOTHER_BASKET);
  });

  it('counts the row toward nothing (plan 0203, section 4)', () => {
    const wanted = toRowView(
      groupEntries([entry({ content: 'Bread', quantity: 1 })])[0],
      OPEN_CONTEXT
    );
    const before = toRowView(
      groupEntries([entry({ content: 'Milk', quantity: 2 })])[0],
      OPEN_CONTEXT
    );
    const after = toRowView(
      groupEntries([
        entry({
          content: 'Milk',
          quantity: 0,
          elsewhere: { quantity: 2, settledAt: at, throughBasket: true },
        }),
      ])[0],
      OPEN_CONTEXT
    );

    expect(progressOf([wanted, before])).toEqual({
      done: 0,
      unavailable: 0,
      total: 2,
      pending: 2,
    });
    // Somebody else bought the milk before this basket bought any of it. The
    // row stays on the screen and leaves the progress: the owner's answer 5.
    // Plan 0188 counted it in `total` and in `done`.
    expect(after.state).toBe(BasketRowState.BOUGHT_ELSEWHERE);
    expect(progressOf([wanted, after])).toEqual({
      done: 0,
      unavailable: 0,
      total: 1,
      pending: 1,
    });
  });

  it('leaves a row with no such purchase exactly as it was', () => {
    const only = entry({ quantity: 2 });
    const view = toRowView(groupEntries([only])[0], OPEN_CONTEXT);

    expect(view.boughtElsewhere).toBe(0);
    expect(view.entries[0].boughtElsewhere).toBe(0);
    expect(view.note).toBeNull();
    expect(stateOf([entry({ quantity: 0 })], NO_FACTS)).toBe(
      BasketRowState.WANTED
    );
  });
});

describe('what a patch and an entry both state (plan 0204)', () => {
  it('holds the states of the shared rules and no other', () => {
    // The one cast in `basket-rows.ts` turns the library's plain string into
    // the contract's enum, and it is honest only while the two sets are equal.
    expect(Object.values(BASKET_RULE_STATES).sort()).toEqual(
      Object.values(BasketRowState).sort()
    );
    expect(BASKET_RULE_ACT_SKIPPED).toBe(BASKET_ACT_SKIPPED);
  });

  it('carries the version, and no act for a line nobody touched', () => {
    const only = entry({ quantity: 2, version: 7 });

    expect(toEntryPatch(only, NO_FACTS)).toEqual({
      lineId: only.lineId,
      version: 7,
      // What the numbers count (plan 0246, section 3.6).
      unit: 'UNIT',
      left: 2,
      bought: 0,
      // `left` plus what this basket's buys met (plan 0274): no buy, so 2.
      asked: 2,
      boughtElsewhere: 0,
      state: BasketRowState.WANTED,
      approvalStatus: LineApprovalStatus.APPROVED,
      skipped: false,
      closed: false,
      act: null,
      tripItemId: null,
      // What the line says one piece is (plan 0299).
      pieceEstimate: null,
    });
  });

  it('carries what the line says one piece is (plan 0299)', () => {
    const estimate = { amount: 125, unit: 'GRAM' } as const;
    const only = entry({ pieceEstimate: estimate });

    expect(toEntryPatch(only, NO_FACTS).pieceEstimate).toEqual(estimate);
    expect(toEntryView(only, OPEN_CONTEXT).pieceEstimate).toEqual(estimate);
  });

  it('carries the ask of the entry, not bought + left, after a buy above it (plan 0274)', () => {
    // Asked 3, bought 4: the buy met 3 of it, so the entry still asks 3.
    const only = entry({
      quantity: 0,
      settlements: [bought(4, { applied: 3 })],
    });

    expect(toEntryPatch(only, NO_FACTS)).toMatchObject({
      left: 0,
      bought: 4,
      asked: 3,
    });
    expect(toEntryView(only, OPEN_CONTEXT)).toMatchObject({ asked: 3 });
  });

  it('carries the product of the buy in this trip (plan 0201, section 1)', () => {
    // A client that holds the line in a row of another product reads the
    // basket again. No patch can say which row the line is in now.
    const only = entry({
      quantity: 0,
      itemIds: ['i1'],
      settlements: [bought(1, { itemId: 'i7' })],
      tripItemId: 'i7',
    });

    expect(toEntryPatch(only, NO_FACTS).tripItemId).toBe('i7');
    expect(toEntryView(only, OPEN_CONTEXT).tripItemId).toBe('i7');
  });

  it('names no list, whoever reads it', () => {
    // A room holds guests, and a guest is never told where a line is.
    const patch = toEntryPatch(entry({ listId: 'list-a' }), NO_FACTS);

    expect(Object.keys(patch)).not.toContain('listId');
    expect(JSON.stringify(patch)).not.toContain('list-a');
  });

  it('states a purchase as its act', () => {
    const settled = bought(1);
    const only = entry({ quantity: 1, settlements: [settled] });

    expect(toEntryPatch(only, NO_FACTS)).toMatchObject({
      bought: 1,
      state: BasketRowState.PARTLY,
      skipped: false,
      closed: false,
      act: {
        participantId: 'p1',
        at: settled.settledAt.toISOString(),
        outcome: SettlementOutcome.BOUGHT,
      },
    });
  });

  it('states a fresh skip as skipped, with the skip as its act', () => {
    const only = entry({ quantity: 2 });
    const standing = skip();

    expect(
      toEntryPatch(only, facts({ [only.lineId]: standing }))
    ).toMatchObject({
      state: BasketRowState.SKIPPED,
      skipped: true,
      closed: false,
      act: {
        participantId: 'p2',
        at: standing.skippedAt.toISOString(),
        outcome: BASKET_ACT_SKIPPED,
      },
    });
  });

  it('keeps the act of a skip that ran out, and says it is not skipped', () => {
    const only = entry({ quantity: 2 });
    const patch = toEntryPatch(
      only,
      facts({ [only.lineId]: skip({ fresh: false }) })
    );

    expect(patch.skipped).toBe(false);
    expect(patch.state).toBe(BasketRowState.WANTED);
    expect(patch.act?.outcome).toBe(BASKET_ACT_SKIPPED);
  });

  it('states a close that holds as closed', () => {
    const only = entry({ quantity: 2, settlements: [closed()] });

    expect(toEntryPatch(only, NO_FACTS)).toMatchObject({
      state: BasketRowState.NOT_AVAILABLE,
      closed: true,
      act: { outcome: SettlementOutcome.NOT_AVAILABLE },
    });
  });

  it('does not call a LIVE close that ran out closed', () => {
    const only = entry({
      quantity: 2,
      settlements: [closed({ fresh: false })],
    });

    expect(
      toEntryPatch(only, { skips: NO_BASKET_SKIPS, kind: BasketKind.LIVE })
        .closed
    ).toBe(false);
  });

  it('lets a later skip end a close, also after the skip ran out', () => {
    // Only the newer of a skip and a close is ever standing (plan 0137,
    // section 3.2). The skip came later, so the close says nothing any more,
    // and the row reads as wanted with a note that it was skipped earlier.
    const only = entry({ quantity: 2, settlements: [closed()] });
    const stale = facts({ [only.lineId]: skip({ fresh: false }) });

    expect(toEntryPatch(only, stale)).toMatchObject({
      state: BasketRowState.WANTED,
      skipped: false,
      closed: false,
    });
    const view = toRowView(groupEntries([only])[0], {
      ...OPEN_CONTEXT,
      facts: stale,
    });
    expect(view.state).toBe(BasketRowState.WANTED);
    expect(view.note).toBe(BasketRowNote.SKIPPED_EARLIER);
  });

  it('serves an entry the same numbers as its patch, and the line itself', () => {
    const only = entry({
      quantity: 1,
      settlements: [bought(2)],
      version: 3,
      content: 'Leche',
      itemIds: ['i1', 'i2'],
      favoriteItemId: 'i2',
    });
    const patch = toEntryPatch(only, NO_FACTS);
    const view = toEntryView(only, OPEN_CONTEXT);

    expect(view).toEqual({
      ...patch,
      // The line as its own list holds it (plan 0201, section 3).
      content: 'Leche',
      itemIds: ['i1', 'i2'],
      favoriteItemId: 'i2',
      canWrite: true,
      demandEditable: true,
      listId: only.listId,
      // A read with no reader counts no comments (plan 0281).
      commentCount: null,
      // Every reader is told the chain, and a read with no reader may choose
      // none (plan 0283).
      preferredSupermarketId: null,
      canChooseSupermarket: false,
    });
  });

  describe('the supermarket of an entry (plan 0283)', () => {
    const reader = (
      granted: ListPermission[],
      overrides: Partial<EntryReader> = {}
    ): EntryReader => ({
      readableListIds: new Set(['list-a']),
      commentCounts: new Map(),
      permissions: new Map([['list-a', new Set(granted)]]),
      autoApproveListIds: new Set(),
      open: true,
      ...overrides,
    });
    const served = (entryReader: EntryReader | undefined): EntryContext => ({
      ...OPEN_CONTEXT,
      servedListIds: new Set(['list-a']),
      reader: entryReader,
    });
    const line = (approvalStatus: LineApprovalStatus) =>
      entry({
        listId: 'list-a',
        approvalStatus,
        preferredSupermarketId: 'chain-1',
      });

    it('tells every reader the chain, a guest included', () => {
      const view = toEntryView(line(LineApprovalStatus.APPROVED), {
        ...OPEN_CONTEXT,
        servedListIds: new Set<string>(),
      });

      expect(view.preferredSupermarketId).toBe('chain-1');
      expect(view.canChooseSupermarket).toBe(false);
    });

    it('lets a writer choose on a pending line', () => {
      const view = toEntryView(
        line(LineApprovalStatus.PENDING),
        served(reader([ListPermission.READ, ListPermission.WRITE]))
      );

      expect(view.canChooseSupermarket).toBe(true);
    });

    it('refuses a plain writer an approved line, where an edit reopens it', () => {
      const view = toEntryView(
        line(LineApprovalStatus.APPROVED),
        served(reader([ListPermission.READ, ListPermission.WRITE]))
      );

      expect(view.canChooseSupermarket).toBe(false);
    });

    it('lets a writer choose on an approved line of a list that approves by itself', () => {
      const view = toEntryView(
        line(LineApprovalStatus.APPROVED),
        served(
          reader([ListPermission.READ, ListPermission.WRITE], {
            autoApproveListIds: new Set(['list-a']),
          })
        )
      );

      expect(view.canChooseSupermarket).toBe(true);
    });

    it('lets a decider or a manager choose on an approved line', () => {
      for (const extra of [ListPermission.DECIDE, ListPermission.MANAGE]) {
        const view = toEntryView(
          line(LineApprovalStatus.APPROVED),
          served(reader([ListPermission.READ, ListPermission.WRITE, extra]))
        );

        expect(view.canChooseSupermarket).toBe(true);
      }
    });

    it('never offers a choice on a rejected line', () => {
      const view = toEntryView(
        line(LineApprovalStatus.REJECTED),
        served(
          reader(
            [ListPermission.READ, ListPermission.WRITE, ListPermission.MANAGE],
            { autoApproveListIds: new Set(['list-a']) }
          )
        )
      );

      expect(view.canChooseSupermarket).toBe(false);
    });

    it('offers no choice on a basket that is not open', () => {
      const view = toEntryView(
        line(LineApprovalStatus.PENDING),
        served(
          reader([ListPermission.READ, ListPermission.WRITE], { open: false })
        )
      );

      expect(view.canChooseSupermarket).toBe(false);
    });

    it('offers no choice on a list that is not served', () => {
      const view = toEntryView(line(LineApprovalStatus.PENDING), {
        ...served(reader([ListPermission.READ, ListPermission.WRITE])),
        servedListIds: new Set<string>(),
      });

      expect(view.canChooseSupermarket).toBe(false);
    });
  });

  it('says a reader who was not served the list may not write the line', () => {
    const only = entry({ listId: 'list-a', itemIds: ['i1'] });
    const view = toEntryView(only, {
      ...OPEN_CONTEXT,
      servedListIds: new Set<string>(),
    });

    // A guest holds no list. They still read the name and the products of the
    // line, which every reader of the row was already told.
    expect(view.canWrite).toBe(false);
    expect('listId' in view).toBe(false);
    expect(view.itemIds).toEqual(['i1']);
  });

  it('gives a row the state and the act its entries add up to', () => {
    const first = bought(1);
    const last = closed();
    const group = groupEntries([
      entry({ quantity: 1, settlements: [first] }),
      entry({ quantity: 2, settlements: [last] }),
    ])[0];
    const view = toRowView(group, OPEN_CONTEXT);

    // The newest purchase or close over the row is the close.
    expect(view.state).toBe(BasketRowState.NOT_AVAILABLE);
    expect(view.left).toBe(3);
    expect(view.bought).toBe(1);
    expect(view.asked).toBe(4);
    expect(view.touchedAt).toBe(last.settledAt.toISOString());
  });
});
