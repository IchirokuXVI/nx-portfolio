import { computed, signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { RokuLocaleStore } from '@portfolio/localization/rokutranslator-angular';
import {
  basketRowNamesakes,
  type BasketListRef,
  type BasketParticipant,
  type BasketPriceScope,
  type BasketProduct,
  type BasketRow,
  type BasketRowEntry,
  type BasketShop,
  type CategoryNode,
} from '@portfolio/velista/models';
import {
  provideFakeBrowserFacade,
  StorageKeys,
  type BrowserFacade,
} from '@portfolio/velista/platform';
import { MEMORY_CATEGORIES, memoryCategory } from '../catalog/category-memory';
import {
  fakeCategoryStore,
  fakeShopSectionsStore,
  provideFakeCategoryStore,
  provideFakeShopSectionsStore,
  type FakeCategoryStore,
  type FakeShopSectionsStore,
} from '../testing/store-doubles';
import { BasketStore } from './basket-store';
import {
  parseBasketViewMemory,
  type BasketViewMemory,
} from './basket-view-memory';
import { BasketViewStore } from './basket-view-store';

/**
 * What the basket page draws, as opposed to what the basket holds (velista
 * `0074`, section 4.3).
 *
 * The one idea worth a test of its own: **the search hides rows and does nothing
 * else.** It never reorders, it never reaches the server, and it never survives the
 * screen. Everything below is one of those four sentences.
 */

/** One row, with one entry on a list nobody was served unless a test says so. */
function row(
  rowKey: string,
  content: string,
  optionId: string | null = null,
  entries: readonly BasketRowEntry[] = [entry(null, `zl-${rowKey}`)]
): BasketRow {
  return {
    rowKey,
    content,
    left: 1,
    bought: 0,
    asked: 1,
    boughtElsewhere: 0,
    state: 'WANTED',
    note: null,
    noteAt: null,
    mark: null,
    awaitingApproval: false,
    productId: optionId,
    touchedBy: null,
    touchedAt: null,
    usual: null,
    categoryId: null,
    entries,
  };
}

function entry(listId: string | null, lineId: string): BasketRowEntry {
  return {
    lineId,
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
  };
}

function product(
  id: string,
  en: string,
  es: string,
  brand: string | null = null
): BasketProduct {
  return {
    id,
    quantityStep: null,
    name: { en, es },
    brand,
    size: null,
    unit: null,
    offer: null,
    offers: [],
    atShop: null,
    productGroupId: null,
    categories: [
      {
        id: 'cat-uncategorised',
        packCount: null,
        pieceCount: null,
        parentId: 'cat-other',
        slug: 'uncategorised',
        name: { en: 'Not yet categorised', es: 'Sin categoría' },
      },
    ],
    approxWeight: null,
  };
}

/**
 * The tree the harness holds by default: the memory slice, and the root the
 * fixtures' "Not yet categorised" leaf sits under (velista `0138`).
 */
const TREE: readonly CategoryNode[] = [
  ...MEMORY_CATEGORIES,
  {
    id: 'cat-other',
    parentId: null,
    slug: 'other',
    name: { en: 'Other', es: 'Otros' },
    position: 99,
    itemCount: 0,
  },
  {
    id: 'cat-uncategorised',
    parentId: 'cat-other',
    slug: 'uncategorised',
    name: { en: 'Not yet categorised', es: 'Sin categoría' },
    position: 0,
    itemCount: 0,
  },
];

const ME: BasketParticipant = {
  id: 'p-me',
  kind: 'OWNER',
  displayName: null,
  username: 'Dani',
  guestNumber: null,
  userId: 'u-1',
  joinedAt: null,
  lastSeenAt: null,
  shareLinkId: null,
};

interface Harness {
  readonly view: BasketViewStore;
  readonly rows: WritableSignal<readonly BasketRow[]>;
  readonly locale: WritableSignal<string>;
  /** The covered lists this reader was served, which the sheet offers (`0090`). */
  readonly lists: WritableSignal<ReadonlyMap<string, BasketListRef>>;
  /** The scopes this basket is priced at, which a remembered shop is checked against. */
  readonly scopes: WritableSignal<ReadonlyMap<string, BasketPriceScope>>;
  /** This device's storage, so a spec can seed a record and read what was written. */
  readonly storage: Map<string, string>;
  /**
   * The shop the store double reads at, which is `BasketStore.readAt` (velista
   * `0102`). The double answers every read at once, so it is also the shop read.
   */
  readonly readAt: WritableSignal<string | null>;
  /** The shop the basket was started at, which locks it, or null. */
  readonly own: WritableSignal<BasketShop | null>;
  readonly sections: FakeShopSectionsStore;
  /** The category tree, which names the parent headings (velista `0138`). */
  readonly categories: FakeCategoryStore;
}

function harness(
  rows: readonly BasketRow[],
  products: ReadonlyMap<string, BasketProduct> = new Map(),
  storage: Map<string, string> = new Map(),
  /** What a storage that will not answer looks like from above the facade (`0076`). */
  browser: Partial<BrowserFacade> = {},
  /** Landed by default; `fakeCategoryStore()` is a tree not read yet. */
  categories: FakeCategoryStore = fakeCategoryStore(TREE)
): Harness {
  TestBed.resetTestingModule();

  const held = signal(rows);
  const locale = signal('en');
  const lists = signal<ReadonlyMap<string, BasketListRef>>(new Map());
  const scopes = signal<ReadonlyMap<string, BasketPriceScope>>(new Map());
  const readAt = signal<string | null>(null);
  const own = signal<BasketShop | null>(null);
  const sections = fakeShopSectionsStore();

  TestBed.configureTestingModule({
    providers: [
      provideFakeShopSectionsStore(sections),
      provideFakeCategoryStore(categories),
      { provide: RokuLocaleStore, useValue: { locale } },
      provideFakeBrowserFacade(storage, browser),
      {
        provide: BasketStore,
        useValue: {
          rows: held,
          categoryNames: signal<ReadonlyMap<string, string>>(new Map()),
          namesakes: computed(() => basketRowNamesakes(held())),
          products: signal(products),
          me: signal<BasketParticipant | null>(ME),
          // The scopes travel on the basket rather than on its rows, so the double
          // answers the whole read the way the store reaches for it.
          basket: computed(() => ({
            scopes: scopes(),
            categories: new Map(),
            shop: own(),
            lockedShopId: own()?.id ?? null,
            readAt: own()?.id ?? readAt(),
          })),
          lists,
          // The device's shop, read at once: this double has no request in flight
          // (velista `0102`). A basket started at a shop ignores it.
          readAt: computed(() => readAt()),
          shopRead: computed(() => own()?.id ?? readAt()),
          readAtShop: (locationId: string | null) => {
            readAt.set(locationId);
            return Promise.resolve();
          },
        },
      },
      BasketViewStore,
    ],
  });

  return {
    view: TestBed.inject(BasketViewStore),
    rows: held,
    locale,
    lists,
    scopes,
    storage,
    readAt,
    own,
    sections,
    categories,
  };
}

/** A basket of three served lists, for the filter section and its chips. */
function withLists(harnessed: Harness): Harness {
  harnessed.lists.set(
    new Map([
      ['l-groceries', ref('l-groceries', 'Groceries')],
      ['l-weekly', ref('l-weekly', 'Weekly shop')],
      ['l-parents', ref('l-parents', 'Parents')],
    ])
  );
  return harnessed;
}

function ref(listId: string, name: string): BasketListRef {
  return { listId, name, zoneId: 'z1', zoneName: 'Home' };
}

/** A row asked for by the named lists, one entry each. */
function onLists(
  rowKey: string,
  content: string,
  listIds: readonly string[]
): BasketRow {
  return row(
    rowKey,
    content,
    null,
    listIds.map((listId) => entry(listId, `zl-${rowKey}-${listId}`))
  );
}

const contents = (rows: readonly BasketRow[]) => rows.map((row) => row.content);

describe('BasketViewStore', () => {
  const basket: readonly BasketRow[] = [
    row('l-1', 'Milk', 'item-milk'),
    row('l-2', 'Sourdough loaf'),
    row('l-3', 'Plátano'),
  ];

  const products = new Map([
    [
      'item-milk',
      product('item-milk', 'Whole milk', 'Leche entera', 'Hacendado'),
    ],
  ]);

  /**
   * `0074` asserted the **same array** here, so that an untouched basket cost
   * nothing. `0075` gave this store sections, and every line in one is wrapped in a
   * row, so there is no array of lines left to hand back by identity: the flat list
   * is read back out of the rows. The lines themselves are still the store's own
   * objects, which is what anything tracking a row by id depends on, and a dozen
   * wrappers per redraw is not a cost worth a second code path.
   */
  it('draws the whole basket until somebody searches', () => {
    const { view, rows } = harness(basket);

    expect(view.visibleRows()).toEqual(rows());
    expect(view.searching()).toBe(false);
  });

  it('narrows to what matches, in the order the basket already held', () => {
    const { view } = harness(basket);
    view.search('o');

    // Both matches, and the loaf is still before the plátano: the search hides
    // rows and never reorders, which is what `0075` goes on to decide.
    expect(contents(view.visibleRows())).toEqual(['Sourdough loaf', 'Plátano']);
  });

  it("matches a line through its pick's name and brand", () => {
    const { view } = harness(basket, products);

    view.search('hacendado');
    expect(contents(view.visibleRows())).toEqual(['Milk']);

    view.search('whole');
    expect(contents(view.visibleRows())).toEqual(['Milk']);
  });

  it('re-reads the names when the reader changes language', () => {
    const { view, locale } = harness(basket, products);
    view.search('leche');

    expect(view.visibleRows()).toHaveLength(0);

    locale.set('es');
    expect(contents(view.visibleRows())).toEqual(['Milk']);
  });

  it('folds the query once, for the row to draw its mark from', () => {
    const { view } = harness(basket);
    view.search('  PLÁTANO ');

    expect(view.folded()).toBe('platano');
  });

  /**
   * The search is never remembered and never survives the screen (`0076`), which
   * is the one thing `leave` is for.
   *
   * It used to clear itself when this reader's own line landed, because the thing
   * somebody searched for and did not find is very often the next thing they add.
   * The composer is velista `0092`'s, with a list to add to, and that rule comes
   * back with it.
   */
  it('keeps what was typed while the basket moves underneath it', () => {
    const { view, rows } = harness(basket);
    view.search('milk');

    rows.set([...basket, row('l-4', 'Yogurt')]);

    expect(view.query()).toBe('milk');
    expect(contents(view.visibleRows())).toEqual(['Milk']);
  });

  it('is given back on leaving, so a later basket does not start searched', () => {
    const { view } = harness(basket);
    view.search('milk');

    view.leave();

    expect(view.query()).toBe('');
    expect(view.searching()).toBe(false);
  });
});

/**
 * The whole state of the screen (velista `0075`, section 2).
 *
 * The idea worth a test of its own here: **every setter applies at once.** There is
 * no draft and no apply step, so the count on the sheet's own button is the truth
 * rather than a prediction, and a sheet that leaves for the shop picker and comes
 * back finds what it set still set.
 */
describe('BasketViewStore, the view state', () => {
  const basket: readonly BasketRow[] = [
    onLists('l-1', 'Milk', ['l-groceries']),
    onLists('l-2', 'Bread', ['l-groceries', 'l-weekly']),
    onLists('l-3', 'Cheese', ['l-weekly']),
    // A row this reader cannot place. Its list is covered and not served, which
    // `toBasket` maps to a null `listId`: there is one question here and one
    // answer, so the fixture holds the shape the mapper produces.
    row('l-4', 'Batteries'),
  ];

  const DEFAULTS = {
    order: 'shop',
    grouping: 'none',
    shop: null,
    lists: null,
    usual: false,
  };

  it('opens on the defaults: the shop order, ungrouped, every list, no shop', () => {
    const { view } = withLists(harness(basket));

    expect(view.state()).toEqual(DEFAULTS);
    expect(view.activeCount()).toBe(0);
    expect(view.chips()).toEqual([]);
    expect(view.sections()).toHaveLength(1);
  });

  it('applies every setter at once, with no apply step', () => {
    const { view } = withLists(harness(basket));

    view.setOrder('alpha');
    expect(contents(view.visibleRows())).toEqual([
      'Batteries',
      'Bread',
      'Cheese',
      'Milk',
    ]);

    view.setGrouping('category');
    expect(view.grouping()).toBe('category');

    view.setShop('loc-1');
    expect(view.shop()).toBe('loc-1');

    expect(view.activeCount()).toBe(3);
  });

  it('puts every property back on reset, and leaves the search alone', () => {
    const { view } = withLists(harness(basket));
    view.setOrder('alpha');
    view.setGrouping('list');
    view.toggleList('l-weekly');
    view.search('milk');

    view.reset();

    expect(view.state()).toEqual(DEFAULTS);
    // Reset is a control in the filter sheet; the search is a field on the page
    // behind it, and it has a Cancel of its own two taps away.
    expect(view.query()).toBe('milk');
  });

  it('resets one property, which is what a chip’s x does', () => {
    const { view } = withLists(harness(basket));
    view.setOrder('alpha');
    view.toggleList('l-weekly');

    view.resetProperty('order');

    expect(view.order()).toBe('shop');
    expect(view.lists()).not.toBeNull();
  });

  describe('the source lists', () => {
    /**
     * **Every served list**, and not the lists its rows happen to name: a list this
     * basket covers is still one of the households it is about when every row of it
     * has been bought, and a checkbox that appeared and disappeared as rows were
     * settled would be unusable.
     *
     * The group's name goes in beside the list's, because a list alone is
     * ambiguous when two households both keep one called "Groceries".
     */
    it('offers every served list, counting the rows that reach it', () => {
      const { view } = withLists(harness(basket));

      expect(view.sourceLists()).toEqual([
        { id: 'l-groceries', name: 'Groceries · Home', lines: 2 },
        { id: 'l-weekly', name: 'Weekly shop · Home', lines: 2 },
        { id: 'l-parents', name: 'Parents · Home', lines: 0 },
      ]);
    });

    /**
     * A list the basket served no ref for is one this reader may not name, and a
     * checkbox with no words is a control nobody can act on.
     */
    it('offers only the lists the basket served', () => {
      const harnessed = withLists(harness(basket));
      harnessed.lists.set(
        new Map([['l-groceries', ref('l-groceries', 'Groceries')]])
      );

      expect(harnessed.view.sourceLists().map((source) => source.id)).toEqual([
        'l-groceries',
      ]);
    });

    it('draws one checkbox per list, however many rows reach it', () => {
      const harnessed = withLists(harness(basket));
      harnessed.lists.set(
        new Map([['l-groceries', ref('l-groceries', 'Groceries')]])
      );

      expect(harnessed.view.sourceLists()).toHaveLength(1);
    });

    /** Empty for a guest, which is what keeps the section out of their sheet. */
    it('offers nothing when the run named no sources', () => {
      const { view } = harness(basket);

      expect(view.sourceLists()).toEqual([]);
      expect(view.keptLists().size).toBe(0);
    });
  });

  describe('the list filter', () => {
    it('keeps everything until something is unchecked', () => {
      const { view } = withLists(harness(basket));

      expect(view.lists()).toBeNull();
      expect([...view.keptLists()].sort()).toEqual([
        'l-groceries',
        'l-parents',
        'l-weekly',
      ]);
    });

    /**
     * **A reader cannot filter out what they cannot name** (velista `0090`,
     * section 8.2). A row with an unserved entry might well be on the very list
     * they kept, and there is no way to ask, so it stays.
     *
     * There is no sink any more. Backend `0136` removed the thing it held: a line
     * is on a list or it does not exist.
     */
    it('narrows to the kept lists and keeps what it cannot place', () => {
      const { view } = withLists(harness(basket));

      view.toggleList('l-weekly');
      view.toggleList('l-parents');

      const sections = view.sections();
      expect(sections).toHaveLength(1);
      expect(contents(sections[0].rows.map((drawn) => drawn.row))).toEqual([
        'Milk',
        'Bread',
        'Batteries',
      ]);
      expect(view.visibleCount()).toBe(3);
    });

    /** A filter that keeps nothing is not a filter, and the control will not go there. */
    it('refuses to uncheck the last kept list', () => {
      const { view } = withLists(harness(basket));
      view.toggleList('l-weekly');
      view.toggleList('l-parents');
      const before = view.lists();

      view.toggleList('l-groceries');

      expect(view.lists()).toBe(before);
      expect([...view.keptLists()]).toEqual(['l-groceries']);
    });

    /**
     * Re-checking everything is the default, not a filter that happens to keep all
     * of it: a set holding every list would leave a chip saying a filter is on.
     */
    it('collapses back to the default when everything is kept again', () => {
      const { view } = withLists(harness(basket));
      view.toggleList('l-weekly');
      expect(view.lists()).not.toBeNull();

      view.toggleList('l-weekly');

      expect(view.lists()).toBeNull();
      expect(view.activeCount()).toBe(0);
      expect(view.chips()).toEqual([]);
    });

    it('chips one kept list by name and several by count', () => {
      const { view } = withLists(harness(basket));

      view.toggleList('l-weekly');
      view.toggleList('l-parents');
      expect(view.chips()).toEqual([
        {
          property: 'lists',
          key: 'basket.view.lists.only',
          args: { name: 'Groceries' },
        },
      ]);

      view.toggleList('l-weekly');
      expect(view.chips()).toEqual([
        {
          property: 'lists',
          key: 'basket.view.lists.some',
          args: { kept: 2, total: 3 },
        },
      ]);
    });
  });

  /**
   * Nothing here listens. `sections` is a `computed` over `BasketStore.lines`, so
   * every realtime write the store makes flows through it (section 7).
   */
  it('redraws its sections when a line arrives', () => {
    const harnessed = withLists(harness(basket));
    harnessed.view.setOrder('alpha');

    harnessed.rows.set([...basket, onLists('l-5', 'Apples', ['l-groceries'])]);

    expect(contents(harnessed.view.visibleRows())[0]).toBe('Apples');
  });

  it('gives the whole view state back on leaving, not only the search', () => {
    const { view } = withLists(harness(basket));
    view.setOrder('alpha');
    view.setGrouping('list');
    view.toggleList('l-weekly');

    view.leave();

    expect(view.state()).toEqual(DEFAULTS);
  });
});

/**
 * What the sheet remembers between visits (velista `0076`).
 *
 * Three sentences carry all of it. **Only what moves lines is kept**, so the order,
 * the grouping and the shop come back and the search and the list filter never do.
 * **A date is compared once**, when the basket loads, so a value that expires while
 * somebody is standing in an aisle does not move the rows in front of them. And **a
 * value this basket cannot honour is dropped but not deleted**, because the next
 * basket is very possibly one that can.
 */
describe('BasketViewStore, what the sheet remembers', () => {
  const basket: readonly BasketRow[] = [
    onLists('l-1', 'Milk', ['l-groceries']),
    onLists('l-2', 'Bread', ['l-weekly']),
  ];

  const HOUR = 60 * 60 * 1000;
  /** A fixed moment, so no test here starts passing or failing with the calendar. */
  const NOW = Date.UTC(2026, 0, 15, 10, 0, 0);
  const KEY = StorageKeys.basketView;

  const DEFAULTS = {
    order: 'shop',
    grouping: 'none',
    shop: null,
    lists: null,
    usual: false,
  };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });

  afterEach(() => jest.useRealTimers());

  const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

  const seed = (memory: BasketViewMemory) =>
    new Map([[KEY, JSON.stringify(memory)]]);

  const written = (storage: Map<string, string>) =>
    parseBasketViewMemory(storage.get(KEY) ?? null);

  /**
   * A basket priced at one Mercadona, which is what a remembered shop is checked
   * against: a shop the read names among the basket's scopes (velista `0102`).
   */
  function priced(harnessed: Harness): Harness {
    harnessed.scopes.set(
      new Map([
        [
          'scope-mercadona',
          {
            priceScopeId: 'scope-mercadona',
            supermarketName: { en: 'Mercadona', es: 'Mercadona' },
            locations: [
              {
                id: 'loc-mercadona',
                label: null,
                address: 'Calle Mayor 3',
                city: 'Córdoba',
                postalCode: '14008',
              },
            ],
          },
        ],
      ])
    );
    return harnessed;
  }

  it('applies a remembered order, grouping and shop when the basket loads', () => {
    const harnessed = priced(
      withLists(
        harness(
          basket,
          new Map(),
          seed({
            version: 1,
            order: { value: 'alpha', until: null },
            grouping: { value: 'category', until: null },
            location: { value: 'loc-mercadona', until: at(HOUR) },
          })
        )
      )
    );

    harnessed.view.restore();

    expect(harnessed.view.state()).toEqual({
      order: 'alpha',
      grouping: 'category',
      shop: 'loc-mercadona',
      lists: null,
      usual: false,
    });
    // And the basket is read at it, which is where its prices come from.
    expect(harnessed.readAt()).toBe('loc-mercadona');
  });

  /**
   * A price scope id kept before velista `0102` is dropped on read. Both are uuids
   * and nothing tells one from the other, so it is never read as a shop, and it
   * costs at most one choice: it expired within two hours anyway.
   */
  it('drops a scope id stored before shops were chosen, and keeps the rest', () => {
    const harnessed = priced(
      withLists(
        harness(
          basket,
          new Map(),
          new Map([
            [
              KEY,
              JSON.stringify({
                version: 1,
                order: { value: 'alpha', until: null },
                shop: { value: 'scope-mercadona', until: at(HOUR) },
              }),
            ],
          ])
        )
      )
    );

    harnessed.view.restore();

    expect(harnessed.view.shop()).toBeNull();
    expect(harnessed.view.order()).toBe('alpha');
    expect(harnessed.readAt()).toBeNull();
    expect(JSON.parse(harnessed.storage.get(KEY) ?? '{}')).toEqual({
      version: 1,
      order: { value: 'alpha', until: null },
    });
  });

  it('starts on the defaults when this device remembers nothing', () => {
    const harnessed = priced(withLists(harness(basket)));

    harnessed.view.restore();

    expect(harnessed.view.state()).toEqual(DEFAULTS);
    expect(harnessed.storage.size).toBe(0);
  });

  it('ignores a property whose date has passed, and takes it out of the record', () => {
    const harnessed = priced(
      withLists(
        harness(
          basket,
          new Map(),
          seed({
            version: 1,
            order: { value: 'alpha', until: null },
            location: { value: 'loc-mercadona', until: at(-1) },
          })
        )
      )
    );

    harnessed.view.restore();

    expect(harnessed.view.order()).toBe('alpha');
    expect(harnessed.view.shop()).toBeNull();
    expect(written(harnessed.storage)).toEqual({
      version: 1,
      order: { value: 'alpha', until: null },
    });
  });

  /**
   * The expiry is a date, not a timer. A shop remembered at 10:00 and read at 11:50
   * is applied, and noon arriving while the basket is open changes nothing: the next
   * basket to open is what ignores it.
   */
  it('keeps a property whose date is still ahead, and does not drop it later', () => {
    const harnessed = priced(
      withLists(
        harness(
          basket,
          new Map(),
          seed({
            version: 1,
            location: { value: 'loc-mercadona', until: at(HOUR) },
          })
        )
      )
    );

    harnessed.view.restore();
    expect(harnessed.view.shop()).toBe('loc-mercadona');

    jest.setSystemTime(NOW + 3 * HOUR);

    expect(harnessed.view.shop()).toBe('loc-mercadona');
    expect(written(harnessed.storage)?.location?.until).toBe(at(HOUR));
  });

  it('dates the shop two hours out, and setting the grouping leaves that date alone', () => {
    const harnessed = priced(withLists(harness(basket)));

    harnessed.view.setShop('loc-mercadona');
    expect(written(harnessed.storage)?.location).toEqual({
      value: 'loc-mercadona',
      until: at(2 * HOUR),
    });

    jest.setSystemTime(NOW + HOUR);
    harnessed.view.setGrouping('category');

    const record = written(harnessed.storage);
    expect(record?.location).toEqual({
      value: 'loc-mercadona',
      until: at(2 * HOUR),
    });
    expect(record?.grouping).toEqual({ value: 'category', until: null });
  });

  it('ignores a remembered shop this basket does not offer, and keeps it stored', () => {
    const stored: BasketViewMemory = {
      version: 1,
      location: { value: 'loc-lidl', until: at(HOUR) },
    };
    const harnessed = priced(
      withLists(harness(basket, new Map(), seed(stored)))
    );

    harnessed.view.restore();

    expect(harnessed.view.shop()).toBeNull();
    expect(written(harnessed.storage)).toEqual(stored);
  });

  it('ignores a remembered list grouping for a reader with no lists, and keeps it stored', () => {
    const stored: BasketViewMemory = {
      version: 1,
      grouping: { value: 'list', until: null },
    };
    // No `withLists`: this reader's sheet offers no "List" radio at all, and a
    // basket grouped by a choice the sheet cannot show is one nobody can undo.
    const harnessed = priced(harness(basket, new Map(), seed(stored)));

    harnessed.view.restore();

    expect(harnessed.view.grouping()).toBe('none');
    expect(written(harnessed.storage)).toEqual(stored);
  });

  it('never writes the list filter or the search', () => {
    const harnessed = withLists(harness(basket));

    harnessed.view.search('milk');
    harnessed.view.toggleList('l-weekly');
    harnessed.view.setOrder('alpha');

    expect(written(harnessed.storage)).toEqual({
      version: 1,
      order: { value: 'alpha', until: null },
    });
  });

  it('leaves the search and the list filter alone when it restores', () => {
    const harnessed = priced(
      withLists(
        harness(
          basket,
          new Map(),
          seed({ version: 1, order: { value: 'alpha', until: null } })
        )
      )
    );

    harnessed.view.search('milk');
    harnessed.view.toggleList('l-weekly');

    harnessed.view.restore();

    expect(harnessed.view.order()).toBe('alpha');
    expect(harnessed.view.query()).toBe('milk');
    expect(harnessed.view.lists()).toEqual(
      new Set(['l-groceries', 'l-parents'])
    );
  });

  it.each([
    [
      'a version this build does not write',
      { version: 2, order: { value: 'alpha', until: null } },
    ],
    [
      'a value outside its own union',
      { version: 1, order: { value: 'newest', until: null } },
    ],
    ['a record that is not JSON at all', 'basket-view'],
  ])('applies nothing at all for %s', (_case, raw) => {
    const harnessed = priced(
      withLists(
        harness(
          basket,
          new Map(),
          new Map([[KEY, typeof raw === 'string' ? raw : JSON.stringify(raw)]])
        )
      )
    );

    harnessed.view.restore();

    expect(harnessed.view.state()).toEqual(DEFAULTS);
  });

  /**
   * The facade answers null for a storage that throws, which is private mode and
   * site data blocked. Nothing here is load bearing enough to fail a tap over, so
   * the device merely forgets.
   */
  it('forgets, and goes on working, when storage will not answer', () => {
    const harnessed = withLists(
      harness(basket, new Map(), new Map(), {
        readStorage: () => null,
        writeStorage: () => undefined,
      })
    );

    harnessed.view.restore();
    harnessed.view.setOrder('alpha');
    harnessed.view.setGrouping('category');

    expect(harnessed.view.order()).toBe('alpha');
    expect(harnessed.view.grouping()).toBe('category');
    expect(harnessed.storage.size).toBe(0);
  });

  it('writes a record holding nothing when the sheet is reset', () => {
    const harnessed = priced(withLists(harness(basket)));
    harnessed.view.setOrder('alpha');
    harnessed.view.setShop('loc-mercadona');

    harnessed.view.reset();

    expect(written(harnessed.storage)).toEqual({ version: 1 });
    expect(harnessed.readAt()).toBeNull();
  });

  /**
   * Taking a remembered grouping off the page is a choice, and the record says so.
   * A chip's x that merely forgot would hand the grouping straight back on the next
   * basket, which is the same control failing to do what it says.
   */
  it('remembers a property put back to its default by hand', () => {
    const harnessed = priced(
      withLists(
        harness(
          basket,
          new Map(),
          seed({ version: 1, grouping: { value: 'category', until: null } })
        )
      )
    );
    harnessed.view.restore();

    harnessed.view.resetProperty('grouping');

    expect(written(harnessed.storage)).toEqual({
      version: 1,
      grouping: { value: 'none', until: null },
    });
  });

  /**
   * The shop is the exception, because its default is the **absence** of a value and
   * `Remembered` has no room for one. Forgetting it and remembering its default are
   * the same thing to the next basket, which starts with no shop either way.
   */
  it('forgets the shop when the cheapest anywhere is chosen again', () => {
    const harnessed = priced(withLists(harness(basket)));
    harnessed.view.setShop('loc-mercadona');

    harnessed.view.resetProperty('shop');

    expect(written(harnessed.storage)).toEqual({ version: 1 });
    expect(harnessed.view.shop()).toBeNull();
  });

  it('writes nothing for the list filter, which has nothing to put back', () => {
    const harnessed = withLists(harness(basket));
    harnessed.view.toggleList('l-weekly');

    harnessed.view.resetProperty('lists');

    expect(harnessed.storage.size).toBe(0);
    expect(harnessed.view.lists()).toBeNull();
  });
});

