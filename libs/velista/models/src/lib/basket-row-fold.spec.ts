import {
  basketProgressOf,
  foldBasketEntries,
  regroupBasketEntries,
  withHeldChoices,
} from './basket-row-fold';
import type { BasketRow, BasketRowEntry } from './basket-view';

function entry(
  lineId: string,
  overrides: Partial<BasketRowEntry> = {}
): BasketRowEntry {
  const left = overrides.left ?? 2;
  const bought = overrides.bought ?? 0;
  return {
    lineId,
    listId: 'l-weekly',
    content: 'Leche',
    itemIds: ['p-milk'],
    favoriteItemId: null,
    canWrite: true,
    tripItemId: null,
    skipped: false,
    closed: false,
    act: null,
    left,
    bought,
    asked: left + bought,
    boughtElsewhere: 0,
    state: 'WANTED',
    awaitingApproval: false,
    demandEditable: true,
    categoryId: null,
    version: 1,
    ...overrides,
  };
}

function row(
  rowKey: string,
  entries: readonly BasketRowEntry[],
  overrides: Partial<BasketRow> = {}
): BasketRow {
  return {
    rowKey,
    content: 'Leche',
    productId: 'p-milk',
    categoryId: null,
    left: entries.reduce((sum, held) => sum + held.left, 0),
    bought: 0,
    asked: entries.reduce((sum, held) => sum + held.left, 0),
    boughtElsewhere: 0,
    state: 'WANTED',
    note: null,
    noteAt: null,
    mark: null,
    awaitingApproval: false,
    touchedBy: null,
    touchedAt: null,
    entries,
    usual: { state: 'HERE', bought: 3, of: 6 },
    ...overrides,
  };
}

const SERVED = new Set(['l-weekly', 'l-basics']);

describe('foldBasketEntries', () => {
  const milk = row('a', [entry('a'), entry('b', { listId: 'l-basics' })]);
  const bread = row('c', [entry('c', { content: 'Pan', itemIds: [] })], {
    content: 'Pan',
    productId: null,
  });

  it('puts the answered lines back and rebuilds the row with the shared rules', () => {
    const act = {
      participantId: 'p-me',
      at: '2026-10-14T10:00:00.000Z',
      outcome: 'BOUGHT',
    };
    const [folded] = foldBasketEntries(
      [milk, bread],
      [
        entry('a', { left: 0, bought: 2, state: 'DONE', act }),
        entry('b', {
          listId: 'l-basics',
          left: 1,
          bought: 1,
          state: 'PARTLY',
          act,
        }),
      ],
      ['a', 'b'],
      SERVED
    );

    expect(folded).toMatchObject({
      rowKey: 'a',
      left: 1,
      bought: 3,
      asked: 4,
      state: 'PARTLY',
      touchedBy: 'p-me',
      // A fact of the read that no line carries, kept until the next read.
      usual: { state: 'HERE', bought: 3, of: 6 },
    });
    expect(folded.touchedAt?.toISOString()).toBe('2026-10-14T10:00:00.000Z');
  });

  it('passes applied as asked less left, so a buy above an ask does not raise the row (velista 0201, spec 12)', () => {
    const act = {
      participantId: 'p-me',
      at: '2026-10-14T10:00:00.000Z',
      outcome: 'BOUGHT',
    };
    const asking = row('a', [
      entry('a', { left: 3 }),
      entry('b', { listId: 'l-basics', left: 1 }),
    ]);
    const [folded] = foldBasketEntries(
      [asking],
      [
        // Asks 3, 4 bought: as backend 0274 answers it.
        entry('a', { left: 0, bought: 4, asked: 3, state: 'DONE', act }),
        entry('b', { listId: 'l-basics', left: 1, asked: 1 }),
      ],
      ['a', 'b'],
      SERVED
    );

    expect(folded).toMatchObject({ asked: 4, bought: 4, left: 1 });
  });

  it('leaves the rows the write did not touch as they were', () => {
    const folded = foldBasketEntries(
      [milk, bread],
      [entry('a')],
      ['a'],
      SERVED
    );

    expect(folded[1]).toBe(bread);
  });

  it('takes a named line that is not in the answer off its row, and keys the row by the next line', () => {
    const folded = foldBasketEntries([milk, bread], [], ['a'], SERVED);

    expect(folded.map((held) => held.rowKey)).toEqual(['b', 'c']);
    expect(folded[0].entries.map((held) => held.lineId)).toEqual(['b']);
  });

  it('drops a row whose every line left', () => {
    const folded = foldBasketEntries([milk, bread], [], ['c'], SERVED);

    expect(folded.map((held) => held.rowKey)).toEqual(['a']);
  });

  it('puts a line raised from zero into the row of its product, last', () => {
    const folded = foldBasketEntries(
      [milk, bread],
      [
        entry('z', {
          listId: 'l-basics',
          content: 'Leche para el café',
          left: 1,
        }),
      ],
      ['z'],
      SERVED
    );

    expect(folded[0].entries.map((held) => held.lineId)).toEqual([
      'a',
      'b',
      'z',
    ]);
    expect(folded[0].left).toBe(5);
  });

  it('puts a line counting as another product into its own row at the end', () => {
    const folded = foldBasketEntries(
      [milk, bread],
      [entry('n', { content: 'Avena', itemIds: ['p-oat', 'p-milk'], left: 1 })],
      [],
      SERVED
    );

    expect(folded[2]).toMatchObject({
      rowKey: 'n',
      content: 'Avena',
      productId: 'p-oat',
      left: 1,
    });
  });

  it('puts a free text line beside the row of its name', () => {
    const folded = foldBasketEntries(
      [milk, bread],
      [entry('d', { content: ' pan ', itemIds: [] })],
      [],
      SERVED
    );

    expect(folded).toHaveLength(2);
    expect(folded[1].entries.map((held) => held.lineId)).toEqual(['c', 'd']);
  });

  it('names a row by its anchor as the answer states it, after a rename', () => {
    const [, folded] = foldBasketEntries(
      [milk, bread],
      [entry('c', { content: 'Pan de centeno', itemIds: [] })],
      ['c'],
      SERVED
    );

    expect(folded.content).toBe('Pan de centeno');
  });

  it('names no list the reader was not served', () => {
    const [folded] = foldBasketEntries(
      [milk],
      [entry('a', { listId: 'l-office' })],
      ['a'],
      SERVED
    );

    expect(folded.entries[0].listId).toBeNull();
  });

  it('states a row bought elsewhere as the server does, by the shared rule', () => {
    const [folded] = foldBasketEntries(
      [row('a', [entry('a')])],
      [entry('a', { left: 0, boughtElsewhere: 2, state: 'BOUGHT_ELSEWHERE' })],
      ['a'],
      SERVED
    );

    expect(folded.state).toBe('BOUGHT_ELSEWHERE');
  });
});

