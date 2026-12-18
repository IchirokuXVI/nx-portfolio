import {
  composeListGroups,
  keepSearchRanks,
  searchRanksOf,
  type GroupLineFacts,
  type ListGroupsInput,
} from './compose-list-groups';
import {
  DEFAULT_LIST_VIEW_STATE,
  NO_CATEGORY,
  type ListCategoryPick,
  type ListViewContext,
  type ListViewState,
} from './compose-list-view';
import { tripKey, type Trip, type TripRow } from './trips';

interface Row {
  readonly id: string;
  readonly content: string;
}

interface Seed extends Partial<GroupLineFacts> {
  readonly id: string;
  readonly content?: string;
  readonly category?: ListCategoryPick;
}

function trip(id: string, overrides: Partial<Trip> = {}): Trip {
  return {
    id,
    kind: 'BASKET',
    name: null,
    live: false,
    startedAt: new Date('2026-09-10T10:00:00.000Z'),
    lineCount: 1,
    boughtLineCount: 1,
    ...overrides,
  };
}

function tripRow(lineId: string, overrides: Partial<TripRow> = {}): TripRow {
  return {
    lineId,
    asked: 1,
    bought: 1,
    left: 0,
    outcome: 'BOUGHT',
    settledByUserId: null,
    ...overrides,
  };
}

function compose(
  seeds: readonly Seed[],
  options: {
    live?: readonly Trip[];
    past?: readonly Trip[];
    rows?: Readonly<Record<string, readonly TripRow[]>>;
    open?: readonly string[];
    tripsReady?: boolean;
    tripsLoading?: boolean;
    state?: Partial<ListViewState>;
    query?: string;
    due?: readonly string[];
    clearing?: readonly string[];
    searchRanks?: ReadonlyMap<string, number>;
  } = {}
) {
  const facts = new Map(
    seeds.map((seed) => [
      seed.id,
      {
        quantity: seed.quantity ?? 1,
        boughtCount: seed.boughtCount ?? 0,
        claimed: seed.claimed ?? false,
        rejected: seed.rejected ?? false,
      },
    ])
  );
  const input: ListGroupsInput<Row> = {
    lines: seeds.map((seed) => ({
      id: seed.id,
      content: seed.content ?? seed.id,
    })),
    factsOf: (lineId) => facts.get(lineId) ?? null,
    live: options.live ?? [],
    past: options.past ?? [],
    rowsOf: (key) => options.rows?.[key],
    tripsReady: options.tripsReady ?? true,
    tripsLoading: options.tripsLoading,
    openKeys: new Set(options.open ?? []),
    dueLineIds: options.due,
    clearingIds:
      options.clearing === undefined ? undefined : new Set(options.clearing),
    searchRanks: options.searchRanks,
  };
  const context: ListViewContext = {
    query: options.query ?? '',
    locale: 'en',
    categoriesOf: (lineId) => [
      seeds.find((seed) => seed.id === lineId)?.category ?? NO_CATEGORY,
    ],
    productNamesOf: () => [],
    categoryName: (categoryId) => categoryId,
  };

  return composeListGroups(
    input,
    { ...DEFAULT_LIST_VIEW_STATE, ...options.state },
    context
  );
}

function groups(view: ReturnType<typeof compose>) {
  if (view.kind !== 'groups') {
    throw new Error('expected groups');
  }
  return view;
}

const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id);