/**
 * The chosen shop, named (velista `0078`, sections 3 and 5).
 *
 * Resolved here rather than in the sheet, because the chip row on the page behind it
 * says the same word: two places resolving a `LocalizedName` is two places to forget
 * the reader's language changed.
 */
describe('BasketViewStore: the chosen shop', () => {
  const basket: readonly BasketRow[] = [
    onLists('l-1', 'Milk', ['l-groceries']),
    onLists('l-2', 'Bread', ['l-weekly']),
  ];

  /** Mercadona with two shops, and Dia with none: an owner's basket and a guest's. */
  function shops(harnessed: Harness): Harness {
    harnessed.scopes.set(
      new Map([
        [
          'scope-mercadona',
          {
            priceScopeId: 'scope-mercadona',
            supermarketName: { en: 'Mercadona', es: 'Mercadona' },
            locations: [
              {
                id: 'loc-tejares',
                label: null,
                address: 'Ronda de los Tejares 32',
                city: 'Córdoba',
                postalCode: '14008',
              },
              {
                id: 'loc-barcelona',
                label: null,
                address: 'Avenida de Barcelona 4',
                city: 'Córdoba',
                postalCode: '14001',
              },
            ],
          },
        ],
        [
          'scope-dia',
          {
            priceScopeId: 'scope-dia',
            supermarketName: { en: 'Dia', es: 'Dia' },
            locations: [],
          },
        ],
      ])
    );
    return harnessed;
  }

  it('offers every scope the basket was priced at', () => {
    const harnessed = shops(harness(basket));

    expect(
      harnessed.view.priceScopes().map((held) => held.priceScopeId)
    ).toEqual(['scope-mercadona', 'scope-dia']);
  });

  /**
   * The shop and not its scope (velista `0102`): two Mercadonas of one scope are
   * two places to stand, and the one picked is the one named.
   */
  it('names the chain and the shop that was picked', () => {
    const harnessed = shops(harness(basket));

    harnessed.view.setShop('loc-barcelona');

    expect(harnessed.view.chosenShop()).toEqual({
      id: 'loc-barcelona',
      chain: 'Mercadona',
      shop: 'Avenida de Barcelona 4',
      outsideAreas: false,
      locked: false,
    });
    // And the basket is read there, which is what prices the rows.
    expect(harnessed.readAt()).toBe('loc-barcelona');
  });

  it('names nothing for a shop the read cannot name', () => {
    const harnessed = shops(harness(basket));

    harnessed.view.setShop('loc-gone');

    expect(harnessed.view.chosenShop()).toBeNull();
  });

  /**
   * The chip is the **chain** and never the shop: the chip row is one line on a 390
   * wide phone, and "Mercadona" is what distinguishes this view from the default
   * while a street name distinguishes one Mercadona from another.
   */
  it('chips the chain’s name alone', () => {
    const harnessed = shops(harness(basket));

    harnessed.view.setShop('loc-tejares');

    expect(harnessed.view.chips()).toEqual([
      {
        property: 'shop',
        key: 'basket.view.chip.shop',
        args: { name: 'Mercadona' },
      },
    ]);
  });

  /**
   * Section 5.1, and what staging and production are actually in: a shop nobody has
   * priced marks nothing, so the rows quote the cheapest exactly as they did.
   */
  it('quotes no shop until one of them prices something on the basket', () => {
    const harnessed = shops(harness(basket));

    harnessed.view.setShop('loc-tejares');

    // Nothing in this basket's products carries a price at the shop at all.
    expect(harnessed.view.pricedAtShop()).toBe(false);
  });

  /**
   * Velista `0102`: a basket started at a shop. **The lock is the server's fact**,
   * so it is drawn from the basket read and from nothing this device stored.
   */
  describe('on a basket started at a shop', () => {
    const LIDL: BasketShop = {
      id: 'loc-lidl-malaga',
      supermarketId: 'sm-lidl',
      chain: { en: 'Lidl', es: 'Lidl' },
      label: null,
      address: 'Avenida de Andalucía 21',
      city: 'Málaga',
      postalCode: '29002',
      inProfile: false,
    };

    it('is that shop, locked, named with the note for a shop outside the areas', () => {
      const harnessed = shops(harness(basket));
      harnessed.own.set(LIDL);

      expect(harnessed.view.shop()).toBe('loc-lidl-malaga');
      expect(harnessed.view.shopLocked()).toBe(true);
      expect(harnessed.view.chosenShop()).toEqual({
        id: 'loc-lidl-malaga',
        chain: 'Lidl',
        shop: 'Avenida de Andalucía 21, Málaga',
        outsideAreas: true,
        locked: true,
      });
    });

    it('refuses every change, the owner’s included, and chips a lock', () => {
      const harnessed = shops(harness(basket));
      harnessed.own.set(LIDL);

      harnessed.view.setShop('loc-tejares');
      harnessed.view.resetProperty('shop');

      expect(harnessed.view.shop()).toBe('loc-lidl-malaga');
      expect(harnessed.readAt()).toBeNull();
      expect(harnessed.view.chips()).toEqual([
        {
          property: 'shop',
          key: 'basket.view.chip.shop',
          args: { name: 'Lidl' },
          locked: true,
        },
      ]);
    });

    it('applies no remembered shop over its own', () => {
      const harnessed = shops(
        harness(
          basket,
          new Map(),
          new Map([
            [
              StorageKeys.basketView,
              JSON.stringify({
                version: 1,
                location: {
                  value: 'loc-tejares',
                  until: new Date(Date.now() + 3_600_000).toISOString(),
                },
              }),
            ],
          ])
        )
      );
      harnessed.own.set(LIDL);

      harnessed.view.restore();

      expect(harnessed.view.shop()).toBe('loc-lidl-malaga');
      expect(harnessed.readAt()).toBeNull();
    });
  });
});

