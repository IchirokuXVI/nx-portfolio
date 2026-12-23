import { signal, type Signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  ActivatedRoute,
  convertToParamMap,
  DefaultUrlSerializer,
  Router,
} from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorService,
  RokuTranslatorTestingModule,
} from '@portfolio/localization/rokutranslator-angular';
import {
  BasketStore,
  BasketViewStore,
  fakeCategoryStore,
  fakeGroupMembers,
  GatewayError,
  ItemNames,
  LINE_SERVICE,
  ListRowsStore,
  NetworkError,
  provideFakeCategoryStore,
  provideFakeGroupMembers,
  provideFakeShopSectionsStore,
  SessionStore,
  type FakeCategoryStore,
  type FakeGroupMembers,
} from '@portfolio/velista/data-access';
import {
  basketRowNamesakes,
  QUANTITY_REEL_IDLE_MS,
  QUANTITY_REEL_PX_PER_UNIT,
  QUANTITY_STEP_QUIET_MS,
  type Basket,
  type BasketListRef,
  type BasketListsEmptyReason,
  type BasketParticipant,
  type BasketPriceScope,
  type BasketProduct,
  type BasketProductList,
  type BasketProductLists,
  type BasketRow,
  type BasketRowEntry,
  type BasketRowResult,
  type CatalogItem,
  type LineSettlement,
  type Page,
  type ParticipantKind,
} from '@portfolio/velista/models';
import {
  provideFakeBrowserFacade,
  provideVelistaTesting,
  SheetNavigation,
  StorageKeys,
} from '@portfolio/velista/platform';
import { PieceField, QuantityStepper } from '@portfolio/velista/ui';
import { of } from 'rxjs';
import { HeldBuy } from '../held-buy';
import { RowJump } from '../row-jump';
import { SettleSheet } from './settle-sheet';

/**
 * The settle sheet's two additions from plan 0049: what happened to a line, and what a
 * settle could not reach.
 *
 * Both are questions about **who may be told what**, which is why almost every test
 * here states a reader and asserts on an absence. The sheet's settling itself is
 * covered by `basket-sheet-dismissal.spec.ts` and the store's own spec; nothing here
 * repeats it.
 */

const BASKET_ID = 'b4b1f0e2-1f5a-4c2e-9a4d-6f0e2b7c1d33';
const LINE_ID = 'c0ffee00-1111-4222-8333-444455556666';

function participant(
  id: string,
  kind: ParticipantKind,
  overrides: Partial<BasketParticipant> = {}
): BasketParticipant {
  return {
    id,
    kind,
    displayName: null,
    username: null,
    guestNumber: null,
    userId: null,
    joinedAt: null,
    lastSeenAt: null,
    shareLinkId: null,
    ...overrides,
  };
}

/**
 * A row two households ask for, which is the case the history is really about.
 *
 * Two flats both wanting milk are one row here with an entry each, so the history
 * has to ask both lines and merge the answers. A one entry row would pass a version
 * of this that asked only the first.
 */
function line(overrides: Partial<BasketRow> = {}): BasketRow {
  return {
    rowKey: LINE_ID,
    content: 'Milk',
    left: 4,
    bought: 0,
    asked: 4,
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
    entries: [entry('l1', 'zl1', 3), entry('l2', 'zl2', 1)],
    ...overrides,
  };
}

function entry(
  listId: string | null,
  lineId: string,
  left = 1,
  over: Partial<BasketRowEntry> = {}
): BasketRowEntry {
  return {
    lineId,
    listId,
    content: 'Milk',
    itemIds: [],
    favoriteItemId: null,
    canWrite: listId !== null,
    tripItemId: null,
    skipped: false,
    closed: false,
    act: null,
    left,
    bought: 0,
    asked: left,
    boughtElsewhere: 0,
    state: 'WANTED',
    awaitingApproval: false,
    demandEditable: true,
    categoryId: null,
    version: 1,
    ...over,
  };
}

function ref(listId: string, name: string): BasketListRef {
  return { listId, name, zoneId: 'z1', zoneName: 'Home' };
}

function settlement(overrides: Partial<LineSettlement> = {}): LineSettlement {
  return {
    id: 's1',
    lineId: 'zl1',
    listId: 'l1',
    itemId: null,
    outcome: 'BOUGHT',
    quantity: 2,
    settledByUserId: 'u-marc',
    settledAt: new Date('2026-08-21T10:00:00.000Z'),
    revertedAt: null,
    ...overrides,
  };
}

interface World {
  /**
   * The product records the app's `ItemNames` holds, for the products of a line
   * the basket read did not name (velista `0186`). None by default.
   */
  readonly records?: Signal<ReadonlyMap<string, CatalogItem>>;
  /** Who is reading. The owner unless a test says otherwise. */
  readonly meKind?: ParticipantKind;
  /**
   * The covered lists this reader was served, which is the whole of the
   * redaction since backend `0136`. Both by default; `[]` is a guest.
   */
  readonly served?: readonly BasketListRef[];
  readonly lines?: readonly BasketRow[];
  readonly participants?: readonly BasketParticipant[];
  /** The settlements each zone list line answers with, by line id. */
  readonly settlements?: Readonly<Record<string, readonly LineSettlement[]>>;
  /** Line ids whose settlement read is refused, as a lost `WRITE` would be. */
  readonly refuses?: readonly string[];
  /** What one page holds, so the paging test can ask for a second. */
  readonly pageSize?: number;
  /** The reader's own account name, or null for somebody with no name to give. */
  readonly ownName?: string | null;
  /** The products the lines name, for the pick pane (velista `0062`). */
  readonly products?: ReadonlyMap<string, BasketProduct>;
  /** The scopes those products' offers name, as the server described them. */
  readonly scopes?: ReadonlyMap<string, BasketPriceScope>;
  /**
   * Whether the **trip** is over, which is not the same as a finished line
   * (velista `0057`, section 6).
   *
   * A finished basket takes every control off this sheet at once, including the
   * ones a line with something still outstanding would otherwise offer.
   */
  readonly basketFinished?: boolean;
  /**
   * Which product somebody already said they got, by row key (velista `0092`,
   * section 5).
   *
   * In memory for the visit and stored nowhere, so a spec seeds it here rather
   * than through anything that outlives the page.
   */
  readonly chosen?: ReadonlyMap<string, string>;
  /** The shop the rows were read at, which the device chose (velista `0102`). */
  readonly readAt?: string;
  /**
   * What the read of the lists that could take the product answers (velista
   * `0139`, section 3): the lists, or null for a read that failed.
   */
  readonly productLists?: readonly BasketProductList[] | null;
  /**
   * What the read of the lists that could take a row with no product answers
   * (velista `0210`, backend `0280`), as {@link productLists} does.
   */
  readonly rowLists?: readonly BasketProductList[] | null;
  /** The server's reason for an empty answer of either read (backend `0280`). */
  readonly listsReason?: BasketListsEmptyReason;
  /**
   * Whether a buy here asks where the person is first (velista `0141`). Off by
   * default, as on a device that answered "Don't ask again", so every other test
   * here writes its buy at once.
   */
  readonly asks?: boolean;
  /**
   * A translator that echoes the values a sentence was given, for a test about
   * the numbers in it rather than about which sentence was chosen.
   */
  readonly echoValues?: boolean;
  /** The reader's language, `en` unless a test says otherwise (velista `0184`). */
  readonly locale?: string;
  /** The compact view of velista `0202`, in which the buys are reels (velista `0204`). */
  readonly compact?: boolean;
  /** The catalog's group reads, for Change product (velista `0211`). None by default. */
  readonly groupMembers?: FakeGroupMembers;
  /** Whether the page's list search is open under the sheet (`?search=1`). */
  readonly search?: boolean;
  /** The category names the basket read carried (velista `0226`). */
  readonly categoryNames?: ReadonlyMap<string, string>;
  /** The category tree, not read by default. */
  readonly categories?: FakeCategoryStore;
}

/** A read of the lists that could take a row, as the store answers it. */
function listsAnswer(
  lists: readonly BasketProductList[] | null | undefined,
  reason?: BasketListsEmptyReason
): BasketProductLists | null {
  if (lists === null) {
    return null;
  }
  const held = lists ?? [];
  return held.length === 0 && reason !== undefined
    ? { lists: held, reason }
    : { lists: held };
}

/** Every settlement read the sheet made, so a test can assert it asked both origins. */
const settlementReads: { lineId: string; cursor: string | null }[] = [];

function storeDouble(world: World) {
  const me = participant(
    'me',
    world.meKind ?? 'OWNER',
    world.meKind === 'GUEST'
      ? { guestNumber: 1 }
      : { userId: 'u-me', displayName: 'Ana' }
  );

  const served = world.served ?? [ref('l1', 'Weekly shop'), ref('l2', 'Flat')];
  const lists = signal(new Map(served.map((held) => [held.listId, held])));

  /**
   * The rows, with every list id this reader was not served dropped to null.
   *
   * The same gate `toBasket` applies, applied here for the same reason: a double
   * that handed the sheet a list id the basket never served would let a rename
   * field ship that the server refuses.
   */
  const rows = signal<readonly BasketRow[]>(
    (world.lines ?? [line()]).map((row) => ({
      ...row,
      entries: row.entries.map((held) =>
        held.listId !== null &&
        !served.some((ref) => ref.listId === held.listId)
          ? { ...held, listId: null }
          : held
      ),
    }))
  );
  const basket = signal<Basket | null>({
    id: BASKET_ID,
    kind: 'GENERATED',
    name: 'Saturday big shop',
    status: 'OPEN',
    createdAt: new Date('2026-08-21T09:00:00.000Z'),
    rows: rows(),
    lists: served,
    participants: world.participants ?? [me],
    me,
    products: world.products ?? new Map(),
    scopes: world.scopes ?? new Map(),
    shop: null,
    lockedShopId: null,
    readAt: world.readAt ?? null,
    progress: { done: 0, unavailable: 0, total: 1 },
    pending: 1,
  });

  /** The row a key addresses: by its own, then by any entry's line id. */
  const rowFor = (key: string): BasketRow | null =>
    rows().find((row) => row.rowKey === key) ??
    rows().find((row) => row.entries.some((held) => held.lineId === key)) ??
    null;

  /**
   * Which product was said to be got, for this visit (velista `0092`,
   * section 5).
   *
   * The double keeps the **real** rule rather than returning whatever was
   * chosen, because the rule is the thing three controls depend on: a choice
   * only counts while it is still one of the row's own options, and a row with
   * exactly one option needs no choice at all.
   */
  const itemIdFor = (key: string): string | undefined =>
    rowFor(key)?.productId ?? undefined;

  // The shop the rows are read at (velista `0102`), which a world may name.
  const readAt = signal<string | null>(world.readAt ?? null);

  return {
    readAt,
    shopRead: readAt,
    readAtShop: jest.fn((locationId: string | null) => {
      readAt.set(locationId);
      return Promise.resolve();
    }),
    itemIdFor,
    productLists: jest.fn(
      async (): Promise<BasketProductLists | null> =>
        listsAnswer(world.productLists, world.listsReason)
    ),
    rowLists: jest.fn(
      async (): Promise<BasketProductLists | null> =>
        listsAnswer(world.rowLists, world.listsReason)
    ),
    lineLeft: (result: BasketRowResult, lineId: string) =>
      !result.entries.some((held) => held.lineId === lineId),
    skip: jest.fn().mockResolvedValue(null),
    unskip: jest.fn().mockResolvedValue(null),
    setDemand: jest.fn().mockResolvedValue(null),
    setPieceEstimate: jest.fn().mockResolvedValue({ state: 'saved' }),
    addLine: jest.fn().mockResolvedValue(null),
    buyForList: jest.fn().mockResolvedValue(null),
    adding: signal(false),
    handedOver: signal(null),
    handOver: jest.fn(),
    basket,
    // How the sheet addresses its own basket since velista `0091`: off the store,
    // never off `paramMap`, which has no id under `shopping-lists/live`. The sheet
    // builds its dismissal and its own re-keyed URL from it.
    address: signal({ basketId: BASKET_ID }),
    state: signal('ready'),
    error: signal<unknown>(null),
    shareLink: signal(null),
    busyRows: signal(new Set<string>()),
    rows,
    lists,
    participants: signal(world.participants ?? [me]),
    me: signal(me),
    participantsById: signal(new Map([[me.id, me]])),
    categoryNames: signal<ReadonlyMap<string, string>>(
      world.categoryNames ?? new Map()
    ),
    namesakes() {
      return basketRowNamesakes(this.rows());
    },
    products: signal(world.products ?? new Map()),
    progress: signal({ done: 0, unavailable: 0, total: 1 }),
    pending: signal(1),
    present: signal([]),
    live: signal(true),
    revoked: signal(false),
    finished: signal(world.basketFinished ?? false),
    rowGone: signal(0),
    sayRowGone: jest.fn(),
    rowFor,
    open: jest.fn().mockResolvedValue(undefined),
    refresh: jest.fn().mockResolvedValue(undefined),
    settle: jest.fn().mockResolvedValue(null),
    revert: jest.fn().mockResolvedValue(null),
    setLeft: jest.fn().mockResolvedValue(null),
    // A rename that lands in place, renaming the held row as the store would.
    renameRow: jest.fn(
      async (
        rowKey: string,
        body: { content: string }
      ): Promise<BasketRowResult | null> => {
        const held = rowFor(rowKey) ?? line();
        const renamed = {
          ...held,
          content: body.content,
          entries: held.entries.map((one) => ({
            ...one,
            content: body.content,
          })),
        };
        rows.set(
          rows().map((row) => (row.rowKey === held.rowKey ? renamed : row))
        );
        return { entries: renamed.entries, skippedCount: 0 };
      }
    ),
    suggest: jest.fn().mockResolvedValue([]),
    loadShareLink: jest.fn().mockResolvedValue(undefined),
    share: jest.fn().mockResolvedValue(null),
    revokeLink: jest.fn().mockResolvedValue(undefined),
    removeParticipant: jest.fn().mockResolvedValue(undefined),
  };
}

async function render(world: World = {}) {
  TestBed.resetTestingModule();
  settlementReads.length = 0;

  const store = storeDouble(world);

  const lineService = {
    listSettlements: async (
      lineId: string,
      options?: { cursor?: string }
    ): Promise<Page<LineSettlement>> => {
      settlementReads.push({ lineId, cursor: options?.cursor ?? null });

      if (world.refuses?.includes(lineId)) {
        throw new Error('forbidden');
      }

      const all = world.settlements?.[lineId] ?? [];
      const size = world.pageSize;
      if (size === undefined) {
        return { items: all, nextCursor: null };
      }

      const from = options?.cursor === undefined ? 0 : Number(options.cursor);
      const next = from + size;
      return {
        items: all.slice(from, next),
        nextCursor: next < all.length ? String(next) : null,
      };
    },
  };

  const pageMap = convertToParamMap({ basketId: BASKET_ID });
  const sheetMap = convertToParamMap({ rowKey: LINE_ID });

  await TestBed.configureTestingModule({
    imports: [SettleSheet, RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideVelistaTesting({ basePath: '/velista' }),
      { provide: BasketStore, useValue: store },
      // The real one, as the filter sheet spec uses it: it reads the faked
      // `BasketStore` above and a `BrowserFacade` `provideVelistaTesting` already
      // supplies. The sheet asks it one thing, which shop the screen is pricing
      // at, and the honest answer for a spec that has not chosen one is its own.
      BasketViewStore,
      provideFakeBrowserFacade(
        new Map([
          ...(world.asks ? [] : [[StorageKeys.shopAskOff, 'true'] as const]),
          ...(world.compact
            ? [
                [
                  StorageKeys.listRows,
                  JSON.stringify({ version: 2, layout: 'compact' }),
                ] as const,
              ]
            : []),
        ])
      ),
      // The view the entries draw by (velista `0204`), read off the fake above.
      ListRowsStore,
      // The buy the shop question holds, which the basket page provides.
      HeldBuy,
      RowJump,
      provideFakeCategoryStore(world.categories),
      provideFakeShopSectionsStore(),
      provideFakeGroupMembers(world.groupMembers ?? fakeGroupMembers()),
      {
        provide: ItemNames,
        useValue: {
          nameOf: (itemId: string) => world.records?.().get(itemId) ?? null,
        },
      },
      { provide: LINE_SERVICE, useValue: lineService },
      // The reader's own account name, which the sheet uses for their own row in the
      // history and for the caption on a finished line (plan 0052, section 2.1).
      {
        provide: SessionStore,
        useValue: { username: signal(world.ownName ?? 'Ana') },
      },
      {
        provide: SheetNavigation,
        useValue: {
          dismiss: jest.fn().mockResolvedValue(undefined),
          leaveTo: jest.fn().mockResolvedValue(undefined),
        },
      },
      {
        provide: Router,
        useValue: {
          navigate: jest.fn().mockResolvedValue(true),
          navigateByUrl: jest.fn().mockResolvedValue(true),
          parseUrl: (url: string) => new DefaultUrlSerializer().parse(url),
        },
      },
      {
        provide: RokuLocaleStore,
        useValue: { locale: signal(world.locale ?? 'en') },
      },
      // Listed after the testing module's own, which is what makes it win.
      ...(world.echoValues === true
        ? [
            {
              provide: RokuTranslatorService,
              useValue: {
                loaded: signal(true),
                locale: signal(world.locale ?? 'en'),
                getLocale: () => world.locale ?? 'en',
                t: (
                  key: string,
                  _ns?: string,
                  _l?: string,
                  values?: unknown
                ) =>
                  values === undefined
                    ? key
                    : `${key}:${JSON.stringify(values)}`,
              },
            },
          ]
        : []),
      {
        provide: ActivatedRoute,
        useValue: {
          paramMap: of(sheetMap),
          snapshot: {
            paramMap: sheetMap,
            queryParamMap: convertToParamMap(
              world.search ? { search: '1' } : {}
            ),
            parent: { paramMap: pageMap, parent: null },
          },
          parent: {
            paramMap: of(pageMap),
            snapshot: { paramMap: pageMap, parent: null },
            parent: null,
          },
        },
      },
    ],
  }).compileComponents();

  const fixture = TestBed.createComponent(SettleSheet);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();

  return {
    fixture,
    store,
    held: TestBed.inject(HeldBuy),
    sheets: TestBed.inject(SheetNavigation) as unknown as {
      dismiss: jest.Mock;
      leaveTo: jest.Mock;
    },
  };
}

const text = (fixture: ComponentFixture<SettleSheet>) =>
  (fixture.nativeElement as HTMLElement).textContent ?? '';

/**
 * Every URL the sheet has dismissed to, in order.
 *
 * Read off `SheetNavigation`'s double rather than off the router: dismissing is a
 * pop when the sheet was opened over a page and a replace when it was not, and
 * which of the two happened is that class's business rather than this sheet's.
 */
const dismissedTo = (): string[] =>
  (
    TestBed.inject(SheetNavigation).dismiss as unknown as jest.Mock
  ).mock.calls.map(([url]) => url as string);