describe('composeListGroups (velista 0088)', () => {
  const live = trip('b-live', { live: true });
  const liveKey = tripKey(live);

  describe('To buy (test 2)', () => {
    it('draws a claimed line in its live trip once the rows have arrived', () => {
      const view = groups(
        compose([{ id: 'milk', claimed: true }, { id: 'bread' }], {
          live: [live],
          rows: { [liveKey]: [tripRow('milk', { left: 1, bought: 0 })] },
          open: [liveKey],
        })
      );

      expect(ids(view.toBuy)).toEqual(['bread']);
      expect(view.trips[0].rows?.map((joined) => joined.line.id)).toEqual([
        'milk',
      ]);
    });

    it('keeps a claimed line in To buy while its trip has no rows yet', () => {
      const view = groups(
        compose([{ id: 'milk', claimed: true }, { id: 'bread' }], {
          live: [live],
        })
      );

      expect(ids(view.toBuy)).toEqual(['milk', 'bread']);
      expect(view.trips[0].rows).toBeNull();
    });

    it('draws no zero line with no purchase, and a zero line with purchases in its trips once they loaded', () => {
      const view = groups(
        compose(
          [
            { id: 'saffron', quantity: 0, boughtCount: 0 },
            { id: 'eggs', quantity: 0, boughtCount: 3 },
            { id: 'bread', quantity: 2 },
          ],
          { past: [trip('s1', { kind: 'SESSION' })] }
        )
      );

      expect(ids(view.toBuy)).toEqual(['bread']);
    });
  });

  describe('a line at zero with purchases (velista 0095, test 8)', () => {
    const seeds = [
      { id: 'eggs', quantity: 0, boughtCount: 3 },
      { id: 'saffron', quantity: 0, boughtCount: 0 },
      { id: 'bread', quantity: 2 },
    ];

    it('is not drawn in To buy while the first heads read is out, and its due row stays (velista 0192, owner ruling)', () => {
      const view = groups(
        compose(
          [
            ...seeds,
            { id: 'rum', quantity: 0, boughtCount: 1, rejected: true },
          ],
          { tripsReady: false, tripsLoading: true, due: ['eggs'] }
        )
      );

      expect(ids(view.toBuy)).toEqual(['bread']);
      expect(ids(view.due)).toEqual(['eggs']);

      const notDue = groups(
        compose(seeds, { tripsReady: false, tripsLoading: true })
      );
      expect(ids(notDue.toBuy)).toEqual(['bread']);
    });

    it('keeps its trip rows while the first heads read is out (velista 0192, owner ruling)', () => {
      const past = trip('s1', { kind: 'SESSION' });
      const view = groups(
        compose(seeds, {
          past: [past],
          rows: {
            [tripKey(past)]: [tripRow('eggs', { left: 0, bought: 3 })],
          },
          open: [tripKey(past)],
          tripsReady: false,
          tripsLoading: true,
        })
      );

      expect(ids(view.toBuy)).toEqual(['bread']);
      expect(view.trips[0].rows?.map((joined) => joined.line.id)).toEqual([
        'eggs',
      ]);
    });

    it('stays last in To buy after the trips failed', () => {
      const view = groups(
        compose(seeds, {
          past: [trip('s1', { kind: 'SESSION' })],
          tripsReady: false,
        })
      );

      expect(ids(view.toBuy)).toEqual(['bread', 'eggs']);
    });

    it('stays last in To buy when the heads loaded and named no trip', () => {
      const view = groups(compose(seeds, { tripsReady: true }));

      expect(ids(view.toBuy)).toEqual(['bread', 'eggs']);
      expect(view.trips).toEqual([]);
    });

    it('leaves To buy and is not due once the heads loaded and named a trip', () => {
      const view = groups(
        compose(seeds, {
          past: [trip('s1', { kind: 'SESSION' })],
          tripsReady: true,
        })
      );

      expect(ids(view.toBuy)).toEqual(['bread']);
      expect(ids(view.due)).toEqual([]);
    });

    it('is drawn once, as due, when the list suggests it', () => {
      const view = groups(compose(seeds, { tripsReady: false, due: ['eggs'] }));

      expect(ids(view.toBuy)).toEqual(['bread']);
      expect(ids(view.due)).toEqual(['eggs']);
    });

    it('leaves the claimed rule as it was: a claimed line stays until its rows arrive', () => {
      const view = groups(
        compose([{ id: 'milk', claimed: true }], {
          live: [trip('b-live', { live: true })],
          tripsReady: false,
        })
      );

      expect(ids(view.toBuy)).toEqual(['milk']);
    });

    it('keeps rejected lines last of all', () => {
      const view = groups(
        compose([
          { id: 'rum', rejected: true },
          { id: 'eggs', quantity: 0, boughtCount: 2 },
          { id: 'bread' },
        ])
      );

      expect(ids(view.toBuy)).toEqual(['bread', 'eggs', 'rum']);
    });
  });

  describe('a line at 0 that was never bought (velista 0192)', () => {
    const seeds: Seed[] = [
      { id: 'saffron', content: 'Saffron', quantity: 0 },
      { id: 'note', content: 'Call the plumber', quantity: 0 },
      { id: 'bread', content: 'Bread', quantity: 2 },
    ];

    it('is not drawn at rest, with trips or without, ready or not', () => {
      for (const options of [
        {},
        { tripsReady: false },
        { past: [trip('s1', { kind: 'SESSION' })] },
      ]) {
        expect(ids(groups(compose(seeds, options)).toBuy)).toEqual(['bread']);
      }
    });

    it('is not drawn at rest when rejected either', () => {
      const view = groups(
        compose([...seeds, { id: 'rum', quantity: 0, rejected: true }])
      );

      expect(ids(view.toBuy)).toEqual(['bread']);
    });

    it('is not drawn below 0', () => {
      const view = groups(compose([{ id: 'odd', quantity: -1 }, ...seeds]));

      expect(ids(view.toBuy)).toEqual(['bread']);
    });

    it('is found by the search, at 0', () => {
      const view = compose(seeds, { query: 'saff' });

      expect(view.kind === 'flat' && ids(view.lines)).toEqual(['saffron']);
    });

    it('is drawn in To buy again once its amount is above 0', () => {
      const view = groups(
        compose([{ ...seeds[0], quantity: 1 }, seeds[1], seeds[2]])
      );

      expect(ids(view.toBuy)).toEqual(['saffron', 'bread']);
    });
  });

  describe('trips (test 3)', () => {
    it('lists live trips first, then past trips, each open only when its key is open', () => {
      const older = trip('b-live-old', { live: true });
      const past = trip('b-past');
      const view = groups(
        compose([{ id: 'bread' }], {
          live: [live, older],
          past: [past],
          open: [liveKey],
        })
      );

      expect(view.trips.map((group) => [group.trip.id, group.open])).toEqual([
        ['b-live', true],
        ['b-live-old', false],
        ['b-past', false],
      ]);
    });

    it('draws nothing under To buy when there is no history', () => {
      expect(groups(compose([{ id: 'bread' }])).trips).toEqual([]);
    });

    it('does not draw a row whose line is not held', () => {
      const past = trip('b-past');
      const view = groups(
        compose([{ id: 'bread' }], {
          past: [past],
          rows: { [tripKey(past)]: [tripRow('gone'), tripRow('bread')] },
        })
      );

      expect(view.trips[0].rows?.map((joined) => joined.line.id)).toEqual([
        'bread',
      ]);
    });
  });

  describe('search, A to Z and the category (tests 10 and 11)', () => {
    it('flattens the page while a query is active, reaching lines that live only in trips', () => {
      const view = compose(
        [
          { id: 'eggs', content: 'Eggs', quantity: 0, boughtCount: 4 },
          { id: 'bread', content: 'Bread' },
        ],
        { live: [live], query: 'egg' }
      );

      expect(view.kind).toBe('flat');
      expect(view.kind === 'flat' && ids(view.lines)).toEqual(['eggs']);
    });

    it('orders the rows inside a trip A to Z and leaves the trips in date order', () => {
      const newer = trip('b-new', { startedAt: new Date('2026-09-15') });
      const older = trip('b-old', { startedAt: new Date('2026-09-01') });
      const view = groups(
        compose(
          [
            { id: 'milk', content: 'Milk', quantity: 0, boughtCount: 1 },
            { id: 'apples', content: 'Apples', quantity: 0, boughtCount: 1 },
          ],
          {
            past: [newer, older],
            rows: {
              [tripKey(newer)]: [tripRow('milk'), tripRow('apples')],
              [tripKey(older)]: [tripRow('milk')],
            },
            state: { order: 'alpha' },
          }
        )
      );

      expect(view.trips.map((group) => group.trip.id)).toEqual([
        'b-new',
        'b-old',
      ]);
      expect(view.trips[0].rows?.map((joined) => joined.line.id)).toEqual([
        'apples',
        'milk',
      ]);
    });

    it('narrows To buy and the rows to a category, and hides a trip with no row in it', () => {
      const dairy = trip('b-dairy');
      const bakery = trip('b-bakery');
      const view = groups(
        compose(
          [
            { id: 'milk', category: 'milk' },
            { id: 'bread', category: 'freshly-baked-bread' },
            { id: 'cheese', category: 'milk', quantity: 0, boughtCount: 1 },
          ],
          {
            past: [dairy, bakery],
            rows: {
              [tripKey(dairy)]: [tripRow('cheese'), tripRow('bread')],
              [tripKey(bakery)]: [tripRow('bread')],
            },
            state: { view: 'category', category: 'milk' },
          }
        )
      );

      expect(view.category).toBe('milk');
      expect(ids(view.toBuy)).toEqual(['milk']);
      expect(view.trips.map((group) => group.trip.id)).toEqual(['b-dairy']);
      expect(view.trips[0].rows?.map((joined) => joined.line.id)).toEqual([
        'cheese',
      ]);
    });

    it('draws no trip under a category until its rows show a line in it', () => {
      const dairy = trip('b-dairy');
      const unread = trip('b-unread');
      const lines: Seed[] = [
        { id: 'cheese', category: 'milk', quantity: 0, boughtCount: 1 },
      ];
      const options = {
        past: [dairy, unread],
        rows: { [tripKey(dairy)]: [tripRow('cheese')] },
      };

      const filtered = groups(
        compose(lines, {
          ...options,
          state: { view: 'category', category: 'milk' },
        })
      );
      const unfiltered = groups(compose(lines, options));

      expect(filtered.trips.map((group) => group.trip.id)).toEqual(['b-dairy']);
      expect(unfiltered.trips.map((group) => group.trip.id)).toEqual([
        'b-dairy',
        'b-unread',
      ]);
    });
  });
});