describe('regroupBasketEntries', () => {
  const milk = row('a', [entry('a'), entry('b', { listId: 'l-basics' })]);
  const oat = row('o', [entry('o', { itemIds: ['p-oat'] })], {
    productId: 'p-oat',
  });

  it('moves a line whose product changed into the row of that product', () => {
    const rows = regroupBasketEntries(
      [milk, oat],
      [
        entry('b', {
          listId: 'l-basics',
          favoriteItemId: 'p-oat',
          itemIds: ['p-milk', 'p-oat'],
        }),
      ],
      SERVED
    );

    expect(rows.map((held) => [held.rowKey, held.productId])).toEqual([
      ['a', 'p-milk'],
      ['o', 'p-oat'],
    ]);
    expect(rows[0].entries.map((held) => held.lineId)).toEqual(['a']);
    expect(rows[1].entries.map((held) => held.lineId)).toEqual(['o', 'b']);
    expect(rows[1].left).toBe(4);
  });

  it('makes a row of its own for a product no row draws', () => {
    const rows = regroupBasketEntries(
      [milk],
      [
        entry('a', { tripItemId: 'p-soy' }),
        entry('b', { listId: 'l-basics', tripItemId: 'p-soy' }),
      ],
      SERVED
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ rowKey: 'a', productId: 'p-soy', left: 4 });
  });

  it('changes nothing for no lines', () => {
    const rows = [milk];
    expect(regroupBasketEntries(rows, [], SERVED)).toBe(rows);
  });
});

