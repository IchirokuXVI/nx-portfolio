import {
  basketCategoryName,
  basketRowNamesakes,
  rowCategoryOf,
} from './basket-row-category';
import type { BasketRow, BasketRowEntry } from './basket-view';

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
describe('rowCategoryOf', () => {
  it('is the category the line stores, and none for a line with none', () => {
    expect(rowCategoryOf({ categoryId: 'dish' }, null)).toBe('dish');
    expect(rowCategoryOf({ categoryId: null }, null)).toBeNull();
    expect(rowCategoryOf({}, null)).toBeNull();
  });

  it('is none for a line that counts as a product, whatever it stores', () => {
    expect(rowCategoryOf({ categoryId: 'dish' }, 'p-soup')).toBeNull();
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