/** Open the history pane the way the control on the settle pane does. */
async function openHistory(fixture: ComponentFixture<SettleSheet>) {
  (fixture.nativeElement as HTMLElement)
    .querySelector<HTMLButtonElement>('.link')
    ?.click();
  await fixture.whenStable();
  fixture.detectChanges();
}

/**
 * Step one of the entries pane's steppers to a new amount and let the sheet send
 * it, as a typed amount is sent (velista `0190`). `scope` is empty for the lists
 * that ask and `.others` for the lists that do not ask yet.
 *
 * Through the stepper's own output, and the sheet's runs flushed rather than the
 * wait run out, so these specs say what the sheet writes and leave the wait to
 * the specs of the wait below.
 */
async function commitAmount(
  fixture: ComponentFixture<SettleSheet>,
  scope: '' | '.others',
  change: { from: number; to: number },
  index = 0
) {
  const steppers = fixture.debugElement.queryAll(
    By.css(`${scope} lib-quantity-stepper.ask-amount`.trim())
  );
  (steppers[index].componentInstance as QuantityStepper).stepped.emit({
    ...change,
    repeat: false,
  });
  sendWaiting(fixture);
  await fixture.whenStable();
  fixture.detectChanges();
}

/** Send every run the sheet holds open, as its quiet beat would. */
function sendWaiting(fixture: ComponentFixture<SettleSheet>): void {
  for (const runs of [
    fixture.componentInstance['buyRuns'],
    fixture.componentInstance['otherRuns'],
  ]) {
    for (const key of [...runs.pending().keys()]) {
      runs.flush(key);
    }
  }
}

/** Press the primary button, "Got all N", which buys everything left. */
async function gotOne(fixture: ComponentFixture<SettleSheet>) {
  (fixture.nativeElement as HTMLElement)
    .querySelector<HTMLButtonElement>('.actions .primary')
    ?.click();
  await fixture.whenStable();
  fixture.detectChanges();
}

/** Press "They had none", which every reader who may settle is offered. */
async function pressNone(fixture: ComponentFixture<SettleSheet>) {
  [
    ...(
      fixture.nativeElement as HTMLElement
    ).querySelectorAll<HTMLButtonElement>('.actions button'),
  ]
    .find((button) => (button.textContent ?? '').includes('basket.settle.none'))
    ?.click();
  await fixture.whenStable();
  fixture.detectChanges();
}

describe('SettleSheet: what happened to this line', () => {
  describe('who is offered it', () => {
    it('offers it to the owner', async () => {
      const { fixture } = await render({ meKind: 'OWNER' });

      expect(fixture.nativeElement.querySelector('.link')).not.toBeNull();
      expect(text(fixture)).toContain('basket.history.open');
    });

    it('offers it to a registered participant who passes the rule', async () => {
      const { fixture } = await render({
        meKind: 'REGISTERED',
        served: [ref('l1', 'Weekly shop'), ref('l2', 'Flat')],
      });

      expect(fixture.nativeElement.querySelector('.link')).not.toBeNull();
    });

    /**
     * A guest has no account to authenticate the read with, and a settlement is zone
     * data. A control you may not use is not drawn (`0030`), so the way in is absent
     * rather than disabled.
     */
    it('does not offer it to a guest', async () => {
      const { fixture } = await render({
        meKind: 'GUEST',
        served: [],
      });

      expect(fixture.nativeElement.querySelector('.link')).toBeNull();
      expect(text(fixture)).not.toContain('basket.history.open');
    });

    /**
     * Privilege is checked per request and never cached at join (backend `0051`),
     * and the basket's served list refs are the server's answer on the most recent
     * read. Losing `WRITE` therefore takes the ref away, and the entry that named
     * that list comes back naming none: the control goes with it.
     */
    it('takes it away from a participant who has lost WRITE', async () => {
      const { fixture, store } = await render({
        meKind: 'REGISTERED',
        served: [ref('l1', 'Weekly shop'), ref('l2', 'Flat')],
      });

      expect(fixture.nativeElement.querySelector('.link')).not.toBeNull();

      // The next basket read, as the server would answer it for a reader who no
      // longer writes either list.
      store.lists.set(new Map());
      store.rows.set([
        line({ entries: [entry(null, 'zl1', 3), entry(null, 'zl2', 1)] }),
      ]);
      fixture.detectChanges();

      expect(fixture.nativeElement.querySelector('.link')).toBeNull();
    });
  });

  describe('what it draws', () => {
    it('asks every origin of the line and merges the answers, newest first', async () => {
      const { fixture } = await render({
        participants: [
          participant('me', 'OWNER', { userId: 'u-me', displayName: 'Ana' }),
          participant('p2', 'REGISTERED', {
            userId: 'u-marc',
            displayName: 'Marc',
          }),
        ],
        settlements: {
          zl1: [
            settlement({
              id: 's-old',
              settledAt: new Date('2026-08-20T10:00:00.000Z'),
            }),
          ],
          zl2: [
            settlement({
              id: 's-new',
              lineId: 'zl2',
              listId: 'l2',
              settledAt: new Date('2026-08-22T10:00:00.000Z'),
            }),
          ],
        },
      });

      await openHistory(fixture);

      expect(settlementReads.map((read) => read.lineId).sort()).toEqual([
        'zl1',
        'zl2',
      ]);
      // Interleaved by time, which is the order somebody actually shopped in, rather
      // than one origin's whole history and then the other's.
      expect(
        fixture.componentInstance['history']().map(
          (held: { id: string }) => held.id
        )
      ).toEqual(['s-new', 's-old']);
    });

    it('names the person from the basket s participants', async () => {
      const { fixture } = await render({
        participants: [
          participant('me', 'OWNER', { userId: 'u-me', displayName: 'Ana' }),
          participant('p2', 'REGISTERED', {
            userId: 'u-marc',
            displayName: 'Marc',
          }),
        ],
        settlements: { zl1: [settlement()], zl2: [] },
      });

      await openHistory(fixture);

      const [row] = fixture.componentInstance['history']();
      expect(row.who).toBe('Marc');
      expect(row.mine).toBe(false);
    });

    /**
     * A settle made from a shared basket by a guest carries no user id at all (backend
     * `0051`), and the row draws the neutral phrase for it. That is not a failure to
     * resolve a name: the person genuinely has no account to be named by.
     */
    it('says somebody rather than an id when the settle carries no user', async () => {
      const { fixture } = await render({
        settlements: {
          zl1: [settlement({ settledByUserId: null })],
          zl2: [],
        },
      });

      await openHistory(fixture);

      // On the row and not in the rendered text: the testing translator does not
      // interpolate, so `{{who}}` never reaches the DOM to be asserted on. `who: null`
      // is what makes the template choose the neutral phrase.
      expect(fixture.componentInstance['history']()[0].who).toBeNull();
      expect(fixture.componentInstance['history']()[0].mine).toBe(false);
    });

    /**
     * "They had none" is a different sentence from "got 2" and not a quantity of zero:
     * `NOT_AVAILABLE` closes the outstanding amount without buying anything, so a row
     * drawn as a purchase would report one that never happened.
     */
    it('draws a shop that had none as its own sentence', async () => {
      const { fixture } = await render({
        settlements: {
          zl1: [settlement({ outcome: 'NOT_AVAILABLE', quantity: 0 })],
          zl2: [],
        },
      });

      await openHistory(fixture);

      expect(text(fixture)).toContain('basket.history.none');
      expect(text(fixture)).not.toContain('basket.history.bought');
    });

    it('prices a row by what one price bought, and says the extra (velista 0184)', async () => {
      const { fixture } = await render({
        settlements: {
          zl1: [
            settlement({
              quantity: 1500,
              unit: 'GRAM',
              estimated: false,
              unitPriceCents: 139,
              currency: 'EUR',
              paidFor: 750,
              applied: 1000,
            }),
          ],
          zl2: [],
        },
      });

      await openHistory(fixture);

      const [row] = fixture.componentInstance['history']();
      expect(row.price).toContain('2.78');
      expect(row.estimated).toBe(false);
      expect(row.unitPrice).toContain('1.85');
      expect(row.over).toBe(500);
    });

    it('says so when the line has had nothing happen to it', async () => {
      const { fixture } = await render({ settlements: { zl1: [], zl2: [] } });

      await openHistory(fixture);

      expect(text(fixture)).toContain('basket.history.empty');
    });

    /**
     * A history silently missing one shop's purchases is worse than one that says it
     * could not load: the whole reason to open it is to reconcile two people's trips.
     * This is also the shape of a 403 on the request after `WRITE` is lost.
     */
    it('fails the pane rather than drawing half a history', async () => {
      const { fixture } = await render({
        settlements: { zl1: [settlement()] },
        refuses: ['zl2'],
      });

      await openHistory(fixture);

      expect(text(fixture)).toContain('basket.history.failed');
      expect(fixture.componentInstance['history']()).toHaveLength(0);
    });

    it('follows each origin s cursor when asked for more', async () => {
      const { fixture } = await render({
        pageSize: 1,
        settlements: {
          zl1: [settlement({ id: 's1' }), settlement({ id: 's2' })],
          zl2: [],
        },
      });

      await openHistory(fixture);
      expect(fixture.componentInstance['history']()).toHaveLength(1);
      expect(fixture.componentInstance['historyHasMore']()).toBe(true);

      fixture.componentInstance['moreHistory']();
      await fixture.whenStable();

      expect(fixture.componentInstance['history']()).toHaveLength(2);
      // Only the origin that still had a cursor is asked again: `zl2` answered
      // everything it had on the first page.
      expect(settlementReads.filter((read) => read.cursor !== null)).toEqual([
        { lineId: 'zl1', cursor: '1' },
      ]);
    });
  });
});

/**
 * What a write could not reach (velista `0090`).
 *
 * **The names are gone with the rule that produced them.** A settle used to skip an
 * origin whose access had gone, and the gateway composed a named report for a reader
 * entitled to it; coverage is recomputed on every request now, so there is no
 * `ACCESS_GONE` skip left to report (backend `0130`, section 5).
 *
 * What can still be skipped is an entry whose **line was deleted** since the
 * purchase, which has no units to put back. That is a count and not a household:
 * naming it would name a list that is not there.
 */
describe('SettleSheet: what a write could not reach', () => {
  async function settleWith(
    result: BasketRowResult,
    world: World = {}
  ): Promise<ComponentFixture<SettleSheet>> {
    const { fixture, store } = await render(world);
    store.settle.mockResolvedValue(result);

    await pressNone(fixture);

    return fixture;
  }

  function result(skippedCount: number): BasketRowResult {
    return { entries: line().entries, skippedCount };
  }

  const missed = (fixture: ComponentFixture<SettleSheet>) =>
    (fixture.nativeElement as HTMLElement).querySelector('.missed')
      ?.textContent ?? '';

  it('says how many entries it could not reach', async () => {
    const fixture = await settleWith(result(2));

    expect(missed(fixture)).toContain('basket.settle.missed');
  });

  /**
   * A guest is told the same sentence as the owner, because the fact is the
   * actor's business: something they did not do landed.
   */
  it('says the same thing to a guest', async () => {
    const fixture = await settleWith(result(1), {
      meKind: 'GUEST',
      served: [],
    });

    expect(missed(fixture)).toContain('basket.settle.missed');
  });

  /**
   * Nothing to report, so the sheet gets out of the way: the person is in a shop
   * and the next row is what they want to see.
   */
  it('closes without a word when nothing was missed', async () => {
    const fixture = await settleWith(result(0));

    expect(missed(fixture)).toBe('');
    expect(dismissedTo()).toHaveLength(1);
  });

  /** A missed entry is told after the primary button too. */
  it('says it after "Got all" too', async () => {
    const { fixture, store } = await render();
    store.settle.mockResolvedValue(result(1));

    await gotOne(fixture);

    expect(missed(fixture)).toContain('basket.settle.missed');
  });
});

describe('SettleSheet: a line with nothing left to settle', () => {
  /** A line settled up to its asked quantity, by somebody, in a shop that had it. */
  const done = (overrides: Partial<BasketRow> = {}) =>
    line({
      bought: 4,
      left: 0,
      asked: 4,
      state: 'DONE',
      touchedBy: 'me',
      ...overrides,
    });

  const control = (fixture: ComponentFixture<SettleSheet>, selector: string) =>
    (fixture.nativeElement as HTMLElement).querySelector(selector);

  it('offers no settle target at all', async () => {
    const { fixture } = await render({ lines: [done()] });

    // Both of the reported controls, gone. Not disabled: a control you may not use is
    // not drawn (`0030`), and a dimmed "Got all 0" would still be a wrong sentence.
    //
    // `:not(.lists)` because velista `0055` and `0056` added a second group with the
    // same layout class, and it is drawn over a finished line **on purpose**: sending
    // a line that was already bought puts what happened onto a household's list, and
    // raising a finished line's contribution is a correction of the record rather
    // than a purchase. What this assertion is about is the settle targets, so it says
    // so rather than counting every group on the pane.
    // The one group left is They had none over a buy, whoever made it (velista
    // `0211`, target state 9), which takes the buy back and closes the row.
    const groups = (fixture.nativeElement as HTMLElement).querySelectorAll(
      '.actions:not(.lists)'
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].textContent).toContain('basket.settle.none');
    expect(control(fixture, '.primary')).toBeNull();
  });

  it('says what happened instead of how many are outstanding', async () => {
    // "0 outstanding" is true and answers the wrong question: somebody opened a
    // finished line to see what they bought.
    const { fixture } = await render({ lines: [done()] });

    expect(control(fixture, '.outstanding')).toBeNull();
    expect(control(fixture, '.happened')?.textContent).toContain(
      'basket.touched.got'
    );
  });

  it('draws the same sentence the row does, so the two cannot disagree', async () => {
    // `touchedCaption` composes both. A shop that had none is a different sentence
    // from a purchase, because `NOT_AVAILABLE` closes the outstanding amount without
    // buying anything.
    const { fixture } = await render({
      lines: [done({ state: 'NOT_AVAILABLE' })],
    });

    expect(control(fixture, '.happened')?.textContent).toContain(
      'basket.touched.none'
    );
  });

  it('keeps the settle targets on a line that still has something outstanding', async () => {
    // The guard is on the numbers and not on the sheet: an ordinary line is untouched
    // by any of this.
    const { fixture } = await render({
      lines: [line({ bought: 1, left: 3, asked: 4, state: 'PARTLY' })],
    });

    expect(control(fixture, '.actions')?.textContent).toContain(
      'basket.settle.none'
    );
  });
});

/**
 * The sheet over a trip that is finished (velista `0057`, section 6).
 *
 * A different fact from the section above, which is about one line: this takes the
 * controls off **every** line at once, the ones nobody settled included. What stays
 * is everything the sheet says, the settlement history among it, because a finished
 * basket is the receipt for a trip somebody took.
 */
describe('SettleSheet: the trip is finished', () => {
  const control = (fixture: ComponentFixture<SettleSheet>, selector: string) =>
    (fixture.nativeElement as HTMLElement).querySelector(selector);

  it('offers no settle target on a line with everything outstanding', async () => {
    // The case a line-level check misses: nothing has been settled here, so the
    // sheet's own `finished` says draw the buttons, and the basket says no.
    const { fixture } = await render({
      lines: [line({ bought: 0, left: 4, asked: 4, state: 'PARTLY' })],
      basketFinished: true,
    });

    expect(control(fixture, '.actions:not(.lists)')).toBeNull();
    expect(control(fixture, '.primary')).toBeNull();
  });

  it('offers no "Got all" on a product row either', async () => {
    const { fixture } = await render({
      lines: [line({ productId: 'item-1' })],
      basketFinished: true,
    });

    expect(control(fixture, '.primary')).toBeNull();
    expect(control(fixture, '.disclosure')).toBeNull();
  });

  it('keeps the entries pane and takes its steppers off', async () => {
    // Velista `0073`, as `0090` left it. A finished basket is the receipt for a
    // trip somebody took, so what the pane **says** is exactly what a reader opens
    // it for; every write behind it is refused by the server, so no control is
    // drawn (`0030`).
    const { fixture } = await render({ basketFinished: true });

    expect(control(fixture, 'lib-row-entries')).not.toBeNull();
    expect(
      fixture.debugElement.queryAll(By.directive(QuantityStepper))
    ).toHaveLength(0);
  });

  it('still offers the history, which is what a receipt is read for', async () => {
    const { fixture } = await render({
      lines: [
        line({ bought: 4, left: 0, asked: 4, state: 'DONE', touchedBy: 'me' }),
      ],
      basketFinished: true,
    });

    expect(control(fixture, '.link')).not.toBeNull();
  });
});

/**
 * Plan 0052, section 7.2: the failure gets a sentence.
 *
 * One sentence used to be drawn for every failure the screen can suffer,
 * so the backend said something specific and the screen said "That did not save."
 */
describe('SettleSheet: what a failure says', () => {
  async function failWith(error: unknown) {
    const { fixture, store } = await render();
    store.error.set(error);
    store.settle.mockResolvedValue(null);

    await pressNone(fixture);

    return fixture;
  }

  it('says the line is already finished on a conflict', async () => {
    // Two people work one list in a shop, so somebody else finishing a line between
    // the sheet opening and the tap landing is the ordinary case (luna `0054`,
    // section 4).
    const fixture = await failWith(
      new GatewayError({ code: 'conflict', status: 409, correlationId: 'r1' })
    );

    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.failed')
        ?.textContent
    ).toContain('basket.error.alreadyFinished');
  });

  it('does not give every failure the generic sentence', async () => {
    const fixture = await failWith(
      new GatewayError({ code: 'forbidden', status: 403, correlationId: 'r2' })
    );

    const said =
      (fixture.nativeElement as HTMLElement).querySelector('.failed')
        ?.textContent ?? '';
    expect(said).toContain('basket.error.accessChanged');
    expect(said).not.toContain('basket.error.failed');
  });

  it('puts the correlation id beside a sentence that has one', async () => {
    // The reference is a string somebody may have to quote, so it is drawn rather
    // than only logged.
    //
    // Asserted on the value the template is handed and on the presence of the element
    // that draws it, never on the rendered string: the testing translator echoes keys
    // without interpolating, so `{{correlationId}}` never reaches the text here.
    const fixture = await failWith(
      new GatewayError({ code: 'internal', status: 500, correlationId: 'r3' })
    );

    expect(fixture.componentInstance['correlationId']()).toBe('r3');
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.reference')
        ?.textContent
    ).toContain('basket.error.reference');
  });

  it('says nothing before anything has failed', async () => {
    const { fixture } = await render();

    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.failed')
    ).toBeNull();
  });
});

/**
 * Plan 0052, section 8: a reverted settlement stays in the history, marked.
 *
 * Luna `0054` does not delete the settlements a reopen undoes, because a settlement is
 * an append (`0047` section 3). It marks them and keeps serving them, and the whole
 * reason to open this pane is to reconcile two people's trips: a purchase that was
 * taken back is part of that, and a gap where one was is not.
 */
