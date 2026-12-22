import type { Line } from './domain';
import { lineName } from './line-name';
import {
  linesWithSameName,
  nameTakenOnList,
  renameMeets,
  SAME_NAME_OFFER_MAX,
  type SameNameLine,
} from './line-same-name';
import type { LocalizedName } from './shopping-profile';

type Held = SameNameLine & Pick<Line, 'named' | 'favoriteItemId'>;

function line(id: string, overrides: Partial<Held> = {}): Held {
  return {
    id,
    content: 'Leche',
    unit: 'UNIT',
    approvalStatus: 'APPROVED',
    named: true,
    itemIds: [],
    favoriteItemId: null,
    productGroupId: null,
    categoryId: null,
    joinedAt: new Date(Date.UTC(2026, 11, 1, 10, Number(id.slice(1)))),
    ...overrides,
  };
}

const NAMES = new Map<string, LocalizedName>([
  ['milk-a', { es: 'Leche entera', en: 'Whole milk' }],
  ['milk-b', { es: 'Leche entera', en: 'Whole milk' }],
]);

/** What the app draws, as the sheet passes it: `lineName().text`. */
const drawn = (held: Held): string =>
  lineName(held, (itemId) => NAMES.get(itemId) ?? null, 'es').text;

describe('linesWithSameName (velista 0221, target 14)', () => {
  it('folds accents, case and spaces', () => {
    const me = line('l1', { content: 'Café  con leche' });
    const other = line('l2', { content: 'CAFE con Leche' });

    expect(linesWithSameName(me, [me, other], drawn)).toEqual([other]);
  });

  it('leaves out the line itself, a rejected line and a line of another unit', () => {
    const me = line('l1');
    const rejected = line('l2', { approvalStatus: 'REJECTED' });
    const grams = line('l3', { unit: 'GRAM' });
    const pending = line('l4', { approvalStatus: 'PENDING' });

    expect(
      linesWithSameName(me, [me, rejected, grams, pending], drawn)
    ).toEqual([pending]);
  });

  it('leaves out a line of another category, and offers one with none or the same (velista 0225)', () => {
    const me = line('l1', { categoryId: 'dairy' });
    const other = line('l2', { categoryId: 'cleaning' });
    const none = line('l3');
    const same = line('l4', { categoryId: 'dairy' });
    const all = [me, other, none, same];

    expect(linesWithSameName(me, all, drawn)).toEqual([none, same]);
    expect(linesWithSameName(none, all, drawn)).toEqual([me, other, same]);
  });

  it('reads no stored category on a line with a product, where no screen draws it (velista 0225)', () => {
    const held = line('l1', { categoryId: 'dairy', itemIds: ['milk-a'] });
    const other = line('l2', { categoryId: 'cleaning', itemIds: ['milk-b'] });
    const typed = line('l3', { categoryId: 'cleaning' });

    // Two lines with a product, and a line with one against a typed line, both ways.
    expect(linesWithSameName(held, [held, other], drawn)).toEqual([other]);
    expect(linesWithSameName(held, [held, typed], drawn)).toEqual([typed]);
    expect(linesWithSameName(typed, [held, typed], drawn)).toEqual([held]);
  });

  it('offers the merge between two lines that only show the name of their product (the owner, 2026-12-18)', () => {
    const me = line('l1', {
      content: 'Leche entera',
      named: false,
      itemIds: ['milk-a'],
    });
    const other = line('l2', {
      content: 'Leche entera',
      named: false,
      itemIds: ['milk-b'],
    });

    expect(linesWithSameName(me, [me, other], drawn)).toEqual([other]);
  });

  it('compares the drawn name, not the stored words', () => {
    // A line made before backend 0207 holds its product name as a name: it draws
    // the product's name in the reader's language.
    const me = line('l1', { content: 'Leche entera' });
    const other = line('l2', {
      content: 'Whole milk',
      named: false,
      itemIds: ['milk-a'],
    });

    expect(linesWithSameName(me, [me, other], drawn)).toEqual([other]);
  });

  it('keeps three at most, the earliest first', () => {
    const me = line('l9');
    const others = [line('l5'), line('l2'), line('l4'), line('l3')];

    expect(
      linesWithSameName(me, [me, ...others], drawn).map((held) => held.id)
    ).toEqual(['l2', 'l3', 'l4']);
    expect(SAME_NAME_OFFER_MAX).toBe(3);
  });

  it('offers nothing for a line with no words', () => {
    const me = line('l1', { content: '' });
    expect(
      linesWithSameName(me, [me, line('l2', { content: ' ' })], drawn)
    ).toEqual([]);
  });
});

