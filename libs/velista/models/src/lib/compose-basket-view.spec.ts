import type {
  BasketListRef,
  BasketPriceScope,
  BasketProduct,
  BasketProductAtShop,
  BasketRow,
  BasketRowEntry,
  BasketShop,
} from './basket-view';
import {
  basketGroupsByAisle,
  basketPricedAtShop,
  basketReadAtShop,
  basketRowsProgress,
  basketUsualApplies,
  basketViewActiveCount,
  basketViewChips,
  basketViewRows,
  composeBasketView,
  DEFAULT_BASKET_VIEW_STATE,
  resetBasketViewProperty,
  type BasketViewContext,
  type BasketViewState,
} from './compose-basket-view';
import type { ProductOffer } from './domain';
import type { ProductCategory } from './product-category';
import type { ShopSection } from './shop-section';
import type { LocalizedName } from './shopping-profile';

/**
 * One row, with one entry unless the test says otherwise.
 *
 * A row with no entry at all is only `REMOVED`, so the default carries one: a
 * pipeline that walked an empty `entries` would pass tests the real model cannot
 * produce. Its list is unserved by default, which is a guest's view and the case
 * the filter and the grouping both have to keep.
 */
function row(
  rowKey: string,
  content: string,
  extra: Partial<BasketRow> = {}
): BasketRow {
  const left = extra.left ?? 1;
  const bought = extra.bought ?? 0;
  return {
    rowKey,
    content,
    left,
    bought,
    asked: bought + left,
    boughtElsewhere: 0,
    state: 'WANTED',
    note: null,
    noteAt: null,
    mark: null,
    awaitingApproval: false,
    productId: null,
    touchedBy: null,
    touchedAt: null,
    usual: null,
    categoryId: null,
    entries: [entry(null, { lineId: `zl-${rowKey}` })],
    ...extra,
  };
}

/** One entry of a row, on a served list or on none. */
function entry(
  listId: string | null,
  over: Partial<BasketRowEntry> = {}
): BasketRowEntry {
  return {
    lineId: `zl-${listId ?? 'none'}`,
    listId,
    content: '',
    itemIds: [],
    favoriteItemId: null,
    canWrite: listId !== null,
    tripItemId: null,
    skipped: false,
    closed: false,
    act: null,
    left: 1,
    bought: 0,
    asked: 1,
    boughtElsewhere: 0,
    state: 'WANTED',
    awaitingApproval: false,
    demandEditable: true,
    categoryId: null,
    version: 1,
    ...over,
  };
}

/** One served list ref, which is what lets a reader name a list. */
function ref(listId: string, name: string): BasketListRef {
  return { listId, name, zoneId: 'z1', zoneName: 'Home' };
}

/**
 * The roots of the tree the fixtures sit under, by id, with their names: what
 * `BasketViewContext.parents` is handed once the tree has landed (velista `0138`).
 */
const PARENTS: ReadonlyMap<string, LocalizedName> = new Map([
  [
    'cat-eggs-milk-and-butter',
    { en: 'Eggs, milk, and butter', es: 'Huevos, leche y mantequilla' },
  ],
  ['cat-bakery', { en: 'Bakery', es: 'Panadería' }],
  ['cat-frozen', { en: 'Frozen food', es: 'Congelados' }],
  ['cat-other', { en: 'Other', es: 'Otros' }],
  [
    'cat-rice-pasta-and-pulses',
    { en: 'Rice, pasta and pulses', es: 'Arroz, pastas y legumbres' },
  ],
  [
    'cat-oils-sauces-and-spices',
    { en: 'Oils, sauces and spices', es: 'Aceites, salsas y especias' },
  ],
  [
    'cat-fruit-and-vegetables',
    { en: 'Fruit and vegetables', es: 'Fruta y verdura' },
  ],
]);

/** A leaf of the tree, by slug, with the id derived from it as a seed would. */
function leaf(
  slug: string,
  parent: string,
  en: string,
  es = en
): ProductCategory {
  return {
    id: `cat-${slug}`,
    parentId: `cat-${parent}`,
    slug,
    name: { en, es },
  };
}

const UNCATEGORISED = leaf(
  'uncategorised',
  'other',
  'Not yet categorised',
  'Sin categoría'
);
const MILK_LEAF = leaf('milk', 'eggs-milk-and-butter', 'Milk', 'Leche');
const EGGS_LEAF = leaf('eggs', 'eggs-milk-and-butter', 'Eggs', 'Huevos');
const BREAD_LEAF = leaf(
  'freshly-baked-bread',
  'bakery',
  'Freshly baked bread',
  'Pan recién horneado'
);
const ICE_CREAM_LEAF = leaf(
  'ice-creams-and-ice',
  'frozen',
  'Ice creams and ice',
  'Helados y hielo'
);

function product(
  id: string,
  name: string,
  brand: string | null,
  categories: readonly ProductCategory[] = [UNCATEGORISED]
): BasketProduct {
  return {
    id,
    name: { en: name, es: name },
    brand,
    categories,
    // Priced nowhere, as the read sends a product nobody priced.
    offer: null,
    offers: [],
    atShop: null,
  } as BasketProduct;
}

const CONTEXT: BasketViewContext = {
  query: '',
  products: new Map(),
  locale: 'en',
  lists: new Map(),
  scopes: new Map(),
  shop: null,
  sections: null,
  parents: PARENTS,
  roots: new Map(),
  categories: new Map(),
};

/** One offer at one scope, which is all the price marks read off it. */
function offer(priceScopeId: string, price: number | null): ProductOffer {
  return {
    price,
    currency: 'EUR',
    unitPrice: null,
    unitPriceLabel: null,
    comparablePrice: null,
    comparableBasis: null,
    observedAt: null,
    sourceKind: 'OFFICIAL_WEB',
    stale: false,
    priceScopeId,
    piecePrice: null,
  };
}

/** One scope, named. Locations are nothing to this pipeline: it draws chains. */
function scope(priceScopeId: string, chain: string): BasketPriceScope {
  return {
    priceScopeId,
    supermarketName: { en: chain, es: chain },
    locations: [],
  };
}

/** One shop, named, which is what a read at a shop names (velista `0102`). */
function shop(id: string, chain: string): BasketShop {
  return {
    id,
    supermarketId: null,
    chain: { en: chain, es: chain },
    label: null,
    address: null,
    city: null,
    postalCode: null,
    inProfile: null,
  };
}

/** What the shop the read was made at says about one product. */
function at(
  priceScopeId: string | null,
  price: number | null,
  available: boolean | null = null
): BasketProductAtShop {
  return {
    priceScopeId,
    price,
    currency: price === null ? null : 'EUR',
    available,
  };
}

/** The Mercadona the fixtures are read at. */
const MERCA = 'loc-merca';

/**
 * A basket priced at two chains and read at a Mercadona, which is the smallest
 * world the marks need.
 *
 * Milk is listed at both and cheaper at Dia; bread is listed at Mercadona alone;
 * eggs are listed at Dia alone, so a view of Mercadona sinks them. **The price at
 * the shop is `atShop`**, which the server decided, and never a scope picked out of
 * `offers` here.
 */
function priced(): BasketViewContext {
  return {
    ...CONTEXT,
    products: new Map([
      [
        'p-milk',
        {
          ...product('p-milk', 'Milk', null),
          offers: [offer('s-dia', 0.79), offer('s-merca', 0.95)],
          atShop: at('s-merca', 0.95),
        },
      ],
      [
        'p-bread',
        {
          ...product('p-bread', 'Bread', null),
          offers: [offer('s-merca', 1.2)],
          atShop: at('s-merca', 1.2),
        },
      ],
      [
        'p-eggs',
        {
          ...product('p-eggs', 'Eggs', null),
          offers: [offer('s-dia', 2.4)],
          atShop: at(null, null),
        },
      ],
    ]),
    scopes: new Map([
      ['s-merca', scope('s-merca', 'Mercadona')],
      ['s-dia', scope('s-dia', 'Dia')],
    ]),
    shop: shop(MERCA, 'Mercadona'),
  };
}

function state(over: Partial<BasketViewState> = {}): BasketViewState {
  return { ...DEFAULT_BASKET_VIEW_STATE, ...over };
}