describe('SettleSheet: a settlement that was taken back', () => {
  async function history(rows: readonly LineSettlement[]) {
    const { fixture } = await render({
      settlements: { zl1: rows, zl2: [] },
    });

    fixture.componentInstance['openPane']('history');
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  it('keeps the row rather than dropping it', async () => {
    const fixture = await history([
      settlement({
        id: 's1',
        revertedAt: new Date('2026-08-21T11:00:00.000Z'),
      }),
    ]);

    expect(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.history-row')
    ).toHaveLength(1);
  });

  it('qualifies it quietly, and still says what happened', async () => {
    // Never a strikethrough: that reads as deleted, and this settle was not deleted.
    // It happened, and somebody undid it, which is a different fact.
    const fixture = await history([
      settlement({
        id: 's1',
        revertedAt: new Date('2026-08-21T11:00:00.000Z'),
      }),
    ]);

    const row = (fixture.nativeElement as HTMLElement).querySelector(
      '.history-row'
    );
    expect(row?.querySelector('.history-reverted')?.textContent).toContain(
      'basket.history.reverted'
    );
    expect(row?.querySelector('.history-what')?.textContent).toContain(
      'basket.history.bought'
    );
  });

  it('leaves a settlement that still stands unmarked', async () => {
    const fixture = await history([settlement({ id: 's1' })]);

    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.history-reverted')
    ).toBeNull();
  });
});

/**
 * The steppers on the entries pane, and the sheet around them (velista `0190`).
 *
 * There is no "Got some" on this sheet. Each list's amount is saved once the
 * presses stop, with no confirmation, and a write **leaves the sheet open**,
 * because somebody adjusting a number wants to see where it landed. The buttons
 * that close the line ("They had none") still close the sheet.
 */
describe('SettleSheet: the buttons, and what each list bought (velista 0201)', () => {
  function landed(): BasketRowResult {
    return { entries: line().entries, skippedCount: 0 };
  }

  /** The steppers of the lists that ask, as components, in order. */
  const steppers = (fixture: ComponentFixture<SettleSheet>) =>
    fixture.debugElement
      .queryAll(By.css('lib-quantity-stepper.ask-amount'))
      .filter((held) => held.nativeElement.closest('.others') === null)
      .map((held) => held.componentInstance as QuantityStepper);

  const asks = (fixture: ComponentFixture<SettleSheet>) =>
    [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll('.row-ask'),
    ].map((node) => node.textContent?.trim());

  it('offers "Got all" first, and no "Got some"', async () => {
    const { fixture } = await render();

    expect(
      (fixture.nativeElement as HTMLElement)
        .querySelector('.actions .primary')
        ?.textContent?.trim()
    ).toBe('basket.sheet.gotAll');
    expect(text(fixture)).not.toContain('basket.settle.some');
  });

  it('still closes on "They had none"', async () => {
    const { fixture, store } = await render();
    store.settle.mockResolvedValue(landed());

    await pressNone(fixture);

    expect(dismissedTo()).toHaveLength(1);
  });

  it('heads the lists "What you bought", each stepper at what was bought (target state 8)', async () => {
    const { fixture } = await render({
      lines: [
        line({
          entries: [
            entry('l1', 'zl1', 1, { bought: 2, asked: 3 }),
            entry('l2', 'zl2', 1),
          ],
        }),
      ],
    });

    expect(text(fixture)).toContain('basket.entries.heading');
    expect(steppers(fixture).map((held) => held.value())).toEqual([2, 0]);
    expect(asks(fixture)).toEqual(['· 3', '· 1']);
  });

  it('settles a run up on that line alone: its difference, from its left, no allocations (spec 1)', async () => {
    const { fixture, store } = await render();
    store.settle.mockResolvedValue(landed());

    await commitAmount(fixture, '', { from: 0, to: 2 });

    expect(store.settle).toHaveBeenCalledTimes(1);
    const [rowKey, body, lineId] = store.settle.mock.calls[0];
    expect(rowKey).toBe(LINE_ID);
    expect(lineId).toBe('zl1');
    expect(body).toMatchObject({ outcome: 'BOUGHT', quantity: 2, from: 3 });
    expect(body).not.toHaveProperty('allocations');
    expect(store.setDemand).not.toHaveBeenCalled();
    expect(dismissedTo()).toEqual([]);
  });

  it('reverts a run down on that line alone, from its bought (spec 1)', async () => {
    const { fixture, store } = await render({
      lines: [
        line({
          entries: [
            entry('l1', 'zl1', 1, { bought: 2, asked: 3 }),
            entry('l2', 'zl2', 1),
          ],
        }),
      ],
    });
    store.revert.mockResolvedValue(landed());

    await commitAmount(fixture, '', { from: 2, to: 1 });

    expect(store.revert).toHaveBeenCalledWith(
      LINE_ID,
      { target: 'UNITS', units: 1, from: 2 },
      'zl1'
    );
    expect(store.settle).not.toHaveBeenCalled();
    expect(store.setDemand).not.toHaveBeenCalled();
  });

  it('steps a list that was not served too, because a buy is the basket’s act (target state 4)', async () => {
    const { fixture, store } = await render({ served: [ref('l1', 'Weekly')] });
    store.settle.mockResolvedValue(landed());

    expect(steppers(fixture)).toHaveLength(2);
    await commitAmount(fixture, '', { from: 0, to: 1 }, 1);

    expect(store.settle.mock.calls[0][2]).toBe('zl2');
  });

  it('keeps the ask of the answer: "· 3" and amber at 4, "· 3" and green back at 3 (specs 7 and 10)', async () => {
    const { fixture, store } = await render();
    store.settle.mockImplementation(async () => {
      const entries = [
        entry('l1', 'zl1', 0, { bought: 4, asked: 3 }),
        entry('l2', 'zl2', 1),
      ];
      store.rows.set([line({ left: 1, bought: 4, asked: 4, entries })]);
      return { entries, skippedCount: 0 };
    });
    store.revert.mockImplementation(async () => {
      const entries = [
        entry('l1', 'zl1', 0, { bought: 3, asked: 3 }),
        entry('l2', 'zl2', 1),
      ];
      store.rows.set([line({ left: 1, bought: 3, asked: 4, entries })]);
      return { entries, skippedCount: 0 };
    });

    await commitAmount(fixture, '', { from: 0, to: 4 });
    expect(asks(fixture)[0]).toBe('· 3');
    expect(steppers(fixture)[0].value()).toBe(4);
    expect(steppers(fixture)[0].reach()).toBe('over');

    await commitAmount(fixture, '', { from: 4, to: 3 });
    expect(store.revert).toHaveBeenCalledWith(
      LINE_ID,
      { target: 'UNITS', units: 1, from: 4 },
      'zl1'
    );
    expect(asks(fixture)[0]).toBe('· 3');
    expect(steppers(fixture)[0].reach()).toBe('reached');
    // The list's ask never moved: no write of an ask was made.
    expect(store.setDemand).not.toHaveBeenCalled();
  });

  it('passes the ask as a snap point beside 1000 (spec 8)', async () => {
    const { fixture } = await render();

    expect(steppers(fixture).map((held) => held.snaps())).toEqual([
      [1000, 3],
      [1000, 1],
    ]);
  });

  /** A one list row asking 3, with `bought` of it, as an answer says. */
  function oneList(bought: number): BasketRow {
    const left = Math.max(0, 3 - bought);
    const state = left === 0 ? 'DONE' : bought > 0 ? 'PARTLY' : 'WANTED';
    return line({
      left,
      bought,
      asked: 3,
      state,
      entries: [entry('l1', 'zl1', left, { bought, asked: 3, state })],
    });
  }

  it('keeps the steppers on a row with nothing left, without its row actions (target state 4, amended)', async () => {
    const { fixture, store } = await render({ lines: [oneList(3)] });
    const answer = (bought: number) => async () => {
      const row = oneList(bought);
      store.rows.set([row]);
      return { entries: row.entries, skippedCount: 0 };
    };
    store.settle.mockImplementation(answer(4));
    store.revert.mockImplementation(answer(2));

    // At the ask: still a stepper, green, and no "Got all".
    expect(steppers(fixture)).toHaveLength(1);
    expect(steppers(fixture)[0].value()).toBe(3);
    expect(steppers(fixture)[0].reach()).toBe('reached');
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.actions .primary')
    ).toBeNull();

    // Above it: amber, the label still the ask.
    await commitAmount(fixture, '', { from: 3, to: 4 });
    expect(store.settle).toHaveBeenCalledWith(
      LINE_ID,
      expect.objectContaining({ outcome: 'BOUGHT', quantity: 1, from: 0 }),
      'zl1'
    );
    expect(steppers(fixture)[0].value()).toBe(4);
    expect(steppers(fixture)[0].reach()).toBe('over');
    expect(asks(fixture)).toEqual(['· 3']);

    // Back to 2: a revert of that line, and the stepper is still there.
    await commitAmount(fixture, '', { from: 4, to: 2 });
    expect(store.revert).toHaveBeenCalledWith(
      LINE_ID,
      { target: 'UNITS', units: 2, from: 4 },
      'zl1'
    );
    expect(steppers(fixture)).toHaveLength(1);
    expect(steppers(fixture)[0].value()).toBe(2);
    expect(steppers(fixture)[0].reach()).toBeNull();
  });

  it('draws the numbers and no stepper on a finished basket (target state 4)', async () => {
    const { fixture } = await render({
      basketFinished: true,
      lines: [
        line({
          left: 0,
          bought: 4,
          state: 'DONE',
          entries: [
            entry('l1', 'zl1', 0, { bought: 3, asked: 3, state: 'DONE' }),
            entry('l2', 'zl2', 0, { bought: 1, asked: 1, state: 'DONE' }),
          ],
        }),
      ],
    });

    expect(steppers(fixture)).toHaveLength(0);
    expect(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.row-number')
    ).toHaveLength(2);
  });
});

/**
 * The write waits for the presses to stop (velista `0190`, section 4; velista
 * `0201`).
 *
 * The stepper emits every press; the sheet gathers the presses of one line into
 * one run and sends it `QUANTITY_STEP_QUIET_MS` after the last, as a settle or a
 * revert of that line. A typed amount is sent at once, one write per line is out
 * at a time, and a settle button sends what waits before it settles.
 */
describe('SettleSheet: what was bought is written after the presses stop', () => {
  afterEach(() => jest.useRealTimers());

  function landed(): BasketRowResult {
    return { entries: line().entries, skippedCount: 0 };
  }

  /** The stepper of the first list that asks. */
  const stepper = (fixture: ComponentFixture<SettleSheet>) =>
    fixture.debugElement.query(By.css('lib-quantity-stepper.ask-amount'))
      .componentInstance as QuantityStepper;

  function press(
    fixture: ComponentFixture<SettleSheet>,
    from: number,
    to: number
  ): void {
    stepper(fixture).stepped.emit({ from, to, repeat: false });
    fixture.detectChanges();
  }

  /** An amount typed into the field and committed, as the stepper emits it. */
  function commit(
    fixture: ComponentFixture<SettleSheet>,
    from: number,
    to: number
  ): void {
    stepper(fixture).stepped.emit({ from, to, repeat: false, typed: true });
    fixture.detectChanges();
  }

  /** The first asking list's field, with text typed into it. */
  function typeInto(
    fixture: ComponentFixture<SettleSheet>,
    text: string
  ): HTMLInputElement {
    const field = fixture.debugElement
      .query(By.css('lib-quantity-stepper.ask-amount'))
      .nativeElement.querySelector('input.number') as HTMLInputElement;
    field.value = text;
    field.dispatchEvent(new Event('input'));
    return field;
  }

  function key(field: HTMLInputElement, name: string): void {
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: name, cancelable: true })
    );
  }

  /** Let the promises of a write and what it awaits settle, under fake timers. */
  async function settleWrites(): Promise<void> {
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
    }
  }

  /** The settles of one line, as `[quantity, from]`. */
  const lineSettles = (store: Awaited<ReturnType<typeof render>>['store']) =>
    store.settle.mock.calls
      .filter((call) => call[2] !== undefined)
      .map((call) => [call[1].quantity, call[1].from]);

  /** A row whose first line asks 3 and has `bought` of it, as an answer says. */
  function boughtRow(bought: number): BasketRow {
    return line({
      left: Math.max(0, 3 - bought) + 1,
      bought,
      entries: [
        entry('l1', 'zl1', Math.max(0, 3 - bought), { bought, asked: 3 }),
        entry('l2', 'zl2', 1),
      ],
    });
  }

  it('sends three presses as one settle, from the first to the last', async () => {
    const { fixture, store } = await render();
    store.settle.mockResolvedValue(landed());
    jest.useFakeTimers();

    press(fixture, 0, 1);
    press(fixture, 1, 2);
    press(fixture, 2, 3);
    // The stepper draws where the presses got to, before anything is written.
    expect(stepper(fixture).value()).toBe(3);
    jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS - 1);
    expect(store.settle).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1);
    await settleWrites();

    expect(lineSettles(store)).toEqual([[3, 3]]);
  });

  it('reads two presses in one task as one run, not as a typed amount', async () => {
    const { fixture, store } = await render();
    store.settle.mockResolvedValue(landed());
    jest.useFakeTimers();

    const plusButton = fixture.debugElement
      .query(By.css('lib-quantity-stepper.ask-amount'))
      .nativeElement.querySelector('button.step.plus') as HTMLButtonElement;
    plusButton.click();
    plusButton.click();
    fixture.detectChanges();
    await settleWrites();
    expect(store.settle).not.toHaveBeenCalled();

    jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
    await settleWrites();

    expect(lineSettles(store)).toEqual([[2, 3]]);
  });

  it('sends nothing for a run that came back to where it began (spec 2)', async () => {
    const { fixture, store } = await render();
    jest.useFakeTimers();

    press(fixture, 0, 1);
    press(fixture, 1, 0);
    jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
    await settleWrites();

    expect(store.settle).not.toHaveBeenCalled();
    expect(store.revert).not.toHaveBeenCalled();
  });

  it('sends a typed amount at once', async () => {
    const { fixture, store } = await render();
    store.settle.mockResolvedValue(landed());
    jest.useFakeTimers();

    key(typeInto(fixture, '2'), 'Enter');
    fixture.detectChanges();
    await settleWrites();

    expect(lineSettles(store)).toEqual([[2, 3]]);
  });

  it('sends a typed amount one step away at once too, because it was typed', async () => {
    const { fixture, store } = await render();
    store.settle.mockResolvedValue(landed());
    jest.useFakeTimers();

    key(typeInto(fixture, '1'), 'Enter');
    fixture.detectChanges();
    await settleWrites();

    expect(lineSettles(store)).toEqual([[1, 3]]);
  });

  it('lets Home wait like a press, because nothing was typed', async () => {
    const { fixture, store } = await render({ lines: [boughtRow(2)] });
    store.revert.mockResolvedValue(landed());
    jest.useFakeTimers();

    const field = fixture.debugElement
      .query(By.css('lib-quantity-stepper.ask-amount'))
      .nativeElement.querySelector('input.number') as HTMLInputElement;
    key(field, 'Home');
    fixture.detectChanges();
    await settleWrites();
    expect(store.revert).not.toHaveBeenCalled();

    jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
    await settleWrites();
    expect(store.revert).toHaveBeenCalledWith(
      LINE_ID,
      { target: 'UNITS', units: 2, from: 2 },
      'zl1'
    );
  });

  it('keeps one write per line, and sends a later run from the answer', async () => {
    const { fixture, store } = await render();
    let answer: (result: BasketRowResult | null) => void = () => undefined;
    store.settle.mockImplementationOnce(
      () =>
        new Promise<BasketRowResult | null>((done) => {
          answer = done;
        })
    );
    store.settle.mockResolvedValue(landed());
    jest.useFakeTimers();

    commit(fixture, 0, 3);
    await settleWrites();
    expect(store.settle).toHaveBeenCalledTimes(1);

    // The line keeps its stepper while its write is out.
    expect(stepper(fixture).disabled()).toBe(false);
    press(fixture, 3, 4);
    jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
    await settleWrites();
    expect(store.settle).toHaveBeenCalledTimes(1);

    // The first answer lands: 3 bought, nothing left.
    store.rows.set([boughtRow(3)]);
    answer(landed());
    await settleWrites();

    expect(lineSettles(store)).toEqual([
      [3, 3],
      [1, 0],
    ]);
  });

  /** One press of plus from what the stepper draws, as the real stepper emits it. */
  function plus(fixture: ComponentFixture<SettleSheet>): void {
    const from = stepper(fixture).value();
    press(fixture, from, from + 1);
  }

  /** A settle that answers when the spec says so. */
  function heldSettle(store: Awaited<ReturnType<typeof render>>['store']) {
    const answers: ((result: BasketRowResult | null) => void)[] = [];
    store.settle.mockImplementation(
      () =>
        new Promise<BasketRowResult | null>((done) => {
          answers.push(done);
        })
    );
    return answers;
  }

  it('draws the amount it sent while the write is out, not the old one', async () => {
    const { fixture, store } = await render();
    const answers = heldSettle(store);
    jest.useFakeTimers();

    plus(fixture);
    plus(fixture);
    jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
    await settleWrites();
    fixture.detectChanges();

    expect(store.settle).toHaveBeenCalledTimes(1);
    expect(stepper(fixture).value()).toBe(2);

    store.rows.set([boughtRow(2)]);
    answers[0](landed());
    await settleWrites();
    fixture.detectChanges();

    expect(stepper(fixture).value()).toBe(2);
  });

  it('ends two quick runs on a line at the sum of what was stepped', async () => {
    const { fixture, store } = await render();
    const answers = heldSettle(store);
    jest.useFakeTimers();

    plus(fixture);
    plus(fixture);
    jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
    await settleWrites();
    fixture.detectChanges();
    plus(fixture);
    jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
    await settleWrites();

    store.rows.set([boughtRow(2)]);
    answers[0](landed());
    await settleWrites();

    expect(lineSettles(store)).toEqual([
      [2, 3],
      [1, 1],
    ]);
  });

  it('puts the stored amount back when the write is refused, and says why', async () => {
    const { fixture, store } = await render();
    const answers = heldSettle(store);
    jest.useFakeTimers();

    plus(fixture);
    jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
    await settleWrites();
    fixture.detectChanges();
    expect(stepper(fixture).value()).toBe(1);

    answers[0](null);
    await settleWrites();
    fixture.detectChanges();

    expect(stepper(fixture).value()).toBe(0);
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.failed')
    ).not.toBeNull();
  });

  it('sends a waiting buy first when "Got all" is pressed, and settles after it', async () => {
    const { fixture, store } = await render();
    const order: string[] = [];
    store.settle.mockImplementation(
      async (_rowKey: string, _body: unknown, lineId?: string) => {
        order.push(lineId === undefined ? 'settle' : 'buy');
        if (lineId !== undefined) {
          store.rows.set([boughtRow(1)]);
        }
        return landed();
      }
    );
    jest.useFakeTimers();

    press(fixture, 0, 1);
    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('.actions .primary')
      ?.click();
    await settleWrites();

    expect(order).toEqual(['buy', 'settle']);
    // It bought what was left once the buy landed.
    expect(store.settle.mock.calls[1][1]).toMatchObject({
      outcome: 'BOUGHT',
      quantity: 3,
      from: 3,
    });
  });

  it('stops the settle when the waiting buy is refused, and says why', async () => {
    const { fixture, store } = await render();
    store.settle.mockResolvedValue(null);
    jest.useFakeTimers();

    press(fixture, 0, 1);
    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('.actions .primary')
      ?.click();
    await settleWrites();
    fixture.detectChanges();

    expect(store.settle).toHaveBeenCalledTimes(1);
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.failed')
    ).not.toBeNull();
  });

  it('still sends what waits when the sheet is closed', async () => {
    const { fixture, store } = await render();
    store.settle.mockResolvedValue(landed());
    jest.useFakeTimers();

    press(fixture, 0, 1);
    fixture.componentInstance['close']();
    await settleWrites();

    expect(lineSettles(store)).toEqual([[1, 3]]);
    expect(dismissedTo()).toHaveLength(1);
  });
});