describe('withHeldChoices', () => {
  const milk = row('a', [entry('a'), entry('b', { listId: 'l-basics' })]);

  it('draws a line under the product held for it on this device', () => {
    const rows = withHeldChoices([milk], new Map([['b', 'p-oat']]), SERVED);

    expect(rows.map((held) => [held.rowKey, held.productId])).toEqual([
      ['a', 'p-milk'],
      ['b', 'p-oat'],
    ]);
    expect(rows[1].entries[0].tripItemId).toBe('p-oat');
  });

  it('lets a buy the server states win over a held choice', () => {
    const bought = row('a', [entry('a', { tripItemId: 'p-milk' })]);
    const rows = withHeldChoices([bought], new Map([['a', 'p-oat']]), SERVED);

    expect(rows).toEqual([bought]);
  });

  it('changes nothing when the row already draws the held product', () => {
    const rows = [milk];
    expect(withHeldChoices(rows, new Map([['a', 'p-milk']]), SERVED)).toBe(
      rows
    );
  });

  it('keeps a held line apart from a row of the product in another unit (velista 0227)', () => {
    const pieces = row('a', [entry('a', { unit: 'UNIT' })], { unit: 'UNIT' });
    const grams = row(
      'b',
      [entry('b', { unit: 'GRAM', left: 500, itemIds: ['p-milk', 'p-oat'] })],
      { unit: 'GRAM', productId: 'p-oat' }
    );
    const rows = withHeldChoices(
      [pieces, grams],
      new Map([['b', 'p-milk']]),
      SERVED
    );

    expect(
      rows.map(({ rowKey, productId, unit, left }) => [
        rowKey,
        productId,
        unit,
        left,
      ])
    ).toEqual([
      ['a', 'p-milk', 'UNIT', 2],
      ['b', 'p-milk', 'GRAM', 500],
    ]);
  });

  it('changes nothing with no choice held', () => {
    const rows = [milk];
    expect(withHeldChoices(rows, new Map(), SERVED)).toBe(rows);
  });
});

describe('basketProgressOf', () => {
  it('counts rows, leaving out REMOVED and BOUGHT_ELSEWHERE, with SKIPPED pending', () => {
    const rows = (
      [
        'DONE',
        'NOT_AVAILABLE',
        'SKIPPED',
        'WANTED',
        'REMOVED',
        'BOUGHT_ELSEWHERE',
      ] as const
    ).map((state, at) => row(`r${at}`, [], { state }));

    expect(basketProgressOf(rows)).toEqual({
      progress: { done: 1, unavailable: 1, total: 4 },
      pending: 2,
    });
  });
});

/** Velista `0226`, target 2: the name and the category. */
describe('foldBasketEntries: a line with no product and its category', () => {
  const typed = (lineId: string, categoryId: string | null) =>
    entry(lineId, { content: 'Soup', itemIds: [], categoryId });
  const soup = (rowKey: string, categoryId: string | null) =>
    row(rowKey, [typed(rowKey, categoryId)], {
      content: 'Soup',
      productId: null,
      categoryId,
    });
  const outline = (rows: readonly BasketRow[]) =>
    rows.map((held) => [
      held.categoryId,
      held.entries.map((one) => one.lineId).join(' '),
    ]);

  it('joins the row of its name and its category', () => {
    const rows = [soup('a', 'dish'), soup('b', 'ingredient')];
    expect(
      outline(foldBasketEntries(rows, [typed('c', 'ingredient')], [], SERVED))
    ).toEqual([
      ['dish', 'a'],
      ['ingredient', 'b c'],
    ]);
  });

  it('makes a row of its own for a second category of the name', () => {
    expect(
      outline(
        foldBasketEntries(
          [soup('a', 'dish')],
          [typed('c', 'ingredient')],
          [],
          SERVED
        )
      )
    ).toEqual([
      ['dish', 'a'],
      ['ingredient', 'c'],
    ]);
  });

  it('makes a row of its own for the same name and category in another unit', () => {
    const typed = { content: 'Jamón', itemIds: [], categoryId: 'c-meat' };
    const rows = foldBasketEntries(
      [
        row('a', [entry('a', { ...typed, unit: 'UNIT' })], {
          content: 'Jamón',
          productId: null,
          categoryId: 'c-meat',
          unit: 'UNIT',
        }),
      ],
      [entry('b', { ...typed, unit: 'GRAM', left: 500 })],
      ['b'],
      SERVED
    );

    expect(rows.map(({ unit, left }) => [unit, left])).toEqual([
      ['UNIT', 2],
      ['GRAM', 500],
    ]);
  });

  it('makes a row of its own for a line with none, and joins one that has none', () => {
    const alone = foldBasketEntries(
      [soup('a', 'dish')],
      [typed('c', null)],
      [],
      SERVED
    );
    expect(outline(alone)).toEqual([
      ['dish', 'a'],
      [null, 'c'],
    ]);
    expect(
      outline(foldBasketEntries(alone, [typed('d', null)], [], SERVED))
    ).toEqual([
      ['dish', 'a'],
      [null, 'c d'],
    ]);
  });
});