describe('composeBasketView', () => {
  it('draws one unheaded section holding every line, by default', () => {
    const rows = [row('a', 'Milk'), row('b', 'Bread')];

    const sections = composeBasketView(rows, state(), CONTEXT);

    expect(sections).toHaveLength(1);
    expect(sections[0].heading).toBeNull();
    expect(sections[0].hint).toBeNull();
    expect(sections[0].rows.map((row) => row.row.rowKey)).toEqual(['a', 'b']);
  });

  it('leaves the server order alone, which is the order the shopper walks', () => {
    const rows = [row('a', 'Zucchini'), row('b', 'Apples')];

    const sections = composeBasketView(rows, state(), CONTEXT);

    expect(sections[0].rows.map((row) => row.row.content)).toEqual([
      'Zucchini',
      'Apples',
    ]);
  });

  /**
   * The ordering the plan's section 3 fixes, and the one thing a later plan could
   * break by reaching for a tidier implementation: grouping must not get to impose
   * an order of its own.
   */
  it('filters, then orders, then groups, so a row keeps its place inside its group', () => {
    const rows = [
      row('a', 'Zucchini', { entries: [entry('l1')] }),
      row('b', 'Apples', { entries: [entry('l2')] }),
      row('c', 'Bread', { entries: [entry('l1')] }),
      row('d', 'Cherries', { entries: [entry('l2')] }),
    ];

    const sections = composeBasketView(
      rows,
      state({ order: 'alpha', grouping: 'list', lists: null }),
      { ...CONTEXT, lists: new Map([['l1', ref('l1', 'Weekly shop')]]) }
    );

    // Alphabetical across the whole basket first, and only then cut up, so each
    // section is alphabetical without the grouping having sorted anything. The
    // second section is the one heading for every entry this reader cannot place.
    expect(sections[0].rows.map((row) => row.row.content)).toEqual([
      'Bread',
      'Zucchini',
    ]);
    expect(sections[1].rows.map((row) => row.row.content)).toEqual([
      'Apples',
      'Cherries',
    ]);
  });

  it('sorts alpha with a base sensitivity collator, so "Ávila" sorts with "Avila"', () => {
    const rows = [
      row('a', 'Azúcar'),
      row('b', 'Ávila'),
      row('c', 'Avila'),
      row('d', 'Arroz'),
    ];

    const sections = composeBasketView(rows, state({ order: 'alpha' }), {
      ...CONTEXT,
      locale: 'es',
    });

    expect(sections[0].rows.map((row) => row.row.content)).toEqual([
      'Arroz',
      'Ávila',
      'Avila',
      'Azúcar',
    ]);
  });

  it('narrows to the search, which looks at the pick as well as the line', () => {
    const rows = [
      row('a', 'Leche'),
      row('b', 'bread', { productId: 'p1' }),
      row('c', 'Cheese'),
    ];
    const context: BasketViewContext = {
      ...CONTEXT,
      query: 'hacendado',
      products: new Map([['p1', product('p1', 'Pan de molde', 'Hacendado')]]),
    };

    const sections = composeBasketView(rows, state(), context);

    expect(sections[0].rows.map((row) => row.row.rowKey)).toEqual(['b']);
  });

  /**
   * The list filter (velista `0090`, section 8.2).
   *
   * Two claims carry it, and the second is the one a tidier implementation drops:
   * a row with a served entry on a kept list stays, and **a row this reader cannot
   * place stays too**, because a reader cannot filter out what they cannot name.
   *
   * There is no sink here any more. Backend `0136` removed the thing it held: a
   * line is on a list or it does not exist, so "lines on no list yet" describes
   * nothing.
   */
  describe('the list filter', () => {
    const rows = [
      row('kept', 'Milk', { entries: [entry('l1')] }),
      row('both', 'Bread', { entries: [entry('l1'), entry('l2')] }),
      row('dropped', 'Cheese', { entries: [entry('l2')] }),
      row('guest', 'Candles', { entries: [entry(null)] }),
    ];

    it('keeps a row with any served entry on a kept list', () => {
      const sections = composeBasketView(
        rows,
        state({ lists: new Set(['l1']) }),
        CONTEXT
      );

      expect(sections[0].rows.map((row) => row.row.rowKey)).toEqual([
        'kept',
        'both',
        'guest',
      ]);
    });

    /**
     * A reader cannot filter out what they cannot name, so an unserved entry keeps
     * its row whichever list is kept. Dropping it would hide, from a guest, rows
     * that may well be on the very list they chose.
     */
    it('keeps a row with an unserved entry, whichever list is kept', () => {
      for (const kept of ['l1', 'l2']) {
        const drawn = basketViewRows(
          composeBasketView(rows, state({ lists: new Set([kept]) }), CONTEXT)
        );

        expect(drawn.map((item) => item.rowKey)).toContain('guest');
      }
    });

    it('drops a row whose every served entry is on a list that was filtered out', () => {
      const sections = composeBasketView(
        rows,
        state({ lists: new Set(['l1']) }),
        CONTEXT
      );

      expect(sections[0].rows.map((row) => row.row.rowKey)).not.toContain(
        'dropped'
      );
    });

    /**
     * One section and no sink, whatever the filter says: the only sink left is the
     * chosen shop's, and no shop is chosen here.
     */
    it('draws one section whether or not the filter is on', () => {
      expect(
        composeBasketView(rows, state({ lists: new Set(['l1']) }), CONTEXT)
      ).toHaveLength(1);
      expect(composeBasketView(rows, state(), CONTEXT)).toHaveLength(1);
    });

    /** Information about the basket, so no filter and no search hides it. */
    it('keeps a REMOVED row past every filter', () => {
      const gone = row('gone', 'Olives', {
        state: 'REMOVED',
        entries: [],
      });

      const sections = composeBasketView(
        [...rows, gone],
        state({ lists: new Set(['l1']) }),
        { ...CONTEXT, query: 'nothing matches this' }
      );

      expect(sections[0].rows.map((row) => row.row.rowKey)).toEqual(['gone']);
    });
  });

  /**
   * The ungrouped view is about rows and not about entries, and its one section
   * is the whole screen, so a count on it would only repeat the sentence in the
   * tools row above it.
   */
  it('draws no entry and no count on an ungrouped view', () => {
    const sections = composeBasketView([row('a', 'Milk')], state(), CONTEXT);

    expect(sections[0].rows[0].entry).toBeNull();
    expect(sections[0].progress).toBeNull();
  });
});

/**
 * The aisle view (velista `0077`, section 3).
 *
 * Three claims carry it, and each one is a thing a tidier implementation quietly
 * breaks: a section's place comes from its first line and from nothing else, a
 * product in two aisles puts its line in both without being counted twice, and the
 * lines with no product go last under a heading that says why.
 */