/**
 * Only what I usually buy here (velista `0104`).
 *
 * Off by default, never remembered, meaningless without a shop, and the one
 * empty state that is its own.
 */
describe('BasketViewStore: what you usually buy here', () => {
  function usual(
    rowKey: string,
    content: string,
    state: 'NEVER_BOUGHT' | 'NO_SHOP_KNOWN' | 'ELSEWHERE' | 'HERE',
    bought = 0,
    of = 0
  ): BasketRow {
    return { ...row(rowKey, content), usual: { state, bought, of } };
  }

  const basket: readonly BasketRow[] = [
    usual('l-1', 'Milk', 'HERE', 2, 6),
    usual('l-2', 'Bread', 'ELSEWHERE', 0, 6),
    usual('l-3', 'Paper', 'NEVER_BOUGHT'),
  ];

  /** A basket whose read is made at a Mercadona the scopes can name. */
  function atMercadona(rows: readonly BasketRow[] = basket): Harness {
    const harnessed = harness(rows);
    harnessed.scopes.set(
      new Map([
        [
          'scope-mercadona',
          {
            priceScopeId: 'scope-mercadona',
            supermarketName: { en: 'Mercadona', es: 'Mercadona' },
            locations: [
              {
                id: 'loc-tejares',
                label: null,
                address: 'Ronda de los Tejares 32',
                city: 'Córdoba',
                postalCode: '14008',
              },
            ],
          },
        ],
      ])
    );
    harnessed.view.setShop('loc-tejares');
    return harnessed;
  }

  it('is off by default, and hides nothing', () => {
    const { view } = atMercadona();

    expect(view.usual()).toBe(false);
    expect(contents(view.visibleRows())).toEqual(['Milk', 'Bread', 'Paper']);
  });

  it('keeps what is bought here and what was never bought, in their order', () => {
    const { view } = atMercadona();

    view.setUsual(true);

    expect(view.usual()).toBe(true);
    expect(contents(view.visibleRows())).toEqual(['Milk', 'Paper']);
    expect(view.chips().map((chip) => chip.property)).toEqual([
      'shop',
      'usual',
    ]);
  });

  it('is refused without a shop', () => {
    const { view } = harness(basket);

    view.setUsual(true);

    expect(view.usual()).toBe(false);
    expect(contents(view.visibleRows())).toEqual(['Milk', 'Bread', 'Paper']);
  });

  it('goes with the shop, so choosing one again starts it off', () => {
    const { view } = atMercadona();
    view.setUsual(true);

    view.resetProperty('shop');
    view.setShop('loc-tejares');

    expect(view.usual()).toBe(false);
  });

  it('is never written to the device, and is off on the next basket', () => {
    const { view, storage } = atMercadona();

    view.setUsual(true);
    view.resetProperty('usual');
    view.setUsual(true);

    const stored = parseBasketViewMemory(
      storage.get(StorageKeys.basketView) ?? null
    );
    expect(JSON.stringify(stored)).not.toContain('usual');

    view.leave();
    expect(view.usual()).toBe(false);
  });

  it('says it hid everything only when it is what left the page empty', () => {
    const { view } = atMercadona([
      usual('l-1', 'Milk', 'ELSEWHERE', 0, 6),
      usual('l-2', 'Bread', 'NO_SHOP_KNOWN', 0, 2),
    ]);

    expect(view.usualHidesAll()).toBe(false);

    view.setUsual(true);
    expect(view.visibleCount()).toBe(0);
    expect(view.usualHidesAll()).toBe(true);

    // A search that matches nothing is its own empty state, whatever is on.
    view.search('zzz');
    expect(view.usualHidesAll()).toBe(false);
  });

  it('works the same on a basket started at its own shop', () => {
    const harnessed = harness(basket);
    harnessed.own.set({
      id: 'loc-lidl',
      supermarketId: 'sm-lidl',
      chain: { en: 'Lidl', es: 'Lidl' },
      label: null,
      address: 'Avenida de Andalucía 21',
      city: 'Málaga',
      postalCode: '29002',
      inProfile: true,
    });

    harnessed.view.setUsual(true);

    expect(harnessed.view.usual()).toBe(true);
    expect(contents(harnessed.view.visibleRows())).toEqual(['Milk', 'Paper']);
  });
});