/**
 * The two ways on from this sheet, and who is offered them (velista `0055` section 2,
 * `0056` section 2).
 *
 * A control you may not use is not drawn (`0030`), so every case here is an absence,
 * and the absences are the whole of the test: both routes behind these buttons are
 * refused outright by the server to a guest and to a reader who has lost `WRITE`, so
 * drawing one would be an invitation that cannot be honoured.
 *
 * The label rather than the rendered sentence, because
 * `RokuTranslatorTestingModule.forTesting()` does not interpolate and the assertion
 * is about which control exists.
 */
/**
 * The list summary, under the product (velista `0073`, section 3).
 *
 * The two controls this replaced are gone: there is no "Split between lists" pane and
 * no "Change what each list asked for" sheet, and nothing they did is now impossible.
 * What this asserts is who gets the summary and that the settle buttons never wait for
 * it. What the rows themselves do is `line-lists-summary.spec.ts`.
 */
/**
 * What each household asked for and got (velista `0090`, section 9.2).
 *
 * `lib-row-entries` replaced `lib-line-lists-summary`, and the difference is not
 * cosmetic. That one took a line and fetched its origins, worked out in the
 * component what each list had contributed, and drew its own loading and failure
 * states. The basket's own row carries both numbers per entry now, so the pane
 * fetches nothing, computes nothing and has no failure of its own.
 */
describe('SettleSheet: what each household asked for and got', () => {
  const pane = (fixture: ComponentFixture<SettleSheet>) =>
    (fixture.nativeElement as HTMLElement).querySelector('lib-row-entries');

  it('draws it under the product entry for a row two households ask for', async () => {
    const { fixture } = await render();

    expect(pane(fixture)).not.toBeNull();
  });

  /** A guest sees the lists and the quantities (velista `0139`, section 3). */
  it('draws a lone entry nobody can name as "Another list"', async () => {
    const { fixture } = await render({
      lines: [line({ entries: [entry(null, 'zl1', 4)] })],
      served: [],
    });

    expect(pane(fixture)).not.toBeNull();
    expect(text(fixture)).toContain('basket.entries.otherList');
  });

  /** One served entry is worth a pane: it says which household is asking. */
  it('draws it for a lone entry on a served list', async () => {
    const { fixture } = await render({
      lines: [line({ entries: [entry('l1', 'zl1', 4)] })],
    });

    expect(pane(fixture)).not.toBeNull();
  });

  /**
   * **It fetches nothing.** The numbers arrived with the basket, so there is no
   * request to be slow and no failure to report: the settle buttons above never
   * wait for it, which is what the old summary needed its own states for.
   */
  it('reads the basket’s own row rather than asking the server', async () => {
    const { fixture, store } = await render();

    expect(pane(fixture)).not.toBeNull();
    expect(store.refresh).not.toHaveBeenCalled();
  });

  /**
   * A finished basket is the receipt for a trip somebody took, so what the pane
   * **says** is exactly what a reader opens it for; every write behind it is
   * refused by the server, so no control is drawn (`0030`).
   */
  it('keeps the pane and takes its steppers off once the trip is over', async () => {
    const { fixture } = await render({ basketFinished: true });

    expect(pane(fixture)).not.toBeNull();
    expect(
      fixture.debugElement.queryAll(By.directive(QuantityStepper))
    ).toHaveLength(0);
  });
});

/**
 * Velista `0084`: renaming a line from the basket.
 *
 * Who sees the field is the client half of backend `0113`'s rule, so most of these
 * state a reader and assert a presence or an absence. The rest are the save, the
 * merge question and where the sheet goes after a merge.
 */