describe('composeListGroups, the due lines (velista 0089)', () => {
  const bought = { quantity: 0, boughtCount: 3 };

  it('draws the due lines in the server order and says where the wanted lines end', () => {
    const view = groups(
      compose(
        [
          { id: 'bread' },
          { id: 'eggs', ...bought },
          { id: 'saffron', quantity: 0 },
          { id: 'coffee', ...bought },
        ],
        { due: ['coffee', 'eggs'] }
      )
    );

    expect(ids(view.due)).toEqual(['coffee', 'eggs']);
    expect(ids(view.toBuy)).toEqual(['bread']);
    expect(view.wantedCount).toBe(1);
  });

  it('leaves out a due line whose line is above zero or is not held (test 3)', () => {
    const view = groups(
      compose(
        [
          { id: 'eggs', quantity: 2, boughtCount: 3 },
          { id: 'coffee', ...bought },
        ],
        {
          due: ['eggs', 'gone', 'coffee'],
        }
      )
    );

    expect(ids(view.due)).toEqual(['coffee']);
  });

  it('leaves out a rejected or claimed line, and names a line once', () => {
    const view = groups(
      compose(
        [
          { id: 'eggs', ...bought, rejected: true },
          { id: 'milk', ...bought, claimed: true },
          { id: 'coffee', ...bought },
        ],
        { due: ['eggs', 'milk', 'coffee', 'coffee'] }
      )
    );

    expect(ids(view.due)).toEqual(['coffee']);
  });

  it('draws none during a search, or when nothing is due (test 4)', () => {
    const seeds = [{ id: 'bread' }, { id: 'eggs', ...bought }];

    expect(compose(seeds, { due: ['eggs'], query: 'egg' }).kind).toBe('flat');
    expect(groups(compose(seeds, { due: [] })).due).toEqual([]);
    expect(groups(compose(seeds)).due).toEqual([]);
  });

  it('keeps only the due lines of the category on view, in the server order (test 5)', () => {
    const view = groups(
      compose(
        [
          { id: 'yogurt', ...bought, category: 'milk', content: 'Yogurt' },
          {
            id: 'coffee',
            ...bought,
            category: 'ground-coffee',
            content: 'Coffee',
          },
          { id: 'butter', ...bought, category: 'milk', content: 'Butter' },
        ],
        {
          due: ['yogurt', 'coffee', 'butter'],
          state: { view: 'category', category: 'milk', order: 'alpha' },
        }
      )
    );

    expect(ids(view.due)).toEqual(['yogurt', 'butter']);
  });
});