/**
 * The aisles of the shop you are in (velista `0120`): the view store asks for the
 * chosen shop's sections and hands them to the pipeline, and nothing waits.
 */
describe('BasketViewStore: the aisles of the shop', () => {
  const basket: readonly BasketRow[] = [
    row('l-1', 'Milk', 'item-milk'),
    row('l-2', 'Oil', 'item-oil'),
  ];

  const products = new Map<string, BasketProduct>([
    [
      'item-milk',
      { ...product('item-milk', 'Milk', 'Leche'), sectionIds: ['sec-dairy'] },
    ],
    ['item-oil', { ...product('item-oil', 'Oil', 'Aceite'), sectionIds: [] }],
  ]);

  const DAIRY = {
    id: 'sec-dairy',
    slug: 'dairy',
    name: { en: 'Dairy', es: 'Lácteos' },
    position: 0,
    categoryIds: [],
  };

  function atTejares(
    categories: FakeCategoryStore = fakeCategoryStore(TREE),
    grouping: 'category' | 'none' = 'category'
  ): Harness {
    const harnessed = harness(basket, products, new Map(), {}, categories);
    harnessed.scopes.set(
      new Map([
        [
          'scope-mercadona',
          {
            priceScopeId: 'scope-mercadona',
            supermarketName: { en: 'Mercadona', es: 'Mercadona' },
            locations: [
              {
                id: 'loc-tejares',
                label: null,
                address: 'Ronda de los Tejares 32',
                city: 'Córdoba',
                postalCode: '14008',
              },
            ],
          },
        ],
      ])
    );
    harnessed.view.setGrouping(grouping);
    harnessed.view.setShop('loc-tejares');
    TestBed.tick();
    return harnessed;
  }

  it('asks for the chosen shop’s sections as soon as it is chosen', () => {
    const { sections } = atTejares();

    expect(sections.ensured()).toEqual(['loc-tejares']);
  });

  it('draws by category until they land, then by aisle, with the words in the same frame', () => {
    const { view, sections } = atTejares();

    expect(view.sections().map((part) => part.key)).toEqual([
      'category:cat-other',
    ]);
    expect(view.shopOffersAisles()).toBe(false);
    expect(view.drawnByAisle()).toBe(false);
    expect(view.chips().map((chip) => chip.key)).toContain(
      'basket.view.chip.byCategory'
    );

    sections.land('loc-tejares', [DAIRY]);

    expect(
      view.sections().map((part) => [part.key, part.uncoveredBand === true])
    ).toEqual([
      ['aisle:sec-dairy', false],
      ['category:cat-other', true],
    ]);
    expect(view.shopOffersAisles()).toBe(true);
    expect(view.drawnByAisle()).toBe(true);
    expect(view.chips().map((chip) => chip.key)).toContain(
      'basket.view.chip.byAisle'
    );
  });

  // Velista `0226`: the aisle names one leaf, and the line stores the root of it.
  it('puts a line with no product in the aisle that covers a leaf of its category', () => {
    const { view, rows, sections } = atTejares();
    const milk = memoryCategory('milk');
    sections.land('loc-tejares', [{ ...DAIRY, categoryIds: [milk.id] }]);
    rows.set([
      { ...row('l-0', 'Kefir'), categoryId: milk.parentId },
      ...basket,
    ]);

    expect(
      view
        .sections()
        .map((part) => [part.key, part.rows.map((one) => one.row.rowKey)])
    ).toEqual([
      ['aisle:sec-dairy', ['l-0', 'l-1']],
      ['category:cat-other', ['l-2']],
    ]);
  });

  // Velista `0138`: the pipeline draws the rows ungrouped until the tree names the
  // parents, so the chip waits for the tree as well as for the aisles. The radio
  // states what the shop offers and does not wait, even for a read that failed.
  it('says By aisle only once the tree has landed too, and keeps the radio on Aisle', () => {
    const categories = fakeCategoryStore();
    const { view, sections } = atTejares(categories);
    sections.land('loc-tejares', [DAIRY]);

    expect(view.sections().map((part) => part.key)).toEqual(['all']);
    expect(view.shopOffersAisles()).toBe(true);
    expect(view.drawnByAisle()).toBe(false);
    expect(view.chips().map((chip) => chip.key)).not.toContain(
      'basket.view.chip.byAisle'
    );

    categories.fail();

    expect(view.shopOffersAisles()).toBe(true);
    expect(view.drawnByAisle()).toBe(false);

    categories.land(TREE);

    expect(view.sections().map((part) => part.key)).toEqual([
      'aisle:sec-dairy',
      'category:cat-other',
    ]);
    expect(view.shopOffersAisles()).toBe(true);
    expect(view.drawnByAisle()).toBe(true);
  });

  // Under the default the tree is not even asked for, and the radio still names
  // the aisles, so a first pick cannot change its word under the finger.
  it('names the radio Aisle under the default grouping with the tree not read', () => {
    const categories = fakeCategoryStore();
    const { view, sections } = atTejares(categories, 'none');
    sections.land('loc-tejares', [DAIRY]);

    expect(view.grouping()).toBe('none');
    expect(categories.loaded()).toBe(false);
    expect(categories.ensured()).toBe(0);
    expect(view.shopOffersAisles()).toBe(true);
    expect(view.drawnByAisle()).toBe(false);
  });

  it('keeps the radio on Aisle through a first pick of category, while the chip waits for the tree', () => {
    const categories = fakeCategoryStore();
    const { view, sections } = atTejares(categories, 'none');
    sections.land('loc-tejares', [DAIRY]);
    expect(view.shopOffersAisles()).toBe(true);

    view.setGrouping('category');
    TestBed.tick();

    expect(categories.ensured()).toBe(1);
    expect(categories.loaded()).toBe(false);
    expect(view.shopOffersAisles()).toBe(true);
    expect(view.drawnByAisle()).toBe(false);
    expect(view.chips().map((chip) => chip.key)).toContain(
      'basket.view.chip.byCategory'
    );

    categories.land(TREE);

    expect(view.shopOffersAisles()).toBe(true);
    expect(view.drawnByAisle()).toBe(true);
    expect(view.chips().map((chip) => chip.key)).toContain(
      'basket.view.chip.byAisle'
    );
  });

  it('regroups by category, with no message, when the shop is put back to any', () => {
    const { view, sections } = atTejares();
    sections.land('loc-tejares', [DAIRY]);

    view.setShop(null);
    TestBed.tick();

    expect(view.shopOffersAisles()).toBe(false);
    expect(view.drawnByAisle()).toBe(false);
    expect(view.sections().map((part) => part.key)).toEqual([
      'category:cat-other',
    ]);
  });
});