describe('nameTakenOnList (velista 0221, the flag of a rename)', () => {
  it('is taken by the stored words of another line of any unit, folded as the server folds them', () => {
    const me = line('l1', { content: 'Pan' });
    const grams = line('l2', { content: 'Leche', unit: 'GRAM' });
    const coffee = line('l3', { content: 'Café  con leche' });

    expect(nameTakenOnList('l1', 'leche', [me, grams])).toBe(true);
    expect(nameTakenOnList('l1', ' CAFE con Leche ', [me, coffee])).toBe(true);
  });

  it('is not taken by the name a line only draws from its product, which the server does not compare', () => {
    // The server's findMergeTarget compares the stored content alone. A flag sent
    // for this line would be refused by a gateway one release older, and the
    // rename lost while it runs.
    const me = line('l1', { content: 'Pan' });
    const product = line('l3', {
      content: 'Whole milk',
      named: false,
      itemIds: ['milk-a'],
    });
    expect(drawn(product)).toBe('Leche entera');

    expect(nameTakenOnList('l1', 'Leche entera', [me, product])).toBe(false);
    expect(nameTakenOnList('l1', 'whole milk', [me, product])).toBe(true);
  });

  it('is not taken by the line itself, a rejected line or a free name', () => {
    const me = line('l1', { content: 'Leche' });
    const rejected = line('l2', {
      content: 'Pan',
      approvalStatus: 'REJECTED',
    });

    expect(nameTakenOnList('l1', 'Leche', [me, rejected])).toBe(false);
    expect(nameTakenOnList('l1', 'Pan', [me, rejected])).toBe(false);
    expect(nameTakenOnList('l1', 'Huevos', [me, rejected])).toBe(false);
  });

  it('is not taken by a line of another category, and is by one of the same (the owner, 2026-12-22)', () => {
    const plain = line('l1', { content: 'Sopas' });
    const dairy = line('l2', { content: 'Sopas', categoryId: 'dairy' });
    const plainSopa = line('l3', { content: 'Sopa' });
    const dairySopa = line('l4', { content: 'Sopa', categoryId: 'dairy' });

    expect(nameTakenOnList('l1', 'Sopa', [plain, dairySopa])).toBe(false);
    expect(nameTakenOnList('l2', 'Sopa', [dairy, plainSopa])).toBe(false);
    expect(nameTakenOnList('l1', 'Sopa', [plain, plainSopa])).toBe(true);
    expect(nameTakenOnList('l2', 'Sopa', [dairy, dairySopa])).toBe(true);
    // One of the same category below it is still met.
    expect(nameTakenOnList('l1', 'Sopa', [plain, dairySopa, plainSopa])).toBe(
      true
    );
  });

  it("looks for nothing when the new name folds to the line's own stored name, as the server does", () => {
    const me = line('l1', { content: 'leche' });
    const other = line('l2', { content: 'Leche' });

    expect(nameTakenOnList('l1', 'LECHE', [me, other])).toBe(false);
  });
});

describe('renameMeets (backend 0297, D7)', () => {
  const typed = (categoryId: string | null) => line('l1', { categoryId });

  it.each([
    [null, null, true],
    [null, 'dairy', false],
    ['dairy', null, false],
    ['dairy', 'dairy', true],
    ['dairy', 'bakery', false],
  ])('a line under %s and one under %s: %s', (mine, theirs, meets) => {
    expect(renameMeets(typed(mine), typed(theirs))).toBe(meets);
  });

  it('lets the name decide alone with a product or a group on either side', () => {
    const product = line('l2', { categoryId: 'bakery', itemIds: ['milk-a'] });
    const group = line('l3', { categoryId: 'bakery', productGroupId: 'g' });

    for (const held of [product, group]) {
      expect(renameMeets(typed('dairy'), held)).toBe(true);
      expect(renameMeets(held, typed('dairy'))).toBe(true);
    }
  });
});