describe('SettleSheet: renaming the line', () => {
  const field = (fixture: ComponentFixture<SettleSheet>) =>
    (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
      '#settle-name'
    );
  const saveButton = (fixture: ComponentFixture<SettleSheet>) =>
    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      '.save'
    );

  function type(fixture: ComponentFixture<SettleSheet>, value: string) {
    const input = field(fixture) as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  async function press(
    fixture: ComponentFixture<SettleSheet>,
    button: HTMLButtonElement | null
  ) {
    button?.click();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  describe('who sees the field', () => {
    it('is drawn for the owner, holding the line’s name', async () => {
      const { fixture } = await render();

      expect(field(fixture)?.value).toBe('Milk');
    });

    /**
     * **Every entry's list served**, which is the client half of backend `0113`'s
     * rule: it lets somebody rename exactly the rows whose every list they can
     * write, and a list this reader was not served is one they cannot.
     *
     * It replaced a read of the old all or nothing flag, one for the whole basket:
     * a reader who could write four of five covered lists was refused the field on
     * every row, including the four they could rename.
     */
    it('is absent on a row with an entry nobody can name', async () => {
      const { fixture } = await render({
        lines: [
          line({ entries: [entry('l1', 'zl1', 3), entry(null, 'zl2', 1)] }),
        ],
      });

      expect(field(fixture)).toBeNull();
    });

    it('is drawn for a registered participant served every entry’s list', async () => {
      const { fixture } = await render({
        meKind: 'REGISTERED',
        served: [ref('l1', 'Weekly shop'), ref('l2', 'Flat')],
      });

      expect(field(fixture)).not.toBeNull();
    });

    it('is absent for a registered participant served nothing', async () => {
      const { fixture } = await render({
        meKind: 'REGISTERED',
        served: [],
      });

      expect(field(fixture)).toBeNull();
      expect(
        (fixture.nativeElement as HTMLElement).querySelector('.title')
          ?.classList
      ).not.toContain('visually-hidden');
    });

    it('is absent for a guest', async () => {
      const { fixture } = await render({
        meKind: 'GUEST',
        served: [],
      });

      expect(field(fixture)).toBeNull();
    });

    it('is absent once the trip is finished', async () => {
      const { fixture } = await render({ basketFinished: true });

      expect(field(fixture)).toBeNull();
    });
  });

  describe('Save', () => {
    it('is disabled until the name changes, and for a blank name', async () => {
      const { fixture } = await render();
      expect(saveButton(fixture)?.disabled).toBe(true);

      type(fixture, 'Leche entera');
      expect(saveButton(fixture)?.disabled).toBe(false);

      type(fixture, '   ');
      expect(saveButton(fixture)?.disabled).toBe(true);

      type(fixture, ' Milk ');
      expect(saveButton(fixture)?.disabled).toBe(true);
    });

    it('sends the trimmed name, says saved on the button, and stays open', async () => {
      const { fixture, store } = await render();

      type(fixture, '  Leche entera ');
      await press(fixture, saveButton(fixture));

      expect(store.renameRow).toHaveBeenCalledWith(LINE_ID, {
        content: 'Leche entera',
      });
      expect(saveButton(fixture)?.textContent).toContain('basket.rename.saved');
      expect(dismissedTo()).toEqual([]);
    });

    it('keeps focus in the dialog when the disabled Save let go of it', async () => {
      // Found in the browser: Save disables itself once the name is saved, focus
      // fell to the page body, and Escape no longer reached the sheet.
      const { fixture } = await render();

      type(fixture, 'Leche entera');
      (document.activeElement as HTMLElement | null)?.blur();
      await press(fixture, saveButton(fixture));
      await fixture.whenStable();

      expect(document.activeElement?.id).toBe('settle-title');
    });

    it('puts Save back on the next change', async () => {
      const { fixture } = await render();

      type(fixture, 'Leche entera');
      await press(fixture, saveButton(fixture));
      type(fixture, 'Leche entera sin lactosa');

      expect(saveButton(fixture)?.textContent).not.toContain(
        'basket.rename.saved'
      );
      expect(saveButton(fixture)?.textContent).toContain('basket.rename.save');
    });
  });

  describe('the merge question', () => {
    async function asked() {
      const rendered = await render({
        lines: [
          line(),
          // The row the refusal names, keyed by its own anchor: the refusal's
          // `otherLineId` is that anchor's id, which is what a row is keyed by.
          line({
            rowKey: 'line-2',
            content: 'leche entera',
            bought: 3,
            left: 2,
            asked: 5,
            state: 'PARTLY',
            entries: [entry('l1', 'line-2', 2)],
          }),
        ],
      });
      const { fixture, store } = rendered;
      store.renameRow.mockImplementationOnce(async () => {
        store.error.set(
          new GatewayError({
            code: 'line_merge_required',
            status: 409,
            correlationId: 'm1',
            details: {
              lists: [
                {
                  listId: 'l1',
                  listName: 'Weekly shop',
                  zoneName: 'Flat 3B',
                  otherContent: 'Leche entera',
                  otherQuantity: 2,
                },
                {
                  listId: 'l2',
                  listName: 'Groceries',
                  zoneName: 'Parents',
                  otherContent: 'leche entera',
                  otherQuantity: 1,
                },
              ],
              basket: {
                otherLineId: 'line-2',
                otherContent: 'leche entera',
                otherQuantity: 5,
              },
            },
          })
        );
        return null;
      });

      type(fixture, 'Leche entera');
      await press(fixture, saveButton(fixture));
      return rendered;
    }

    const rows = (fixture: ComponentFixture<SettleSheet>) =>
      [
        ...(fixture.nativeElement as HTMLElement).querySelectorAll(
          '.merge-row'
        ),
      ].map((row) => row.textContent?.replace(/\s+/g, ' ').trim() ?? '');

    const mergeButton = (fixture: ComponentFixture<SettleSheet>) =>
      (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
        '.merge-confirm'
      );

    it('draws one row per list and one for the basket', async () => {
      const { fixture } = await asked();

      const drawn = rows(fixture);
      expect(drawn).toHaveLength(3);
      expect(drawn[0]).toContain('Weekly shop');
      expect(drawn[0]).toContain('Flat 3B');
      expect(drawn[0]).toContain('basket.rename.mergeAsks');
      expect(drawn[2]).toContain('basket.rename.mergeBasketRow');
      expect(drawn[2]).toContain('basket.rename.mergeToGet');
      // The settle pane is gone while the question is asked.
      expect(field(fixture)).toBeNull();
    });

    it('states what each other line holds, the basket row as still to get', async () => {
      const { fixture } = await asked();

      const question = fixture.componentInstance['merge']();
      expect(question?.name).toBe('Leche entera');
      expect(
        question?.rows.map((held: { quantity: number }) => held.quantity)
      ).toEqual([2, 1, 2]);
    });

    it('resends the same name with confirmMerge from Merge', async () => {
      const { fixture, store } = await asked();

      await press(fixture, mergeButton(fixture));

      expect(store.renameRow).toHaveBeenLastCalledWith(LINE_ID, {
        content: 'Leche entera',
        confirmMerge: true,
      });
    });

    it('returns to the field with the typed name from Keep editing', async () => {
      const { fixture, store } = await asked();

      const keepEditing = [
        ...(
          fixture.nativeElement as HTMLElement
        ).querySelectorAll<HTMLButtonElement>('button.quiet'),
      ].find((button) =>
        button.textContent?.includes('basket.rename.keepEditing')
      );
      await press(fixture, keepEditing ?? null);

      expect(field(fixture)?.value).toBe('Leche entera');
      expect(store.renameRow).toHaveBeenCalledTimes(1);
    });

    it('follows its lines to the key of the survivor when the merge regroups them', async () => {
      const { fixture, store } = await asked();
      store.renameRow.mockImplementationOnce(async () => {
        // The earliest line survives a merge, so the row that holds this sheet's
        // lines is keyed by a different anchor once the basket is read again.
        // This sheet's line is among its entries, as a key always is.
        const survivor = line({
          rowKey: 'zl-0',
          content: 'Leche Entera',
          entries: [entry('l1', 'zl-0', 1), entry('l1', LINE_ID, 3)],
        });
        store.rows.set([survivor]);
        return { entries: survivor.entries, skippedCount: 0 };
      });
      // A real navigation moves the sheet's key onto the survivor's, which ends
      // the following. The double stands in for that by keying the row as the
      // sheet now is, so it follows once.
      const leaveTo = TestBed.inject(SheetNavigation).leaveTo as jest.Mock;
      leaveTo.mockImplementation(async () => {
        store.rows.set(
          store.rows().map((held) => ({ ...held, rowKey: LINE_ID }))
        );
      });

      await press(fixture, mergeButton(fixture));
      // The sheet follows its row from an effect, which the next tick runs.
      TestBed.tick();
      await fixture.whenStable();

      expect(leaveTo).toHaveBeenCalledTimes(1);
      expect(leaveTo).toHaveBeenCalledWith(
        `/velista/en/shopping-lists/${BASKET_ID}/sheet/rows/zl-0/settle`
      );
    });
  });

  describe('a refusal', () => {
    async function refusedWith(error: GatewayError) {
      const { fixture, store } = await render();
      store.renameRow.mockImplementationOnce(async () => {
        store.error.set(error);
        return null;
      });
      type(fixture, 'Leche entera');
      await press(fixture, saveButton(fixture));
      return fixture;
    }

    const said = (fixture: ComponentFixture<SettleSheet>) =>
      (fixture.nativeElement as HTMLElement).querySelector('.rename .failed')
        ?.textContent ?? '';

    it('names the list when a pending line would merge into an approved one', async () => {
      const fixture = await refusedWith(
        new GatewayError({
          code: 'line_merge_needs_approval',
          status: 409,
          correlationId: 'a1',
          details: { listName: 'Weekly shop' },
        })
      );

      expect(said(fixture)).toContain('basket.error.mergeNeedsApproval');
      expect(fixture.componentInstance['renameFailure']()?.args).toEqual({
        list: 'Weekly shop',
      });
    });

    it('says it without a list when the refusal names none', async () => {
      // Backend `0113` puts the list's name only in the server's own sentence today.
      const fixture = await refusedWith(
        new GatewayError({
          code: 'line_merge_needs_approval',
          status: 409,
          correlationId: 'a2',
        })
      );

      expect(said(fixture)).toContain('list.error.mergeNeedsApproval');
    });

    it('names the list and the bound when the merged products are too many', async () => {
      const fixture = await refusedWith(
        new GatewayError({
          code: 'line_merge_too_many_products',
          status: 409,
          correlationId: 'a3',
          details: { listName: 'Weekly shop', max: 20, offered: 23 },
        })
      );

      expect(said(fixture)).toContain('basket.error.mergeTooManyProducts');
      expect(fixture.componentInstance['renameFailure']()?.args).toEqual({
        list: 'Weekly shop',
        max: 20,
      });
    });

    it('says the reader can no longer rename on forbidden', async () => {
      const fixture = await refusedWith(
        new GatewayError({
          code: 'forbidden',
          status: 403,
          correlationId: 'a4',
        })
      );

      expect(said(fixture)).toContain('basket.error.renameForbidden');
    });
  });
});

/**
 * Not today, and taking it back (velista `0092`, section 3.1).
 *
 * The button and the state it is offered from, which is what `0030` makes worth
 * asserting: a control the server refuses is not drawn, so where it appears and
 * where it does not is the rule rather than a decoration on one.
 */
describe('SettleSheet: putting a row off for now', () => {
  const buttons = (fixture: ComponentFixture<SettleSheet>) => [
    ...(
      fixture.nativeElement as HTMLElement
    ).querySelectorAll<HTMLButtonElement>('.actions button'),
  ];

  const press = async (
    fixture: ComponentFixture<SettleSheet>,
    label: string
  ) => {
    const found = buttons(fixture).find((button) =>
      (button.textContent ?? '').includes(label)
    );
    found?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    return found;
  };

  it('offers it on a row nobody has touched', async () => {
    const { fixture } = await render();
    expect(text(fixture)).toContain('basket.skip.action');
  });

  it('offers it on a partly bought row', async () => {
    const { fixture } = await render({
      lines: [line({ state: 'PARTLY', bought: 1, left: 3 })],
    });

    expect(text(fixture)).toContain('basket.skip.action');
  });

  it('offers it to a guest, who may skip like anybody else', async () => {
    // A smaller act than a settle, which every participant already may
    // (backend `0130`, section 5). Nothing about it is zone data.
    const { fixture } = await render({ meKind: 'GUEST', served: [] });
    expect(text(fixture)).toContain('basket.skip.action');
  });

  it('does not offer it on a row the shop had none of', async () => {
    // Already closed for today. The server refuses it, and a control it refuses
    // is not drawn.
    const { fixture } = await render({
      lines: [line({ state: 'NOT_AVAILABLE', left: 4 })],
    });

    expect(text(fixture)).not.toContain('basket.skip.action');
  });

  it('does not offer it on a finished trip', async () => {
    const { fixture } = await render({ basketFinished: true });
    expect(text(fixture)).not.toContain('basket.skip.action');
  });

  it('calls the store and says nothing about a list', async () => {
    const { fixture, store } = await render();
    await press(fixture, 'basket.skip.action');

    // One argument, which is the row. A skip carries no `from` and no
    // quantity: it has no number to be stale about and buys nothing.
    expect(store.skip).toHaveBeenCalledWith(LINE_ID);
    expect(store.settle).not.toHaveBeenCalled();
  });

  it('leads with taking it back on a skipped row, and keeps the buying actions', async () => {
    const { fixture } = await render({ lines: [line({ state: 'SKIPPED' })] });

    const labels = buttons(fixture).map((button) => button.textContent ?? '');
    expect(labels[0]).toContain('basket.skip.undo');
    // A person who skipped the bread and then found it buys it, so the other
    // actions stay under it rather than being replaced by the undo.
    expect(labels.join(' ')).toContain('basket.settle.none');
  });

  it('does not offer the skip again on a row that is already skipped', async () => {
    const { fixture } = await render({ lines: [line({ state: 'SKIPPED' })] });
    // Two buttons with two names, never one toggle (section 11).
    expect(text(fixture)).not.toContain('basket.skip.action');
  });

  it('takes it back through the store', async () => {
    const { fixture, store } = await render({
      lines: [line({ state: 'SKIPPED' })],
    });
    await press(fixture, 'basket.skip.undo');

    expect(store.unskip).toHaveBeenCalledWith(LINE_ID);
  });
});

/**
 * Which did you get? (velista `0092`, section 5.)
 *
 * The pane that used to split a row between products asks one question now, and
 * the answer travels with the settle. What matters here is the **nothing stored**
 * half: a choice reaches the server as `itemId` on a purchase and by no other
 * route, which is why every assertion about it ends on a settle body.
 */
describe('SettleSheet: a product row (velista 0139, section 3)', () => {
  const MILK: BasketProduct = {
    id: 'i-whole',
    packCount: null,
    pieceCount: null,
    quantityStep: null,
    name: { en: 'Whole milk', es: 'Leche entera' },
    brand: 'Hacendado',
    size: null,
    unit: null,
    imageUrl: null,
    offer: {
      price: 0.92,
      currency: 'EUR',
      unitPrice: null,
      unitPriceLabel: null,
      comparablePrice: null,
      comparableBasis: null,
      observedAt: null,
      sourceKind: 'OFFICIAL_WEB',
      stale: false,
      priceScopeId: 's-dia',
      piecePrice: null,
    },
    offers: [],
    atShop: null,
    productGroupId: null,
    categories: [],
    sectionIds: null,
    approxWeight: null,
  };
  const products = new Map([[MILK.id, MILK]]);
  const milkRow = (over: Partial<BasketRow> = {}) =>
    line({ productId: MILK.id, ...over });

  const el = (fixture: ComponentFixture<SettleSheet>) =>
    fixture.nativeElement as HTMLElement;

  const disclosure = (fixture: ComponentFixture<SettleSheet>) =>
    el(fixture).querySelector<HTMLButtonElement>('.disclosure');

  async function openOthers(fixture: ComponentFixture<SettleSheet>) {
    disclosure(fixture)?.click();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  /** The notes the open section draws. */
  const others = (fixture: ComponentFixture<SettleSheet>) =>
    [...el(fixture).querySelectorAll('.others .others-note')].map((node) =>
      node.textContent?.trim()
    );

  const PANTRY: BasketProductList = {
    listId: 'l-pantry',
    listName: 'Pantry',
    zoneId: 'z1',
    zoneName: 'Home',
    lineId: 'zl9',
    lineName: 'Leche',
    quantity: 0,
  };
  const BREAKFAST: BasketProductList = {
    listId: 'l-breakfast',
    listName: 'Breakfast',
    zoneId: 'z2',
    zoneName: 'Office',
    lineId: null,
    lineName: null,
    quantity: null,
  };

  async function raise(
    fixture: ComponentFixture<SettleSheet>,
    to: number,
    index = 0
  ) {
    await commitAmount(fixture, '.others', { from: 0, to }, index);
  }

  it('is titled by the product, with the price of one and how many are left', async () => {
    const { fixture } = await render({ lines: [milkRow()], products });

    expect(el(fixture).querySelector('.title')?.textContent?.trim()).toBe(
      'Whole milk Hacendado'
    );
    expect(el(fixture).querySelector('.subtitle')?.textContent?.trim()).toBe(
      'basket.sheet.each · basket.sheet.toGet'
    );
  });

  describe("a line's step (velista 0186, decision A)", () => {
    // Rice by the kilo, stepped by 250 g, and a second rice the same line holds,
    // stepped by 100 g, which the basket read does not name.
    const RICE: BasketProduct = {
      ...MILK,
      id: 'i-rice',
      unit: 'KILOGRAM',
      quantityStep: 250,
    };
    const OTHER_RICE: CatalogItem = {
      id: 'i-rice-2',
      pieceCount: null,
      quantityStep: 100,
      name: { en: 'Brown rice', es: 'Arroz integral' },
      brand: null,
      size: null,
      unit: 'KILOGRAM',
      productGroupId: null,
      categories: [],
      offer: null,
      chainPrices: [],
      imageUrl: null,
      packCount: null,
      unitBasis: null,
      approxWeight: null,
    };
    const riceRow = (itemIds: readonly string[]) =>
      line({
        productId: RICE.id,
        unit: 'GRAM',
        left: 1000,
        bought: 1000,
        asked: 2000,
        // 1000 bought of an ask of 2000, so the stepper starts at 1000.
        entries: [
          entry('l1', 'zl1', 1000, {
            unit: 'GRAM',
            itemIds: [...itemIds],
            bought: 1000,
            asked: 2000,
          }),
        ],
      });
    const plusOnce = async (fixture: ComponentFixture<SettleSheet>) => {
      const stepper = fixture.debugElement.query(
        By.css('lib-quantity-stepper.ask-amount')
      ).componentInstance as QuantityStepper;
      const plus = el(fixture).querySelector<HTMLButtonElement>(
        'lib-quantity-stepper.ask-amount button.step.plus'
      );
      const seen: number[] = [];
      const sub = stepper.stepped.subscribe((step) => seen.push(step.to));
      plus?.click();
      sub.unsubscribe();
      fixture.detectChanges();
      return seen;
    };

    it('steps a line of two products by the smaller step, not the row product', async () => {
      const { fixture } = await render({
        lines: [riceRow([RICE.id, OTHER_RICE.id])],
        products: new Map([[RICE.id, RICE]]),
        records: signal(new Map([[OTHER_RICE.id, OTHER_RICE]])),
      });

      expect(await plusOnce(fixture)).toEqual([1100]);
    });

    it("steps a line of one product by that product's step, as before", async () => {
      const { fixture } = await render({
        lines: [riceRow([RICE.id])],
        products: new Map([[RICE.id, RICE]]),
      });

      expect(await plusOnce(fixture)).toEqual([1250]);
    });

    it('steps by the default while the records load, then by the line', async () => {
      const records = signal<ReadonlyMap<string, CatalogItem>>(new Map());
      // The basket read could not name the rice either (catalog unreachable).
      const { fixture } = await render({
        lines: [riceRow([RICE.id, OTHER_RICE.id])],
        records,
      });

      expect(await plusOnce(fixture)).toEqual([1050]);

      records.set(new Map([[OTHER_RICE.id, OTHER_RICE]]));
      fixture.detectChanges();

      // From the open run's 1050, now by the line's 100.
      expect(await plusOnce(fixture)).toEqual([1150]);
    });

    it("reads a press on the line's step as a press, not a typed amount", async () => {
      const { fixture, store } = await render({
        lines: [riceRow([RICE.id, OTHER_RICE.id])],
        products: new Map([[RICE.id, RICE]]),
        records: signal(new Map([[OTHER_RICE.id, OTHER_RICE]])),
      });
      jest.useFakeTimers();
      try {
        await plusOnce(fixture);
        for (let i = 0; i < 10; i++) {
          await Promise.resolve();
        }
        // A press waits for the quiet time; a typed amount would be sent now.
        expect(store.settle).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });
  });

  /**
   * Velista `0184`, criterion 4: a weighed row previews the whole packs the server
   * will record, and says the extra once it is bought.
   */
  describe('what the till will charge (velista 0184)', () => {
    // A 750 g pack at 1,39, and loose bananas at 1,99 a kilo.
    const PACK: BasketProduct = {
      ...MILK,
      id: 'i-pack',
      size: 0.75,
      unit: 'KILOGRAM',
      offer: MILK.offer === null ? null : { ...MILK.offer, price: 1.39 },
    };
    const LOOSE: BasketProduct = {
      ...MILK,
      id: 'i-loose',
      unit: 'KILOGRAM',
      offer: MILK.offer === null ? null : { ...MILK.offer, price: 1.99 },
    };
    const weighed = (product: BasketProduct, over: Partial<BasketRow> = {}) =>
      line({
        productId: product.id,
        unit: 'GRAM',
        left: 1000,
        asked: 1000,
        entries: [entry('l1', 'zl1', 1000, { unit: 'GRAM', asked: 1000 })],
        ...over,
      });
    /** Intl spaces a euro with a no-break space; compare the words. */
    const words = (fixture: ComponentFixture<SettleSheet>) =>
      (el(fixture).textContent ?? '').replace(/\s+/gu, ' ');

    for (const [locale, money] of [
      ['en', '€2.78'],
      ['es', '2,78 €'],
    ] as const) {
      it(`says the whole packs it will record, with no mark, in ${locale}`, async () => {
        const { fixture } = await render({
          lines: [weighed(PACK)],
          products: new Map([[PACK.id, PACK]]),
          echoValues: true,
          locale,
        });

        const said = words(fixture);
        expect(said).toContain('line.unit.cost:');
        expect(said).not.toContain('line.unit.costAbout');
        expect(said).toContain(`"price":"${money}"`);
        // Two packs, in the pieces words of 0183, never 1,5 kilos at one price.
        expect(said).toContain('line.unit.pieces:{\\"count\\":\\"2\\"');
      });
    }

    it('counts the packs of the row, not of each of its lines', async () => {
      const { fixture } = await render({
        lines: [
          weighed(PACK, {
            left: 1500,
            asked: 1500,
            entries: [
              entry('l1', 'zl1', 700, { unit: 'GRAM', asked: 700 }),
              entry('l2', 'zl2', 800, { unit: 'GRAM', asked: 800 }),
            ],
          }),
        ],
        products: new Map([[PACK.id, PACK]]),
        echoValues: true,
        locale: 'en',
      });

      const said = words(fixture);
      expect(said).toContain('"price":"€2.78"');
      expect(said).toContain('line.unit.pieces:{\\"count\\":\\"2\\"');
    });

    for (const [locale, amount, money] of [
      ['en', '1 kg', '€1.99'],
      ['es', '1 kg', '1,99 €'],
    ] as const) {
      it(`marks a loose product as an estimate before the scale, in ${locale}`, async () => {
        const { fixture } = await render({
          lines: [weighed(LOOSE)],
          products: new Map([[LOOSE.id, LOOSE]]),
          echoValues: true,
          locale,
        });

        expect(words(fixture)).toContain(
          `line.unit.costAbout:{"amount":"${amount}","price":"${money}"}`
        );
      });
    }

    it('says what was recorded and the extra once two packs are bought', async () => {
      const { fixture } = await render({
        lines: [
          weighed(PACK, {
            left: 0,
            bought: 1500,
            asked: 1000,
            state: 'DONE',
            entries: [
              entry('l1', 'zl1', 0, {
                unit: 'GRAM',
                bought: 1500,
                asked: 1000,
                state: 'DONE',
              }),
            ],
          }),
        ],
        products: new Map([[PACK.id, PACK]]),
        echoValues: true,
        locale: 'es',
      });

      const said = words(fixture);
      // The price of a kilo the pack charges, never the pack's 1,39 "/ kg".
      expect(said).toContain(
        'basket.sheet.gotAtAmount:{"amount":"1,5 kg","price":"1,85 € catalog.per.KILOGRAM","shop":""}'
      );
      expect(said).toContain('basket.sheet.gotOver:{"amount":"500 g"}');
    });

    it('says no extra when nothing was bought above the ask', async () => {
      const { fixture } = await render({
        lines: [
          weighed(PACK, {
            left: 250,
            bought: 750,
            asked: 1000,
            state: 'PARTLY',
            entries: [
              entry('l1', 'zl1', 250, {
                unit: 'GRAM',
                bought: 750,
                asked: 1000,
                state: 'PARTLY',
              }),
            ],
          }),
        ],
        products: new Map([[PACK.id, PACK]]),
        echoValues: true,
        locale: 'es',
      });

      expect(words(fixture)).toContain('basket.sheet.gotAtAmount');
      expect(words(fixture)).not.toContain('basket.sheet.gotOver');
    });
  });

  describe('a kilo piece (velista 0179)', () => {
    // 1.56 kg at 13,42 € a kilo: 20,94 € a piece, as the server derives it.
    const cheese = (piecePrice: number | null): BasketProduct => ({
      ...MILK,
      unit: 'KILOGRAM',
      approxWeight: 1560,
      offer:
        MILK.offer === null
          ? null
          : { ...MILK.offer, price: 13.42, unitPrice: 13.42, piecePrice },
    });
    const subtitle = (fixture: ComponentFixture<SettleSheet>) =>
      el(fixture).querySelector('.subtitle')?.textContent?.trim();

    it('says the piece price as the price of one', async () => {
      const { fixture } = await render({
        lines: [milkRow()],
        products: new Map([[MILK.id, cheese(20.94)]]),
        echoValues: true,
      });

      expect(subtitle(fixture)).toContain(
        'basket.sheet.each:{"price":"€20.94"}'
      );
      expect(subtitle(fixture)).not.toContain('13.42');
    });

    it('says no price of one with a price and no piece price', async () => {
      const { fixture } = await render({
        lines: [milkRow()],
        products: new Map([[MILK.id, cheese(null)]]),
        echoValues: true,
      });

      expect(subtitle(fixture)).not.toContain('basket.sheet.each');
      expect(subtitle(fixture)).toContain('basket.sheet.toGet');
    });

    it('says what was got at the piece price', async () => {
      const { fixture } = await render({
        lines: [milkRow({ bought: 2, left: 2, state: 'PARTLY' })],
        products: new Map([[MILK.id, cheese(20.94)]]),
        echoValues: true,
      });

      expect(text(fixture)).toContain(
        'basket.sheet.gotAt:{"count":2,"price":"€20.94","shop":""}'
      );
      expect(text(fixture)).not.toContain('13.42');
    });

    it('says what was got with no price when there is no piece price', async () => {
      const { fixture } = await render({
        lines: [milkRow({ bought: 2, left: 2, state: 'PARTLY' })],
        products: new Map([[MILK.id, cheese(null)]]),
        echoValues: true,
      });

      expect(text(fixture)).toContain('basket.sheet.got:{"count":2');
      expect(text(fixture)).not.toContain('basket.sheet.gotAt');
      expect(text(fixture)).not.toContain('13.42');
    });
  });

  describe('what one piece weighs (velista 0227)', () => {
    const HAM: BasketProduct = {
      ...MILK,
      size: null,
      unit: 'KILOGRAM',
      approxWeight: null,
      offer:
        MILK.offer === null
          ? null
          : { ...MILK.offer, price: 9.95, unitPrice: 9.95, piecePrice: null },
    };
    const own = (over: Partial<BasketRowEntry> = {}) =>
      entry('l1', LINE_ID, 3, {
        unit: 'UNIT',
        pieceEstimate: null,
        canChooseSupermarket: true,
        ...over,
      });
    const ham = (
      entries: readonly BasketRowEntry[] = [own()],
      world: World = {}
    ) =>
      render({
        lines: [milkRow({ unit: 'UNIT', left: 3, asked: 3, entries })],
        products: new Map([[MILK.id, HAM]]),
        echoValues: true,
        ...world,
      });
    const fields = (fixture: ComponentFixture<SettleSheet>) =>
      fixture.debugElement.queryAll(By.directive(PieceField));
    const type = async (
      fixture: ComponentFixture<SettleSheet>,
      from: number,
      to: number
    ) => {
      fields(fixture)[0].triggerEventHandler('stepped', {
        from,
        to,
        repeat: false,
        typed: true,
      });
      await fixture.whenStable();
      fixture.detectChanges();
    };

    it('says the price of a kilo as the price of a kilo, never "each"', async () => {
      const { fixture } = await ham();
      const subtitle = el(fixture).querySelector('.subtitle')?.textContent;

      expect(subtitle).toContain('€9.95 catalog.per.KILOGRAM');
      expect(subtitle).toContain('basket.sheet.toGet');
      expect(subtitle).not.toContain('basket.sheet.each');
    });

    it('says what was got at the estimate, and with no price without one', async () => {
      const row = (pieceEstimate: BasketRowEntry['pieceEstimate']) =>
        render({
          lines: [
            milkRow({
              unit: 'UNIT',
              bought: 1,
              left: 2,
              asked: 3,
              state: 'PARTLY',
              entries: [own({ bought: 1, left: 2, asked: 3, pieceEstimate })],
            }),
          ],
          products: new Map([[MILK.id, HAM]]),
          echoValues: true,
        }).then(({ fixture }) => text(fixture));

      expect(await row(null)).toContain('basket.sheet.got:{"count":1');
      expect(await row({ amount: 125, unit: 'GRAM' })).toContain('€1.24');
    });

    it('draws a field for each list this reader may write, and none for the others', async () => {
      const { fixture } = await ham([
        own(),
        entry('l2', 'zl2', 1, {
          unit: 'UNIT',
          pieceEstimate: null,
          canChooseSupermarket: false,
        }),
      ]);
      expect(fields(fixture)).toHaveLength(1);
      expect(
        await ham(undefined, { meKind: 'GUEST' }).then((guest) =>
          fields(guest.fixture)
        )
      ).toHaveLength(0);
      expect(
        await ham(undefined, { basketFinished: true }).then((over) =>
          fields(over.fixture)
        )
      ).toHaveLength(0);
    });

    it('writes the estimate of the line, and null for 0', async () => {
      const { fixture, store } = await ham();
      await type(fixture, 0, 125);
      expect(store.setPieceEstimate).toHaveBeenLastCalledWith(
        LINE_ID,
        LINE_ID,
        { amount: 125, unit: 'GRAM' },
        expect.anything()
      );

      const held = await ham([
        own({ pieceEstimate: { amount: 125, unit: 'GRAM' } }),
      ]);
      expect(text(held.fixture)).toContain('€3.73');
      await type(held.fixture, 125, 0);
      expect(held.store.setPieceEstimate).toHaveBeenLastCalledWith(
        LINE_ID,
        LINE_ID,
        null,
        expect.anything()
      );
    });

    it('clears an estimate no product reads, and says so when that fails', async () => {
      // The product is a pack now: the field is there only because the line holds one.
      const pack: BasketProduct = { ...HAM, size: 6, unit: 'UNIT' };
      const { fixture, store } = await ham(
        [own({ pieceEstimate: { amount: 125, unit: 'GRAM' } })],
        { products: new Map([[MILK.id, pack]]) }
      );
      const drawn = () =>
        (fields(fixture)[0].componentInstance as PieceField).field();
      expect(drawn()).toMatchObject({ value: 125, unit: 'GRAM' });

      // A step waits for the quiet beat, and the field waits with it.
      fields(fixture)[0].triggerEventHandler('stepped', {
        from: 125,
        to: 0,
        repeat: false,
      });
      fixture.detectChanges();
      expect(drawn()).toMatchObject({ value: 0, unit: 'GRAM' });

      store.setPieceEstimate.mockResolvedValue({
        state: 'failed',
        error: new NetworkError(),
      });
      await type(fixture, 0, 0);
      expect(store.setPieceEstimate).toHaveBeenLastCalledWith(
        LINE_ID,
        LINE_ID,
        null,
        expect.anything()
      );
      expect(text(fixture)).toContain('line.estimate.notSaved');
      expect(drawn()).toMatchObject({ value: 125 });
    });

    it('says a write that failed, with the old value drawn', async () => {
      const { fixture, store } = await ham();
      store.setPieceEstimate.mockResolvedValue({
        state: 'failed',
        error: new NetworkError(),
      });
      await type(fixture, 0, 125);

      expect(text(fixture)).toContain('line.estimate.notSaved');
      expect(
        (fields(fixture)[0].componentInstance as PieceField).field().value
      ).toBe(0);
    });
  });

  it('draws no price for a row with no product, and says how many are left', async () => {
    const { fixture } = await render();

    expect(el(fixture).querySelector('.title')?.textContent?.trim()).toBe(
      'Milk'
    );
    expect(el(fixture).querySelector('.subtitle')?.textContent?.trim()).toBe(
      'basket.sheet.toGet'
    );
  });

  it('says what was got on one quiet line, only once something was', async () => {
    const none = await render({ lines: [milkRow()], products });
    expect(text(none.fixture)).not.toContain('basket.sheet.gotAt');

    const some = await render({
      lines: [milkRow({ bought: 2, left: 2, state: 'PARTLY' })],
      products,
    });
    expect(text(some.fixture)).toContain('basket.sheet.gotAt');
  });

  it('offers "Got all N" and buys what is left, with the row\'s product, then closes', async () => {
    const { fixture, store } = await render({ lines: [milkRow()], products });
    store.settle.mockResolvedValue({ entries: [], skippedCount: 0 });

    expect(el(fixture).querySelector('.primary')?.textContent?.trim()).toBe(
      'basket.sheet.gotAll'
    );
    await gotOne(fixture);

    expect(store.settle).toHaveBeenCalledWith(
      LINE_ID,
      expect.objectContaining({
        outcome: 'BOUGHT',
        quantity: 4,
        from: 4,
        itemId: MILK.id,
      })
    );
    expect(dismissedTo()).toHaveLength(1);
  });

  it('says "Got the other N" once some of it is bought', async () => {
    const { fixture } = await render({
      lines: [milkRow({ bought: 2, left: 2, state: 'PARTLY' })],
      products,
    });

    expect(el(fixture).querySelector('.primary')?.textContent?.trim()).toBe(
      'basket.sheet.gotOther'
    );
  });

  it('names no product on the buy of a row with none', async () => {
    const { fixture, store } = await render();
    store.settle.mockResolvedValue({ entries: [], skippedCount: 0 });

    await gotOne(fixture);

    expect(
      (store.settle as unknown as jest.Mock).mock.calls[0][1]
    ).not.toHaveProperty('itemId');
  });

  it('has no product pane to ask which was got', async () => {
    const { fixture } = await render({ lines: [milkRow()], products });

    expect(text(fixture)).not.toContain('basket.product.title');
    expect(el(fixture).querySelector('.product-change')).toBeNull();
  });

  describe('Add it to another list', () => {
    it('is closed, and reads the lists of the product once', async () => {
      const { fixture, store } = await render({
        lines: [milkRow()],
        products,
        productLists: [PANTRY],
      });

      expect(disclosure(fixture)?.getAttribute('aria-expanded')).toBe('false');
      expect(store.productLists).toHaveBeenCalledTimes(1);
      expect(store.productLists).toHaveBeenCalledWith(MILK.id);
    });

    it('opens on the lists, the one at zero with its line', async () => {
      const { fixture } = await render({
        lines: [milkRow()],
        products,
        productLists: [PANTRY, BREAKFAST],
      });
      await openOthers(fixture);

      expect(
        [...el(fixture).querySelectorAll('.others .row-where')].map((node) =>
          node.textContent?.trim()
        )
      ).toEqual(['Home · Leche', 'Office']);
    });

    it('draws the loading row while the read is out', async () => {
      const { fixture, store } = await render({ lines: [milkRow()], products });
      store.productLists.mockReturnValue(new Promise(() => undefined));
      // Ask again on a read that never answers.
      (
        fixture.componentInstance as unknown as {
          retryOthers(): void;
        }
      ).retryOthers();
      fixture.detectChanges();
      await openOthers(fixture);

      expect(text(fixture)).toContain('basket.sheet.othersLoading');
    });

    it('draws a failed row, and its retry reads again', async () => {
      const { fixture, store } = await render({
        lines: [milkRow()],
        products,
        productLists: null,
      });
      await openOthers(fixture);

      expect(text(fixture)).toContain('basket.sheet.othersFailed');

      store.productLists.mockResolvedValue({ lists: [PANTRY] });
      el(fixture).querySelector<HTMLButtonElement>('.retry')?.click();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(store.productLists).toHaveBeenCalledTimes(2);
      expect(text(fixture)).toContain('Pantry');
    });

    it('leaves out a list the row already draws', async () => {
      // The server decides the lists with no picks, so a list whose line
      // counts as the product only by its price comes back too (backend
      // `0201`, "What the build decided", point 14).
      const { fixture } = await render({
        lines: [milkRow()],
        products,
        productLists: [
          { ...PANTRY, listId: 'l1', listName: 'Groceries' },
          BREAKFAST,
        ],
      });
      await openOthers(fixture);

      expect(
        [...el(fixture).querySelectorAll('.others .row-where')].map((node) =>
          node.textContent?.trim()
        )
      ).toEqual(['Office']);
    });

    it('says it is on every list when every list it answers is already drawn (velista 0210, spec 4)', async () => {
      const { fixture } = await render({
        lines: [milkRow()],
        products,
        productLists: [{ ...PANTRY, listId: 'l1' }],
      });
      await openOthers(fixture);

      expect(others(fixture)).toEqual(['basket.sheet.othersOnEvery']);
      expect(el(fixture).querySelector('.others .rows')).toBeNull();
    });

    it('says it is on every list when the read answers no list and no reason (velista 0210, spec 4)', async () => {
      const { fixture } = await render({
        lines: [milkRow()],
        products,
        productLists: [],
      });
      await openOthers(fixture);

      expect(others(fixture)).toEqual(['basket.sheet.othersOnEvery']);
    });

    it.each([
      ['NO_OTHER_LIST', 'basket.sheet.othersNoOther'],
      ['NO_WRITABLE_LIST', 'basket.sheet.othersNoWritable'],
      ['ON_EVERY_LIST', 'basket.sheet.othersOnEvery'],
    ] as const)(
      'draws the note of the server reason %s (velista 0210, spec 4)',
      async (reason, key) => {
        const { fixture } = await render({
          lines: [milkRow()],
          products,
          productLists: [],
          listsReason: reason,
        });
        await openOthers(fixture);

        expect(others(fixture)).toEqual([key]);
        // The section's content as it opens, not an announcement.
        expect(
          el(fixture)
            .querySelector('.others .others-note')
            ?.getAttribute('role')
        ).toBeNull();
      }
    );

    it('draws the section for a reader served no list, with the server NO_WRITABLE_LIST note (velista 0210, spec 3)', async () => {
      const { fixture, store } = await render({
        lines: [milkRow()],
        products,
        served: [],
        productLists: [],
        listsReason: 'NO_WRITABLE_LIST',
      });

      expect(store.productLists).toHaveBeenCalledWith(MILK.id);
      await openOthers(fixture);
      expect(others(fixture)).toEqual(['basket.sheet.othersNoWritable']);
    });

    it('is not drawn on a finished trip, which is not read for (velista 0210, spec 2)', async () => {
      const { fixture, store } = await render({
        lines: [milkRow()],
        products,
        basketFinished: true,
        productLists: [PANTRY],
      });

      expect(disclosure(fixture)).toBeNull();
      expect(store.productLists).not.toHaveBeenCalled();
    });

    it('is headed "Buy for another list"', async () => {
      const { fixture } = await render({
        lines: [milkRow()],
        products,
        productLists: [PANTRY],
      });

      expect(disclosure(fixture)?.textContent).toContain(
        'basket.entries.otherHeading'
      );
    });

    it('buys for a list that holds the product at zero through its line, and it joins at "· 0" in amber (specs 5 and 7)', async () => {
      const { fixture, store } = await render({
        lines: [milkRow()],
        products,
        productLists: [PANTRY, BREAKFAST],
        served: [
          ref('l1', 'Weekly shop'),
          ref('l2', 'Flat'),
          ref('l-pantry', 'Pantry'),
        ],
      });
      store.buyForList.mockImplementation(async () => {
        const made = entry('l-pantry', 'zl9', 0, { bought: 2, asked: 0 });
        store.rows.set([milkRow({ entries: [...milkRow().entries, made] })]);
        return { entries: [made], skippedCount: 0 };
      });
      await openOthers(fixture);

      await raise(fixture, 2);
      fixture.detectChanges();

      expect(store.buyForList).toHaveBeenCalledWith(LINE_ID, {
        targetListId: 'l-pantry',
        lineId: 'zl9',
        quantity: 2,
      });
      expect(store.setDemand).not.toHaveBeenCalled();
      expect(store.addLine).not.toHaveBeenCalled();
      // It is a list of the row now, so it leaves the lists that could.
      expect(
        [...el(fixture).querySelectorAll('.others .row-name')].map((node) =>
          node.textContent?.trim()
        )
      ).toEqual(['Breakfast']);
      const asks = [...el(fixture).querySelectorAll('.row-ask')].map((node) =>
        node.textContent?.trim()
      );
      expect(asks[2]).toBe('· 0');
      const steppers = fixture.debugElement
        .queryAll(By.css('lib-quantity-stepper.ask-amount'))
        .filter((held) => held.nativeElement.closest('.others') === null)
        .map((held) => held.componentInstance as QuantityStepper);
      expect(steppers[2].value()).toBe(2);
      expect(steppers[2].reach()).toBe('over');
    });

    it('buys with no line for a list that has none, and the list leaves the section (spec 5)', async () => {
      const { fixture, store } = await render({
        lines: [milkRow()],
        products,
        productLists: [BREAKFAST],
      });
      store.buyForList.mockResolvedValue({
        entries: [entry('l-breakfast', 'zl10', 0, { bought: 1, asked: 0 })],
        skippedCount: 0,
      });
      await openOthers(fixture);

      await raise(fixture, 1);

      expect(store.buyForList).toHaveBeenCalledWith(LINE_ID, {
        targetListId: 'l-breakfast',
        lineId: null,
        quantity: 1,
      });
      // The section stays, and says no other list is left (velista 0210).
      expect(others(fixture)).toEqual(['basket.sheet.othersOnEvery']);
    });

    it('reads the lists again when a list made by a buy gives its last buy back, so it is back at 0', async () => {
      const { fixture, store } = await render({
        lines: [milkRow()],
        products,
        productLists: [BREAKFAST],
        served: [
          ref('l1', 'Weekly shop'),
          ref('l2', 'Flat'),
          ref('l-breakfast', 'Breakfast'),
        ],
      });
      const made = entry('l-breakfast', 'zl10', 0, { bought: 1, asked: 0 });
      store.buyForList.mockImplementation(async () => {
        store.rows.set([milkRow({ entries: [...milkRow().entries, made] })]);
        return { entries: [made], skippedCount: 0 };
      });
      store.revert.mockImplementation(async () => {
        // Its line asks 0 and has no buy in this trip now, so it leaves the row.
        store.rows.set([milkRow()]);
        return { entries: milkRow().entries, skippedCount: 0 };
      });
      await openOthers(fixture);
      await raise(fixture, 1);
      expect(others(fixture)).toEqual(['basket.sheet.othersOnEvery']);
      expect(store.productLists).toHaveBeenCalledTimes(1);

      // The server now holds the list's line at an ask of 0.
      store.productLists.mockResolvedValue({
        lists: [{ ...BREAKFAST, lineId: 'zl10' }],
      });
      await commitAmount(fixture, '', { from: 1, to: 0 }, 2);
      await fixture.whenStable();
      fixture.detectChanges();

      expect(store.revert).toHaveBeenCalledWith(
        LINE_ID,
        { target: 'UNITS', units: 1, from: 1 },
        'zl10'
      );
      expect(store.productLists).toHaveBeenCalledTimes(2);
      if (disclosure(fixture)?.getAttribute('aria-expanded') !== 'true') {
        await openOthers(fixture);
      }
      expect(
        [...el(fixture).querySelectorAll('.others .row-name')].map((node) =>
          node.textContent?.trim()
        )
      ).toEqual(['Breakfast']);
      const stepper = fixture.debugElement.query(
        By.css('.others lib-quantity-stepper')
      ).componentInstance as QuantityStepper;
      expect(stepper.value()).toBe(0);
    });

    it('starts each stepper at 0, even for a list whose line asks in another row', async () => {
      const { fixture } = await render({
        lines: [milkRow()],
        products,
        productLists: [{ ...PANTRY, quantity: 3 }],
      });
      await openOthers(fixture);

      const stepper = fixture.debugElement.query(
        By.css('.others lib-quantity-stepper')
      ).componentInstance as QuantityStepper;
      expect(stepper.value()).toBe(0);
      // Measured against 0, what this list asks on this row, never against the
      // ask of its line in another row (velista 0204 review).
      expect(stepper.target()).toBe(0);
    });

    it('moves a later run from the entry the first buy made', async () => {
      const { fixture, store } = await render({
        lines: [milkRow()],
        products,
        productLists: [BREAKFAST],
      });
      let answer: (result: BasketRowResult | null) => void = () => undefined;
      store.buyForList.mockImplementationOnce(
        () =>
          new Promise<BasketRowResult | null>((done) => {
            answer = done;
          })
      );
      store.settle.mockResolvedValue({ entries: [], skippedCount: 0 });
      await openOthers(fixture);
      const others = () =>
        fixture.debugElement.query(By.css('.others lib-quantity-stepper'))
          .componentInstance as QuantityStepper;
      const plus = () => {
        const from = others().value();
        others().stepped.emit({ from, to: from + 1, repeat: false });
        fixture.detectChanges();
      };

      plus();
      plus();
      sendWaiting(fixture);
      await Promise.resolve();
      fixture.detectChanges();
      // The buy is out, and the stepper draws what it sent.
      expect(store.buyForList).toHaveBeenCalledWith(
        LINE_ID,
        expect.objectContaining({ quantity: 2 })
      );
      expect(others().value()).toBe(2);

      plus();
      sendWaiting(fixture);
      const made = entry('l-breakfast', 'zl10', 0, { bought: 2, asked: 0 });
      store.rows.set([milkRow({ entries: [...milkRow().entries, made] })]);
      answer({ entries: [made], skippedCount: 0 });
      await fixture.whenStable();

      expect(store.buyForList).toHaveBeenCalledTimes(1);
      expect(store.settle).toHaveBeenCalledWith(
        LINE_ID,
        expect.objectContaining({ outcome: 'BOUGHT', quantity: 1, from: 0 }),
        'zl10'
      );
    });

    it('says so, and drops nothing in silence, when a later run finds no line to move', async () => {
      const { fixture, store } = await render({
        lines: [milkRow()],
        products,
        productLists: [BREAKFAST],
      });
      store.buyForList.mockResolvedValue({
        entries: [entry('l-breakfast', 'zl10', 0, { bought: 1, asked: 0 })],
        skippedCount: 0,
      });
      await openOthers(fixture);
      await raise(fixture, 1);
      expect(el(fixture).querySelector('.failed')).toBeNull();

      // The buy landed, but the row this sheet reads holds no line of that list.
      const runs = fixture.componentInstance['otherRuns'];
      runs.step('l-breakfast', { from: 1, to: 2, repeat: false });
      runs.flush('l-breakfast');
      await fixture.whenStable();
      fixture.detectChanges();

      expect(store.buyForList).toHaveBeenCalledTimes(1);
      expect(store.settle).not.toHaveBeenCalled();
      expect(el(fixture).querySelector('.failed')).not.toBeNull();
    });

    it('keeps the list and says why when the buy is refused', async () => {
      const { fixture, store } = await render({
        lines: [milkRow()],
        products,
        productLists: [BREAKFAST],
      });
      store.error.set(
        new GatewayError({
          code: 'catalog_unavailable',
          status: 503,
          correlationId: 'c-1',
          detail: 'The catalog did not answer',
        })
      );
      await openOthers(fixture);

      await raise(fixture, 1);

      expect(el(fixture).querySelector('.failed')?.textContent).toContain(
        'basket.entries.buyCatalogDown'
      );
      expect(text(fixture)).toContain('Breakfast');
      expect(store.buyForList).toHaveBeenCalledTimes(1);
    });

    it('is never offered to a guest, who is not read for', async () => {
      const { fixture, store } = await render({
        lines: [milkRow()],
        products,
        meKind: 'GUEST',
        served: [],
        productLists: [PANTRY],
      });

      expect(disclosure(fixture)).toBeNull();
      expect(store.productLists).not.toHaveBeenCalled();
    });

    it('is offered on a row with no product, which reads the row read and keeps its rename (velista 0210, spec 1)', async () => {
      const { fixture, store } = await render({ rowLists: [PANTRY] });

      expect(disclosure(fixture)).not.toBeNull();
      expect(store.rowLists).toHaveBeenCalledTimes(1);
      expect(store.rowLists).toHaveBeenCalledWith(LINE_ID);
      expect(store.productLists).not.toHaveBeenCalled();
      expect(el(fixture).querySelector('#settle-name')).not.toBeNull();
    });

    it('buys a row with no product for a named list with the row key and no shop (velista 0210, spec 1)', async () => {
      const { fixture, store } = await render({
        rowLists: [BREAKFAST],
        readAt: 'loc-1',
      });
      store.buyForList.mockResolvedValue({
        entries: [entry('l-breakfast', 'zl10', 0, { bought: 2, asked: 0 })],
        skippedCount: 0,
      });
      await openOthers(fixture);

      await raise(fixture, 2);

      expect(store.buyForList).toHaveBeenCalledWith(LINE_ID, {
        targetListId: 'l-breakfast',
        lineId: null,
        quantity: 2,
      });
    });

    it('reads the product read once a row with no product gains a product while open (velista 0210, spec 6)', async () => {
      const { fixture, store } = await render({
        products,
        rowLists: [BREAKFAST],
        productLists: [PANTRY],
      });
      expect(store.rowLists).toHaveBeenCalledTimes(1);
      expect(store.productLists).not.toHaveBeenCalled();

      store.rows.set([milkRow()]);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      await openOthers(fixture);

      expect(store.productLists).toHaveBeenCalledWith(MILK.id);
      expect(
        [...el(fixture).querySelectorAll('.others .row-name')].map((node) =>
          node.textContent?.trim()
        )
      ).toEqual(['Pantry']);
    });

    it('offers no rename on a product row, which the catalog names', async () => {
      const { fixture } = await render({ lines: [milkRow()], products });

      expect(el(fixture).querySelector('#settle-name')).toBeNull();
    });
  });

  describe('the price scope (velista 0095, section 6)', () => {
    const PRICED: BasketProduct = {
      ...MILK,
      id: 'i-priced',
      offer: {
        price: 0.95,
        currency: 'EUR',
        unitPrice: null,
        unitPriceLabel: null,
        comparablePrice: null,
        comparableBasis: null,
        observedAt: null,
        sourceKind: 'OFFICIAL_WEB',
        stale: false,
        priceScopeId: 's-dia',
        piecePrice: null,
      },
    };
    const priced = new Map([[PRICED.id, PRICED]]);

    async function press(
      selector: 'got' | ((button: HTMLButtonElement) => boolean)
    ): Promise<Record<string, unknown>> {
      const { fixture, store } = await render({
        lines: [line({ productId: PRICED.id })],
        products: priced,
      });
      if (selector === 'got') {
        await gotOne(fixture);
      } else {
        [
          ...(
            fixture.nativeElement as HTMLElement
          ).querySelectorAll<HTMLButtonElement>('.actions button'),
        ]
          .find(selector)
          ?.click();
        await fixture.whenStable();
      }
      return (store.settle as unknown as jest.Mock).mock.calls[0][1];
    }

    it('names the scope of the price the row draws, and never an amount', async () => {
      const body = await press('got');

      expect(body['priceScopeId']).toBe('s-dia');
      expect(
        Object.keys(body).filter(
          (key) => key !== 'priceScopeId' && /price|cents|amount/i.test(key)
        )
      ).toEqual([]);
    });

    it('names no scope on a close', async () => {
      const body = await press((button) =>
        (button.textContent ?? '').includes('basket.settle.none')
      );

      expect(body['outcome']).toBe('NOT_AVAILABLE');
      expect(body).not.toHaveProperty('priceScopeId');
    });
  });

  /**
   * Buying at one shop (velista `0102`). Every settle made while a shop is chosen
   * names the shop and the scope of the price bought there; "any of your shops"
   * names no shop, ever, because the cheapest price's scope is not where the person
   * stood.
   */
  describe('the shop a settle names (velista 0102)', () => {
    const AT_SHOP: BasketProduct = {
      ...MILK,
      id: 'i-at-shop',
      offer: {
        price: 0.79,
        currency: 'EUR',
        unitPrice: null,
        unitPriceLabel: null,
        comparablePrice: null,
        comparableBasis: null,
        observedAt: null,
        sourceKind: 'OFFICIAL_WEB',
        stale: false,
        priceScopeId: 's-dia',
        piecePrice: null,
      },
      atShop: {
        priceScopeId: 's-merca-store',
        price: 0.95,
        currency: 'EUR',
        available: true,
      },
    };
    const SCOPES = new Map([
      [
        's-merca',
        {
          priceScopeId: 's-merca',
          supermarketName: { en: 'Mercadona', es: 'Mercadona' },
          locations: [
            {
              id: 'loc-merca',
              label: null,
              address: 'Calle Mayor 3',
              city: 'Córdoba',
              postalCode: '14001',
            },
          ],
        },
      ],
    ]);

    async function press(
      readAt: string | undefined,
      selector: 'got' | ((button: HTMLButtonElement) => boolean)
    ): Promise<Record<string, unknown>> {
      const { fixture, store } = await render({
        lines: [line({ productId: AT_SHOP.id })],
        products: new Map([[AT_SHOP.id, AT_SHOP]]),
        scopes: SCOPES,
        ...(readAt === undefined ? {} : { readAt }),
      });
      if (selector === 'got') {
        await gotOne(fixture);
      } else {
        [
          ...(
            fixture.nativeElement as HTMLElement
          ).querySelectorAll<HTMLButtonElement>('.actions button'),
        ]
          .find(selector)
          ?.click();
        await fixture.whenStable();
      }
      return (store.settle as unknown as jest.Mock).mock.calls[0][1];
    }

    it('carries the shop and the scope of the price bought there', async () => {
      const body = await press('loc-merca', 'got');

      expect(body['supermarketLocationId']).toBe('loc-merca');
      expect(body['priceScopeId']).toBe('s-merca-store');
    });

    it('carries no shop in "any of your shops" mode', async () => {
      const body = await press(undefined, 'got');

      expect(body).not.toHaveProperty('supermarketLocationId');
      expect(body['priceScopeId']).toBe('s-dia');
    });

    /**
     * Velista `0153`: at a shop that prices nothing on this basket, the sheet
     * quotes no price and a buy names the shop and no scope. The cheapest price at
     * another chain is not what was paid here.
     */
    it('quotes no price and sends no scope at a shop that prices nothing here', async () => {
      const unpriced: BasketProduct = {
        ...AT_SHOP,
        atShop: {
          priceScopeId: null,
          price: null,
          currency: null,
          available: null,
        },
      };
      const { fixture, store } = await render({
        lines: [line({ productId: unpriced.id })],
        products: new Map([[unpriced.id, unpriced]]),
        scopes: SCOPES,
        readAt: 'loc-merca',
      });

      expect(
        (fixture.nativeElement as HTMLElement)
          .querySelector('.subtitle')
          ?.textContent?.trim()
      ).toBe('basket.sheet.toGet');

      await gotOne(fixture);
      const body = (store.settle as unknown as jest.Mock).mock.calls[0][1];
      expect(body['supermarketLocationId']).toBe('loc-merca');
      expect(body).not.toHaveProperty('priceScopeId');
    });

    /**
     * Velista `0211`, D4: the preferred chain is read only with no shop chosen.
     * While a chosen shop has not been read (here one the read cannot name), a
     * buy records the cheapest, as the row draws it.
     */
    it('records the preferred chain with no shop, and the cheapest while a chosen shop is not read', async () => {
      const merca = {
        ...(AT_SHOP.offer as NonNullable<BasketProduct['offer']>),
        price: 0.99,
        priceScopeId: 's-merca',
      };
      const preferred: BasketProduct = {
        ...AT_SHOP,
        atShop: null,
        offers: [AT_SHOP.offer as NonNullable<BasketProduct['offer']>, merca],
      };
      const chained = new Map([
        [
          's-dia',
          {
            priceScopeId: 's-dia',
            supermarketId: 'chain-dia',
            supermarketName: { en: 'Dia', es: 'Dia' },
            locations: [],
          },
        ],
        [
          's-merca',
          {
            priceScopeId: 's-merca',
            supermarketId: 'chain-merca',
            supermarketName: { en: 'Mercadona', es: 'Mercadona' },
            locations: [],
          },
        ],
      ]);
      const buy = async (readAt?: string) => {
        const { fixture, store } = await render({
          lines: [
            line({
              productId: preferred.id,
              left: 3,
              asked: 3,
              entries: [
                entry('l1', 'zl1', 3, {
                  preferredSupermarketId: 'chain-merca',
                }),
              ],
            }),
          ],
          products: new Map([[preferred.id, preferred]]),
          scopes: chained as unknown as ReadonlyMap<string, BasketPriceScope>,
          ...(readAt === undefined ? {} : { readAt }),
        });
        await gotOne(fixture);
        return (store.settle as unknown as jest.Mock).mock.calls[0][1];
      };

      expect((await buy())['priceScopeId']).toBe('s-merca');
      const windowed = await buy('loc-gone');
      expect(windowed['priceScopeId']).toBe('s-dia');
      expect(windowed['supermarketLocationId']).toBe('loc-gone');
    });

    it('names the shop on "they had none" too, and no scope', async () => {
      const body = await press('loc-merca', (button) =>
        (button.textContent ?? '').includes('basket.settle.none')
      );

      expect(body['outcome']).toBe('NOT_AVAILABLE');
      expect(body['supermarketLocationId']).toBe('loc-merca');
      expect(body).not.toHaveProperty('priceScopeId');
    });
  });
});

/**
 * Velista `0142`: the sheet over a row somebody bought outside this shopping
 * list.
 *
 * The lists that ask, each with its quantity, and nothing else: nothing buys,
 * skips or takes back. A list can ask for the product again where the server
 * allows it.
 */
describe('SettleSheet: a row bought outside this shopping list (velista 0142)', () => {
  const elsewhere = (demandEditable = true) =>
    line({
      left: 0,
      bought: 0,
      asked: 0,
      boughtElsewhere: 2,
      state: 'BOUGHT_ELSEWHERE',
      note: 'BOUGHT_ON_ANOTHER_BASKET',
      noteAt: new Date('2026-10-04T10:00:00.000Z'),
      entries: [
        entry('l1', 'zl1', 0, {
          asked: 0,
          boughtElsewhere: 2,
          state: 'BOUGHT_ELSEWHERE',
          demandEditable,
          categoryId: null,
        }),
      ],
    });

  const steppers = (fixture: ComponentFixture<SettleSheet>, which: string) =>
    fixture.debugElement.queryAll(By.css(`lib-quantity-stepper.${which}`));

  const element = (fixture: ComponentFixture<SettleSheet>) =>
    fixture.nativeElement as HTMLElement;

  it('draws the lists that ask, each at 0 and already bought, and nothing else', async () => {
    const { fixture } = await render({ lines: [elsewhere()] });

    expect(element(fixture).querySelector('lib-row-entries')).not.toBeNull();
    expect(text(fixture)).toContain('basket.line.alreadyBought');
    expect(element(fixture).querySelector('.subtitle')).toBeNull();
    expect(element(fixture).querySelector('.happened')).toBeNull();
    expect(element(fixture).querySelector('.disclosure')).toBeNull();
    expect(element(fixture).querySelector('.rename')).toBeNull();
    expect(text(fixture)).not.toContain('basket.history.open');
  });

  it('offers nothing that buys, skips or takes back', async () => {
    const { fixture, store } = await render({ lines: [elsewhere()] });

    expect(element(fixture).querySelector('.actions')).toBeNull();
    expect(text(fixture)).not.toContain('basket.settle.none');
    expect(text(fixture)).not.toContain('basket.skip.action');
    expect(store.revert).not.toHaveBeenCalled();
  });

  // Nothing is left of it, so the sheet cannot settle and each list draws what
  // this basket bought, 0. Asking the list for it again is the detailed view's
  // (velista 0200), which "Lists and amounts" opens.
  it.each([true, false])(
    'draws the number and no stepper, demandEditable %s (velista 0201)',
    async (demandEditable) => {
      const { fixture } = await render({ lines: [elsewhere(demandEditable)] });

      expect(steppers(fixture, 'ask-amount')).toHaveLength(0);
      expect(element(fixture).querySelectorAll('.row-number')).toHaveLength(1);
    }
  );

  it('keeps every control on a row that outside buys only lowered', async () => {
    const { fixture } = await render({
      lines: [line({ boughtElsewhere: 1, note: 'BOUGHT_ON_ANOTHER_BASKET' })],
    });

    expect(text(fixture)).toContain('basket.settle.none');
    expect(text(fixture)).toContain('basket.sheet.gotAll');
    expect(text(fixture)).not.toContain('basket.line.alreadyBought');
  });
});

/**
 * The first buy of a trip asks where you are (velista `0141`, section 1). The
 * sheet's buttons hold their buy and replace this sheet with the question; the
 * buy is written when the answer releases it, with the shop the answer chose.
 */
describe('SettleSheet: the first buy asks where you are', () => {
  it('holds "Got all" and leaves for the question, writing nothing yet', async () => {
    const { fixture, store, held, sheets } = await render({ asks: true });

    await gotOne(fixture);

    expect(store.settle).not.toHaveBeenCalled();
    expect(sheets.leaveTo).toHaveBeenCalledWith(
      `/velista/en/shopping-lists/${BASKET_ID}/sheet/shop`
    );
    expect(sheets.dismiss).not.toHaveBeenCalled();
    // It waits in the holder: the release is what writes it.
    await held.release();
    expect(store.settle).toHaveBeenCalledTimes(1);
  });

  it('writes the held buy on release, with the shop chosen by then', async () => {
    const { fixture, store, held } = await render({ asks: true });
    await gotOne(fixture);

    TestBed.inject(BasketViewStore).setShop('loc-tejares');
    await held.release();

    expect(store.settle).toHaveBeenCalledWith(
      LINE_ID,
      expect.objectContaining({
        outcome: 'BOUGHT',
        supermarketLocationId: 'loc-tejares',
      })
    );
  });

  it('holds "They had none" too, and writes it with no shop when none was chosen', async () => {
    const { fixture, store, held } = await render({ asks: true });

    await pressNone(fixture);
    expect(store.settle).not.toHaveBeenCalled();

    await held.release();

    const [, body] = store.settle.mock.calls[0];
    expect(body.outcome).toBe('NOT_AVAILABLE');
    expect(body.supermarketLocationId).toBeUndefined();
  });

  it('writes at once on a device that said "Don\'t ask again"', async () => {
    const { fixture, store, held } = await render();

    await gotOne(fixture);

    expect(store.settle).toHaveBeenCalledTimes(1);
    // Nothing waits in the holder.
    await held.release();
    expect(store.settle).toHaveBeenCalledTimes(1);
  });

  // A held buy sends the `from` of the press. A patch that moved or re-keyed the
  // row while the question was open makes the server refuse it, and the sheet is
  // gone by then, so the refusal goes to the page through the holder.
  it.each([
    ['"Got all"', gotOne],
    ['"They had none"', pressNone],
  ])('tells the page when a held %s is refused', async (_, press) => {
    const { fixture, store, held } = await render({ asks: true });
    const report = jest.fn();
    held.reportTo(report);
    store.settle.mockResolvedValue(null);

    await press(fixture);
    await held.release();

    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(LINE_ID);
  });

  it('tells the page nothing when a held buy lands', async () => {
    const { fixture, store, held } = await render({ asks: true });
    const report = jest.fn();
    held.reportTo(report);
    store.settle.mockResolvedValue({ entries: [], skippedCount: 0 });

    await gotOne(fixture);
    await held.release();

    expect(report).not.toHaveBeenCalled();
  });
});

/**
 * Two people change what one list asks for at once (velista `0151`, F6.2).
 *
 * The loser reads the number the line says now, and the quiet read that the
 * other person's change brings does not turn it into "That did not save".
 */
describe('SettleSheet: a buy somebody else moved first (velista 0151, 0201)', () => {
  it('names what the line says was bought now, and keeps it through a quiet read', async () => {
    const { fixture, store } = await render();
    store.settle.mockImplementation(async () => {
      store.error.set(
        new GatewayError({
          code: 'stale_quantity',
          status: 409,
          correlationId: 'r9',
        })
      );
      store.rows.set([
        line({
          entries: [
            entry('l1', 'zl1', 1, { bought: 2, asked: 3 }),
            entry('l2', 'zl2', 1),
          ],
        }),
      ]);
      return null;
    });

    await commitAmount(fixture, '', { from: 0, to: 1 });
    fixture.detectChanges();

    const failed = () =>
      (fixture.nativeElement as HTMLElement).querySelector('.failed')
        ?.textContent ?? '';
    expect(failed()).toContain('basket.error.staleLine');
    expect(fixture.componentInstance['failure']()?.args).toEqual({ count: 2 });

    // The quiet read the other person's change causes clears the store's error.
    store.error.set(null);
    fixture.detectChanges();

    expect(failed()).toContain('basket.error.staleLine');
    expect(failed()).not.toContain('basket.error.failed');
    expect(fixture.componentInstance['failure']()?.args).toEqual({ count: 2 });
  });
});

/**
 * Velista `0204`: in the compact view each list's buy is a reel, which reports once,
 * when it closes. That step goes through the same run as a press of velista `0201`
 * and is written at once, and a press anywhere else closes the reel first, so the
 * press that follows a drag never reads the amount from before it.
 *
 * jsdom has no `PointerEvent`, so the events are `MouseEvent`s carrying the fields
 * the reel reads, as the reel's own spec makes them.
 */
describe('SettleSheet: the reels of the compact view (velista 0204)', () => {
  afterEach(() => jest.useRealTimers());

  function pointer(type: string, clientX: number): Event {
    const event = new MouseEvent(type, { bubbles: true, clientX });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    Object.defineProperty(event, 'isPrimary', { value: true });
    Object.defineProperty(event, 'buttons', {
      value: type === 'pointerup' ? 0 : 1,
    });
    return event;
  }

  const reels = (fixture: ComponentFixture<SettleSheet>) => [
    ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
      'lib-quantity-reel.ask-amount'
    ),
  ];

  /** A drag of `units` steps up on a reel, let go, and not yet closed. */
  function drag(
    fixture: ComponentFixture<SettleSheet>,
    reel: HTMLElement,
    units: number
  ): void {
    const x = -units * QUANTITY_REEL_PX_PER_UNIT;
    reel.dispatchEvent(pointer('pointerdown', 0));
    reel.dispatchEvent(pointer('pointermove', x));
    reel.dispatchEvent(pointer('pointerup', x));
    fixture.detectChanges();
  }

  /** A press that lands on `target`, as the browser starts it. */
  function pressOn(target: Element): void {
    target.dispatchEvent(pointer('pointerdown', 0));
  }

  async function settleWrites(): Promise<void> {
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
    }
  }

  /** The buys of one line, as `[lineId, quantity]`. */
  const buys = (store: Awaited<ReturnType<typeof render>>['store']) =>
    store.settle.mock.calls
      .filter((call) => call[2] !== undefined)
      .map((call) => [call[2], call[1].quantity]);

  function landed(): BasketRowResult {
    return { entries: line().entries, skippedCount: 0 };
  }

  it('draws reels and no buy steppers in the compact view, and steppers in the default one (spec 1)', async () => {
    const compact = await render({ compact: true });
    expect(reels(compact.fixture)).toHaveLength(2);
    expect(
      compact.fixture.debugElement.queryAll(
        By.css('lib-quantity-stepper.ask-amount')
      )
    ).toHaveLength(0);

    const normal = await render();
    expect(reels(normal.fixture)).toHaveLength(0);
    expect(
      normal.fixture.debugElement.queryAll(
        By.css('lib-quantity-stepper.ask-amount')
      )
    ).toHaveLength(2);
  });

  it('sends one settle of 4 for that line when a reel closes from 0 at 4 (spec 3)', async () => {
    const { fixture, store } = await render({ compact: true });
    store.settle.mockResolvedValue(landed());
    jest.useFakeTimers();

    drag(fixture, reels(fixture)[0], 4);
    expect(store.settle).not.toHaveBeenCalled();

    jest.advanceTimersByTime(QUANTITY_REEL_IDLE_MS);
    await settleWrites();
    // At once on the close, not after the quiet beat of a press.
    expect(buys(store)).toEqual([['zl1', 4]]);

    jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS * 2);
    await settleWrites();
    expect(buys(store)).toEqual([['zl1', 4]]);
  });

  /**
   * A store whose buy of one line lands as the server's would: the line and the row
   * both gain what was bought and lose it from what is left. So "Got the other N"
   * reads its N off the row the buy left, and a spec can tell a settle computed
   * after the buy from one computed before it.
   */
  function applyBuys(store: Awaited<ReturnType<typeof render>>['store']): {
    order: string[];
  } {
    const order: string[] = [];
    store.settle.mockImplementation(
      async (
        rowKey: string,
        body: { quantity: number },
        lineId?: string
      ): Promise<BasketRowResult> => {
        order.push(lineId === undefined ? 'settle' : `buy:${lineId}`);
        const held = store.rowFor(rowKey) ?? line();
        if (lineId === undefined) {
          return { entries: [], skippedCount: 0 };
        }
        const entries = held.entries.map((one) =>
          one.lineId === lineId
            ? {
                ...one,
                bought: one.bought + body.quantity,
                left: Math.max(0, one.left - body.quantity),
              }
            : one
        );
        const bought = held.bought + body.quantity;
        const left = Math.max(0, held.left - body.quantity);
        store.rows.set(
          store.rows().map((row) =>
            row.rowKey === held.rowKey
              ? {
                  ...row,
                  entries,
                  bought,
                  left,
                  state: left === 0 ? 'BOUGHT' : 'PARTLY',
                }
              : row
          )
        );
        return { entries, skippedCount: 0 };
      }
    );
    return { order };
  }

  /** A row asking 5 in all: 3 for the first list, 2 for the second. */
  const askingFive = () =>
    line({
      left: 5,
      asked: 5,
      entries: [entry('l1', 'zl1', 3), entry('l2', 'zl2', 2)],
    });

  /** Every settle of the whole row, as `[quantity, from]`. */
  const rowSettles = (store: Awaited<ReturnType<typeof render>>['store']) =>
    store.settle.mock.calls
      .filter((call) => call[2] === undefined)
      .map((call) => [call[1].quantity, call[1].from]);

  const primaryOf = (fixture: ComponentFixture<SettleSheet>) =>
    (fixture.nativeElement as HTMLElement).querySelector(
      '.actions .primary'
    ) as HTMLButtonElement;

  it('writes the drag first when "Got the other N" is pressed right after it, and N is what the buy left', async () => {
    const { fixture, store } = await render({
      compact: true,
      lines: [askingFive()],
    });
    const { order } = applyBuys(store);
    jest.useFakeTimers();

    drag(fixture, reels(fixture)[0], 3);
    const primary = primaryOf(fixture);
    pressOn(primary);
    primary.click();
    await settleWrites();

    expect(order).toEqual(['buy:zl1', 'settle']);
    expect(buys(store)).toEqual([['zl1', 3]]);
    // The other 2, not 5: N was read after the buy landed, and the 3 just bought
    // are not bought a second time.
    expect(rowSettles(store)).toEqual([[2, 2]]);

    // The reel's own idle timer has nothing left to send.
    jest.advanceTimersByTime(QUANTITY_REEL_IDLE_MS + QUANTITY_STEP_QUIET_MS);
    await settleWrites();
    expect(buys(store)).toEqual([['zl1', 3]]);
    expect(rowSettles(store)).toHaveLength(1);
  });

  it('sends a drag still under the thumb when a settle starts, once, before the settle', async () => {
    const { fixture, store } = await render({
      compact: true,
      lines: [askingFive()],
    });
    const { order } = applyBuys(store);
    jest.useFakeTimers();

    const [reel] = reels(fixture);
    const x = -2 * QUANTITY_REEL_PX_PER_UNIT;
    reel.dispatchEvent(pointer('pointerdown', 0));
    reel.dispatchEvent(pointer('pointermove', x));
    fixture.detectChanges();

    const primary = primaryOf(fixture);
    pressOn(primary);
    primary.click();
    await settleWrites();

    expect(order).toEqual(['buy:zl1', 'settle']);
    expect(buys(store)).toEqual([['zl1', 2]]);
    expect(rowSettles(store)).toEqual([[3, 3]]);

    // The thumb lifting afterwards, and the beat after it, send nothing more.
    reel.dispatchEvent(pointer('pointerup', x));
    jest.advanceTimersByTime(QUANTITY_REEL_IDLE_MS + QUANTITY_STEP_QUIET_MS);
    await settleWrites();
    expect(buys(store)).toEqual([['zl1', 2]]);
    expect(rowSettles(store)).toHaveLength(1);
  });

  it('swaps the reels for steppers, and back, when the view changes with the sheet open', async () => {
    const { fixture } = await render({ compact: true });
    const steppers = () =>
      fixture.debugElement.queryAll(By.css('lib-quantity-stepper.ask-amount'));
    expect(reels(fixture)).toHaveLength(2);
    expect(steppers()).toHaveLength(0);

    const rows = TestBed.inject(ListRowsStore);
    rows.setLayout('default');
    fixture.detectChanges();
    expect(reels(fixture)).toHaveLength(0);
    expect(steppers()).toHaveLength(2);

    rows.setLayout('compact');
    fixture.detectChanges();
    expect(reels(fixture)).toHaveLength(2);
    expect(steppers()).toHaveLength(0);
  });

  describe('Buy for another list', () => {
    const MILK: BasketProduct = {
      id: 'i-whole',
      packCount: null,
      pieceCount: null,
      quantityStep: null,
      name: { en: 'Whole milk', es: 'Leche entera' },
      brand: 'Hacendado',
      size: null,
      unit: null,
      imageUrl: null,
      offer: null,
      offers: [],
      atShop: null,
      productGroupId: null,
      categories: [],
      sectionIds: null,
      approxWeight: null,
    };
    const PANTRY: BasketProductList = {
      listId: 'l-pantry',
      listName: 'Pantry',
      zoneId: 'z1',
      zoneName: 'Home',
      lineId: 'zl9',
      lineName: 'Leche',
      quantity: 0,
    };

    it('calls buyForList once with the dragged amount when its reel closes', async () => {
      const milk = () => line({ productId: MILK.id });
      const { fixture, store } = await render({
        compact: true,
        lines: [milk()],
        products: new Map([[MILK.id, MILK]]),
        productLists: [PANTRY],
        served: [
          ref('l1', 'Weekly shop'),
          ref('l2', 'Flat'),
          ref('l-pantry', 'Pantry'),
        ],
      });
      store.buyForList.mockImplementation(async () => {
        const made = entry('l-pantry', 'zl9', 0, { bought: 3, asked: 0 });
        const held = milk();
        store.rows.set([{ ...held, entries: [...held.entries, made] }]);
        return { entries: [made], skippedCount: 0 };
      });
      (
        (fixture.nativeElement as HTMLElement).querySelector(
          '.disclosure'
        ) as HTMLButtonElement
      ).click();
      await fixture.whenStable();
      fixture.detectChanges();
      jest.useFakeTimers();

      const other = (fixture.nativeElement as HTMLElement).querySelector(
        '.others lib-quantity-reel'
      ) as HTMLElement;
      drag(fixture, other, 3);
      expect(store.buyForList).not.toHaveBeenCalled();

      jest.advanceTimersByTime(QUANTITY_REEL_IDLE_MS);
      await settleWrites();
      expect(store.buyForList).toHaveBeenCalledTimes(1);
      expect(store.buyForList).toHaveBeenCalledWith(
        LINE_ID,
        expect.objectContaining({
          targetListId: 'l-pantry',
          lineId: 'zl9',
          quantity: 3,
        })
      );

      jest.advanceTimersByTime(QUANTITY_REEL_IDLE_MS + QUANTITY_STEP_QUIET_MS);
      await settleWrites();
      expect(store.buyForList).toHaveBeenCalledTimes(1);
      expect(buys(store)).toEqual([]);
    });
  });

  it('writes the drag once when the sheet is closed right after it, by its scrim', async () => {
    const { fixture, store } = await render({ compact: true });
    store.settle.mockResolvedValue(landed());
    jest.useFakeTimers();

    drag(fixture, reels(fixture)[0], 3);
    pressOn(
      (fixture.nativeElement as HTMLElement).querySelector(
        '.scrim'
      ) as HTMLElement
    );
    await settleWrites();
    expect(buys(store)).toEqual([['zl1', 3]]);

    fixture.destroy();
    jest.advanceTimersByTime(QUANTITY_REEL_IDLE_MS + QUANTITY_STEP_QUIET_MS);
    await settleWrites();
    expect(buys(store)).toEqual([['zl1', 3]]);
  });

  it('writes the drag once when the sheet goes away with the tape still open', async () => {
    const { fixture, store } = await render({ compact: true });
    store.settle.mockResolvedValue(landed());
    jest.useFakeTimers();

    drag(fixture, reels(fixture)[0], 3);
    fixture.destroy();
    await settleWrites();
    jest.advanceTimersByTime(QUANTITY_REEL_IDLE_MS + QUANTITY_STEP_QUIET_MS);
    await settleWrites();

    expect(buys(store)).toEqual([['zl1', 3]]);
  });

  it('writes each of two lists once when their reels are dragged one after the other', async () => {
    const { fixture, store } = await render({ compact: true });
    store.settle.mockResolvedValue(landed());
    jest.useFakeTimers();

    const [first, second] = reels(fixture);
    drag(fixture, first, 2);
    // The press on the second reel closes the first before its own drag starts.
    drag(fixture, second, 1);
    await settleWrites();
    expect(buys(store)).toEqual([['zl1', 2]]);

    jest.advanceTimersByTime(QUANTITY_REEL_IDLE_MS);
    await settleWrites();
    expect(buys(store)).toEqual([
      ['zl1', 2],
      ['zl2', 1],
    ]);

    jest.advanceTimersByTime(QUANTITY_REEL_IDLE_MS + QUANTITY_STEP_QUIET_MS);
    await settleWrites();
    expect(buys(store)).toHaveLength(2);
  });
});