/**
 * The headings are the parents of the products' categories (velista `0138`).
 *
 * The parents' names come from the tree, so the store hands the pipeline nothing to
 * group by until the tree has landed, and asks for it only for the one view that
 * needs it.
 */
describe('BasketViewStore: parent headings', () => {
  const MILK = memoryCategory('milk');
  const EGGS = memoryCategory('eggs');
  const BREAD = memoryCategory('sliced-and-specialty-breads');

  function categorised(
    id: string,
    name: string,
    leaf: BasketProduct['categories'][number]
  ): BasketProduct {
    return { ...product(id, name, name), categories: [leaf] };
  }

  const products = new Map<string, BasketProduct>([
    ['item-milk', categorised('item-milk', 'Milk', MILK)],
    ['item-bread', categorised('item-bread', 'Bread', BREAD)],
    ['item-eggs', categorised('item-eggs', 'Eggs', EGGS)],
  ]);
  const basket: readonly BasketRow[] = [
    row('l-1', 'Milk', 'item-milk'),
    row('l-2', 'Bread', 'item-bread'),
    row('l-3', 'Eggs', 'item-eggs'),
  ];

  function outline(view: BasketViewStore) {
    return view
      .sections()
      .map((part) => [
        part.key,
        part.heading?.kind === 'text' ? part.heading.text : null,
        part.rows.map((one) => one.row.rowKey),
      ]);
  }

  it('heads two leaves of one parent once, with the parent’s name', () => {
    const { view } = harness(basket, products);
    view.setGrouping('category');

    expect(outline(view)).toEqual([
      [
        'category:cat-eggs-milk-and-butter',
        'Eggs, milk, and butter',
        ['l-1', 'l-3'],
      ],
      ['category:cat-bakery', 'Bakery', ['l-2']],
    ]);
  });

  it('names a parent in the reader’s language', () => {
    const { view, locale } = harness(basket, products);
    view.setGrouping('category');
    locale.set('es');

    expect(outline(view).map(([, heading]) => heading)).toEqual([
      'Huevos, leche y mantequilla',
      'Panadería',
    ]);
  });

  it('draws the rows ungrouped until the tree lands, then the parents, never a leaf', () => {
    const categories = fakeCategoryStore();
    const { view } = harness(basket, products, new Map(), {}, categories);
    view.setGrouping('category');
    TestBed.tick();

    expect(categories.ensured()).toBe(1);
    expect(outline(view)).toEqual([['all', null, ['l-1', 'l-2', 'l-3']]]);

    categories.land(TREE);

    expect(outline(view).map(([key]) => key)).toEqual([
      'category:cat-eggs-milk-and-butter',
      'category:cat-bakery',
    ]);
  });

  it('asks for the tree only when somebody groups by category', () => {
    const categories = fakeCategoryStore();
    const { view } = harness(basket, products, new Map(), {}, categories);
    TestBed.tick();
    view.setGrouping('list');
    TestBed.tick();

    expect(categories.ensured()).toBe(0);

    view.setGrouping('category');
    TestBed.tick();

    expect(categories.ensured()).toBe(1);
  });

  it('asks again for a tree that failed each time a basket opens, and only then', () => {
    const categories = fakeCategoryStore();
    const { view } = harness(basket, products, new Map(), {}, categories);
    view.setGrouping('category');
    TestBed.tick();
    categories.fail();
    TestBed.tick();

    // A failure alone asks nothing: no loop.
    expect(categories.ensured()).toBe(1);

    view.restore();

    expect(categories.ensured()).toBe(2);

    // The read asked again is in flight, so a second open joins it.
    view.restore();

    expect(categories.ensured()).toBe(2);

    // Leaving puts the grouping back to the default and the next basket's open
    // restores it, which the effect alone might not see.
    categories.fail();
    view.leave();
    view.restore();

    expect(view.grouping()).toBe('category');
    expect(categories.ensured()).toBe(3);
  });

  it('asks again for a tree that failed when the basket changes, and not on the failure itself', () => {
    const categories = fakeCategoryStore();
    const { view, scopes } = harness(
      basket,
      products,
      new Map(),
      {},
      categories
    );
    view.setGrouping('category');
    TestBed.tick();
    categories.fail();
    TestBed.tick();
    expect(categories.state()).toBe('failed');

    // The next read of the basket, which is a new basket object.
    scopes.set(new Map());
    TestBed.tick();
    expect(categories.state()).toBe('loading');

    categories.fail();
    TestBed.tick();
    expect(categories.state()).toBe('failed');
  });

  it('moves a row to its new parent when the rows change under it', () => {
    const { view, rows } = harness(basket, products);
    view.setGrouping('category');

    rows.set([
      row('l-1', 'Milk', 'item-milk'),
      row('l-2', 'Bread', 'item-bread'),
      row('l-3', 'Eggs', 'item-bread'),
    ]);

    expect(outline(view)).toEqual([
      ['category:cat-eggs-milk-and-butter', 'Eggs, milk, and butter', ['l-1']],
      ['category:cat-bakery', 'Bakery', ['l-2', 'l-3']],
    ]);
  });
});