describe('composeBasketView, grouped by category', () => {
  const CATALOG = new Map([
    ['p-milk', product('p-milk', 'Milk', null, [MILK_LEAF])],
    ['p-bread', product('p-bread', 'Bread', null, [BREAD_LEAF])],
    ['p-cheese', product('p-cheese', 'Cheese', null, [MILK_LEAF])],
    ['p-eggs', product('p-eggs', 'Eggs', null, [EGGS_LEAF])],
    ['p-odd', product('p-odd', 'Batteries', null, [UNCATEGORISED])],
    // The server never sends an empty list; a product whose every category was
    // unreadable arrives as one anyway.
    ['p-unread', product('p-unread', 'Mystery', null, [])],
  ]);

  function grouped(
    rows: readonly BasketRow[],
    over: Partial<BasketViewState> = {}
  ) {
    return composeBasketView(rows, state({ grouping: 'category', ...over }), {
      ...CONTEXT,
      products: CATALOG,
    });
  }

  it('puts every line under the parent of its product’s category, named from the tree', () => {
    const sections = grouped([
      row('a', 'Milk', { productId: 'p-milk' }),
      row('b', 'Bread', { productId: 'p-bread' }),
      row('c', 'Cheese', { productId: 'p-cheese' }),
    ]);

    expect(
      sections.map((part) => [
        part.key,
        part.heading,
        part.rows.map((row) => row.row.rowKey),
      ])
    ).toEqual([
      [
        'category:cat-eggs-milk-and-butter',
        { kind: 'text', text: 'Eggs, milk, and butter' },
        ['a', 'c'],
      ],
      ['category:cat-bakery', { kind: 'text', text: 'Bakery' }, ['b']],
    ]);
  });

  it('draws two leaves of one parent under one heading, also for one product', () => {
    const both = new Map(CATALOG).set(
      'p-both',
      product('p-both', 'Eggnog', null, [MILK_LEAF, EGGS_LEAF])
    );
    const sections = composeBasketView(
      [
        row('a', 'Eggs', { productId: 'p-eggs' }),
        row('b', 'Eggnog', { productId: 'p-both' }),
        row('c', 'Milk', { productId: 'p-milk' }),
      ],
      state({ grouping: 'category' }),
      { ...CONTEXT, products: both }
    );

    expect(
      sections.map((part) => [part.key, part.rows.map((row) => row.row.rowKey)])
    ).toEqual([['category:cat-eggs-milk-and-butter', ['a', 'b', 'c']]]);
  });

  it('draws a product under two parents under both, and under the first only while searching', () => {
    const twoRoots = new Map(CATALOG).set(
      'p-two',
      product('p-two', 'Milk bread', null, [BREAD_LEAF, MILK_LEAF])
    );
    const rows = [
      row('a', 'Milk', { productId: 'p-milk' }),
      row('b', 'Milk bread', { productId: 'p-two' }),
    ];
    const keys = (query: string) =>
      composeBasketView(rows, state({ grouping: 'category' }), {
        ...CONTEXT,
        products: twoRoots,
        query,
      }).map((part) => [part.key, part.rows.map((one) => one.row.rowKey)]);

    expect(keys('')).toEqual([
      ['category:cat-eggs-milk-and-butter', ['a', 'b']],
      ['category:cat-bakery', ['b']],
    ]);
    expect(keys('milk')).toEqual([
      ['category:cat-eggs-milk-and-butter', ['a']],
      ['category:cat-bakery', ['b']],
    ]);
    // Blank is no search: the row is under both again.
    expect(keys('  ')).toEqual(keys(''));
  });

  it('heads a parent that holds one row, and never with a leaf', () => {
    const sections = grouped([row('a', 'Bread', { productId: 'p-bread' })]);

    expect(sections.map((part) => part.heading)).toEqual([
      { kind: 'text', text: 'Bakery' },
    ]);
  });

  it('draws the rows ungrouped while the tree has not landed', () => {
    const sections = composeBasketView(
      [
        row('a', 'Milk', { productId: 'p-milk' }),
        row('b', 'Bread', { productId: 'p-bread' }),
      ],
      state({ grouping: 'category' }),
      { ...CONTEXT, products: CATALOG, parents: null }
    );

    expect(
      sections.map((part) => [
        part.key,
        part.heading,
        part.rows.map((row) => row.row.rowKey),
      ])
    ).toEqual([['all', null, ['a', 'b']]]);
  });

  it('puts a product whose every parent the tree does not hold under No category', () => {
    const stale = leaf('gone-leaf', 'gone-root', 'Gone');
    const products = new Map(CATALOG)
      .set('p-stale', product('p-stale', 'Old thing', null, [stale]))
      .set('p-half', product('p-half', 'Half', null, [stale, BREAD_LEAF]));

    const sections = composeBasketView(
      [
        row('a', 'Old thing', { productId: 'p-stale' }),
        row('b', 'Half', { productId: 'p-half' }),
      ],
      state({ grouping: 'category' }),
      { ...CONTEXT, products }
    );

    expect(
      sections.map((part) => [part.key, part.rows.map((row) => row.row.rowKey)])
    ).toEqual([
      // A known parent wins over a stale one: the row is under the known one only.
      ['category:cat-bakery', ['b']],
      ['no-category', ['a']],
    ]);
  });

  it('names a section in the reader’s language', () => {
    const sections = composeBasketView(
      [row('a', 'Leche', { productId: 'p-milk' })],
      state({ grouping: 'category' }),
      { ...CONTEXT, locale: 'es', products: CATALOG }
    );

    expect(sections[0].heading).toEqual({
      kind: 'text',
      text: 'Huevos, leche y mantequilla',
    });
  });

  it('names a section in the other language when the reader’s is missing', () => {
    const spanishOnly = leaf(
      'pate-and-sobrasada',
      'charcuterie',
      '',
      'Paté y sobrasada'
    );
    const sections = composeBasketView(
      [row('a', 'Paté', { productId: 'p-pate' })],
      state({ grouping: 'category' }),
      {
        ...CONTEXT,
        products: new Map([
          ['p-pate', product('p-pate', 'Paté', null, [spanishOnly])],
        ]),
        parents: new Map(PARENTS).set('cat-charcuterie', {
          en: '',
          es: 'Charcutería',
        }),
      }
    );

    expect(sections[0].heading).toEqual({
      kind: 'text',
      text: 'Charcutería',
    });
  });

  /**
   * The rule the plan's section 3 fixes. Under "The way you shop" it is what makes
   * the aisles order the categories, which is the entire point of that order; a
   * pipeline that sorted the sections by name, or by the enum, would throw it away.
   */
  it('gives a section the place of its first line, Not yet categorised included', () => {
    const sections = grouped([
      row('a', 'Batteries', { productId: 'p-odd' }),
      row('b', 'Bread', { productId: 'p-bread' }),
      row('c', 'Milk', { productId: 'p-milk' }),
    ]);

    expect(sections.map((part) => part.key)).toEqual([
      'category:cat-other',
      'category:cat-bakery',
      'category:cat-eggs-milk-and-butter',
    ]);
  });

  it('draws a line under every parent its categories have, and counts it once', () => {
    const twoAisles = new Map([
      [
        'p-both',
        product('p-both', 'Yoghurt', null, [MILK_LEAF, ICE_CREAM_LEAF]),
      ],
    ]);

    const sections = composeBasketView(
      [row('a', 'Yoghurt', { productId: 'p-both' })],
      state({ grouping: 'category' }),
      { ...CONTEXT, products: twoAisles }
    );

    expect(sections.map((part) => part.key)).toEqual([
      'category:cat-eggs-milk-and-butter',
      'category:cat-frozen',
    ]);
    expect(basketViewRows(sections)).toHaveLength(1);
  });

  /**
   * Two ways to have no category and they are one section: a line nobody picked a
   * product for, and a line whose pick the products map cannot resolve because the
   * basket has outlived the catalog it was built from.
   */
  it('puts every line with no resolved pick last, under a heading that says why', () => {
    const sections = grouped([
      row('free', 'Something for dinner'),
      row('milk', 'Milk', { productId: 'p-milk' }),
      row('gone', 'Old thing', { productId: 'p-deleted' }),
      row('unread', 'Mystery', { productId: 'p-unread' }),
    ]);

    const last = sections[sections.length - 1];
    expect(last.key).toBe('no-category');
    expect(last.heading).toEqual({
      kind: 'key',
      key: 'basket.group.noCategory',
    });
    expect(last.hint).toBe('basket.group.noCategoryHint');
    expect(last.rows.map((row) => row.row.rowKey)).toEqual([
      'free',
      'gone',
      'unread',
    ]);
  });

  it('counts each parent over its own lines, from every leaf under it, with a close that bought nothing apart', () => {
    const sections = grouped([
      row('a', 'Milk', {
        productId: 'p-milk',
        left: 0,
        bought: 1,
        state: 'DONE',
      }),
      row('b', 'Cheese', {
        productId: 'p-cheese',
        left: 1,
        bought: 0,
        state: 'NOT_AVAILABLE',
      }),
      row('c', 'Eggs', { productId: 'p-eggs' }),
      row('d', 'Bread', { productId: 'p-bread' }),
    ]);

    expect(sections[0].progress).toEqual({ done: 1, unavailable: 1, total: 3 });
    expect(sections[1].progress).toEqual({ done: 0, unavailable: 0, total: 1 });
  });

  /**
   * Filter, then order, then group. The grouping gets no ordering of its own, so a
   * line keeps whatever place the order gave it inside its category.
   */
  it('keeps the order the shop sink gave a line inside its category', () => {
    const sections = grouped(
      [
        row('z', 'Zucchini', { productId: 'p-milk' }),
        row('a', 'Apples', { productId: 'p-milk' }),
        row('m', 'Milk', { productId: 'p-milk' }),
      ],
      { order: 'alpha' }
    );

    expect(sections[0].rows.map((row) => row.row.content)).toEqual([
      'Apples',
      'Milk',
      'Zucchini',
    ]);
  });

  it('narrows to the search before it groups', () => {
    const sections = composeBasketView(
      [
        row('a', 'Milk', { productId: 'p-milk' }),
        row('b', 'Bread', { productId: 'p-bread' }),
      ],
      state({ grouping: 'category' }),
      { ...CONTEXT, products: CATALOG, query: 'bread' }
    );

    expect(sections).toHaveLength(1);
    expect(sections[0].key).toBe('category:cat-bakery');
  });
});

/**
 * The household view (velista `0077`, section 4).
 *
 * The claim that matters most here is that a row is drawn **once per entry** with
 * that entry on it: everything the row does differently under this grouping reads
 * the entry, so a drawn row handed none would quietly show the basket's summed
 * numbers under one household's heading.
 */
describe('composeBasketView, grouped by list', () => {
  const REFS = new Map([
    ['l1', ref('l1', 'Weekly shop')],
    ['l2', ref('l2', 'Flat 3B')],
  ]);

  function grouped(
    rows: readonly BasketRow[],
    over: Partial<BasketViewState> = {}
  ) {
    return composeBasketView(rows, state({ grouping: 'list', ...over }), {
      ...CONTEXT,
      lists: REFS,
    });
  }

  it('heads a section with the list’s own name, which is data and not a key', () => {
    const sections = grouped([row('a', 'Milk', { entries: [entry('l1')] })]);

    expect(sections[0].heading).toEqual({ kind: 'text', text: 'Weekly shop' });
    expect(sections[0].key).toBe('list:l1');
  });

  it('draws a row once per entry, each drawn row carrying its own', () => {
    const sections = grouped([
      row('both', 'Eggs', {
        entries: [
          entry('l1', { left: 6, asked: 6 }),
          entry('l2', { left: 6, asked: 6 }),
        ],
      }),
    ]);

    expect(sections.map((part) => part.key)).toEqual(['list:l1', 'list:l2']);
    expect(sections[0].rows[0].entry?.listId).toBe('l1');
    expect(sections[1].rows[0].entry?.listId).toBe('l2');
    // One thing to buy, drawn in two places. The sheet's button says one.
    expect(basketViewRows(sections)).toHaveLength(1);
  });

  it('gives a section the place of its first line, like every other grouping', () => {
    const sections = grouped([
      row('a', 'Milk', { entries: [entry('l2')] }),
      row('b', 'Bread', { entries: [entry('l1')] }),
    ]);

    expect(sections.map((part) => part.key)).toEqual(['list:l2', 'list:l1']);
  });

  /**
   * Every entry this reader cannot place goes under **one** heading, last, and it
   * names none of them (velista `0090`, section 8.2).
   *
   * It replaced the sink for "lines on no list yet". No such line exists: a line is
   * on a list or it does not exist, so what a reader cannot head is a list they
   * were not **served**, and the only honest sentence for those is one that names
   * nothing.
   */
  it('puts every unserved entry under one last heading', () => {
    const sections = grouped([
      row('a', 'Milk', { entries: [entry('l1')] }),
      row('b', 'Batteries', { entries: [entry(null)] }),
      row('c', 'Candles', { entries: [entry('unknown')] }),
    ]);

    const last = sections[sections.length - 1];
    expect(last.key).toBe('other-lists');
    expect(last.heading).toEqual({
      kind: 'key',
      key: 'basket.group.otherLists',
    });
    expect(last.rows.map((row) => row.row.rowKey)).toEqual(['b', 'c']);
    // Drawn for its entry like every other row here: the numbers under this
    // heading are that household's, even where it cannot be named.
    expect(last.rows[0].entry).not.toBeNull();
  });

  /**
   * A list the basket served no ref for is one this reader may not name, and an
   * entry with a null `listId` is one the server withheld. They are the same
   * nothing to the reader, and the mapper already collapses the first onto the
   * second, so there is one heading rather than two that read alike.
   */
  it('heads no section for a list it was served no ref for', () => {
    const sections = grouped([
      row('a', 'Milk', { entries: [entry('l1'), entry('unknown')] }),
    ]);

    expect(sections.map((part) => part.key)).toEqual([
      'list:l1',
      'other-lists',
    ]);
  });

  it('gives each list its own count', () => {
    const sections = grouped([
      row('a', 'Milk', {
        left: 0,
        bought: 1,
        state: 'DONE',
        entries: [entry('l1', { left: 0, bought: 1, state: 'DONE' })],
      }),
      row('b', 'Bread', { entries: [entry('l1')] }),
      row('c', 'Cheese', { entries: [entry('l2')] }),
    ]);

    expect(sections[0].progress).toEqual({ done: 1, unavailable: 0, total: 2 });
    expect(sections[1].progress).toEqual({ done: 0, unavailable: 0, total: 1 });
  });

  /**
   * A drawn row's key has to survive one household asking for the same thing on two
   * lines, which `@for` tracks on. The row's own key is the same for both, so the
   * key is the pair.
   */
  it('gives two rows of one row under one heading distinct keys', () => {
    const sections = grouped([
      row('a', 'Milk', {
        entries: [
          entry('l1', { lineId: 'zl-1' }),
          entry('l1', { lineId: 'zl-2' }),
        ],
      }),
    ]);

    expect(sections).toHaveLength(1);
    expect(sections[0].rows.map((row) => row.key)).toEqual([
      'a:zl-1',
      'a:zl-2',
    ]);
  });

  it('keeps the list filter, which runs before the grouping', () => {
    const sections = grouped(
      [
        row('a', 'Milk', { entries: [entry('l1')] }),
        row('b', 'Cheese', { entries: [entry('l2')] }),
      ],
      { lists: new Set(['l1']) }
    );

    expect(sections.map((part) => part.key)).toEqual(['list:l1']);
  });
});

