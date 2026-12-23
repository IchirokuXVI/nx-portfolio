import { aisleOfCategory, type ShopSection } from './shop-section';

/** Velista `0226`, target 6: the aisle of a line with no product. */
describe('aisleOfCategory', () => {
  const ROOTS = new Map([
    ['apples', 'fruit'],
    ['carrots', 'fruit'],
    ['milk', 'dairy'],
  ]);
  const aisle = (id: string, ...categoryIds: string[]): ShopSection => ({
    id,
    slug: id,
    name: { en: id, es: id },
    position: 0,
    categoryIds,
  });
  const of = (categoryId: string, ...sections: ShopSection[]) =>
    aisleOfCategory(categoryId, sections, ROOTS)?.id ?? null;

  it('is the aisle that names the root', () => {
    expect(of('fruit', aisle('a', 'dairy'), aisle('b', 'fruit'))).toBe('b');
  });

  it('is an aisle that names a leaf of the root, when none names the root', () => {
    expect(of('fruit', aisle('a', 'milk'), aisle('b', 'carrots'))).toBe('b');
  });

  it('prefers the root over a leaf, also when the leaf is walked first', () => {
    expect(of('fruit', aisle('a', 'apples'), aisle('b', 'fruit'))).toBe('b');
  });

  it('is the first one walked among two that cover it alike', () => {
    expect(of('fruit', aisle('a', 'carrots'), aisle('b', 'apples'))).toBe('a');
    expect(of('fruit', aisle('b', 'fruit'), aisle('a', 'fruit'))).toBe('b');
  });

  it('is none when no aisle covers it', () => {
    expect(of('fruit', aisle('a', 'dairy'), aisle('b'))).toBeNull();
    expect(of('gone', aisle('a', 'fruit', 'apples'))).toBeNull();
  });
});