/**
 * What the rows on the screen come to (velista `0132`).
 *
 * The sum itself is `basketTotal`'s, with its own spec. What is asked here is
 * what the store adds: **the total is over the rows it draws**, and it is handed
 * the shop flag the page hands each row.
 */
describe('BasketViewStore: the estimated total', () => {
  function priced(
    id: string,
    name: string,
    cheapest: number,
    atShop: number | null = null
  ): BasketProduct {
    return {
      ...product(id, name, name),
      offer: {
        price: cheapest,
        currency: 'EUR',
        unitPrice: null,
        unitPriceLabel: null,
        comparablePrice: null,
        comparableBasis: null,
        observedAt: null,
        sourceKind: 'OFFICIAL_WEB',
        stale: false,
        priceScopeId: 'scope-dia',
        piecePrice: null,
      },
      atShop:
        atShop === null
          ? null
          : {
              priceScopeId: 'scope-mercadona',
              price: atShop,
              currency: 'EUR',
              available: null,
            },
    };
  }

  const basket: readonly BasketRow[] = [
    row('l-1', 'Milk', 'item-milk', [entry('l-groceries', 'zl-1')]),
    row('l-2', 'Bread', 'item-bread', [entry('l-weekly', 'zl-2')]),
    // Free text, which counts as a line and adds no price.
    row('l-3', 'Batteries', null, [entry('l-weekly', 'zl-3')]),
  ];

  const products = new Map([
    ['item-milk', priced('item-milk', 'Whole milk', 1.35, 1.49)],
    ['item-bread', priced('item-bread', 'Sourdough', 2.1, 2.4)],
  ]);

  it('adds up every row of an untouched basket', () => {
    const { view } = withLists(harness(basket, products));

    expect(view.total()).toEqual({
      lines: 3,
      withProduct: 2,
      withPrice: 2,
      boughtCents: 0,
      leftCents: 345,
      totalCents: 345,
      currency: 'EUR',
      estimated: false,
    });
  });

  it('follows a change of the kept lists', () => {
    const { view } = withLists(harness(basket, products));

    view.toggleList('l-weekly');

    expect(view.total().lines).toBe(1);
    expect(view.total().totalCents).toBe(135);

    view.toggleList('l-weekly');
    expect(view.total().totalCents).toBe(345);
  });

  it('follows a change of the search', () => {
    const { view } = withLists(harness(basket, products));

    view.search('sourdough');

    expect(view.total().lines).toBe(1);
    expect(view.total().totalCents).toBe(210);

    view.search('');
    expect(view.total().totalCents).toBe(345);
  });

  /**
   * The cheapest anywhere until the read at the chosen shop prices the rows, and
   * that shop's own price from then on: the flag each row is handed.
   */
  it('reads the chosen shop’s prices once the rows are priced at it', () => {
    const harnessed = withLists(harness(basket, products));
    harnessed.scopes.set(
      new Map([
        [
          'scope-mercadona',
          {
            priceScopeId: 'scope-mercadona',
            supermarketId: 'sm-mercadona',
            logoUrl: null,
            supermarketName: { en: 'Mercadona', es: 'Mercadona' },
            locations: [
              {
                id: 'loc-tejares',
                label: null,
                address: 'Ronda de los Tejares 32',
                city: 'Córdoba',
                postalCode: '14008',
                sections: [],
              },
            ],
          },
        ],
      ])
    );
    expect(harnessed.view.pricedAtShop()).toBe(false);
    expect(harnessed.view.total().totalCents).toBe(345);

    harnessed.view.setShop('loc-tejares');

    expect(harnessed.view.pricedAtShop()).toBe(true);
    expect(harnessed.view.total().totalCents).toBe(389);

    harnessed.view.setShop(null);
    expect(harnessed.view.total().totalCents).toBe(345);
  });

  /**
   * Velista `0153`: a shop that prices no row of this basket (Deza) totals zero,
   * and a settle there names the shop and no price scope, because the row drew no
   * price. The cheapest price at another chain is never borrowed.
   */
  it('totals zero at a shop that prices no row, and settles there with no scope', () => {
    const unpricedHere = (item: BasketProduct): BasketProduct => ({
      ...item,
      atShop: {
        priceScopeId: null,
        price: null,
        currency: null,
        available: null,
      },
    });
    const harnessed = withLists(
      harness(
        basket,
        new Map(
          [...products].map(([id, item]) => [id, unpricedHere(item)] as const)
        )
      )
    );
    harnessed.scopes.set(
      new Map([
        [
          'scope-deza',
          {
            priceScopeId: 'scope-deza',
            supermarketId: 'sm-deza',
            logoUrl: null,
            supermarketName: { en: 'Deza', es: 'Deza' },
            locations: [
              {
                id: 'loc-deza',
                label: null,
                address: 'Avenida de la Libertad 1',
                city: 'Córdoba',
                postalCode: '14013',
                sections: [],
              },
            ],
          },
        ],
      ])
    );

    harnessed.view.setShop('loc-deza');

    expect(harnessed.view.pricedAtShop()).toBe(false);
    expect(harnessed.view.readAtShop()).toBe(true);
    expect(harnessed.view.total()).toEqual({
      lines: 3,
      withProduct: 2,
      withPrice: 0,
      boughtCents: 0,
      leftCents: 0,
      totalCents: 0,
      currency: null,
      estimated: false,
    });
    expect(
      harnessed.view.settleShop(
        unpricedHere(products.get('item-milk') as BasketProduct)
      )
    ).toEqual({ supermarketLocationId: 'loc-deza' });
  });

  /**
   * Velista `0211`, D4: the preferred chain is read only with no shop chosen. A
   * shop chosen whose read has not answered (here a shop the read cannot name)
   * sums and records the cheapest, as before the plan.
   */
  it('sums and records the preferred chain with no shop, and the cheapest while a chosen shop is not read', () => {
    const offer = (scope: string, price: number) => ({
      price,
      currency: 'EUR',
      unitPrice: null,
      unitPriceLabel: null,
      comparablePrice: null,
      comparableBasis: null,
      observedAt: null,
      sourceKind: 'OFFICIAL_WEB' as const,
      stale: false,
      priceScopeId: scope,
      piecePrice: null,
    });
    const milk: BasketProduct = {
      ...product('item-milk', 'Whole milk', 'Leche'),
      offer: offer('scope-dia', 1.35),
      offers: [offer('scope-dia', 1.35), offer('scope-mercadona', 1.49)],
    };
    const prefers: BasketRowEntry = {
      ...entry('l-groceries', 'zl-1'),
      preferredSupermarketId: 'sm-mercadona',
    };
    const harnessed = withLists(
      harness(
        [row('l-1', 'Milk', 'item-milk', [prefers])],
        new Map([['item-milk', milk]])
      )
    );
    const scope = (id: string, chain: string) => ({
      priceScopeId: id,
      supermarketId: chain,
      logoUrl: null,
      supermarketName: { en: chain, es: chain },
      locations: [],
    });
    harnessed.scopes.set(
      new Map([
        ['scope-dia', scope('scope-dia', 'sm-dia')],
        ['scope-mercadona', scope('scope-mercadona', 'sm-mercadona')],
      ])
    );

    expect(harnessed.view.total().totalCents).toBe(149);
    expect(harnessed.view.settleShop(milk, [prefers])).toEqual({
      priceScopeId: 'scope-mercadona',
    });

    harnessed.view.setShop('loc-gone');

    expect(harnessed.view.readAtShop()).toBe(false);
    expect(harnessed.view.total().totalCents).toBe(135);
    expect(harnessed.view.settleShop(milk, [prefers])).toEqual({
      priceScopeId: 'scope-dia',
      supermarketLocationId: 'loc-gone',
    });
  });

  it('moves when a row is settled, with nothing subscribed', () => {
    const harnessed = withLists(harness(basket, products));

    harnessed.rows.set([
      {
        ...basket[0],
        left: 0,
        bought: 1,
        state: 'DONE',
        entries: basket[0].entries.map((one) => ({
          ...one,
          left: 0,
          bought: 1,
        })),
      },
      ...basket.slice(1),
    ]);

    expect(harnessed.view.total().boughtCents).toBe(135);
    expect(harnessed.view.total().leftCents).toBe(210);
  });
});

