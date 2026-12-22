import {
  basketCategoryName,
  basketRowNamesakes,
  countedCategories,
  movesRowCategories,
  type CategorizedLine,
} from './basket-row-category';
import type { BasketRow, BasketRowEntry } from './basket-view';

function line(
  content: string,
  categoryId: string | null,
  productId: string | null = null
): CategorizedLine {
  return { content, categoryId, productId };
}

function row(rowKey: string, over: Partial<BasketRow> = {}): BasketRow {
  return {
    rowKey,
    content: 'Soup',
    productId: null,
    categoryId: null,
    unit: 'UNIT',
    state: 'WANTED',
    entries: [entry(rowKey, over.categoryId ?? null)],
    ...over,
  } as BasketRow;
}

function entry(lineId: string, categoryId: string | null): BasketRowEntry {
  return { lineId, categoryId } as BasketRowEntry;
}

/** Velista `0226`, target 2: the server's rule, backend `0298`. */
describe('countedCategories', () => {
  it('joins a line with none to the only category of its name', () => {
    const lines = [line('Soup', 'dish'), line('soup ', null)];
    expect(lines.map(countedCategories(lines))).toEqual(['dish', 'dish']);
  });

  it('leaves it with none when its name has two categories', () => {
    const lines = [
      line('Soup', 'dish'),
      line('Soup', 'ingredient'),
      line('Soup', null),
    ];
    expect(lines.map(countedCategories(lines))).toEqual([
      'dish',
      'ingredient',
      null,
    ]);
  });

  it('counts no category for a line with a product, and learns none from it', () => {
    const lines = [line('Soup', 'dish', 'p-soup'), line('Soup', null)];
    expect(lines.map(countedCategories(lines))).toEqual([null, null]);
  });
});

/** Velista `0226`, target 8. */
describe('basketRowNamesakes', () => {
  const keys = (rows: readonly BasketRow[]) =>
    Object.fromEntries(
      [...basketRowNamesakes(rows)].map(([key, others]) => [
        key,
        others.map((other) => other.rowKey),
      ])
    );

  it('answers the rows of one name in another category, for each of them', () => {
    expect(
      keys([
        row('a', { categoryId: 'dish' }),
        row('b', { categoryId: 'ingredient', content: ' SOUP' }),
        row('c'),
        row('d', { content: 'Bread' }),
      ])
    ).toEqual({ a: ['b', 'c'], b: ['a', 'c'], c: ['a', 'b'] });
  });

  it('answers nothing for two rows that differ by their unit alone', () => {
    expect(
      keys([
        row('a', { categoryId: 'dish' }),
        row('b', { categoryId: 'dish', unit: 'GRAM' }),
      ])
    ).toEqual({});
  });

  it('leaves out a row with a product and a crossed out row', () => {
    expect(
      keys([
        row('a', { categoryId: 'dish' }),
        row('b', { productId: 'p-soup' }),
        row('c', { state: 'REMOVED', entries: [] }),
        row('d', { state: 'BOUGHT_ELSEWHERE' }),
      ])
    ).toEqual({});
  });

  it('keeps a bought row, which is still on the page', () => {
    expect(
      keys([row('a', { categoryId: 'dish', state: 'DONE' }), row('b')])
    ).toEqual({ a: ['b'], b: ['a'] });
  });
});

describe('movesRowCategories', () => {
  const dish = row('a', { categoryId: 'dish' });

  it('is true for a line of a row whose name another row has', () => {
    expect(movesRowCategories([dish, row('b')], new Set(['b']))).toBe(true);
  });

  it('is true for a row whose lines store different categories', () => {
    const joined = row('a', {
      categoryId: 'dish',
      entries: [entry('a', 'dish'), entry('b', null)],
    });
    expect(movesRowCategories([joined], new Set(['a']))).toBe(true);
  });

  it('is false for a name on one row, for a product, and for a line no row holds', () => {
    const product = row('p', { productId: 'p-soup' });
    expect(movesRowCategories([dish, product], new Set(['a', 'p']))).toBe(
      false
    );
    expect(movesRowCategories([dish, row('b')], new Set(['z']))).toBe(false);
  });
});

describe('basketCategoryName', () => {
  const named = {
    parents: new Map([['dish', { en: 'Dishes', es: 'Platos' }]]),
    categories: new Map([
      ['dish', 'Dishes of the read'],
      ['ingredient', 'Ingredients'],
    ]),
    locale: 'es',
  };

  it('takes the tree first, then the read, then nothing', () => {
    expect(basketCategoryName('dish', named)).toBe('Platos');
    expect(basketCategoryName('ingredient', named)).toBe('Ingredients');
    expect(basketCategoryName('gone', named)).toBeNull();
    expect(basketCategoryName(null, named)).toBeNull();
    expect(basketCategoryName('dish', { ...named, parents: null })).toBe(
      'Dishes of the read'
    );
  });
});