/**
 * The one counting function left (velista `0090`, section 8.3).
 *
 * It counts **states the server wrote** and compares no number with another, which
 * is the whole difference from `basketLinesProgress`: that one asked whether a
 * line's settled amount had reached what it asked for, and could not tell a shop
 * that had none from a purchase.
 */
describe('basketRowsProgress', () => {
  it('counts states, and never a crossed out row', () => {
    expect(
      basketRowsProgress([
        { state: 'DONE' },
        { state: 'NOT_AVAILABLE' },
        { state: 'PARTLY' },
        { state: 'WANTED' },
        { state: 'SKIPPED' },
        { state: 'REMOVED' },
        { state: 'BOUGHT_ELSEWHERE' },
      ])
    ).toEqual({ done: 1, unavailable: 1, total: 5 });
  });

  /**
   * The assertion the heading and the sentence above it both rest on: over an
   * unfiltered, ungrouped basket the section's count **is** the server's own. A
   * build where the two could disagree is one where a section says "1 of 3" under
   * a sentence saying "2 of 4".
   */
  it('equals the server’s own progress over an unfiltered, ungrouped basket', () => {
    const rows = [
      row('a', 'Milk', { state: 'DONE', left: 0, bought: 1 }),
      row('b', 'Bread', { state: 'NOT_AVAILABLE' }),
      row('c', 'Eggs', { state: 'PARTLY', left: 1, bought: 1 }),
      row('d', 'Olives', { state: 'REMOVED', entries: [] }),
    ];
    // What a server with this basket would send, by backend `0130` section 4.
    const served = { done: 1, unavailable: 1, total: 3 };

    const sections = composeBasketView(rows, state({ grouping: 'category' }), {
      ...CONTEXT,
    });

    expect(basketRowsProgress(basketViewRows(sections))).toEqual(served);
  });

  /** A `SKIPPED` row is pending, which is what keeps it out of both counts. */
  it('counts a SKIPPED row in the total and in neither half', () => {
    const counted = basketRowsProgress([{ state: 'SKIPPED' }]);

    expect(counted).toEqual({ done: 0, unavailable: 0, total: 1 });
  });
});

describe('basketViewRows', () => {
  it('counts a row once however many sections draw it', () => {
    const one = row('a', 'Milk');
    const sections = [
      {
        key: 'x',
        heading: null,
        hint: null,
        progress: null,
        rows: [{ key: 'a', row: one, entry: null, priceMark: null }],
      },
      {
        key: 'y',
        heading: null,
        hint: null,
        progress: null,
        rows: [{ key: 'a', row: one, entry: null, priceMark: null }],
      },
    ];

    expect(basketViewRows(sections)).toEqual([one]);
  });
});

describe('basketViewChips', () => {
  const names = {
    lists: new Map([['l1', ref('l1', 'Groceries')]]),
    listCount: 3,
  };

  it('draws nothing at all for the default view', () => {
    expect(basketViewChips(DEFAULT_BASKET_VIEW_STATE, names)).toEqual([]);
  });

  it('chips the order and the grouping, neither of which hides a line', () => {
    const chips = basketViewChips(
      state({ order: 'alpha', grouping: 'category' }),
      names
    );

    expect(chips).toEqual([
      { property: 'order', key: 'basket.view.order.alpha', args: null },
      { property: 'grouping', key: 'basket.view.chip.byCategory', args: null },
    ]);
  });

  it('names one kept list and counts several', () => {
    expect(basketViewChips(state({ lists: new Set(['l1']) }), names)).toEqual([
      {
        property: 'lists',
        key: 'basket.view.lists.only',
        args: { name: 'Groceries' },
      },
    ]);

    expect(
      basketViewChips(state({ lists: new Set(['l1', 'l2']) }), names)
    ).toEqual([
      {
        property: 'lists',
        key: 'basket.view.lists.some',
        args: { kept: 2, total: 3 },
      },
    ]);
  });

  /** An id with no name is counted rather than printed, as the row's caption does. */
  it('counts one kept list whose name the basket never sent', () => {
    expect(basketViewChips(state({ lists: new Set(['l9']) }), names)).toEqual([
      {
        property: 'lists',
        key: 'basket.view.lists.some',
        args: { kept: 1, total: 3 },
      },
    ]);
  });

  it('chips the shop by its chain alone', () => {
    const chips = basketViewChips(state({ shop: 's1' }), {
      ...names,
      chainName: 'Mercadona',
    });

    expect(chips).toEqual([
      {
        property: 'shop',
        key: 'basket.view.chip.shop',
        args: { name: 'Mercadona' },
      },
    ]);
  });

  /** Velista `0102`: a lock and no x on a basket started at a shop. */
  it('locks the shop chip of a basket started at a shop', () => {
    const chips = basketViewChips(state({ shop: 'loc-1' }), {
      ...names,
      chainName: 'Mercadona',
      shopLocked: true,
    });

    expect(chips).toEqual([
      {
        property: 'shop',
        key: 'basket.view.chip.shop',
        args: { name: 'Mercadona' },
        locked: true,
      },
    ]);
  });
});

describe('basketViewActiveCount', () => {
  it('counts the properties that are not at their default', () => {
    expect(basketViewActiveCount(DEFAULT_BASKET_VIEW_STATE)).toBe(0);
    expect(
      basketViewActiveCount(
        state({
          order: 'alpha',
          grouping: 'list',
          shop: 's1',
          lists: new Set(['l1']),
        })
      )
    ).toBe(4);
  });
});

describe('resetBasketViewProperty', () => {
  it('puts one property back and leaves the others alone', () => {
    const on = state({ order: 'alpha', lists: new Set(['l1']) });

    const next = resetBasketViewProperty(on, 'order');

    expect(next.order).toBe('shop');
    expect(next.lists).toBe(on.lists);
  });
});

/**
 * Prices from one shop (velista `0078`, section 5).
 *
 * Two questions rather than one, and these keep them apart: **what a row says**,
 * which is the mark, and **where the line sits**, which is the sink. The pipeline
 * answers both from one decision, so a test that asserted only the first would pass
 * on a build that marked a line and left it where it was.
 */