/**
 * Velista `0211`, target state 9 (spec 10): They had none over a buy, whoever
 * made it, Change product at the sheet's top level, and the product page link.
 */
describe('SettleSheet: the default row’s sheet (velista 0211, spec 10)', () => {
  const bought = (participantId: string, at: string) =>
    ({ participantId, outcome: 'BOUGHT', at }) as BasketRowEntry['act'];

  /** Bought out, three units on one list and one on the other. */
  const boughtOut = (second: string) =>
    line({
      left: 0,
      bought: 4,
      state: 'DONE',
      entries: [
        entry('l1', 'zl1', 0, {
          bought: 3,
          asked: 3,
          state: 'DONE',
          act: bought('me', '2026-12-01T10:00:00Z'),
        }),
        entry('l2', 'zl2', 0, {
          bought: 1,
          asked: 1,
          state: 'DONE',
          act: bought(second, '2026-12-01T11:00:00Z'),
        }),
      ],
    });

  const OFFER = {
    price: 1.2,
    currency: 'EUR',
    unitPrice: 1.2,
    unitPriceLabel: null,
    comparablePrice: null,
    comparableBasis: null,
    observedAt: null,
    sourceKind: 'OFFICIAL_WEB',
    stale: false,
    priceScopeId: 's-dia',
    piecePrice: null,
  } as const;

  const GROUPED: BasketProduct = {
    id: 'i-milk',
    packCount: null,
    pieceCount: null,
    quantityStep: null,
    name: { en: 'Milk', es: 'Leche' },
    brand: null,
    imageUrl: null,
    size: 1,
    unit: 'LITER',
    offer: OFFER,
    offers: [],
    atShop: null,
    productGroupId: 'g-milk',
    categories: [],
    sectionIds: null,
    approxWeight: null,
  };

  const member = (id: string, unitPrice: number): CatalogItem => ({
    id,
    pieceCount: null,
    quantityStep: null,
    name: { en: id, es: id },
    brand: null,
    size: 1,
    unit: 'LITER',
    productGroupId: 'g-milk',
    categories: [],
    offer: { ...OFFER, price: unitPrice, unitPrice },
    chainPrices: [],
    imageUrl: null,
    packCount: null,
    unitBasis: null,
    approxWeight: null,
  });

  const cheaper = () =>
    fakeGroupMembers({
      members: { 'g-milk': [member('i-milk', 1.2), member('i-oat', 0.9)] },
    });

  const el = (fixture: ComponentFixture<SettleSheet>) =>
    fixture.nativeElement as HTMLElement;

  const noneButtons = (fixture: ComponentFixture<SettleSheet>) =>
    [
      ...el(fixture).querySelectorAll<HTMLButtonElement>('.actions button'),
    ].filter((button) =>
      (button.textContent ?? '').includes('basket.settle.none')
    );

  it('draws They had none on a bought row with nothing left, and sends `bought` with it', async () => {
    const { fixture, store } = await render({ lines: [boughtOut('me')] });
    store.settle.mockResolvedValue({ entries: [], skippedCount: 0 });

    expect(noneButtons(fixture)).toHaveLength(1);
    await pressNone(fixture);

    expect(store.settle).toHaveBeenCalledWith(
      LINE_ID,
      expect.objectContaining({ outcome: 'NOT_AVAILABLE', from: 0, bought: 4 })
    );
    // Said in the page's live region and drawn under the row (target state 9).
    expect(store.handOver).toHaveBeenCalledWith(
      'basket.defaultRow.noneOverBuy',
      { rowKey: LINE_ID, key: 'basket.defaultRow.noneOverBuy' }
    );
  });

  /** The owner's change of 2026-12-03: whoever made the buy. */
  it('draws it over another person’s buy too, and sends the whole buy', async () => {
    const { fixture, store } = await render({ lines: [boughtOut('ana')] });
    store.settle.mockResolvedValue({ entries: [], skippedCount: 0 });

    expect(noneButtons(fixture)).toHaveLength(1);
    await pressNone(fixture);

    expect(store.settle).toHaveBeenCalledWith(
      LINE_ID,
      expect.objectContaining({ outcome: 'NOT_AVAILABLE', from: 0, bought: 4 })
    );
  });

  it('offers Change product when another product of the group is cheaper, and keeps the search open under it', async () => {
    const { fixture } = await render({
      lines: [line({ productId: 'i-milk' })],
      products: new Map([['i-milk', GROUPED]]),
      groupMembers: cheaper(),
      search: true,
    });
    const change = [
      ...el(fixture).querySelectorAll<HTMLButtonElement>('.actions button'),
    ].find((button) =>
      (button.textContent ?? '').includes('basket.lists.changeProduct')
    );

    expect(change).toBeDefined();
    change?.click();

    const router = TestBed.inject(Router) as unknown as {
      navigateByUrl: jest.Mock;
    };
    const url = String(router.navigateByUrl.mock.calls.at(-1)?.[0]);
    expect(url).toContain(`/sheet/rows/${LINE_ID}/change`);
    expect(url).toContain('search=1');
  });

  it('draws no Change product when nothing in the group is cheaper', async () => {
    const { fixture } = await render({
      lines: [line({ productId: 'i-milk' })],
      products: new Map([['i-milk', GROUPED]]),
      groupMembers: fakeGroupMembers({
        members: { 'g-milk': [member('i-milk', 1.2), member('i-oat', 1.5)] },
      }),
    });

    expect(el(fixture).textContent).not.toContain('basket.lists.changeProduct');
  });

  it('links the product page under the title, and not for a guest', async () => {
    const owner = await render({
      lines: [line({ productId: 'i-milk' })],
      products: new Map([['i-milk', GROUPED]]),
    });
    expect(
      el(owner.fixture).querySelector('a.product-page')?.textContent
    ).toContain('basket.defaultRow.productPage');

    const guest = await render({
      meKind: 'GUEST',
      served: [],
      lines: [line({ productId: 'i-milk' })],
      products: new Map([['i-milk', GROUPED]]),
    });
    expect(el(guest.fixture).querySelector('a.product-page')).toBeNull();
  });
});

