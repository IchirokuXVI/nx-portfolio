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

  it.each([
    ['none on both', null, null, true],
    ['the same on both', 'dairy', 'dairy', true],
    ['one on this line alone', 'dairy', null, false],
    ['one on the other line alone', null, 'dairy', false],
    ['two different ones', 'dairy', 'cleaning', false],
  ])(
    'compares the categories of two lines with no product: %s (the owner, 2026-12-23)',
    (_case, mine, theirs, offered) => {
      const me = line('l1', { categoryId: mine });
      const other = line('l2', { categoryId: theirs });

      expect(linesWithSameName(me, [me, other], drawn)).toEqual(
        offered ? [other] : []
      );
    }
  );

  it('offers by name alone with a product or a group on either side (the owner, 2026-12-23)', () => {
    const typed = line('l1', { categoryId: 'cleaning' });
    const plain = line('l2');
    const product = line('l3', { categoryId: 'dairy', itemIds: ['milk-a'] });
    const group = line('l4', { categoryId: 'dairy', productGroupId: 'g' });
    const all = [typed, plain, product, group];

    expect(linesWithSameName(typed, all, drawn)).toEqual([product, group]);
    expect(linesWithSameName(plain, all, drawn)).toEqual([product, group]);
    expect(linesWithSameName(product, all, drawn)).toEqual([
      typed,
      plain,
      group,
    ]);
    expect(linesWithSameName(group, all, drawn)).toEqual([
      typed,
      plain,
      product,
    ]);
  });

  it('leaves out a line of another unit in the same category and with a product too', () => {
    const me = line('l1', { categoryId: 'dairy' });
    const same = line('l2', { categoryId: 'dairy', unit: 'GRAM' });
    const product = line('l3', { itemIds: ['milk-a'], unit: 'GRAM' });

    expect(linesWithSameName(me, [me, same, product], drawn)).toEqual([]);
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