describe('composeBasketView: prices from one shop', () => {
  const MILK = row('a', 'Milk', { productId: 'p-milk' });
  const BREAD = row('b', 'Bread', { productId: 'p-bread' });
  const EGGS = row('c', 'Eggs', { productId: 'p-eggs' });

  it('marks a line another shop sells cheaper, and names the chain', () => {
    const sections = composeBasketView(
      [MILK, BREAD],
      state({ shop: MERCA }),
      priced()
    );

    expect(sections[0].rows[0].priceMark).toEqual({
      kind: 'cheaper',
      price: 0.79,
      currency: 'EUR',
      chain: 'Dia',
    });
    // Listed here and cheapest here: there is nothing to say.
    expect(sections[0].rows[1].priceMark).toBeNull();
  });

  it('marks a line this shop does not list, with the cheapest price elsewhere', () => {
    const sections = composeBasketView(
      [MILK, EGGS],
      state({ shop: MERCA }),
      priced()
    );

    const unlisted = sections[0].rows[1];
    expect(unlisted.row.rowKey).toBe('c');
    expect(unlisted.priceMark).toEqual({
      kind: 'unlisted',
      chain: 'Mercadona',
      elsewhere: { price: 2.4, currency: 'EUR', chain: 'Dia' },
    });
  });

  /** "Not sold here" replaces the sink of velista `0078` (velista `0139`, section 1). */
  it('keeps an unlisted line where the order put it, ungrouped, with no section of its own', () => {
    const sections = composeBasketView(
      [EGGS, MILK, BREAD],
      state({ shop: MERCA }),
      priced()
    );

    expect(sections).toHaveLength(1);
    expect(sections[0].rows.map((row) => row.row.rowKey)).toEqual([
      'c',
      'a',
      'b',
    ]);
    expect(sections[0].rows[0].priceMark?.kind).toBe('unlisted');
  });

  it('keeps an unlisted line in its place inside a group', () => {
    const second = row('d', 'More eggs', { productId: 'p-eggs' });

    const sections = composeBasketView(
      [EGGS, MILK, second, BREAD],
      state({ shop: MERCA, grouping: 'category' }),
      priced()
    );

    // One category, because every product here is on "Not yet categorised": the two
    // unlisted lines keep the places they arrived in.
    expect(sections).toHaveLength(1);
    expect(sections[0].rows.map((row) => row.row.rowKey)).toEqual([
      'c',
      'a',
      'd',
      'b',
    ]);
  });

  it('leaves a line with no product unmarked', () => {
    const typed = row('d', 'Something for the cat');

    // Milk is here so that the shop prices *something*, which is what turns the
    // marks on at all (section 5.1): without it nothing on this basket is marked.
    const sections = composeBasketView(
      [typed, MILK, EGGS],
      state({ shop: MERCA }),
      priced()
    );

    expect(sections[0].rows.map((row) => row.row.rowKey)).toEqual([
      'd',
      'a',
      'c',
    ]);
    expect(sections[0].rows[0].priceMark).toBeNull();
  });

  /**
   * Section 5.1, and the case staging and production are actually in: a shop nobody
   * has priced is not a shop that stocks nothing. So no line is "not sold here",
   * and every line says it has no price here (velista `0153`), with the cheapest
   * price elsewhere beside it.
   */
  it('marks every line "no price here" at a shop that prices no line of the basket, and sinks nothing', () => {
    const context = priced();
    const unpriced = new Map(
      [...context.products].map(([id, item]) => [
        id,
        { ...item, atShop: at(null, null) },
      ])
    );

    const sections = composeBasketView(
      [EGGS, BREAD],
      state({ shop: 'loc-carrefour' }),
      {
        ...context,
        products: unpriced,
        shop: shop('loc-carrefour', 'Carrefour'),
      }
    );

    expect(sections).toHaveLength(1);
    expect(sections[0].rows.map((row) => row.row.rowKey)).toEqual(['c', 'b']);
    expect(sections[0].rows.map((row) => row.priceMark)).toEqual([
      {
        kind: 'noPriceHere',
        chain: 'Carrefour',
        elsewhere: { price: 2.4, currency: 'EUR', chain: 'Dia' },
      },
      {
        kind: 'noPriceHere',
        chain: 'Carrefour',
        elsewhere: { price: 1.2, currency: 'EUR', chain: 'Mercadona' },
      },
    ]);
  });

  /** Velista `0153`: with nothing quoted anywhere, the line says only that. */
  it('marks "no price here" with nothing elsewhere when no other shop quotes the line', () => {
    const context = priced();
    const unpriced = new Map(
      [...context.products].map(([id, item]) => [
        id,
        { ...item, offers: [], atShop: at(null, null) },
      ])
    );
    const typed = row('d', 'Something for the cat');

    const sections = composeBasketView(
      [EGGS, typed],
      state({ shop: 'loc-deza' }),
      { ...context, products: unpriced, shop: shop('loc-deza', 'Deza') }
    );

    expect(sections[0].rows.map((row) => row.priceMark)).toEqual([
      { kind: 'noPriceHere', chain: 'Deza', elsewhere: null },
      // No product, so nothing to price anywhere.
      null,
    ]);
  });

  /**
   * Velista `0153`: one priced line is enough to say somebody priced this shop, so
   * the others are still "not sold here" and never "no price here".
   */
  it('keeps the unlisted mark on the other lines at a shop that prices one of them', () => {
    const sections = composeBasketView(
      [EGGS, BREAD],
      state({ shop: MERCA }),
      priced()
    );

    expect(sections[0].rows.map((row) => row.priceMark?.kind ?? null)).toEqual([
      'unlisted',
      null,
    ]);
  });

  /**
   * The products still describe the last shop while the read at the next one is
   * out, and quoting them under the new shop's name would be a lie.
   */
  it('marks nothing while the read at the chosen shop is still out', () => {
    const sections = composeBasketView(
      [MILK, EGGS],
      state({ shop: 'loc-next' }),
      priced()
    );

    expect(sections).toHaveLength(1);
    expect(sections[0].rows.map((row) => row.priceMark)).toEqual([null, null]);
    expect(sections[0].rows.map((row) => row.shelf)).toEqual([null, null]);
  });

  /**
   * **The server decides the price at a shop.** Milk's Mercadona scope says 0.95,
   * and the shop's own stack says 0.75: the row is priced from `atShop`, so nothing
   * elsewhere is cheaper.
   */
  it('prices from atShop and compares cheaper elsewhere against it', () => {
    const context = priced();
    const products = new Map(context.products);
    const milk = products.get('p-milk') as BasketProduct;
    products.set('p-milk', { ...milk, atShop: at('s-merca-store', 0.75) });

    const sections = composeBasketView([MILK, BREAD], state({ shop: MERCA }), {
      ...context,
      products,
    });

    expect(sections[0].rows[0].priceMark).toBeNull();
    expect(
      basketPricedAtShop([MILK], state({ shop: MERCA }), {
        ...context,
        products,
      })
    ).toBe(true);
  });

  it('marks a line whose product has no price at the shop, whatever its offers say', () => {
    const context = priced();
    const products = new Map(context.products);
    const bread = products.get('p-bread') as BasketProduct;
    // Mercadona's scope lists bread, and this Mercadona has no price for it.
    products.set('p-bread', { ...bread, atShop: at(null, null) });

    const sections = composeBasketView([BREAD, MILK], state({ shop: MERCA }), {
      ...context,
      products,
    });

    expect(sections[0].rows.map((row) => row.row.rowKey)).toEqual(['b', 'a']);
    expect(sections[0].rows[0].priceMark?.kind).toBe('unlisted');
  });

  /**
   * A scope the read could not name is skipped rather than drawn with its id: "1.99
   * € at 7f3c…" is not a sentence. The line is still unlisted.
   */
  it('names no chain it cannot name, and says the line is unlisted anyway', () => {
    const context = priced();

    const sections = composeBasketView([MILK, EGGS], state({ shop: MERCA }), {
      ...context,
      scopes: new Map([['s-merca', scope('s-merca', 'Mercadona')]]),
    });

    expect(sections[0].rows[0].priceMark).toBeNull();
    expect(sections[0].rows[1].priceMark).toEqual({
      kind: 'unlisted',
      chain: 'Mercadona',
      elsewhere: null,
    });
  });
});

describe('basketPricedAtShop', () => {
  it('answers true when the shop prices something on the basket', () => {
    expect(
      basketPricedAtShop(
        [row('a', 'Milk', { productId: 'p-milk' })],
        state({ shop: MERCA }),
        priced()
      )
    ).toBe(true);
  });

  it('answers false for a shop with no price for any line', () => {
    expect(
      basketPricedAtShop(
        [row('c', 'Eggs', { productId: 'p-eggs' })],
        state({ shop: MERCA }),
        priced()
      )
    ).toBe(false);
  });

  it('answers false when no shop is chosen', () => {
    expect(basketPricedAtShop([], state(), priced())).toBe(false);
  });
});

describe('basketReadAtShop', () => {
  it('answers true only when the read was made at the chosen shop', () => {
    expect(basketReadAtShop(state({ shop: MERCA }), priced())).toBe(true);
    expect(basketReadAtShop(state({ shop: 'loc-next' }), priced())).toBe(false);
    expect(basketReadAtShop(state(), priced())).toBe(false);
  });
});

/**
 * Velista `0102`: what the chosen shop is known not to have. A mark, and never a
 * move, and unknown is never marked.
 */
describe('composeBasketView: what the shop does not have', () => {
  /** A product this shop prices, with what it says about the shelf. */
  function stocked(
    id: string,
    available: boolean | null,
    price: number | null = 1
  ): BasketProduct {
    return {
      ...product(id, id, null),
      offers: price === null ? [] : [offer('s-merca', price)],
      atShop: at(price === null ? null : 's-merca', price, available),
    };
  }

  function world(...products: BasketProduct[]): BasketViewContext {
    return {
      ...CONTEXT,
      products: new Map(products.map((item) => [item.id, item])),
      scopes: new Map([['s-merca', scope('s-merca', 'Mercadona')]]),
      shop: shop(MERCA, 'Mercadona'),
    };
  }

  function shelves(rows: BasketRow[], context: BasketViewContext) {
    return composeBasketView(rows, state({ shop: MERCA }), context).flatMap(
      (section) => section.rows.map((drawn) => drawn.shelf)
    );
  }

  it('marks a row unavailable only when its product is known missing', () => {
    const context = world(
      stocked('p-a', false),
      stocked('p-b', false),
      stocked('p-c', null)
    );

    expect(
      shelves([row('r1', 'Yogurt', { productId: 'p-a' })], context)
    ).toEqual([{ kind: 'unavailable' }]);
    // A product nobody has said anything about is not a missing row.
    expect(
      shelves([row('r2', 'Yogurt', { productId: 'p-c' })], context)
    ).toEqual([null]);
  });

  it('never marks a row whose shop said nothing, or said it is there', () => {
    const context = world(stocked('p-a', null), stocked('p-b', true));

    expect(
      shelves(
        [
          row('r1', 'Oat drink', { productId: 'p-a' }),
          row('r2', 'Rice', { productId: 'p-b' }),
        ],
        context
      )
    ).toEqual([null, null]);
  });

  it('keeps a marked row in its place', () => {
    const context = world(stocked('p-a', true), stocked('p-b', false));
    const sections = composeBasketView(
      [
        row('r1', 'Oat drink', { productId: 'p-b' }),
        row('r2', 'Milk', { productId: 'p-a' }),
      ],
      state({ shop: MERCA }),
      context
    );

    expect(sections).toHaveLength(1);
    expect(sections[0].rows.map((drawn) => drawn.row.rowKey)).toEqual([
      'r1',
      'r2',
    ]);
    expect(sections[0].rows[0].shelf).toEqual({ kind: 'unavailable' });
  });

  /** Neither mark moves a row since velista `0139`. */
  it('keeps a row that is both unlisted and unavailable in its place, and says both', () => {
    const context = world(stocked('p-a', true), stocked('p-b', false, null));
    const sections = composeBasketView(
      [
        row('r1', 'Washing up liquid', { productId: 'p-b' }),
        row('r2', 'Milk', { productId: 'p-a' }),
      ],
      state({ shop: MERCA }),
      context
    );

    expect(sections[0].rows[0].row.rowKey).toBe('r1');
    expect(sections[0].rows[0].priceMark?.kind).toBe('unlisted');
    expect(sections[0].rows[0].shelf).toEqual({ kind: 'unavailable' });
  });

  /** Availability without a single price is the one source of it today. */
  it('marks the shelf at a shop that prices nothing', () => {
    const context = world(
      stocked('p-a', false, null),
      stocked('p-b', true, null)
    );

    expect(
      shelves(
        [
          row('r1', 'Rice', { productId: 'p-a' }),
          row('r2', 'Milk', { productId: 'p-b' }),
        ],
        context
      )
    ).toEqual([{ kind: 'unavailable' }, null]);
  });
});