/**
 * The shop question at the first buy of a trip (velista `0141`): the rule read
 * against what the device holds, and what each answer keeps.
 */
describe('BasketViewStore: the shop question', () => {
  const basket: readonly BasketRow[] = [
    onLists('l-1', 'Milk', ['l-groceries']),
  ];

  const OWN_SHOP: BasketShop = {
    id: 'loc-tejares',
    supermarketId: 'sm-mercadona',
    chain: { en: 'Mercadona', es: 'Mercadona' },
    label: null,
    address: 'Ronda de los Tejares 32',
    city: 'Córdoba',
    postalCode: '14008',
    inProfile: true,
  };

  afterEach(() => jest.useRealTimers());

  it('asks while no shop is chosen and nothing was answered', () => {
    expect(harness(basket).view.asksForShop()).toBe(true);
  });

  it('does not ask once a shop is chosen', () => {
    const harnessed = harness(basket);
    harnessed.view.setShop('loc-tejares');

    expect(harnessed.view.asksForShop()).toBe(false);
  });

  it('does not ask on a basket started at a shop', () => {
    const harnessed = harness(basket);
    harnessed.own.set(OWN_SHOP);

    expect(harnessed.view.asksForShop()).toBe(false);
  });

  it('keeps "No shop" for the trip, and asks again after it', () => {
    jest.useFakeTimers({ now: Date.UTC(2026, 9, 15, 10, 0, 0) });
    const harnessed = harness(basket);

    harnessed.view.answerShopForTrip();

    expect(harnessed.view.asksForShop()).toBe(false);
    jest.setSystemTime(Date.UTC(2026, 9, 15, 11, 59, 0));
    expect(harnessed.view.asksForShop()).toBe(false);
    jest.setSystemTime(Date.UTC(2026, 9, 15, 12, 0, 0));
    expect(harnessed.view.asksForShop()).toBe(true);
  });

  it('keeps the device flag with no end', () => {
    jest.useFakeTimers({ now: Date.UTC(2026, 9, 15, 10, 0, 0) });
    const harnessed = harness(basket);

    harnessed.view.neverAskShop();

    expect(harnessed.storage.get(StorageKeys.shopAskOff)).toBe('true');
    jest.setSystemTime(Date.UTC(2027, 9, 15, 10, 0, 0));
    expect(harnessed.view.asksForShop()).toBe(false);
  });

  it('keeps the trip answer beside the other properties of the record', () => {
    const harnessed = harness(basket);
    harnessed.view.setGrouping('category');

    harnessed.view.answerShopForTrip();

    const stored = JSON.parse(
      harnessed.storage.get(StorageKeys.basketView) ?? '{}'
    );
    expect(stored.grouping.value).toBe('category');
    expect(stored.shopAnswered.value).toBe(true);
  });
});