describe('composeListGroups, a line being cleared (velista 0199)', () => {
  it('keeps the line in To buy where it was, at 0, while its write is out', () => {
    const view = groups(
      compose(
        [
          { id: 'bread', quantity: 2 },
          { id: 'milk', quantity: 0 },
          { id: 'eggs', quantity: 3 },
        ],
        { clearing: ['milk'] }
      )
    );

    expect(ids(view.toBuy)).toEqual(['bread', 'milk', 'eggs']);
    expect(view.wantedCount).toBe(3);
  });

  it('hides it again once it leaves the set', () => {
    const view = groups(
      compose(
        [
          { id: 'bread', quantity: 2 },
          { id: 'milk', quantity: 0 },
        ],
        { clearing: [] }
      )
    );

    expect(ids(view.toBuy)).toEqual(['bread']);
  });

  it('keeps it while the first heads read is out, and never draws it as a due line', () => {
    const view = groups(
      compose(
        [
          { id: 'bread', quantity: 2 },
          { id: 'milk', quantity: 0, boughtCount: 2 },
        ],
        { clearing: ['milk'], due: ['milk'], tripsLoading: true }
      )
    );

    expect(ids(view.toBuy)).toEqual(['bread', 'milk']);
    expect(ids(view.due)).toEqual([]);
  });
});