/**
 * Only what I usually buy here (velista `0104`; backend `0165`, section 1).
 *
 * Three things, kept apart: **which rows stay**, one test per state; **what a kept
 * row says**, with the threshold on each side; and **where the kept rows sit**,
 * which is exactly where they sat with the switch off.
 */
describe('composeBasketView: what you usually buy here', () => {
  function usualRow(
    rowKey: string,
    state: 'NEVER_BOUGHT' | 'NO_SHOP_KNOWN' | 'ELSEWHERE' | 'HERE',
    bought = 0,
    of = 0,
    extra: Partial<BasketRow> = {}
  ): BasketRow {
    return row(rowKey, rowKey, {
      usual: { state, bought, of },
      ...extra,
    });
  }

  const on = state({ shop: MERCA, usual: true });
  const off = state({ shop: MERCA });
  const keys = (sections: ReturnType<typeof composeBasketView>) =>
    basketViewRows(sections).map((kept) => kept.rowKey);

  it('keeps a row never bought, and says nothing under it', () => {
    const sections = composeBasketView(
      [usualRow('a', 'NEVER_BOUGHT')],
      on,
      priced()
    );

    expect(keys(sections)).toEqual(['a']);
    expect(sections[0].rows[0].usual).toBeNull();
  });

  it('keeps a row bought here', () => {
    const sections = composeBasketView(
      [usualRow('a', 'HERE', 2, 6)],
      on,
      priced()
    );

    expect(keys(sections)).toEqual(['a']);
  });

  it('hides a row bought only at other chains', () => {
    const sections = composeBasketView(
      [usualRow('a', 'ELSEWHERE', 0, 6), usualRow('b', 'NEVER_BOUGHT')],
      on,
      priced()
    );

    expect(keys(sections)).toEqual(['b']);
  });

  it('hides a row bought with no shop chosen, which is its own state', () => {
    const sections = composeBasketView(
      [usualRow('a', 'NO_SHOP_KNOWN', 0, 4), usualRow('b', 'NEVER_BOUGHT')],
      on,
      priced()
    );

    expect(keys(sections)).toEqual(['b']);
  });

  it('says how often a row was bought here at 4, and nothing at 5', () => {
    const sections = composeBasketView(
      [usualRow('a', 'HERE', 4, 6), usualRow('b', 'HERE', 5, 6)],
      on,
      priced()
    );

    expect(sections[0].rows.map((drawn) => drawn.usual)).toEqual([
      { bought: 4, of: 6 },
      null,
    ]);
  });

  it('passes the numbers through exactly as the server sent them', () => {
    const sections = composeBasketView(
      [usualRow('a', 'HERE', 1, 1)],
      on,
      priced()
    );

    expect(sections[0].rows[0].usual).toEqual({ bought: 1, of: 1 });
  });

  it('keeps the kept rows in exactly the order they had with it off', () => {
    const rows = [
      usualRow('a', 'HERE', 2, 6),
      usualRow('b', 'ELSEWHERE', 0, 6),
      usualRow('c', 'NEVER_BOUGHT'),
      usualRow('d', 'NO_SHOP_KNOWN', 0, 3),
      usualRow('e', 'HERE', 6, 6),
      usualRow('f', 'NEVER_BOUGHT'),
    ];

    for (const order of ['shop', 'alpha'] as const) {
      const without = keys(
        composeBasketView(rows, { ...off, order }, priced())
      );
      const withIt = keys(composeBasketView(rows, { ...on, order }, priced()));

      expect(withIt).toEqual(
        without.filter((key) => ['a', 'c', 'e', 'f'].includes(key))
      );
    }
  });

  it('draws no message and hides nothing with the switch off', () => {
    const rows = [
      usualRow('a', 'HERE', 2, 6),
      usualRow('b', 'ELSEWHERE', 0, 6),
    ];

    const sections = composeBasketView(rows, off, priced());

    expect(keys(sections)).toEqual(['a', 'b']);
    expect(sections[0].rows.every((drawn) => drawn.usual === null)).toBe(true);
  });

  it('does nothing while the read at the chosen shop is still out', () => {
    const rows = [
      usualRow('a', 'ELSEWHERE', 0, 6),
      usualRow('b', 'HERE', 2, 6),
    ];

    const sections = composeBasketView(rows, on, { ...priced(), shop: null });

    expect(keys(sections)).toEqual(['a', 'b']);
    expect(sections[0].rows.every((drawn) => drawn.usual === null)).toBe(true);
  });

  it('keeps a row nobody has said anything about, and a removed row', () => {
    const rows = [
      row('a', 'Just added'),
      usualRow('b', 'ELSEWHERE', 0, 6, { state: 'REMOVED', entries: [] }),
      usualRow('c', 'ELSEWHERE', 0, 6),
    ];

    const sections = composeBasketView(rows, on, priced());

    expect(keys(sections)).toEqual(['a', 'b']);
  });

  it('carries the message under the list grouping too', () => {
    const lists = new Map([['l1', ref('l1', 'Groceries')]]);
    const rows = [
      usualRow('a', 'HERE', 3, 5, { entries: [entry('l1')] }),
      usualRow('b', 'ELSEWHERE', 0, 6, { entries: [entry('l1')] }),
    ];

    const sections = composeBasketView(
      rows,
      { ...on, grouping: 'list' },
      { ...priced(), lists }
    );

    expect(sections).toHaveLength(1);
    expect(sections[0].rows.map((drawn) => drawn.usual)).toEqual([
      { bought: 3, of: 5 },
    ]);
  });
});

describe('basketUsualApplies', () => {
  it('is true only with the switch on and the read made at the chosen shop', () => {
    const context = { shop: shop(MERCA, 'Mercadona') };

    expect(
      basketUsualApplies(state({ shop: MERCA, usual: true }), context)
    ).toBe(true);
    expect(basketUsualApplies(state({ shop: MERCA }), context)).toBe(false);
    expect(basketUsualApplies(state({ usual: true }), context)).toBe(false);
    expect(
      basketUsualApplies(state({ shop: 'loc-other', usual: true }), context)
    ).toBe(false);
  });
});

describe('the usual chip', () => {
  const names = { lists: new Map<string, BasketListRef>(), listCount: 0 };

  it('is chipped and counted with a shop, and removable to its default', () => {
    const on = state({ shop: MERCA, usual: true });

    expect(basketViewChips(on, names)).toContainEqual({
      property: 'usual',
      key: 'basket.view.usual.chip',
      args: null,
    });
    expect(basketViewActiveCount(on)).toBe(2);
    expect(resetBasketViewProperty(on, 'usual').usual).toBe(false);
  });

  it('is neither chipped nor counted without a shop', () => {
    const noShop = state({ usual: true });

    expect(basketViewChips(noShop, names)).toEqual([]);
    expect(basketViewActiveCount(noShop)).toBe(0);
  });
});

/**
 * The aisles of the shop you are in (velista `0120`).
 *
 * The shop is Mercadona at `MERCA`, walked Fruit, Pizzas, Frozen, Bakery. The basket
 * holds a pizza the server puts in two aisles, an apple in one, pasta and oil no
 * aisle holds, and a line with no product.
 */