/** Velista `0226`, target 20. */
describe('SettleSheet: rows of one name in other categories (velista 0226)', () => {
  const NAMESAKE = line({
    rowKey: 'row-rice',
    productId: null,
    categoryId: 'c-rice',
    left: 1,
  });
  const section = (fixture: ComponentFixture<SettleSheet>) =>
    (fixture.nativeElement as HTMLElement).querySelector('.namesakes');

  it('lists them before the actions, and a press closes the sheet and asks for the row', async () => {
    const { fixture, sheets } = await render({
      lines: [line({ productId: null, categoryId: 'c-dish' }), NAMESAKE],
      categoryNames: new Map([
        ['c-dish', 'Prepared meals'],
        ['c-rice', 'Rice, pasta and pulses'],
      ]),
    });
    const drawn = section(fixture);
    expect(drawn?.querySelector('h3')?.textContent?.trim()).toBe(
      'basket.category.also'
    );
    expect(drawn?.querySelector('.namesake-category')?.textContent).toBe(
      'Rice, pasta and pulses'
    );
    expect(drawn?.querySelector('.namesake-amount')?.textContent).toContain(
      '1'
    );
    const actions = (fixture.nativeElement as HTMLElement).querySelector(
      '.actions'
    );
    expect(
      (drawn as Element).compareDocumentPosition(actions as Element) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(text(fixture)).toContain('Prepared meals');

    drawn?.querySelector<HTMLElement>('button')?.click();
    expect(sheets.dismiss).toHaveBeenCalledTimes(1);
    expect(TestBed.inject(RowJump).take()).toMatchObject({
      rowKey: 'row-rice',
      lineId: null,
    });
  });

  it('says "Unknown category" for one that left the tree, on the row and on its namesake', async () => {
    const orphan = { ...NAMESAKE, categoryId: 'c-gone' };
    const none = line({ productId: null, categoryId: null });
    const other = await render({
      lines: [none, orphan],
      categories: fakeCategoryStore([]),
    });
    expect(
      section(other.fixture)?.querySelector('.namesake-category')?.textContent
    ).toBe('basket.category.unknown');

    const own = await render({
      lines: [
        { ...none, categoryId: 'c-gone' },
        { ...NAMESAKE, categoryId: null },
      ],
      categories: fakeCategoryStore([]),
    });
    expect(
      section(own.fixture)?.querySelector('.namesake-category')?.textContent
    ).toBe('basket.category.none');
    expect(text(own.fixture)).toContain('basket.category.unknown');
  });

  it('says nothing of a category while the tree is not read, on the row and on its namesake', async () => {
    const { fixture } = await render({
      lines: [
        line({ productId: null, categoryId: 'c-gone' }),
        { ...NAMESAKE, categoryId: 'c-lost' },
      ],
      categories: fakeCategoryStore(),
    });
    expect(text(fixture)).not.toContain('basket.category.none');
    expect(text(fixture)).not.toContain('basket.category.unknown');
    expect(section(fixture)?.querySelector('.namesake-category')).toBeNull();
    expect(
      section(fixture)?.querySelector('.namesake-amount')?.textContent?.trim()
    ).toBe('1');
  });

  it('grouped by list, lists each plain row with its own amount, and a press goes to that one', async () => {
    const soup = (
      over: Partial<BasketRow>,
      ...lines: readonly BasketRowEntry[]
    ) =>
      line({
        content: 'Sopa',
        entries: lines.map((each) => ({ ...each, content: 'Sopa' })),
        ...over,
      });
    // The two plain lines are one row of the basket, which the page draws once
    // under each list.
    const { fixture, sheets } = await render({
      lines: [
        soup({ categoryId: 'c-dish', left: 1 }, entry('l1', 'zl1', 1)),
        soup(
          { rowKey: 'row-plain', left: 5, asked: 5 },
          entry('l1', 'zl-two', 2),
          entry('l2', 'zl-three', 3)
        ),
      ],
      categoryNames: new Map([['c-dish', 'Prepared meals']]),
    });
    TestBed.inject(BasketViewStore).setGrouping('list');
    fixture.detectChanges();

    const drawn = [
      ...(section(fixture)?.querySelectorAll<HTMLElement>('.namesake') ?? []),
    ];
    const wordsOf = (selector: string) =>
      drawn.map((each) =>
        each
          .querySelector(selector)
          ?.textContent?.replace(/[\s\u00b7]+/g, ' ')
          .trim()
      );
    expect(wordsOf('.namesake-amount')).toEqual(['2', '3']);
    expect(wordsOf('.namesake-where')).toEqual([
      'Weekly shop Home',
      'Flat Home',
    ]);
    expect(wordsOf('.namesake-category')).toEqual([
      'basket.category.none',
      'basket.category.none',
    ]);

    drawn[1].click();
    expect(sheets.dismiss).toHaveBeenCalledTimes(1);
    expect(TestBed.inject(RowJump).take()).toMatchObject({
      rowKey: 'row-plain',
      lineId: 'zl-three',
    });
  });

  it('has no section on a row with no namesake', async () => {
    const { fixture } = await render({
      lines: [line({ productId: null, categoryId: 'c-dish' })],
    });
    expect(section(fixture)).toBeNull();
  });
});