describe('composeListGroups, a search keeps its rows still (velista 0223, test 9)', () => {
  // The seeds arrive in today's list order, newest first, as the page sorts them.
  const taken = searchRanksOf(
    ['apples', 'avocado', 'almonds'].map((id) => ({ id, content: id }))
  );
  const flat = (view: ReturnType<typeof compose>) => {
    if (view.kind !== 'flat') {
      throw new Error('expected flat');
    }
    return ids(view.lines);
  };

  it('keeps a result at its rank when its joinedAt becomes the newest', () => {
    // almonds was raised from 0, so the list order now draws it first.
    const view = compose(
      [{ id: 'almonds' }, { id: 'apples' }, { id: 'avocado' }],
      { query: 'a', searchRanks: taken }
    );

    expect(flat(view)).toEqual(['apples', 'avocado', 'almonds']);
  });

  it('places a line that starts to match by the list order', () => {
    // anise joined after the words changed: the list order draws it first.
    const view = compose(
      [{ id: 'anise' }, { id: 'almonds' }, { id: 'apples' }, { id: 'avocado' }],
      { query: 'a', searchRanks: taken }
    );

    expect(flat(view)).toEqual(['anise', 'apples', 'avocado', 'almonds']);
  });

  it('orders the results by the list order with no snapshot', () => {
    const view = compose(
      [{ id: 'almonds' }, { id: 'apples' }, { id: 'avocado' }],
      { query: 'a' }
    );

    expect(flat(view)).toEqual(['almonds', 'apples', 'avocado']);
  });

  it('ignores the snapshot under A to Z and with no words', () => {
    const lines: Seed[] = [
      { id: 'almonds', content: 'Almonds' },
      { id: 'apples', content: 'Apples' },
      { id: 'avocado', content: 'Avocado' },
    ];
    const alpha = compose(lines, {
      query: 'a',
      searchRanks: taken,
      state: { order: 'alpha' },
    });
    const unsearched = groups(compose(lines, { searchRanks: taken }));

    expect(flat(alpha)).toEqual(['almonds', 'apples', 'avocado']);
    expect(ids(unsearched.toBuy)).toEqual(['almonds', 'apples', 'avocado']);
  });

  it('brings a line that stops matching and matches again back at its rank', () => {
    const lines = ['almonds', 'apples', 'avocado'].map((id) => ({
      id,
      content: id,
    }));

    expect(ids(keepSearchRanks(lines, taken))).toEqual([
      'apples',
      'avocado',
      'almonds',
    ]);
  });
});