describe('composeBasketView, grouped by aisle', () => {
  const PASTA_LEAF = leaf(
    'macaroni-spaghetti-and-dried-pasta',
    'rice-pasta-and-pulses',
    'Macaroni, spaghetti, and dried pasta'
  );
  const OIL_LEAF = leaf('oils', 'oils-sauces-and-spices', 'Oils');
  const FROZEN_LEAF = leaf('frozen-pizzas', 'frozen', 'Frozen pizzas');
  const PEAS_LEAF = leaf('frozen-vegetables', 'frozen', 'Frozen vegetables');
  const FRUIT_LEAF = leaf(
    'apples-and-pears',
    'fruit-and-vegetables',
    'Apples and pears'
  );

  function aisle(
    id: string,
    en: string,
    es = en,
    categoryIds: readonly string[] = []
  ): ShopSection {
    return { id, slug: id, name: { en, es }, position: 0, categoryIds };
  }

  const WALK: readonly ShopSection[] = [
    aisle('sec-fruit', 'Fruit and vegetables', 'Fruta y verdura', [
      'cat-fruit-and-vegetables',
    ]),
    aisle('sec-pizzas', 'Pizzas', 'Pizzas', [FROZEN_LEAF.id]),
    aisle('sec-frozen', 'Frozen', 'Congelados', ['cat-frozen']),
    // Holds nothing in this basket, so it draws nothing.
    aisle('sec-bakery', 'Bakery', 'Horno', ['cat-bakery']),
  ];

  function inAisles(
    item: BasketProduct,
    sectionIds: readonly string[] | null
  ): BasketProduct {
    return { ...item, sectionIds };
  }

  const PRODUCTS = new Map<string, BasketProduct>([
    [
      'p-pizza',
      inAisles(product('p-pizza', 'Pizza', null, [FROZEN_LEAF]), [
        'sec-frozen',
        'sec-pizzas',
      ]),
    ],
    [
      'p-apple',
      inAisles(product('p-apple', 'Apple', null, [FRUIT_LEAF]), ['sec-fruit']),
    ],
    [
      'p-pasta',
      inAisles(product('p-pasta', 'Macaroni', null, [PASTA_LEAF]), []),
    ],
    [
      'p-spaghetti',
      inAisles(product('p-spaghetti', 'Spaghetti', null, [PASTA_LEAF]), []),
    ],
    ['p-oil', inAisles(product('p-oil', 'Olive oil', null, [OIL_LEAF]), [])],
    [
      'p-icecream',
      inAisles(product('p-icecream', 'Ice cream', null, [ICE_CREAM_LEAF]), [
        'sec-frozen',
      ]),
    ],
  ]);

  /** The basket in the order the server wrote it, which is the walk (`0141`). */
  const ROWS: readonly BasketRow[] = [
    row('oil', 'Olive oil', { productId: 'p-oil' }),
    row('pizza', 'Pizza', { productId: 'p-pizza' }),
    row('pasta', 'Macaroni', { productId: 'p-pasta' }),
    row('cat', 'Something for the cat'),
    row('icecream', 'Ice cream', { productId: 'p-icecream' }),
    row('apple', 'Apple', { productId: 'p-apple' }),
    row('spaghetti', 'Spaghetti', { productId: 'p-spaghetti' }),
  ];

  function context(over: Partial<BasketViewContext> = {}): BasketViewContext {
    return {
      ...CONTEXT,
      products: PRODUCTS,
      shop: shop(MERCA, 'Mercadona'),
      sections: WALK,
      roots: new Map([[FROZEN_LEAF.id, FROZEN_LEAF.parentId]]),
      ...over,
    };
  }

  function drawn(
    rows: readonly BasketRow[] = ROWS,
    over: Partial<BasketViewContext> = {},
    view: Partial<BasketViewState> = {}
  ) {
    return composeBasketView(
      rows,
      state({ grouping: 'category', shop: MERCA, ...view }),
      context(over)
    );
  }

  function outline(sections: ReturnType<typeof drawn>) {
    return sections.map((part) => [
      part.key,
      part.heading?.kind === 'text' ? part.heading.text : part.heading?.key,
      part.rows.map((one) => one.row.rowKey),
      part.uncoveredBand === true,
    ]);
  }

  /**
   * Target 2's parts, and the band's two absences, as one table: the whole outline
   * of the page for each basket.
   */
  it.each([
    {
      name: 'the aisles in the shop’s order, a row in every aisle it is in, then the rest by category under the band, then No category',
      rows: ROWS,
      expected: [
        ['aisle:sec-fruit', 'Fruit and vegetables', ['apple'], false],
        ['aisle:sec-pizzas', 'Pizzas', ['pizza'], false],
        // The incoming order stays inside an aisle: the pizza came first.
        ['aisle:sec-frozen', 'Frozen', ['pizza', 'icecream'], false],
        // First row's place among what is left: the oil came before the pasta.
        // Each heading is the parent, also for one row.
        [
          'category:cat-oils-sauces-and-spices',
          'Oils, sauces and spices',
          ['oil'],
          true,
        ],
        [
          'category:cat-rice-pasta-and-pulses',
          'Rice, pasta and pulses',
          ['pasta', 'spaghetti'],
          false,
        ],
        ['no-category', 'basket.group.noCategory', ['cat'], false],
      ],
    },
    {
      name: 'no band when every product is in an aisle and only lines with no product are left',
      rows: [ROWS[1], ROWS[3], ROWS[5]],
      expected: [
        ['aisle:sec-fruit', 'Fruit and vegetables', ['apple'], false],
        ['aisle:sec-pizzas', 'Pizzas', ['pizza'], false],
        ['aisle:sec-frozen', 'Frozen', ['pizza'], false],
        ['no-category', 'basket.group.noCategory', ['cat'], false],
      ],
    },
    {
      name: 'no band when no aisle holds anything on this basket',
      rows: [ROWS[0], ROWS[2], ROWS[3]],
      expected: [
        [
          'category:cat-oils-sauces-and-spices',
          'Oils, sauces and spices',
          ['oil'],
          false,
        ],
        [
          'category:cat-rice-pasta-and-pulses',
          'Rice, pasta and pulses',
          ['pasta'],
          false,
        ],
        ['no-category', 'basket.group.noCategory', ['cat'], false],
      ],
    },
    {
      name: 'a typed line inside the aisle that covers its category, in the incoming order (velista 0226)',
      rows: [
        row('kiwi', 'Kiwis', { categoryId: 'cat-fruit-and-vegetables' }),
        ...ROWS,
        row('figs', 'Figs', { categoryId: 'cat-fruit-and-vegetables' }),
      ],
      expected: [
        [
          'aisle:sec-fruit',
          'Fruit and vegetables',
          ['kiwi', 'apple', 'figs'],
          false,
        ],
        ['aisle:sec-pizzas', 'Pizzas', ['pizza'], false],
        ['aisle:sec-frozen', 'Frozen', ['pizza', 'icecream'], false],
        [
          'category:cat-oils-sauces-and-spices',
          'Oils, sauces and spices',
          ['oil'],
          true,
        ],
        [
          'category:cat-rice-pasta-and-pulses',
          'Rice, pasta and pulses',
          ['pasta', 'spaghetti'],
          false,
        ],
        ['no-category', 'basket.group.noCategory', ['cat'], false],
      ],
    },
    {
      name: 'an aisle that only a typed line is in (velista 0226)',
      rows: [ROWS[5], row('rolls', 'Rolls', { categoryId: 'cat-bakery' })],
      expected: [
        ['aisle:sec-fruit', 'Fruit and vegetables', ['apple'], false],
        ['aisle:sec-bakery', 'Bakery', ['rolls'], false],
      ],
    },
    {
      name: 'a typed line that two aisles cover once, in the one that covers the whole category (velista 0226)',
      rows: [ROWS[1], row('cubes', 'Ice', { categoryId: 'cat-frozen' })],
      expected: [
        // Walked first, and it covers one leaf of Frozen food.
        ['aisle:sec-pizzas', 'Pizzas', ['pizza'], false],
        ['aisle:sec-frozen', 'Frozen', ['pizza', 'cubes'], false],
      ],
    },
    {
      name: 'a typed line that no aisle covers under its category after the aisles, with no band (velista 0226)',
      rows: [
        row('vinegar', 'Vinegar', { categoryId: 'cat-oils-sauces-and-spices' }),
        ROWS[5],
        ROWS[2],
      ],
      expected: [
        ['aisle:sec-fruit', 'Fruit and vegetables', ['apple'], false],
        [
          'category:cat-oils-sauces-and-spices',
          'Oils, sauces and spices',
          ['vinegar'],
          false,
        ],
        [
          'category:cat-rice-pasta-and-pulses',
          'Rice, pasta and pulses',
          ['pasta'],
          true,
        ],
      ],
    },
    {
      name: 'the band over a category that holds a typed line beside a product (velista 0226)',
      rows: [
        ROWS[5],
        row('vinegar', 'Vinegar', { categoryId: 'cat-oils-sauces-and-spices' }),
        ROWS[0],
      ],
      expected: [
        ['aisle:sec-fruit', 'Fruit and vegetables', ['apple'], false],
        [
          'category:cat-oils-sauces-and-spices',
          'Oils, sauces and spices',
          ['vinegar', 'oil'],
          true,
        ],
      ],
    },
  ])('draws $name', ({ rows, expected }) => {
    expect(outline(drawn(rows))).toEqual(expected);
  });

  /** Target 3: until the aisles can be drawn, the page is by category and nothing waits. */
  it.each([
    { name: 'before the sections land', over: { sections: null } },
    { name: 'for a shop nobody configured', over: { sections: [] } },
    {
      name: 'when the read named no sections',
      over: {
        products: new Map(
          [...PRODUCTS].map(([id, one]) => [id, inAisles(one, null)])
        ),
      },
    },
    {
      name: 'while the read at a newly chosen shop is still out',
      over: { shop: shop('loc-other', 'Dia') },
    },
  ])('is the category grouping $name', ({ over }) => {
    const byCategory = outline(drawn(ROWS, over));

    expect(byCategory).toEqual([
      [
        'category:cat-oils-sauces-and-spices',
        'Oils, sauces and spices',
        ['oil'],
        false,
      ],
      // Two leaves of one parent: frozen pizzas and ice creams.
      ['category:cat-frozen', 'Frozen food', ['pizza', 'icecream'], false],
      [
        'category:cat-rice-pasta-and-pulses',
        'Rice, pasta and pulses',
        ['pasta', 'spaghetti'],
        false,
      ],
      [
        'category:cat-fruit-and-vegetables',
        'Fruit and vegetables',
        ['apple'],
        false,
      ],
      ['no-category', 'basket.group.noCategory', ['cat'], false],
    ]);
  });

  /**
   * Velista `0138`, section 2: a parent whose one leaf is in a section and whose
   * other leaf is not. The parent heading holds only the rows the sections left.
   */
  it('puts a row no section covers under its parent, also when a sibling leaf is in a section', () => {
    const products = new Map(PRODUCTS).set(
      'p-peas',
      inAisles(product('p-peas', 'Peas', null, [PEAS_LEAF]), [])
    );

    expect(
      outline(
        drawn(
          [
            row('pizza', 'Pizza', { productId: 'p-pizza' }),
            row('peas', 'Peas', { productId: 'p-peas' }),
            row('icecream', 'Ice cream', { productId: 'p-icecream' }),
          ],
          { products }
        )
      )
    ).toEqual([
      ['aisle:sec-pizzas', 'Pizzas', ['pizza'], false],
      ['aisle:sec-frozen', 'Frozen', ['pizza', 'icecream'], false],
      ['category:cat-frozen', 'Frozen food', ['peas'], true],
    ]);
  });

  it('draws the rows ungrouped while the tree has not landed, aisles included', () => {
    expect(outline(drawn(ROWS, { parents: null }))).toEqual([
      [
        'all',
        undefined,
        ['oil', 'pizza', 'pasta', 'cat', 'icecream', 'apple', 'spaghetti'],
        false,
      ],
    ]);
  });

  it('counts a row in two aisles under both, and once on the page', () => {
    const sections = drawn([
      row('pizza', 'Pizza', { productId: 'p-pizza', state: 'DONE' }),
      row('icecream', 'Ice cream', { productId: 'p-icecream' }),
    ]);

    expect(sections.map((part) => [part.key, part.progress])).toEqual([
      ['aisle:sec-pizzas', { done: 1, unavailable: 0, total: 1 }],
      ['aisle:sec-frozen', { done: 1, unavailable: 0, total: 2 }],
    ]);
    expect(basketViewRows(sections).map((one) => one.rowKey)).toEqual([
      'pizza',
      'icecream',
    ]);
  });

  it('draws a row in two aisles under the first one walked only, while searching', () => {
    const rows = [
      row('pizza', 'Pizza', { productId: 'p-pizza' }),
      row('icecream', 'Ice cream', { productId: 'p-icecream' }),
    ];

    // The product names Frozen first, and the shop walks Pizzas first.
    expect(outline(drawn(rows, { query: 'pizza' }))).toEqual([
      ['aisle:sec-pizzas', 'Pizzas', ['pizza'], false],
    ]);
    expect(outline(drawn(rows, { query: 'i' }))).toEqual([
      ['aisle:sec-pizzas', 'Pizzas', ['pizza'], false],
      ['aisle:sec-frozen', 'Frozen', ['icecream'], false],
    ]);
  });

  it('names an aisle in the reader’s language, or in the one it has', () => {
    const spanishOnly = [
      { ...aisle('sec-fruit', ''), name: { en: '', es: 'Fruta' } },
      aisle('sec-frozen', 'Frozen', 'Congelados'),
    ];

    expect(
      drawn([ROWS[5], ROWS[4]], { sections: spanishOnly }).map(
        (part) => part.heading
      )
    ).toEqual([
      { kind: 'text', text: 'Fruta' },
      { kind: 'text', text: 'Frozen' },
    ]);
    expect(
      drawn([ROWS[4]], { sections: spanishOnly, locale: 'es' }).map(
        (part) => part.heading
      )
    ).toEqual([{ kind: 'text', text: 'Congelados' }]);
  });

  it('puts a product whose aisles the shop’s list does not name under its category', () => {
    const stale = new Map(PRODUCTS).set(
      'p-apple',
      inAisles(product('p-apple', 'Apple', null, [FRUIT_LEAF]), ['sec-gone'])
    );

    expect(outline(drawn([ROWS[4], ROWS[5]], { products: stale }))).toEqual([
      ['aisle:sec-frozen', 'Frozen', ['icecream'], false],
      [
        'category:cat-fruit-and-vegetables',
        'Fruit and vegetables',
        ['apple'],
        true,
      ],
    ]);
  });

  it('leaves grouping by list alone', () => {
    const lists = new Map([['l1', ref('l1', 'Groceries')]]);
    const sections = drawn(
      [
        row('apple', 'Apple', {
          productId: 'p-apple',
          entries: [entry('l1')],
        }),
      ],
      { lists },
      { grouping: 'list' }
    );

    expect(sections.map((part) => part.key)).toEqual(['list:l1']);
  });

  it('says By aisle on the chip only while the headings are the aisles', () => {
    const names = { lists: new Map<string, BasketListRef>(), listCount: 0 };
    const grouped = state({ grouping: 'category', shop: MERCA });
    const chipFor = (over: Partial<BasketViewContext>) =>
      basketViewChips(grouped, {
        ...names,
        byAisle: basketGroupsByAisle(grouped, context(over)),
      }).find((chip) => chip.property === 'grouping')?.key;

    expect(basketGroupsByAisle(grouped, context())).toBe(true);
    expect(chipFor({})).toBe('basket.view.chip.byAisle');
    expect(chipFor({ sections: null })).toBe('basket.view.chip.byCategory');
    expect(chipFor({ sections: [] })).toBe('basket.view.chip.byCategory');
  });
});

/**
 * Velista `0142`: a row somebody bought outside this shopping list.
 *
 * A `BOUGHT_ELSEWHERE` row goes where a `REMOVED` row goes: last, through every
 * filter, and counted nowhere. A row that outside buys only lowered is an
 * ordinary row with its own number, and nothing moves it.
 */
describe('composeBasketView: bought outside this shopping list (velista 0142)', () => {
  const bought = (rowKey: string, content: string, listId: string | null) =>
    row(rowKey, content, {
      left: 0,
      bought: 0,
      asked: 0,
      boughtElsewhere: 2,
      state: 'BOUGHT_ELSEWHERE',
      note: 'BOUGHT_ON_ANOTHER_BASKET',
      noteAt: new Date('2026-10-04T10:00:00.000Z'),
      mark: 'CHANGED',
      entries: [
        entry(listId, {
          lineId: `zl-${rowKey}`,
          left: 0,
          bought: 0,
          asked: 0,
          boughtElsewhere: 2,
          state: 'BOUGHT_ELSEWHERE',
        }),
      ],
    });

  it('puts the row last, beside a REMOVED row, and keeps the order above it', () => {
    const sections = composeBasketView(
      [
        row('a', 'Apples'),
        bought('b', 'Butter', null),
        row('c', 'Cheese'),
        row('d', 'Olives', { state: 'REMOVED', entries: [] }),
      ],
      state(),
      CONTEXT
    );

    expect(sections).toHaveLength(1);
    expect(sections[0].rows.map((drawn) => drawn.row.content)).toEqual([
      'Apples',
      'Cheese',
      'Butter',
      'Olives',
    ]);
  });

  it('keeps the row past the search, the list filter and the usual filter', () => {
    const sections = composeBasketView(
      [
        row('a', 'Apples', { entries: [entry('l1')] }),
        {
          ...bought('b', 'Butter', 'l2'),
          usual: { state: 'ELSEWHERE', bought: 0, of: 6 },
        },
      ],
      state({ lists: new Set(['l1']), shop: MERCA, usual: true }),
      { ...priced(), query: 'nothing matches this' }
    );

    expect(
      sections.flatMap((part) => part.rows.map((drawn) => drawn.row.rowKey))
    ).toEqual(['b']);
  });

  it('counts the row nowhere under its heading', () => {
    const sections = composeBasketView(
      [
        row('a', 'Apples', { entries: [entry('l1')] }),
        bought('b', 'Butter', 'l1'),
      ],
      state({ grouping: 'list' }),
      { ...CONTEXT, lists: new Map([['l1', ref('l1', 'Weekly shop')]]) }
    );

    expect(sections[0].rows).toHaveLength(2);
    expect(sections[0].progress).toEqual({ done: 0, unavailable: 0, total: 1 });
  });

  it('leaves a row with something left in its place, as the state the server sent', () => {
    const partly = row('m', 'Milk', {
      left: 1,
      boughtElsewhere: 1,
      mark: 'CHANGED',
      note: 'BOUGHT_ON_ANOTHER_BASKET',
      noteAt: new Date('2026-10-04T10:00:00.000Z'),
    });

    const sections = composeBasketView(
      [partly, row('a', 'Apples')],
      state(),
      CONTEXT
    );

    expect(sections[0].rows.map((drawn) => drawn.row.content)).toEqual([
      'Milk',
      'Apples',
    ]);
    expect(sections[0].rows[0].row.state).toBe('WANTED');
  });
});

/** Velista `0226`, targets 4 to 6: a row with no product under its category. */
describe('a row with no product in a category', () => {
  const heads = (
    context: Partial<BasketViewContext>,
    rows: readonly BasketRow[]
  ) =>
    composeBasketView(
      rows,
      { ...DEFAULT_BASKET_VIEW_STATE, grouping: 'category' },
      { ...CONTEXT, ...context }
    ).map((section) => [
      section.key,
      section.heading?.kind === 'text'
        ? section.heading.text
        : section.heading?.kind,
      section.rows.map((held) => held.row.rowKey),
    ]);
  const soup = (rowKey: string, categoryId: string | null) =>
    row(rowKey, 'Soup', { categoryId });

  it('goes under the root, named by the tree', () => {
    expect(
      heads({ categories: new Map([['cat-bakery', 'From the read']]) }, [
        soup('a', 'cat-bakery'),
        soup('b', null),
      ])
    ).toEqual([
      ['category:cat-bakery', 'Bakery', ['a']],
      [expect.any(String), expect.any(String), ['b']],
    ]);
  });

  it('is named by the read when the tree does not hold the root', () => {
    expect(
      heads({ categories: new Map([['cat-new', 'Newest']]) }, [
        soup('a', 'cat-new'),
      ])[0]
    ).toEqual(['category:cat-new', 'Newest', ['a']]);
  });

  it('goes to No category when nothing can name its category', () => {
    const [only, ...more] = heads({}, [soup('a', 'cat-gone'), soup('b', null)]);
    expect(more).toEqual([]);
    expect(only[2]).toEqual(['a', 'b']);
  });
});
