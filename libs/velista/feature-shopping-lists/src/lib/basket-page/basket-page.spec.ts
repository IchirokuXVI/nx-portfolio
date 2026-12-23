import { signal, type WritableSignal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  ActivatedRoute,
  convertToParamMap,
  Router,
  RouterOutlet,
  type NavigationExtras,
  type Params,
} from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorService,
  RokuTranslatorTestingModule,
} from '@portfolio/localization/rokutranslator-angular';
import {
  BASKET_SERVICE,
  BasketChangeStore,
  BasketListStore,
  BasketStore,
  BasketViewStore,
  ChangeLandingStore,
  fakeCategoryStore,
  fakeGroupMembers,
  fakeItemNames,
  fakeShopDetailStore,
  fakeShopSectionsStore,
  GatewayError,
  ListRowsStore,
  MemberNames,
  MEMORY_CATEGORIES,
  MEMORY_SHOP_MAPS,
  NetworkError,
  provideFakeCategoryStore,
  provideFakeGroupMembers,
  provideFakeItemNames,
  provideFakeShopDetailStore,
  provideFakeShopSectionsStore,
  SessionStore,
  type FakeCategoryStore,
  type FakeGroupMembers,
  type FakeItemNames,
  type FakeShopDetailStore,
  type FakeShopSectionsStore,
  type ShopDetailRead,
} from '@portfolio/velista/data-access';
import {
  basketRowNamesakes,
  DEFAULT_BASKET_VIEW_STATE,
  QUANTITY_STEP_QUIET_MS,
  SUGGEST_DEBOUNCE_MS,
  type AbsorbedExtra,
  type BasketAccessEnded,
  type BasketListRef,
  type BasketParticipant,
  type BasketPresenceEntry,
  type BasketProduct,
  type BasketRow,
  type BasketRowEntry,
  type BasketRowResult,
  type BasketShop,
  type CatalogItem,
  type CatalogSuggestion,
  type CategoryNode,
  type ErrorCode,
  type LineUnit,
} from '@portfolio/velista/models';
import {
  PageReturn,
  provideFakeBrowserFacade,
  provideVelistaTesting,
  sheetSegments,
  StorageKeys,
} from '@portfolio/velista/platform';
import {
  ExtraAskHost,
  LineComposer,
  ListPicker,
  NoPricesNote,
  type SuggestionHolding,
  type SuggestionHoldingChange,
} from '@portfolio/velista/ui';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BehaviorSubject } from 'rxjs';
import { basketDoors } from '../basket-menu';
import { BasketRow as BasketRowComponent } from '../basket-row/basket-row';
import { HeldBuy } from '../held-buy';
import { RowJump } from '../row-jump';
import { BasketPage } from './basket-page';
import { ExtraAskHandoff } from './extra-ask-handoff';

/**
 * The basket's header, once the basket is live (plan 0048, sections 4 and 5).
 *
 * Three claims are drawn here and each one is a sentence about the present tense
 * that something has to be checking:
 *
 * - **The faces are who is connected**, not who has ever joined. Those two answers
 *   agree all through a shop and diverge exactly when it matters, which is
 *   afterwards, when everybody has gone home and the participant list still claims
 *   a crowd.
 * - **They empty when the socket drops**, rather than freezing at their last known
 *   value. A frozen face row is the same lie one trip later.
 * - **The screen says which of the two baskets it is.** A live basket and a
 *   refetching one look identical while nobody else is shopping, so the difference
 *   is said rather than left to be discovered.
 *
 * And the fourth, which is section 7: a removed participant is **told**, on a
 * screen that stays readable. The person holding the phone is standing in a shop
 * with a trolley, and a basket that vanished under them with no sentence would be
 * indistinguishable from a crash.
 */

/** A store whose live half a spec drives by hand. The connection is `BasketSocket`'s. */
interface FakeStore {
  /** Not today, which the default row's bar sends (velista `0211`). */
  readonly skip: jest.Mock;
  /** A chain for every line of a row (velista `0211`, backend `0283`). */
  readonly chooseRowSupermarket: jest.Mock;
  readonly live: WritableSignal<boolean>;
  readonly revoked: WritableSignal<boolean>;
  /**
   * Why the reader is off the basket, once they are (velista `0094`).
   *
   * Null while they are still on it, which is every spec that is not about the
   * ended state. `UNKNOWN` and `REMOVED` draw one sentence and `EXPIRED` draws
   * another.
   */
  readonly accessEnded: WritableSignal<BasketAccessEnded | null>;
  /**
   * How the read has got on, writable so a spec can put the page on the state a
   * refusal leaves it in.
   *
   * Ready everywhere else, which is what nearly every test on this page wants.
   */
  readonly state: WritableSignal<string>;
  readonly present: WritableSignal<readonly BasketPresenceEntry[]>;
  readonly participants: WritableSignal<readonly BasketParticipant[]>;
  readonly opened: string[];
  /** Every time the page said the shopper has gone. See the teardown test. */
  readonly leave: jest.Mock<void, []>;
  /** The rows, writable so a spec can stand in for the refetch a refusal does. */
  readonly rows: WritableSignal<readonly BasketRow[]>;
  /** What the store last failed with, which is where the row's sentence comes from. */
  readonly error: WritableSignal<unknown>;
  /**
   * The store's write of a partial buy, which no control on the page calls since
   * velista `0190` took the reel off the row. Kept so a spec can say so.
   */
  readonly setLeft: jest.Mock;
  /** Every settle the page sent from a row's status control. */
  readonly settle: jest.Mock;
  /** Every revert, which is the other direction of the same control. */
  readonly revert: jest.Mock;
  /** Where the page navigated, so a spec can see the settle sheet being opened. */
  readonly navigate: jest.Mock;
  /** Whether the trip is over, writable so a spec can end one (plan 0057). */
  readonly finished: WritableSignal<boolean>;
  /** How many rows are still to do, **by the server**, which the prompt waits for. */
  readonly pending: WritableSignal<number>;
  /** Every status write the page made, on the **owner's** surface (plan 0057). */
  readonly setStatus: jest.Mock;
  /** Every refetch, so a spec can see the screen being brought up to date. */
  readonly refresh: jest.Mock;
  /** The device's shop, which `BasketStore.readAtShop` sets (velista `0102`). */
  readonly readAt: WritableSignal<string | null>;
  readonly readAtShop: jest.Mock;
  /** Every product the basket named, which is the other half of what a search reads. */
  readonly products: WritableSignal<ReadonlyMap<string, BasketProduct>>;
  /** The lists this reader was served, which the filter sheet offers. */
  readonly lists: WritableSignal<ReadonlyMap<string, BasketListRef>>;
  /** How much of the **whole** basket is got, which a search must never change. */
  readonly progress: WritableSignal<{
    done: number;
    unavailable: number;
    total: number;
  }>;
  /**
   * The sentence a sheet handed the page on its way out (velista `0092`,
   * section 6.2).
   *
   * Writable, because what a spec is asserting is that the page **says** it: the
   * sheet that composed it is gone by then, so a spec stands in for it.
   */
  readonly handedOver: WritableSignal<{
    text: string;
    seq: number;
    notice?: { rowKey: string; key: string };
  } | null>;
  readonly handOver: jest.Mock;
  /** Whether an add is out, which the composer's button waits on. */
  readonly adding: WritableSignal<boolean>;
  /** Every line added from the dock, and what it answered. */
  readonly addLine: jest.Mock;
  /** "Count the extra" (velista `0208`), and what it answered. */
  readonly countExtra: jest.Mock;
}

/**
 * The tree the page names its parent headings from (velista `0138`): the memory
 * slice, and the roots the fixtures here put their leaves under.
 */
const PAGE_TREE: readonly CategoryNode[] = [
  ...MEMORY_CATEGORIES,
  ...[
    ['cat-root', 'Groceries'],
    ['cat-other', 'Other'],
    ['cat-fruit-and-vegetables', 'Fruit and vegetables'],
  ].map(
    ([id, en], position): CategoryNode => ({
      id,
      parentId: null,
      slug: id.slice('cat-'.length),
      name: { en, es: en },
      position: 100 + position,
      itemCount: 0,
    })
  ),
];

interface Options {
  /** The names of the members of a group, by user id (velista `0208`). */
  readonly memberNames?: Readonly<Record<string, string>>;
  /** `?search=1`, the open search (velista `0109`). */
  readonly search?: boolean;
  /** What `PageReturn` hands back, which makes this arrival a return to the basket. */
  readonly returned?: unknown;
  readonly live?: boolean;
  readonly revoked?: boolean;
  /** Why the reader lost the basket, for the two endings of velista `0094`. */
  readonly accessEnded?: BasketAccessEnded | null;
  readonly present?: readonly BasketPresenceEntry[];
  readonly participants?: readonly BasketParticipant[];
  /** Who the reader is on this basket. The owner alone gets the share control. */
  readonly me?: BasketParticipant | null;
  /** Their account name, which is the one name the basket itself never carries. */
  readonly username?: string | null;
  /** Whether the reader is signed in. Most readers here are. */
  readonly signedIn?: boolean;
  /** The rows on the basket. Empty draws the empty state. */
  readonly lines?: readonly BasketRow[];
  /** Whether the trip is over (plan 0057). A finished basket draws no controls. */
  readonly finished?: boolean;
  /** Which basket this is (velista `0091`). `LIVE` draws the other surface. */
  readonly kind?: 'GENERATED' | 'LIVE' | 'UNKNOWN';
  /**
   * How many rows are still to do, **by the server**.
   *
   * Zero with rows on the basket is what makes the "all done" prompt appear. The
   * two are stated separately for the reason the store reads it rather than
   * counting the array: a `SKIPPED` row is pending and this side cannot know that
   * (velista `0090`, section 6).
   */
  readonly unsettled?: number;
  /** Whether a finish or a reopen lands. False is the failure the banner reports. */
  readonly statusWriteLands?: boolean;
  /** The products the rows name, so a search can match a name or a brand (`0074`). */
  readonly products?: ReadonlyMap<string, BasketProduct>;
  /**
   * The covered lists this reader was served (`0090`). Empty is a guest, who is
   * served none, so the filter sheet draws no lists section and the chip row can
   * hold no list chip.
   */
  readonly served?: readonly BasketListRef[];
  /** What the progress sentence counts. Defaults to a basket nobody has started. */
  readonly progress?: { done: number; unavailable: number; total: number };
  /**
   * What this device already remembers about how to draw a basket (`0076`).
   *
   * Empty by default, which is a device that has never been here. Seeding it is how
   * a test says the shopper made a choice on their last trip, since the page reads
   * the record itself once the basket has loaded.
   */
  readonly storage?: Map<string, string>;
  /**
   * Whether the translator echoes the values a key was given as well as the key.
   *
   * Off by default, so every assertion in this file that reads a bare key out of
   * the DOM still reads one. On for the count, which is the one string here whose
   * **arguments** are the claim: "3 of 12" is the sentence that tells a search that
   * found nothing apart from one that broke (`0059` section 7).
   */
  readonly echoValues?: boolean;
  /** What the catalog says each product group holds. */
  readonly groupMembers?: FakeGroupMembers;
  /** The products the catalog has resolved, for the add choice's rows (velista `0170`). */
  readonly itemNames?: FakeItemNames;
  /**
   * How many changes are new to this viewer (velista `0093`, section 5).
   *
   * Zero by default, which is a basket nobody has changed under the reader, and
   * draws no banner. The number is the **server's**: the page never counts it
   * and never takes it down after a tap.
   */
  readonly unseenChanges?: number;
  /**
   * The shop this device reads the basket at, already answered (velista `0102`),
   * or none. What the usual filter of velista `0104` needs to have anything to do.
   */
  readonly readAtShop?: BasketShop;
  /** The shops' aisles already read, or none (velista `0120`). */
  readonly shopSections?: FakeShopSectionsStore;
  /** The category tree, landed with {@link PAGE_TREE} unless a test says (`0138`). */
  readonly categories?: FakeCategoryStore;
  readonly shopDetails?: FakeShopDetailStore;
}

function guest(
  participantId: string,
  guestNumber: number,
  displayName: string | null = null
): BasketPresenceEntry {
  return {
    participantId,
    kind: 'GUEST',
    displayName,
    guestNumber,
    userId: null,
  };
}

/**
 * Somebody with an account who is not the owner (velista `0092`, section 7.1).
 *
 * The composer's rule turns on holding an account rather than on being the
 * owner, so this is the reader that tells the two conditions apart: they get the
 * field where a guest does not, and they lose it when the basket covers no list
 * they may write.
 */
function registered(participantId = 'p-dana'): BasketPresenceEntry {
  return {
    participantId,
    kind: 'REGISTERED',
    displayName: 'Dana',
    guestNumber: null,
    userId: 'u-2',
  };
}

function owner(participantId = 'p-owner'): BasketPresenceEntry {
  return {
    participantId,
    kind: 'OWNER',
    displayName: null,
    guestNumber: null,
    userId: 'u-1',
  };
}

/** One row of the basket, with one entry unless a test says otherwise. */
function line(content: string, overrides: Partial<BasketRow> = {}): BasketRow {
  const left = overrides.left ?? 1;
  const bought = overrides.bought ?? 0;
  return {
    rowKey: `row-${content}`,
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
    entries: [entry(null, `zl-${content}`, left, { content })],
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
    content: '',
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

/** The two lists the fixtures below are served, which is what the sheet offers. */
const SERVED = [
  ref('l-groceries', 'Groceries'),
  ref('l-weekly', 'Weekly shop'),
];

/** What a row write answers: the lines of the row as they now stand. */
function rowResult(row: BasketRow): BasketRowResult {
  return { entries: row.entries, skippedCount: 0 };
}

function participant(entry: BasketPresenceEntry): BasketParticipant {
  return {
    id: entry.participantId,
    kind: entry.kind,
    displayName: entry.displayName,
    username: null,
    guestNumber: entry.guestNumber,
    userId: entry.userId,
    joinedAt: null,
    lastSeenAt: null,
    shareLinkId: null,
    // Nobody in these fixtures is on the basket with a link unless a spec says
    // so: an expiry is what makes the visit notice appear, and it would
    // otherwise be drawn over every test on this page.
    expiresAt: null,
  };
}

/** Somebody a link let in, whose time on the basket runs out (velista `0094`). */
function visitor(
  entry: BasketPresenceEntry,
  endsInMinutes: number
): BasketParticipant {
  return {
    ...participant(entry),
    shareLinkId: 'sl1',
    expiresAt: new Date(Date.now() + endsInMinutes * 60 * 1000),
  };
}

/**
 * A route's query as the router keeps it: observable, merged into by a navigation, and
 * replaced by a navigation to a whole URL.
 */
function queryOnRoute(initial: Params) {
  const queryParamMap = new BehaviorSubject(convertToParamMap(initial));
  let params: Params = initial;

  return {
    queryParamMap,
    set(next: Params): void {
      params = next;
      queryParamMap.next(convertToParamMap(next));
    },
    /** `queryParamsHandling: 'merge'`, where a null takes a parameter off. */
    merged(extra: Params | null | undefined): Params {
      const next: Params = { ...params };
      for (const [key, value] of Object.entries(extra ?? {})) {
        if (value === null || value === undefined) {
          delete next[key];
        } else {
          next[key] = value;
        }
      }
      return next;
    },
  };
}

/** The names of the header's actions, in the order they are drawn. */
function headerActions(fixture: ComponentFixture<BasketPage>): string[] {
  return Array.from(
    (fixture.nativeElement as HTMLElement).querySelectorAll(
      'lib-page-header button[libPageHeaderAction]'
    ),
    (button) => button.getAttribute('aria-label') ?? ''
  );
}

async function render(options: Options = {}): Promise<{
  fixture: ComponentFixture<BasketPage>;
  store: FakeStore;
  /** What the page kept for a return to it, and under which key. */
  returns: { keep: jest.Mock; recall: jest.Mock };
}> {
  TestBed.resetTestingModule();

  const returns = {
    keep: jest.fn(),
    recall: jest.fn(() => options.returned ?? null),
  };

  const me = options.me === undefined ? participant(owner()) : options.me;
  // The device's shop (velista `0102`), read at once by this double.
  const readAt = signal<string | null>(options.readAtShop?.id ?? null);

  const store: FakeStore = {
    skip: jest.fn(
      (rowKey: string): Promise<BasketRowResult | null> =>
        Promise.resolve(rowResult(line(rowKey)))
    ),
    chooseRowSupermarket: jest.fn(
      (rowKey: string): Promise<BasketRowResult | null> =>
        Promise.resolve(rowResult(line(rowKey)))
    ),
    live: signal(options.live ?? true),
    revoked: signal(options.revoked ?? false),
    accessEnded: signal<BasketAccessEnded | null>(options.accessEnded ?? null),
    state: signal<string>('ready'),
    present: signal(options.present ?? []),
    participants: signal(options.participants ?? []),
    opened: [],
    leave: jest.fn(),
    rows: signal<readonly BasketRow[]>(options.lines ?? []),
    error: signal<unknown>(null),
    /** A partial buy, which nothing on the page sends (velista `0190`). */
    setLeft: jest.fn(
      (rowKey: string): Promise<BasketRowResult | null> =>
        Promise.resolve(rowResult(line(rowKey)))
    ),
    settle: jest.fn(
      (rowKey: string): Promise<BasketRowResult | null> =>
        Promise.resolve(rowResult(line(rowKey)))
    ),
    revert: jest.fn(
      (rowKey: string): Promise<BasketRowResult | null> =>
        Promise.resolve(rowResult(line(rowKey)))
    ),
    navigate: jest.fn().mockResolvedValue(true),
    finished: signal(options.finished ?? false),
    pending: signal(options.unsettled ?? options.lines?.length ?? 0),
    setStatus: jest.fn().mockResolvedValue(
      (options.statusWriteLands ?? true)
        ? { state: 'succeeded' }
        : {
            state: 'failed',
            error: new NetworkError('c1', 'generated.setStatus'),
          }
    ),
    refresh: jest.fn().mockResolvedValue(undefined),
    readAt,
    readAtShop: jest.fn((locationId: string | null) => {
      readAt.set(locationId);
      return Promise.resolve();
    }),
    categoryNames: signal<ReadonlyMap<string, string>>(new Map()),
    namesakes() {
      return basketRowNamesakes(this.rows());
    },
    products: signal<ReadonlyMap<string, BasketProduct>>(
      options.products ?? new Map()
    ),
    lists: signal<ReadonlyMap<string, BasketListRef>>(
      new Map((options.served ?? []).map((held) => [held.listId, held]))
    ),
    progress: signal(options.progress ?? { done: 0, unavailable: 0, total: 0 }),
    handedOver: signal<{
      text: string;
      seq: number;
      notice?: { rowKey: string; key: string };
    } | null>(null),
    handOver: jest.fn(),
    adding: signal(false),
    // An add answers the line it made or raised, which the store folds into the
    // row of its product.
    addLine: jest.fn(
      (body: { content: string }): Promise<BasketRowResult | null> =>
        Promise.resolve(rowResult(line(body.content)))
    ),
    countExtra: jest.fn().mockResolvedValue({ state: 'counted' }),
  };

  const paramMap = convertToParamMap({ basketId: 'basket-saturday' });

  // The URL's query, which holds whether the search is open (velista `0109`). The
  // router below moves it the way the real one would, so opening the search, Cancel
  // and the phone's back button all reach the page through the route, as they do in
  // the app.
  const url = queryOnRoute(options.search === true ? { search: '1' } : {});
  store.navigate.mockImplementation(
    (commands: readonly unknown[], extras?: NavigationExtras) => {
      if (commands.length === 0) {
        url.set(url.merged(extras?.queryParams));
      }
      return Promise.resolve(true);
    }
  );

  await TestBed.configureTestingModule({
    imports: [BasketPage, RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideVelistaTesting({ basePath: '' }),
      { provide: RokuLocaleStore, useValue: { locale: signal('en') } },
      ChangeLandingStore,
      // The bottom bar's owner, as a double (velista `0117`): the router here is a
      // fake with no state to read, and what matters is what the page tells it.
      { provide: PageReturn, useValue: returns },
      {
        provide: Router,
        useValue: {
          navigate: store.navigate,
          navigateByUrl: jest.fn((to: string) => {
            url.set(
              Object.fromEntries(new URL(to, 'http://velista').searchParams)
            );
            return Promise.resolve(true);
          }),
          // What `ListSearchNavigation.close` builds its fallback from.
          createUrlTree: (_: unknown, extras?: NavigationExtras) =>
            url.merged(extras?.queryParams),
          serializeUrl: (params: Params) =>
            `/shopping-lists/basket-saturday${
              Object.keys(params).length === 0
                ? ''
                : `?${new URLSearchParams(params)}`
            }`,
        },
      },
      {
        provide: ActivatedRoute,
        useValue: {
          // A subject, so a test can move the id under the page the way the router
          // does when one basket's address is replaced by another's.
          paramMap: new BehaviorSubject(paramMap),
          queryParamMap: url.queryParamMap,
          snapshot: {
            paramMap,
            get queryParamMap() {
              return url.queryParamMap.value;
            },
            // What the route says about which basket to open (velista `0091`):
            // `live` for the caller's own, absent for a basket named by its id.
            data: options.kind === 'LIVE' ? { basket: 'live' } : {},
          },
          // The sheets the route declares, which is how the page knows whether there
          // is a finish sheet to offer (velista `0130`): `shopping-lists/live` has
          // none, because a `LIVE` basket is never finished.
          routeConfig: {
            children:
              options.kind === 'LIVE'
                ? [{ path: 'sheet/more' }]
                : [{ path: 'sheet/more' }, { path: 'sheet/finish' }],
          },
          parent: null,
        },
      },
      {
        provide: SessionStore,
        useValue: {
          username: signal(options.username ?? null),
          isAuthenticated: signal(options.signedIn ?? true),
        },
      },
      {
        provide: BasketStore,
        useValue: {
          basket: signal({
            id: 'basket-saturday',
            kind: options.kind ?? 'GENERATED',
            name: 'Saturday shop',
            // Where the trip has got to, **on the basket**, which is where the page
            // reads it from since velista `0091`: `selectBasketSurface` decides the
            // banner, the finish control and the prompt from the basket it is
            // handed, so a fixture that left this `OPEN` and moved a separate flag
            // would be describing a basket the server cannot send.
            status: (options.finished ?? false) ? 'FINISHED' : 'OPEN',
            createdAt: null,
            rows: store.rows(),
            lists: options.served ?? [],
            participants: options.participants ?? [],
            me,
            products: new Map(),
            scopes: new Map(),
            categories: new Map(),
            // The shop the read was made at, which names it (velista `0102`).
            shop: options.readAtShop ?? null,
            progress: options.progress ?? {
              done: 0,
              unavailable: 0,
              total: 0,
            },
            pending: options.unsettled ?? options.lines?.length ?? 0,
            unseenChangeCount: options.unseenChanges ?? 0,
            newestUnseenChangeId:
              (options.unseenChanges ?? 0) > 0 ? 'chg-newest' : null,
          }),
          state: store.state,
          rows: store.rows,
          lists: store.lists,
          products: store.products,
          categoryNames: store.categoryNames,
          namesakes: () => store.namesakes(),
          // The device's shop (velista `0102`), read at once by this double.
          readAt: store.readAt,
          shopRead: store.readAt,
          readAtShop: store.readAtShop,
          error: store.error,
          progress: store.progress,
          pending: store.pending,
          busyRows: signal(new Set<string>()),
          participantsById: signal(new Map<string, BasketParticipant>()),
          me: signal(me),
          live: store.live,
          revoked: store.revoked,
          accessEnded: store.accessEnded,
          present: store.present,
          participants: store.participants,
          kind: signal(options.kind ?? 'GENERATED'),
          // How a sheet over this page addresses its basket (velista `0091`).
          address: signal({ basketId: 'basket-saturday' }),
          isOpen: signal(!(options.finished ?? false)),
          // A sheet that could not find its row says so once, through the page.
          rowGone: signal(0),
          sayRowGone: jest.fn(),
          // A sentence a sheet composed on its way out, for this page to say in
          // the one live region this screen has (velista `0092`, section 6.2).
          handedOver: store.handedOver,
          handOver: store.handOver,
          // What the composer needs: whether an add is out, and the add itself.
          adding: store.adding,
          addLine: store.addLine,
          countExtra: store.countExtra,
          itemIdFor: () => undefined,
          skip: store.skip,
          chooseRowSupermarket: store.chooseRowSupermarket,
          unskip: jest.fn().mockResolvedValue(null),
          setDemand: jest.fn().mockResolvedValue(null),
          lineLeft: (result: BasketRowResult, lineId: string) =>
            !result.entries.some((held) => held.lineId === lineId),
          rowFor: (key: string) =>
            store.rows().find((row) => row.rowKey === key) ??
            store
              .rows()
              .find((row) => row.entries.some((held) => held.lineId === key)) ??
            null,
          open: (id: string) => {
            store.opened.push(id);
            return Promise.resolve();
          },
          // The caller's own basket, which takes no id: the route is a word and
          // the server hands the id back on the answer.
          openLive: () => {
            store.opened.push('live');
            return Promise.resolve();
          },
          leave: store.leave,
          finished: store.finished,
          refresh: store.refresh,
          settle: store.settle,
          revert: store.revert,
          setLeft: store.setLeft,
          renameRow: () => Promise.resolve(null),
          suggest: () => Promise.resolve([]),
        },
      },
      // The owner's surface, which is where the one write of plan 0057 goes: the
      // route behind it is account authenticated, so a guest cannot reach it with
      // any token they hold. The page injects it for every reader and calls it only
      // through a control the owner alone is drawn.
      {
        provide: BasketListStore,
        useValue: {
          setStatus: store.setStatus,
        },
      },
      // Listed after the testing module's own, which is what makes it win: a
      // translator that echoes its values, for the assertions that are about the
      // numbers a sentence was given rather than about which sentence was chosen.
      ...(options.echoValues === true
        ? [
            {
              provide: RokuTranslatorService,
              useValue: {
                loaded: signal(true),
                locale: signal('en'),
                getLocale: () => 'en',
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
      // The real one, not a fake: it is the thing under test for plan 0074 and it
      // needs nothing this harness does not already stand in for, since everything
      // it reads comes off `BasketStore` and the locale store above.
      BasketViewStore,
      // The third store the route provides (velista `0093`). The page never
      // draws an entry from it and still lets it go on the way out, so the
      // instance has to exist; the banner's count comes off the basket read.
      BasketChangeStore,
      // The one thing it reaches past `BasketStore` for. This file fakes the
      // store rather than the gateway, so the real token behind it is not
      // provided anywhere; the sheet is what exercises these two calls.
      {
        provide: BASKET_SERVICE,
        useValue: {
          changes: jest.fn().mockResolvedValue({ items: [], nextCursor: null }),
          acknowledgeChanges: jest.fn().mockResolvedValue(undefined),
        },
      },
      // ...except this device's storage, which `0076` gave it. A fresh `Map` per
      // test and not the real facade: jsdom hands every test in this file the same
      // `localStorage`, so a test that chose an order would hand it to the next
      // page to open, through the restore the page now runs on load.
      //
      // A device that answered "Don't ask again" by default, so a buy here is
      // written at once; the shop question (velista `0141`) seeds its own.
      provideFakeBrowserFacade(
        options.storage ?? new Map([[StorageKeys.shopAskOff, 'true']])
      ),
      provideFakeGroupMembers(options.groupMembers ?? fakeGroupMembers()),
      {
        provide: MemberNames,
        useValue: {
          nameOf: (_zoneId: string, userId: string) =>
            options.memberNames?.[userId] ?? null,
          ensure: jest.fn().mockResolvedValue(undefined),
        },
      },
      provideFakeItemNames(options.itemNames ?? fakeItemNames()),
      provideFakeShopSectionsStore(
        options.shopSections ?? fakeShopSectionsStore()
      ),
      provideFakeCategoryStore(
        options.categories ?? fakeCategoryStore(PAGE_TREE)
      ),
      provideFakeShopDetailStore(options.shopDetails ?? fakeShopDetailStore()),
      // The device's choice of view (velista 0202), real, over the storage above.
      ListRowsStore,
    ],
  }).compileComponents();

  const fixture = TestBed.createComponent(BasketPage);
  fixture.detectChanges();
  await Promise.resolve();
  fixture.detectChanges();

  return { fixture, store, returns };
}

function faces(fixture: ComponentFixture<BasketPage>): HTMLElement[] {
  return Array.from(
    (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
      '.faces .face'
    )
  );
}

function query(
  fixture: ComponentFixture<BasketPage>,
  selector: string
): HTMLElement | null {
  return (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
    selector
  );
}

function text(fixture: ComponentFixture<BasketPage>): string {
  return (fixture.nativeElement as HTMLElement).textContent ?? '';
}

function field(fixture: ComponentFixture<BasketPage>): HTMLInputElement {
  const found = (fixture.nativeElement as HTMLElement).querySelector(
    'lib-line-composer input.field'
  );
  if (found === null) {
    throw new Error('there is no composer to type into');
  }
  return found as HTMLInputElement;
}

/**
 * A finger that goes down on `target` and moves 40px up, as `DragReleasesField` hears
 * it. jsdom has no `PointerEvent`, so the pointer events are mouse events with the
 * pointer's fields defined on them, and the touch events carry their `touches`.
 */
function touchDrag(target: HTMLElement): void {
  const pointer = (type: string, y: number) => {
    const event = new MouseEvent(type, {
      clientX: 0,
      clientY: y,
      bubbles: true,
    });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    Object.defineProperty(event, 'pointerType', { value: 'touch' });
    Object.defineProperty(event, 'isPrimary', { value: true });
    return event;
  };
  const touch = (type: string, y: number | null) => {
    const event = new Event(type, { bubbles: true });
    Object.defineProperty(event, 'touches', {
      value: y === null ? [] : [{ clientX: 0, clientY: y }],
    });
    return event;
  };

  target.dispatchEvent(pointer('pointerdown', 200));
  target.dispatchEvent(touch('touchstart', 200));
  target.dispatchEvent(pointer('pointercancel', 200));
  target.dispatchEvent(touch('touchmove', 160));
  target.dispatchEvent(touch('touchend', null));
}

/** Type, and let the composer hear it, exactly as a keyboard does. */
function typeInto(fixture: ComponentFixture<BasketPage>, typed: string): void {
  const input = field(fixture);
  input.value = typed;
  input.dispatchEvent(new Event('input'));
  fixture.detectChanges();
}

/** Submit the composer, the way the phone keyboard's Go key does. */
async function submit(fixture: ComponentFixture<BasketPage>): Promise<void> {
  const form = (fixture.nativeElement as HTMLElement).querySelector(
    'lib-line-composer form.composer'
  );
  if (form === null) {
    throw new Error('there is no composer to submit');
  }
  form.dispatchEvent(new Event('submit'));
  // The add is a promise the page awaits before it decides whether to put the text
  // back, so the assertion has to come after the microtasks it queued. Drained by
  // hand rather than through `whenStable`, which hangs in a zoneless spec.
  await Promise.resolve();
  await Promise.resolve();
  fixture.detectChanges();
}

/** The header's menu button (velista `0130`, section 6.1). */
const MENU = 'lib-page-header button.more';

describe('the basket header, live', () => {
  /**
   * The faces sit at the leading edge of the tools row since velista `0130`: a
   * header holds only a title. The tools row is drawn over lines, so every basket
   * here has one.
   */
  describe('the face row', () => {
    const lines = [line('Milk')];

    it('is who is connected, not who has ever joined', async () => {
      // Everybody has gone home: four people can open this basket and none of them
      // is holding it. The participant list would draw four faces here.
      const { fixture } = await render({
        lines,
        present: [],
        participants: [
          participant(owner()),
          participant(guest('p-1', 1)),
          participant(guest('p-2', 2)),
          participant(guest('p-3', 3)),
        ],
      });

      expect(faces(fixture)).toHaveLength(0);
      // The sheet is still reachable, because "everybody who can open this" is a
      // question worth answering and is a different one. Its door is a row of the
      // menu now, so the menu is there.
      expect(query(fixture, MENU)).not.toBeNull();
    });

    it('draws one face per person holding the basket open', async () => {
      const { fixture } = await render({
        lines,
        present: [owner(), guest('p-1', 1), guest('p-2', 2)],
        participants: [participant(owner()), participant(guest('p-1', 1))],
      });

      expect(faces(fixture)).toHaveLength(3);
    });

    it('draws them at the leading edge of the tools row, not in the header', async () => {
      const { fixture } = await render({
        lines,
        present: [owner(), guest('p-1', 1)],
        participants: [participant(owner())],
      });

      const button = query(fixture, 'lib-list-tools .faces');
      expect(button).not.toBeNull();
      expect(query(fixture, 'lib-page-header .faces')).toBeNull();
      // Before the count, so it is the first thing in the row.
      expect(button?.nextElementSibling?.classList.contains('progress')).toBe(
        true
      );
    });

    it('opens the people sheet, under the name it had in the header', async () => {
      const { fixture, store } = await render({
        lines,
        present: [owner()],
        participants: [participant(owner())],
      });
      const button = query(fixture, 'lib-list-tools .faces');

      expect(button?.getAttribute('aria-label')).toBe('basket.people.open');
      button?.click();

      expect(store.navigate).toHaveBeenCalledWith(
        ['sheet', 'people'],
        expect.anything()
      );
    });

    it('empties when the socket drops rather than freezing', async () => {
      const { fixture, store } = await render({
        lines,
        present: [owner(), guest('p-1', 1)],
        participants: [participant(owner()), participant(guest('p-1', 1))],
      });
      expect(faces(fixture)).toHaveLength(2);

      // A stale face row is a claim about the present tense that nothing is
      // checking. The store empties presence; this is the screen agreeing.
      store.present.set([]);
      store.live.set(false);
      fixture.detectChanges();

      expect(faces(fixture)).toHaveLength(0);
    });

    it('tells two unnamed guests apart', async () => {
      // The header used to slice two characters off the label, so an owner and
      // three guests all rendered the same bubble.
      const { fixture } = await render({
        lines,
        present: [guest('p-1', 1), guest('p-2', 2)],
      });

      const drawn = faces(fixture).map((face) => face.textContent?.trim());
      expect(new Set(drawn).size).toBe(2);
    });

    it('draws the letter the people sheet draws, not the role word', async () => {
      // A presence entry carries no username, so the face fell through to "Owner"
      // for a member reading and "Member" for the owner, while the sheet, built
      // from participants, drew the username's letter for the same person.
      const reader = participant({
        ...guest('p-me', 1),
        kind: 'REGISTERED',
        guestNumber: null,
        userId: 'u-2',
      });
      const { fixture } = await render({
        lines,
        me: reader,
        present: [owner()],
        participants: [{ ...participant(owner()), username: 'zoe' }, reader],
      });

      expect(faces(fixture).map((face) => face.textContent?.trim())).toEqual([
        'Z',
      ]);
    });

    it('marks a guest as a guest, and the owner not', async () => {
      const { fixture } = await render({
        lines,
        present: [owner(), guest('p-1', 1)],
      });

      const marked = faces(fixture).map((face) =>
        face.classList.contains('is-guest')
      );
      expect(marked).toEqual([false, true]);
    });

    it('never says “anonymous”', async () => {
      // Section 5.1: the distinction is drawn, the judgement is not.
      const { fixture } = await render({
        lines,
        present: [owner(), guest('p-1', 1), guest('p-2', 2)],
      });

      expect(text(fixture).toLowerCase()).not.toContain('anonymous');
    });

    it('collapses a crowd rather than growing the row', async () => {
      const { fixture } = await render({
        lines,
        present: [
          owner(),
          guest('p-1', 1),
          guest('p-2', 2),
          guest('p-3', 3),
          guest('p-4', 4),
        ],
      });

      expect(faces(fixture)).toHaveLength(4);
      expect(query(fixture, '.face.is-overflow')).not.toBeNull();
    });
  });

  /**
   * The one header every page draws (velista `0130`). No basket page has a back
   * chevron (velista `0111`), so the left end holds the tab's icon, and the right
   * end holds three quick actions: share, the map and the menu.
   */
  describe('the header', () => {
    const registered = (): BasketParticipant =>
      participant({
        ...guest('p-me', 1),
        kind: 'REGISTERED',
        guestNumber: null,
        userId: 'u-2',
      });

    it('is outside the scroller, so it never scrolls away', async () => {
      const { fixture } = await render({ me: participant(owner()) });

      expect(query(fixture, 'lib-page-header')).not.toBeNull();
      expect(query(fixture, 'main lib-page-header')).toBeNull();
      // The scroller is the column the page scrolls, right after the header.
      const next = query(fixture, 'lib-page-header')?.nextElementSibling;
      expect(next?.tagName).toBe('MAIN');
    });

    it('holds the basket’s name as the page’s one title', async () => {
      const { fixture } = await render({ me: participant(owner()) });

      expect(query(fixture, 'lib-page-header h1')?.textContent?.trim()).toBe(
        'Saturday shop'
      );
      expect(
        (fixture.nativeElement as HTMLElement).querySelectorAll('h1')
      ).toHaveLength(1);
      expect(query(fixture, 'main header')).toBeNull();
    });

    it('draws no chevron on a generated basket, and the tab’s icon instead', async () => {
      const { fixture } = await render({ me: participant(owner()) });

      expect(query(fixture, 'lib-page-header button.lead')).toBeNull();
      expect(query(fixture, 'button.back')).toBeNull();
      expect(
        query(fixture, 'lib-page-header lib-basket-icon[pageHeaderIcon]')
      ).not.toBeNull();
    });

    it('draws no chevron on the live basket', async () => {
      const { fixture } = await render({
        me: participant(owner()),
        kind: 'LIVE',
      });

      expect(query(fixture, 'lib-page-header button.lead')).toBeNull();
      expect(query(fixture, 'button.back')).toBeNull();
    });

    it('holds no history, people or finish button of its own', async () => {
      // They are rows of the menu. With all of them here the title was cut to
      // nothing at 390 wide.
      const { fixture } = await render({
        me: participant(owner()),
        participants: [participant(owner())],
      });

      for (const gone of ['.history', '.people', '.finish', '.faces']) {
        expect(query(fixture, `lib-page-header ${gone}`)).toBeNull();
      }
    });

    it('offers the owner the menu, named for a screen reader', async () => {
      const { fixture } = await render({ me: participant(owner()) });
      const menu = query(fixture, MENU);

      expect(menu).not.toBeNull();
      expect(menu?.getAttribute('aria-label')).toBe('basket.more.open');
    });

    it('offers it on the live basket too', async () => {
      const { fixture } = await render({
        me: participant(owner()),
        kind: 'LIVE',
      });

      expect(query(fixture, MENU)).not.toBeNull();
    });

    it('offers a registered participant the menu', async () => {
      const { fixture } = await render({ me: registered() });

      expect(query(fixture, MENU)).not.toBeNull();
    });

    it('draws the menu for a guest too, for its View row (velista 0202)', async () => {
      // No history and no new list, because both need an account; no finish,
      // because that is the owner's; and nobody on the basket to read about. The
      // view is a choice about this device, so the menu always holds a row.
      const { fixture } = await render({ me: participant(guest('p-9', 1)) });

      expect(query(fixture, MENU)).not.toBeNull();
    });

    it('keeps three actions in the header, and the view button in the tools row (velista 0202)', async () => {
      const me = participant(owner());
      const { fixture } = await render({
        lines: [line('zl-1')],
        me,
        participants: [me],
      });

      // Share and the menu; the map is the third, on a shop with one (the aisles
      // spec below). A header that gains or loses an action fails here.
      expect(headerActions(fixture)).toEqual([
        'basket.share.open',
        'basket.more.open',
      ]);
      expect(query(fixture, 'lib-page-header lib-view-picker')).toBeNull();
      expect(query(fixture, 'lib-page-header lib-view-icon')).toBeNull();
    });

    it('draws it for a guest once there is somebody to read about', async () => {
      const me = participant(guest('p-9', 1));
      const { fixture } = await render({ me, participants: [me] });

      expect(query(fixture, MENU)).not.toBeNull();
    });

    it('opens the menu as a sheet over the page', async () => {
      const { fixture, store } = await render({ me: participant(owner()) });

      query(fixture, MENU)?.click();

      expect(store.navigate).toHaveBeenCalledWith(
        ['sheet', 'more'],
        expect.anything()
      );
    });

    it('puts share first and the menu last', async () => {
      const { fixture } = await render({
        me: participant(owner()),
        lines: [line('Milk')],
      });
      const actions = Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll(
          'lib-page-header .actions button'
        )
      ).map((button) => button.className.split(' ')[0]);

      expect(actions).toEqual(['share', 'more']);
    });
  });

  describe('saying which basket this is', () => {
    it('says nothing while it is live', async () => {
      const { fixture } = await render({ live: true });

      expect(query(fixture, '.stale')).toBeNull();
    });

    it('says it is not updating when the socket is down', async () => {
      const { fixture, store } = await render({ live: true });

      store.live.set(false);
      fixture.detectChanges();

      const stale = query(fixture, '.stale');
      expect(stale).not.toBeNull();
      expect(stale?.getAttribute('role')).toBe('status');
    });
  });

  describe('a participant who has been removed', () => {
    it('is told, on a screen that does not close under them', async () => {
      const { fixture, store } = await render({
        live: false,
        revoked: false,
        participants: [participant(owner())],
      });

      store.revoked.set(true);
      fixture.detectChanges();

      // Still the basket, still its header and its title: what is on the screen
      // stays readable and the sentence is added to it.
      expect(query(fixture, '.stale')).not.toBeNull();
      expect(query(fixture, 'lib-page-header h1')?.textContent).toContain(
        'Saturday shop'
      );
    });

    it('says it once, not twice', async () => {
      // Being removed implies not being live, and both conditions are true at the
      // same moment. Two notices stacked would read as two different problems.
      const { fixture } = await render({ live: false, revoked: true });

      expect(
        (fixture.nativeElement as HTMLElement).querySelectorAll('.stale')
      ).toHaveLength(1);
    });
  });
});

/**
 * A row's controls on the page (velista `0190`): the status control writes, and
 * the amount cell opens the settle sheet, as the words do. The amount is changed
 * in that sheet, and the row has no write of its own for it.
 */
describe('the controls on a row', () => {
  /** The row component, which is what a gesture reaches the page through. */
  function row(fixture: ComponentFixture<BasketPage>): BasketRowComponent {
    return fixture.debugElement.query(By.directive(BasketRowComponent))
      .componentInstance as BasketRowComponent;
  }

  /** Let the page await the write, then draw what came back. */
  async function settleWrites(
    fixture: ComponentFixture<BasketPage>
  ): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
  }

  const milk = () => line('Milk', { left: 5 });

  it('opens the settle sheet from the amount, as the words do', async () => {
    const { fixture, store } = await render({ lines: [milk()] });
    // The compact row (velista `0211`): the default one opens it from the pencil.
    TestBed.inject(ListRowsStore).setLayout('compact');
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;

    host.querySelector<HTMLButtonElement>('lib-basket-row .body')?.click();
    host.querySelector<HTMLButtonElement>('lib-basket-row .amount')?.click();
    await settleWrites(fixture);

    expect(store.navigate).toHaveBeenCalledTimes(2);
    expect(store.navigate.mock.calls[1]).toEqual(store.navigate.mock.calls[0]);
    expect(store.navigate).toHaveBeenLastCalledWith(
      ['sheet', 'rows', 'row-Milk', 'settle'],
      expect.objectContaining({ queryParams: expect.anything() })
    );
    expect(store.setLeft).not.toHaveBeenCalled();
  });

  describe('the price scope (velista 0095, section 6)', () => {
    const priced = new Map<string, BasketProduct>([
      [
        'item-milk',
        {
          id: 'item-milk',
          name: { en: 'Whole milk', es: 'Leche entera' },
          brand: null,
          size: null,
          unit: null,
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
          offers: [],
          atShop: null,
          productGroupId: null,
          categories: [
            {
              id: 'cat-milk',
              parentId: 'cat-eggs-milk-and-butter',
              slug: 'milk',
              name: { en: 'Milk', es: 'Leche' },
            },
          ],
          approxWeight: null,
        },
      ],
    ]);
    const pricedMilk = () => line('Milk', { left: 5, productId: 'item-milk' });

    it('the status control names it too, and never an amount', async () => {
      const { fixture, store } = await render({
        lines: [pricedMilk()],
        products: priced,
      });

      row(fixture).settle.emit();
      await settleWrites(fixture);

      const [, body] = store.settle.mock.calls[0];
      expect(body).toEqual({
        outcome: 'BOUGHT',
        quantity: 5,
        from: 5,
        itemId: 'item-milk',
        priceScopeId: 's-dia',
      });
    });

    /**
     * Every write names the row by its key, and `BasketStore.targetOf` sends every
     * line of that row with it (velista `0139`, section 4; asserted with the lines
     * in `basket-store.spec.ts`). The page never picks a subset of the lines.
     */
    it('addresses the whole row by its key on a settle and on a revert', async () => {
      const twoLists = pricedMilk();
      const held = {
        ...twoLists,
        bought: 2,
        state: 'PARTLY' as const,
        entries: [
          entry('l-groceries', 'row-Milk', 3),
          entry('l-weekly', 'zl-other', 2),
        ],
      };
      const { fixture, store } = await render({
        lines: [held],
        products: priced,
      });

      row(fixture).settle.emit();
      row(fixture).revert.emit();
      await settleWrites(fixture);

      expect(store.settle.mock.calls[0][0]).toBe('row-Milk');
      expect(store.revert.mock.calls[0][0]).toBe('row-Milk');
      expect(store.revert.mock.calls[0][1]).toEqual({
        target: 'UNITS',
        units: 2,
        from: 2,
      });
    });

    it('names no scope for a row that draws no price', async () => {
      const { fixture, store } = await render({ lines: [milk()] });

      row(fixture).settle.emit();
      await settleWrites(fixture);

      expect(store.settle.mock.calls[0][1]).not.toHaveProperty('priceScopeId');
    });
  });
});

/**
 * Ending the trip, and taking it back (plan 0057).
 *
 * A trip ends when the person carrying the phone walks out of the shop, and nothing
 * in velista could say so: `COMPLETED` had existed since `0044`, the route that sets
 * it had existed just as long, and no screen had ever called it. So a basket stayed
 * live forever and the household kept reading "Ana is buying this" on ten lines Ana
 * walked past.
 *
 * What is asserted here is the screen either side of that button: who is offered it,
 * what appears when every line is settled, and what a finished basket stops drawing.
 */
describe('finishing the shopping', () => {
  /**
   * Whether this reader is offered the end of the trip. The control is a row of the
   * menu since velista `0130`, and the menu sheet's own spec draws the row. The
   * page holds no copy of the answer: it is asked of the store the page was
   * rendered with, through the one function the page and the menu both read.
   */
  const canFinish = (_fixture: ComponentFixture<BasketPage>): boolean =>
    basketDoors(TestBed.inject(BasketStore)).canFinish();

  const rows = (fixture: ComponentFixture<BasketPage>) =>
    fixture.debugElement
      .queryAll(By.directive(BasketRowComponent))
      .map(
        (found: { componentInstance: unknown }) =>
          found.componentInstance as BasketRowComponent
      );

  /** Let the page await a status write, then draw what came back. */
  async function settleWrite(
    fixture: ComponentFixture<BasketPage>
  ): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
  }

  describe('who is offered the control', () => {
    it('offers it to the owner, through the menu', async () => {
      const { fixture } = await render();

      expect(canFinish(fixture)).toBe(true);
      // Away from the footer, which is section 3's whole argument: the footer
      // belongs to the line you are working on, and a button that ends the trip
      // must not sit a thumb's width from the one that settles a line. It is a row
      // of the menu, so the header holds the way to it and no button of its own.
      expect(query(fixture, MENU)).not.toBeNull();
      expect(query(fixture, '.finish')).toBeNull();
    });

    it('is absent for a registered participant, never disabled', async () => {
      const { fixture } = await render({
        me: participant({
          participantId: 'p-2',
          kind: 'REGISTERED',
          displayName: 'Marta',
          guestNumber: null,
          userId: 'u-2',
        }),
      });

      // Absent, per `0030`: a control you may not use is not drawn. A disabled one
      // would tell somebody who passes the all or nothing rule everywhere else that
      // this is a thing they might one day be allowed to press.
      expect(canFinish(fixture)).toBe(false);
    });

    it('is absent for a guest', async () => {
      const { fixture } = await render({
        me: participant(guest('p-9', 1)),
      });

      expect(canFinish(fixture)).toBe(false);
    });
  });

  describe('when every line is settled', () => {
    const settledLines = [
      line('Milk', { left: 0, bought: 1, state: 'DONE' }),
      line('Eggs', { left: 0, bought: 1, state: 'DONE' }),
    ];

    it('asks, rather than finishing anything itself', async () => {
      // The last settle is not a status change and the server does not make it one
      // (luna `0059`, section 1.1). This screen does not pretend it did.
      const { fixture, store } = await render({
        lines: settledLines,
        unsettled: 0,
      });

      expect(query(fixture, '.prompt')).not.toBeNull();
      expect(store.setStatus).not.toHaveBeenCalled();
    });

    it('leaves the basket fully editable until somebody presses the button', async () => {
      // The most common thing that happens after the last line is settled is
      // remembering milk. A screen that had closed itself would have to be reopened
      // by somebody standing in a dairy aisle.
      const { fixture } = await render({ lines: settledLines, unsettled: 0 });

      expect(
        rows(fixture).every((drawn: BasketRowComponent) => drawn.finished())
      ).toBe(false);
    });

    it('asks the sheet the menu’s row opens, rather than finishing where it stands', async () => {
      // The question is worth a screen because what it is about cannot be seen from
      // this one: three people may still be walking around a shop, and the lines
      // nobody settled stay on their households' lists as they are.
      const { fixture, store } = await render({
        lines: settledLines,
        unsettled: 0,
      });

      query(fixture, '.prompt-action')?.click();
      await settleWrite(fixture);

      expect(store.setStatus).not.toHaveBeenCalled();

      expect(store.navigate).toHaveBeenCalledWith(
        ['sheet', 'finish'],
        expect.anything()
      );
    });

    it('says nothing while a line is still outstanding', async () => {
      const { fixture } = await render({
        lines: [line('Milk', { left: 2 })],
        unsettled: 1,
      });

      expect(query(fixture, '.prompt')).toBeNull();
    });

    it('says nothing on a basket that arrived empty', async () => {
      // Nothing was settled, so there is nothing to congratulate anybody about.
      const { fixture } = await render({ lines: [], unsettled: 0 });

      expect(query(fixture, '.prompt')).toBeNull();
    });

    it('says nothing to a guest, who could not act on it', async () => {
      const { fixture } = await render({
        lines: settledLines,
        unsettled: 0,
        me: participant(guest('p-9', 1)),
      });

      expect(query(fixture, '.prompt')).toBeNull();
    });
  });

  describe('a finished basket', () => {
    const someLines = [line('Milk', { left: 2 }), line('Eggs')];

    it('says so, and still draws every line', async () => {
      // The screen is the receipt for a trip somebody took, and the most likely
      // reason to open one is to see what was bought.
      const { fixture } = await render({ finished: true, lines: someLines });

      expect(query(fixture, '.finished')).not.toBeNull();
      expect(rows(fixture)).toHaveLength(2);
    });

    it('announces the banner once, rather than per redraw', async () => {
      const { fixture } = await render({ finished: true, lines: someLines });

      // `role="status"` on the banner itself, which is only in the document while
      // the basket is finished: it is announced when it appears rather than on every
      // line that lost a control (section 11).
      expect(query(fixture, '.finished')?.getAttribute('role')).toBe('status');
    });

    it('takes every control off the rows', async () => {
      const { fixture } = await render({ finished: true, lines: someLines });

      expect(
        rows(fixture).every((drawn: BasketRowComponent) => drawn.finished())
      ).toBe(true);
    });

    /**
     * No composer is drawn between velista `0090` and `0092`: backend `0136`
     * deleted the target free add this one wrote to, and `0092` brings the field
     * back with a list to put the line on.
     */
    it('draws no field to add a line into', async () => {
      const { fixture } = await render({
        finished: true,
        lines: someLines,
      });

      expect(query(fixture, 'lib-line-composer')).toBeNull();
    });

    it('offers the owner the way back', async () => {
      const { fixture } = await render({ finished: true, lines: someLines });

      expect(query(fixture, '.finished-action')).not.toBeNull();
    });

    it('shows a guest the banner without it', async () => {
      // Not a revocation: a guest who was in the shop keeps the basket open, keeps
      // their identity and keeps their name on the rows they settled (section 6.1).
      const { fixture } = await render({
        finished: true,
        lines: someLines,
        me: participant(guest('p-9', 1)),
      });

      expect(query(fixture, '.finished')).not.toBeNull();
      expect(query(fixture, '.finished-action')).toBeNull();
    });

    it('takes the trip back with no confirmation, and re-reads it', async () => {
      // Nothing is destroyed and the act is trivially repeatable, which is the test
      // `0031` applies before it asks a question (section 8). It is also what makes
      // the finish sheet honest: the owner is confirming something reversible.
      const { fixture, store } = await render({
        finished: true,
        lines: someLines,
      });

      query(fixture, '.finished-action')?.click();
      await settleWrite(fixture);

      expect(store.setStatus).toHaveBeenCalledWith('basket-saturday', 'OPEN');
      expect(store.refresh).toHaveBeenCalled();
      expect(store.navigate).not.toHaveBeenCalled();
    });

    it('says so on the banner when the reopen does not land', async () => {
      const { fixture, store } = await render({
        finished: true,
        lines: someLines,
        statusWriteLands: false,
      });

      query(fixture, '.finished-action')?.click();
      await settleWrite(fixture);

      expect(store.refresh).not.toHaveBeenCalled();
      expect(query(fixture, '.finished-failed')).not.toBeNull();
    });

    it('draws no finish control, because there is nothing left to finish', async () => {
      const { fixture } = await render({ finished: true, lines: someLines });

      expect(canFinish(fixture)).toBe(false);
    });

    it('keeps the share control, and the link with it', async () => {
      // Finishing is not revoking. The link and the people are a separate act with
      // its own sheet, which `0044` section 5.2 already owns.
      const { fixture } = await render({ finished: true, lines: someLines });

      expect(query(fixture, '.share')).not.toBeNull();
    });
  });
});

/**
 * Finding a line, on the phone, with no request (velista `0074`).
 *
 * Twelve lines are fine in server order. Forty, from three households, read in a
 * shop by somebody who has never seen the app, are not, and every one of these
 * tests is about that person: the field is one tap away, what it hides it says it
 * hid, and cancelling puts the basket back exactly as it was.
 */
describe('searching the basket', () => {
  /** A product the search can match on its name or its brand. */
  function pick(
    id: string,
    en: string,
    es: string,
    brand: string | null = null
  ): BasketProduct {
    return {
      id,
      packCount: null,
      pieceCount: null,
      quantityStep: null,
      name: { en, es },
      brand,
      size: null,
      unit: null,
      offer: null,
      offers: [],
      productGroupId: null,
      categories: [
        {
          id: 'cat-uncategorised',
          parentId: 'cat-other',
          slug: 'uncategorised',
          name: { en: 'Not yet categorised', es: 'Sin categoría' },
        },
      ],
      approxWeight: null,
    };
  }

  const threeLines: readonly BasketRow[] = [
    line('Milk', { rowKey: 'l-1', productId: 'item-milk' }),
    line('Sourdough loaf', { rowKey: 'l-2' }),
    line('Plátano', { rowKey: 'l-3' }),
  ];

  const products = new Map<string, BasketProduct>([
    ['item-milk', pick('item-milk', 'Whole milk', 'Leche entera', 'Hacendado')],
  ]);

  /** One list to add to, so the composer, which is the search, is drawn. */
  const served = [
    { listId: 'l-weekly', name: 'Weekly shop', zoneId: 'z1', zoneName: 'Flat' },
  ];

  function rows(fixture: ComponentFixture<BasketPage>): HTMLElement[] {
    return Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
        '.lines lib-basket-row'
      )
    );
  }

  /** The URL the page is on, as the phone's back button or a push would leave it. */
  async function at(
    fixture: ComponentFixture<BasketPage>,
    url: string
  ): Promise<void> {
    await TestBed.inject(Router).navigateByUrl(url);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  describe('the tools row', () => {
    it('holds the count and the filter, for every reader', async () => {
      // A guest, who is very often the person looking: they arrived on a link and
      // have never seen this app. Nothing in the row names a household.
      const { fixture } = await render({
        lines: threeLines,
        me: participant(guest('p-9', 1)),
      });

      const row = query(fixture, '.tools');
      expect(row).not.toBeNull();
      expect(row?.querySelector('.progress')).not.toBeNull();
      // The view button, then the filter (velista 0202), the same pair as on the
      // zone list's header.
      const tools = Array.from(row?.querySelectorAll('.tool') ?? []);
      expect(tools).toHaveLength(2);
      expect(tools[0].getAttribute('aria-label')).toBe('view.title');
      expect(tools[0].querySelector('lib-view-icon')).not.toBeNull();
      expect(tools[1].querySelector('lib-filter-icon')).not.toBeNull();
    });

    it('sets the view from the tools row, and the menu names it (velista 0202)', async () => {
      const { fixture } = await render({ lines: threeLines });
      document.body.append(fixture.nativeElement as HTMLElement);
      const picker = query(fixture, '.tools .tool.trigger') as HTMLElement;

      picker.click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      document
        .querySelector<HTMLElement>(
          '[role="menuitemradio"][data-view="compact"]'
        )
        ?.click();
      fixture.detectChanges();

      expect(TestBed.inject(ListRowsStore).layout()).toBe('compact');
      expect(document.querySelector('[role="menu"]')).toBeNull();
      (fixture.nativeElement as HTMLElement).remove();
    });

    it('keeps the row and the chips in one bar', async () => {
      // Velista `0079`, section 2: one bar, so both stay on screen down a long basket.
      // The lines are not in it; they scroll in the column under the head block.
      const { fixture } = await render({ lines: threeLines });
      TestBed.inject(BasketViewStore).setOrder('alpha');
      fixture.detectChanges();

      expect(query(fixture, '.tools-bar .tools')).not.toBeNull();
      expect(query(fixture, '.tools-bar lib-chip-row')).not.toBeNull();
      expect(query(fixture, '.tools-bar lib-basket-row')).toBeNull();
    });

    it('scrolls in its own column in both run modes, with only the field pinned', async () => {
      // velista 0106 and 0189. The app is a frame that never scrolls, so `.page` is
      // the scroll container standalone and mounted alike. The tools row and the
      // composer are its first rows: the tools row scrolls away with the lines and
      // the field alone is sticky. jsdom cannot lay any of this out, so the markup
      // and the stylesheet are the halves a spec can see.
      const css = readFileSync(join(__dirname, 'basket-page.scss'), 'utf8')
        // Comments out, because the stylesheet says what it used to do.
        .replace(/\/\/.*$/gm, '');

      expect(css).not.toContain('.standalone');
      // The head block draws no box, so the field's pin holds for the whole column.
      expect(css).toMatch(/\.page-top\s*\{[^}]*display:\s*contents/);
      expect(css).toMatch(/\.composer-dock\s*\{[^}]*position:\s*sticky/);
      // The pinned field has its own ground and room under it, so the lines do not
      // run into its edge once the column scrolls.
      expect(css).toMatch(/\.composer-dock\s*\{[^}]*padding-block:/);
      expect(css).toMatch(/\.composer-dock\s*\{[^}]*background:/);
      expect(css.match(/position:\s*sticky/g)).toHaveLength(1);

      const { fixture } = await render({ lines: threeLines, served });
      const top = query(fixture, 'main.page > .page-top');
      expect(top?.querySelector('lib-list-tools')).not.toBeNull();
      expect(top?.querySelector('.composer-dock')).not.toBeNull();

      // The field sits under the tools row.
      const tools = top?.querySelector('lib-list-tools') as Node;
      const dockNode = top?.querySelector('.composer-dock') as Node;
      expect(
        tools.compareDocumentPosition(dockNode) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).not.toBe(0);
    });
  });

  /**
   * Velista `0117`: the composer's field is the basket's only search. Typing draws the
   * rows that match, then from the third character the catalog, in place of the
   * basket's body, and the phone's back button empties the field through the entry
   * the first character pushed (rule F2).
   */
  describe('one field finds and adds (velista 0117)', () => {
    it('sets the store’s query and pushes search=1 on the first keystroke', async () => {
      const { fixture, store } = await render({ lines: threeLines, served });

      typeInto(fixture, 'm');

      expect(TestBed.inject(BasketViewStore).query()).toBe('m');
      expect(store.navigate).toHaveBeenCalledWith([], {
        relativeTo: TestBed.inject(ActivatedRoute),
        queryParams: { search: '1' },
        queryParamsHandling: 'merge',
      });
      expect(store.navigate.mock.calls[0][1]).not.toHaveProperty('replaceUrl');
    });

    it('draws the rows and no catalog for two characters, and both from three, rows first', async () => {
      const { fixture } = await render({ lines: threeLines, served });

      typeInto(fixture, 'mi');

      expect(query(fixture, '.results-heading')?.textContent).toContain(
        'basket.add.resultsOnLists'
      );
      expect(rows(fixture)).toHaveLength(1);
      expect(query(fixture, '.catalog')).toBeNull();

      typeInto(fixture, 'mil');

      const headings = Array.from(
        query(fixture, '.results')?.querySelectorAll('.results-heading') ?? []
      ).map((one) => one.textContent?.trim() ?? '');
      expect(headings[0]).toContain('basket.add.resultsOnLists');
      expect(headings[1]).toBe('list.add.resultsCatalog');
    });

    it('says so when nothing on the lists matches', async () => {
      const { fixture } = await render({
        lines: threeLines,
        served,
        echoValues: true,
      });

      typeInto(fixture, 'yogurt');

      expect(rows(fixture)).toHaveLength(0);
      expect(text(fixture)).toContain(
        'basket.add.resultsNone:{"query":"yogurt"}'
      );
    });

    it('keeps the tools row and the chips while the results show (velista 0189)', async () => {
      const { fixture } = await render({ lines: threeLines, served });
      TestBed.inject(BasketViewStore).setOrder('alpha');
      fixture.detectChanges();

      typeInto(fixture, 'milk');
      expect(query(fixture, '.tools-bar')).not.toBeNull();
      expect(query(fixture, '.tools-bar lib-chip-row')).not.toBeNull();
      expect(query(fixture, '#basket-results')).not.toBeNull();

      typeInto(fixture, '');
      expect(query(fixture, '.tools-bar')).not.toBeNull();
    });

    it('empties the field and shows the basket when back takes search=1 off', async () => {
      const { fixture } = await render({ lines: threeLines, served });
      typeInto(fixture, 'milk');
      await at(fixture, '/shopping-lists/basket-saturday?search=1');

      // The phone's back button: the entry the first character pushed is popped.
      await at(fixture, '/shopping-lists/basket-saturday');

      expect(field(fixture).value).toBe('');
      expect(TestBed.inject(BasketViewStore).query()).toBe('');
      expect(rows(fixture)).toHaveLength(3);
    });

    it('takes search=1 off through PageNavigation.back when the field is emptied', async () => {
      const { fixture } = await render({ lines: threeLines, served });
      typeInto(fixture, 'milk');
      await at(fixture, '/shopping-lists/basket-saturday?search=1');
      const router = TestBed.inject(Router);
      (router.navigateByUrl as jest.Mock).mockClear();

      typeInto(fixture, '');
      await fixture.whenStable();

      // Nothing of this app is behind a spec's first entry: the fallback replaces
      // and never leaves the app.
      expect(router.navigateByUrl).toHaveBeenCalledWith(
        '/shopping-lists/basket-saturday',
        { replaceUrl: true }
      );
    });

    it('replaces search=1 away on a cold load with an empty field', async () => {
      await render({ lines: threeLines, served, search: true });

      expect(TestBed.inject(Router).navigateByUrl).toHaveBeenCalledWith(
        '/shopping-lists/basket-saturday',
        { replaceUrl: true }
      );
    });

    describe('coming back from another page', () => {
      const RETURNED = {
        view: { ...DEFAULT_BASKET_VIEW_STATE, order: 'alpha' },
        words: 'milk',
        scrollTop: 0,
      };

      it('comes back to the words and the order it was left on', async () => {
        const { fixture, returns } = await render({
          lines: threeLines,
          served,
          search: true,
          returned: RETURNED,
        });
        await fixture.whenStable();
        fixture.detectChanges();

        expect(returns.recall).toHaveBeenCalledWith('basket:basket-saturday');
        expect(field(fixture).value).toBe('milk');
        expect(TestBed.inject(BasketViewStore).query()).toBe('milk');
        expect(TestBed.inject(BasketViewStore).order()).toBe('alpha');
        // The open search entry stays: the field holds the words it stands for.
        expect(TestBed.inject(Router).navigateByUrl).not.toHaveBeenCalled();
      });

      it('leaves the words out on an entry whose search was closed', async () => {
        const { fixture } = await render({
          lines: threeLines,
          served,
          returned: RETURNED,
        });
        await fixture.whenStable();
        fixture.detectChanges();

        expect(field(fixture).value).toBe('');
        expect(rows(fixture)).toHaveLength(3);
        expect(TestBed.inject(BasketViewStore).order()).toBe('alpha');
      });

      it('keeps the words and the view as it is left', async () => {
        const { fixture, returns } = await render({
          lines: threeLines,
          served,
        });
        TestBed.inject(BasketViewStore).setOrder('alpha');
        typeInto(fixture, 'milk');
        await at(fixture, '/shopping-lists/basket-saturday?search=1');

        fixture.destroy();

        expect(returns.keep).toHaveBeenCalledWith('basket:basket-saturday', {
          view: expect.objectContaining({ order: 'alpha' }),
          words: 'milk',
          scrollTop: 0,
        });
      });
    });

    it('empties the field on Escape', async () => {
      const { fixture } = await render({ lines: threeLines, served });
      typeInto(fixture, 'milk');

      field(fixture).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape' })
      );
      fixture.detectChanges();

      expect(field(fixture).value).toBe('');
      expect(rows(fixture)).toHaveLength(3);
    });

    it('closes the list picker on Escape and keeps the words (velista 0116)', async () => {
      const { fixture } = await render({ lines: threeLines, served });
      typeInto(fixture, 'Batteries');
      (query(fixture, 'lib-line-composer .send') as HTMLButtonElement).click();
      fixture.detectChanges();
      expect(document.querySelectorAll('.pop .option')).toHaveLength(1);

      const escape = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
      });
      field(fixture).dispatchEvent(escape);
      fixture.detectChanges();

      expect(field(fixture).value).toBe('Batteries');
      expect(document.querySelectorAll('.pop .option')).toHaveLength(0);
      TestBed.resetTestingModule();
    });

    /**
     * Velista `0189`, section 4: the bar stays while somebody types, and the first
     * touch drag of the column takes the keyboard down instead. The words, the
     * results and `?search=1` stay.
     */
    it('releases the field on a touch drag of the column, and keeps the words and the results', async () => {
      const { fixture, store } = await render({ lines: threeLines, served });
      typeInto(fixture, 'milk');
      field(fixture).focus();
      store.navigate.mockClear();

      touchDrag(query(fixture, '#basket-results') as HTMLElement);
      fixture.detectChanges();
      await fixture.whenStable();

      expect(document.activeElement).not.toBe(field(fixture));
      expect(field(fixture).value).toBe('milk');
      expect(query(fixture, '#basket-results')).not.toBeNull();
      expect(store.navigate).not.toHaveBeenCalled();
    });

    it('changes nothing on a drag while the field has no focus', async () => {
      const { fixture } = await render({ lines: threeLines, served });
      typeInto(fixture, 'milk');
      const elsewhere = document.createElement('button');
      document.body.appendChild(elsewhere);
      elsewhere.focus();

      touchDrag(query(fixture, '#basket-results') as HTMLElement);
      fixture.detectChanges();

      expect(document.activeElement).toBe(elsewhere);
      expect(field(fixture).value).toBe('milk');
      elsewhere.remove();
    });

    it('makes the field a search box that controls the results', async () => {
      const { fixture } = await render({ lines: threeLines, served });

      expect(field(fixture).getAttribute('role')).toBe('searchbox');
      expect(field(fixture).getAttribute('aria-controls')).toBe(
        'basket-results'
      );
      typeInto(fixture, 'milk');
      expect(query(fixture, '#basket-results')).not.toBeNull();
    });

    it('keeps the keyboard up: a press in the results does not take focus', async () => {
      const { fixture } = await render({ lines: threeLines, served });
      typeInto(fixture, 'milk');
      const press = new MouseEvent('mousedown', {
        bubbles: true,
        cancelable: true,
      });

      query(fixture, '.results lib-basket-row')?.dispatchEvent(press);

      expect(press.defaultPrevented).toBe(true);
    });
  });

  describe('what it matches', () => {
    it('narrows the rows and leaves the progress count alone', async () => {
      const { fixture } = await render({
        lines: threeLines,
        served,
        products,
        progress: { done: 1, unavailable: 0, total: 3 },
        echoValues: true,
      });
      typeInto(fixture, 'milk');

      // One row: the line whose words are "Milk", and nothing else.
      expect(rows(fixture)).toHaveLength(1);

      typeInto(fixture, '');

      // Still one of three. "4 of 12 got" is about the trip, and a search that hid
      // rows bought nothing, so the sentence is drawn from `BasketStore.progress`
      // and never from what was left standing.
      expect(query(fixture, '.progress')?.textContent).toContain(
        'basket.progress:{"done":1,"total":3}'
      );
    });

    it('folds case and accents, so a hurried keyboard still finds the line', async () => {
      const { fixture } = await render({ lines: threeLines, served });
      typeInto(fixture, 'PLATANO');

      expect(rows(fixture)).toHaveLength(1);
    });

    it("matches a line by its pick's brand, which is what the own brand shelf is", async () => {
      const { fixture } = await render({
        lines: threeLines,
        served,
        products,
      });
      typeInto(fixture, 'hacendado');

      expect(rows(fixture)).toHaveLength(1);
    });
  });

  describe('nothing matches', () => {
    /**
     * What holds is that the search survives the basket moving underneath it: it is
     * a string somebody is typing, and nothing but leaving the screen, an add or the
     * back button takes it away.
     */
    it('keeps what was typed while the basket moves underneath it', async () => {
      const { fixture, store } = await render({ lines: threeLines, served });
      typeInto(fixture, 'yogurt');
      expect(rows(fixture)).toHaveLength(0);

      store.rows.set([...threeLines, line('Yogurt', { rowKey: 'l-4' })]);
      fixture.detectChanges();

      expect(field(fixture).value).toBe('yogurt');
      expect(rows(fixture)).toHaveLength(1);
    });
  });

  describe('leaving the basket', () => {
    it('gives the view store back as well as the basket', async () => {
      const { fixture } = await render({ lines: threeLines, served });
      typeInto(fixture, 'milk');

      const view = TestBed.inject(BasketViewStore);
      fixture.destroy();

      // Nothing about the search survives leaving: it is the one thing on this
      // screen that is never remembered (section 4.7).
      expect(view.query()).toBe('');
    });
  });

  /**
   * The filter button, its chips and the sections (velista `0075`).
   *
   * What these cover is the half of the plan that lives on the page: the badge, the
   * chip row, and the sink section a list filter produces. The pipeline itself is
   * tested in `compose-basket-view.spec.ts`, and the fit of the chips in
   * `chip-row.spec.ts`, because jsdom lays nothing out.
   */
  describe('filtering and ordering', () => {
    /** Two served lists, one row each, and a row this reader cannot place. */
    const sourced: readonly BasketRow[] = [
      line('Milk', {
        rowKey: 'l-1',
        entries: [entry('l-groceries', 'zl-1')],
      }),
      line('Bread', {
        rowKey: 'l-2',
        entries: [entry('l-weekly', 'zl-2')],
      }),
      // Its list is covered and not served, which `toBasket` maps to a null id.
      line('Batteries', { rowKey: 'l-3' }),
    ];

    async function renderSourced(echoValues = false) {
      return render({
        lines: sourced,
        served: SERVED,
        echoValues,
      });
    }

    function filterButton(
      fixture: ComponentFixture<BasketPage>
    ): HTMLElement | null {
      return (
        Array.from(
          (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
            '.tools .tool:not(.trigger)'
          )
        )[0] ?? null
      );
    }

    function chips(fixture: ComponentFixture<BasketPage>): HTMLElement[] {
      return Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
          'lib-chip-row .row .chip'
        )
      );
    }

    function headings(fixture: ComponentFixture<BasketPage>): string[] {
      return Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
          '.group-title'
        )
      ).map((node) => node.textContent?.trim() ?? '');
    }

    it('draws the filter control, for every reader', async () => {
      const { fixture } = await render({ lines: threeLines });

      expect(filterButton(fixture)).not.toBeNull();
      expect(query(fixture, 'lib-filter-icon')).not.toBeNull();
    });

    it('opens the sheet at the basket’s own sheet URL', async () => {
      const { fixture, store } = await render({ lines: threeLines });

      filterButton(fixture)?.click();

      expect(store.navigate).toHaveBeenCalledWith(
        ['sheet', 'filter'],
        expect.anything()
      );
    });

    /**
     * The count is in the **name** and not only in the badge: a number that exists
     * as a dot over a glyph is a number a screen reader never hears.
     */
    it('names the control plainly at rest and with the count once something is on', async () => {
      const { fixture } = await renderSourced(true);
      expect(filterButton(fixture)?.getAttribute('aria-label')).toBe(
        'basket.view.open'
      );
      expect(query(fixture, '.tool-badge')).toBeNull();

      TestBed.inject(BasketViewStore).setOrder('alpha');
      fixture.detectChanges();

      expect(filterButton(fixture)?.getAttribute('aria-label')).toBe(
        'basket.view.openCount:{"count":1}'
      );
      expect(query(fixture, '.tool-badge')?.textContent?.trim()).toBe('1');
    });

    it('draws no chip row at all while nothing is on', async () => {
      const { fixture } = await renderSourced();

      expect(query(fixture, 'lib-chip-row')).toBeNull();
    });

    it('draws one chip per property that is not at its default', async () => {
      const { fixture } = await renderSourced();
      const view = TestBed.inject(BasketViewStore);

      view.setOrder('alpha');
      view.setGrouping('category');
      fixture.detectChanges();

      expect(chips(fixture).map((chip) => chip.textContent?.trim())).toEqual([
        'basket.view.order.alpha×',
        'basket.view.chip.byCategory×',
      ]);
    });

    it('names a chip’s x by what it removes', async () => {
      const { fixture } = await renderSourced(true);
      TestBed.inject(BasketViewStore).setOrder('alpha');
      fixture.detectChanges();

      expect(chips(fixture)[0].getAttribute('aria-label')).toBe(
        'basket.view.chip.remove:{"name":"basket.view.order.alpha"}'
      );
    });

    it('puts one property back when its chip is pressed', async () => {
      const { fixture } = await renderSourced();
      const view = TestBed.inject(BasketViewStore);
      view.setOrder('alpha');
      view.setGrouping('category');
      fixture.detectChanges();

      chips(fixture)[0].click();
      fixture.detectChanges();

      expect(view.order()).toBe('shop');
      // The other chip stays: a chip removes its own property and nothing else.
      expect(view.grouping()).toBe('category');
      expect(chips(fixture)).toHaveLength(1);
    });

    it('names the one kept list on its chip', async () => {
      const { fixture } = await renderSourced(true);

      TestBed.inject(BasketViewStore).toggleList('l-weekly');
      fixture.detectChanges();

      expect(chips(fixture)[0].textContent).toContain(
        'basket.view.lists.only:{"name":"Groceries"}'
      );
    });

    /**
     * The count beside the chips, and the rule that it is drawn only while fewer
     * lines are shown than the basket holds: "12 of 12" is noise.
     */
    it('says how many lines are shown, only while some are hidden', async () => {
      const { fixture } = await renderSourced(true);
      const view = TestBed.inject(BasketViewStore);

      view.setOrder('alpha');
      fixture.detectChanges();
      expect(query(fixture, 'lib-chip-row .count')).toBeNull();

      view.toggleList('l-weekly');
      fixture.detectChanges();
      // Milk, and Batteries, which is on no list and always shown.
      expect(query(fixture, 'lib-chip-row .count')?.textContent).toContain(
        'basket.view.count:{"shown":2,"total":3}'
      );
    });

    /**
     * **A reader cannot filter out what they cannot name** (velista `0090`,
     * section 8.2). A row with an unserved entry might well be on the very list
     * they kept, and there is no way to ask, so it stays where it was.
     *
     * There is no sink any more: backend `0136` removed the thing it held, since
     * a line is on a list or it does not exist.
     */
    it('keeps a row it cannot place, rather than sinking it', async () => {
      const { fixture } = await renderSourced();

      TestBed.inject(BasketViewStore).toggleList('l-weekly');
      fixture.detectChanges();

      expect(headings(fixture)).toHaveLength(0);
      expect(
        rows(fixture).map((row) => row.getAttribute('data-content') ?? '')
      ).not.toHaveLength(0);
    });
  });

  /**
   * Grouping (velista `0077`).
   *
   * What is asserted here is the half the pipeline cannot: a heading is a real `h2`
   * whose accessible name carries the count, and a row under a list heading commits
   * through the **per list** write rather than the line's. `compose-basket-view.spec`
   * carries the cutting up.
   */
  describe('grouping the rows', () => {
    const SOURCES = [
      { zoneId: 'z1', listId: 'l-weekly' },
      { zoneId: 'z1', listId: 'l-groceries' },
    ];

    const LIST_NAMES = new Map([
      ['l-weekly', 'Weekly shop'],
      ['l-groceries', 'Groceries'],
    ]);

    const milk = (over: Partial<BasketProduct> = {}): BasketProduct => ({
      id: 'i-milk',
      name: { en: 'Milk', es: 'Leche' },
      brand: null,
      size: null,
      unit: null,
      offer: null,
      offers: [],
      productGroupId: null,
      categories: [
        {
          id: 'cat-milk',
          parentId: 'cat-eggs-milk-and-butter',
          slug: 'milk',
          name: { en: 'Milk', es: 'Leche' },
        },
      ],
      approxWeight: null,
      ...over,
    });

    const grouped: readonly BasketRow[] = [
      line('Milk', {
        rowKey: 'l-1',
        left: 0,
        bought: 3,
        state: 'DONE',
        productId: 'i-milk',
        entries: [
          entry('l-weekly', 'zl-1', 0, {
            bought: 2,
            asked: 2,
            state: 'DONE',
          }),
          entry('l-groceries', 'zl-2', 0, {
            bought: 1,
            asked: 1,
            state: 'DONE',
          }),
        ],
      }),
      line('Cheese', {
        rowKey: 'l-2',
        left: 4,
        productId: 'i-milk',
        entries: [entry('l-weekly', 'zl-3', 4)],
      }),
      // A row this reader cannot place, which is what a null `listId` means.
      line('Something for dinner', { rowKey: 'l-3' }),
    ];

    async function renderGrouped(grouping: 'category' | 'list') {
      const rendered = await render({
        lines: grouped,
        served: SERVED,
        products: new Map([['i-milk', milk()]]),
      });
      TestBed.inject(BasketViewStore).setGrouping(grouping);
      rendered.fixture.detectChanges();
      return rendered;
    }

    /** One row by the words on it, because a line is drawn once per list here. */
    const rowFor = (
      fixture: ComponentFixture<BasketPage>,
      content: string
    ): BasketRowComponent | null =>
      fixture.debugElement
        .queryAll(By.directive(BasketRowComponent))
        .map(
          (found: { componentInstance: unknown }) =>
            found.componentInstance as BasketRowComponent
        )
        .find((drawn: BasketRowComponent) => drawn.row().content === content) ??
      null;

    /** Let the page await the write, then draw what came back. */
    async function settleWrites(
      fixture: ComponentFixture<BasketPage>
    ): Promise<void> {
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();
    }

    const headings = (fixture: ComponentFixture<BasketPage>) =>
      Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
          '.group-title'
        )
      );

    it('heads each aisle with an h2 carrying the name and the count together', async () => {
      const { fixture } = await renderGrouped('category');

      const [dairy] = headings(fixture);
      expect(dairy.tagName).toBe('H2');
      // One accessible name, because a reader moving by heading hears the `h2` and
      // nothing else inside it (section 6). The visible spans are `aria-hidden`.
      expect(dairy.getAttribute('aria-label')).toBe(
        'Eggs, milk, and butter, basket.group.progress'
      );
    });

    it('heads the sink with the words that say why it exists', async () => {
      const { fixture } = await renderGrouped('category');

      const last = headings(fixture)[headings(fixture).length - 1];
      expect(last.getAttribute('aria-label')).toContain(
        'basket.group.noCategory'
      );
      expect(
        (fixture.nativeElement as HTMLElement).querySelector('.group-hint')
          ?.textContent
      ).toContain('basket.group.noCategoryHint');
    });

    /**
     * A list's name is the one half of a heading this app did not write, so it is
     * drawn as it is. Running it through the translator would look it up as a key
     * and a household called "Weekly shop" would be headed "Weekly shop" only by
     * luck.
     */
    it('heads a list section with the household’s own name, untranslated', async () => {
      const { fixture } = await renderGrouped('list');

      expect(headings(fixture).map((node) => node.textContent?.trim())).toEqual(
        [
          expect.stringContaining('Weekly shop'),
          expect.stringContaining('Groceries'),
          // One heading for every entry this reader cannot place, and it names
          // none of them (velista `0090`, section 8.2).
          expect.stringContaining('basket.group.otherLists'),
        ]
      );
    });

    it('says a close that bought nothing apart from a purchase, on the heading', async () => {
      const closed = [
        line('Bread', {
          rowKey: 'l-1',
          state: 'NOT_AVAILABLE',
          productId: 'i-milk',
        }),
      ];
      const { fixture } = await render({
        lines: closed,
        products: new Map([['i-milk', milk()]]),
      });
      TestBed.inject(BasketViewStore).setGrouping('category');
      fixture.detectChanges();

      // Two keys, as the page's own sentence keeps them apart: a shop that had none
      // is not shopping done.
      expect(headings(fixture)[0].getAttribute('aria-label')).toBe(
        'Eggs, milk, and butter, basket.group.progress · basket.group.unavailable'
      );
    });

    it('draws no heading at all on an ungrouped basket', async () => {
      const { fixture } = await render({ lines: grouped });

      expect(headings(fixture)).toHaveLength(0);
    });

    /**
     * The "List" radio is the filter sheet's, and it is offered on the same test
     * the store uses to drop a remembered one: a reader served no list has nothing
     * to group by, and a sheet that offered it would draw "Nothing" over a basket
     * grouped by list.
     */
    it('offers no list grouping to a reader served no list', async () => {
      await render({ lines: grouped });

      expect(TestBed.inject(BasketViewStore).sourceLists()).toEqual([]);
    });
  });
});

/**
 * How long this reader has, and what they are told when it runs out (velista
 * `0094`, sections 5 and 2).
 *
 * The clock is pinned throughout, because everything here is a comparison
 * against it, and `whenStable` is never awaited under fake timers: that hangs,
 * which is the house rule for every spec in this repo that pins the clock.
 */
describe('a visit that ends', () => {
  /** The owner, named, so the "ask Marta" half of the sentence has a name. */
  const namedOwner = (): BasketParticipant => ({
    ...participant(owner()),
    username: 'Marta',
  });

  const notice = (fixture: ComponentFixture<BasketPage>) =>
    query(fixture, 'lib-visit-notice .words')?.textContent?.trim() ?? null;

  const dismiss = (fixture: ComponentFixture<BasketPage>) =>
    query(fixture, 'lib-visit-notice .dismiss') as HTMLButtonElement | null;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    jest.setSystemTime(new Date('2026-09-22T10:00:00'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('tells an account holder when it ends and whom to ask', async () => {
    const me = visitor(registered(), 240);
    const { fixture } = await render({
      me,
      participants: [namedOwner(), me],
    });

    expect(notice(fixture)).toBe('basket.visit.account');
  });

  it('asks nobody by name when the basket carries none for the owner', async () => {
    // A basket generated before luna `0054` backfilled usernames. "Ask Owner"
    // would be worse than not naming anybody.
    const me = visitor(registered(), 240);
    const { fixture } = await render({
      me,
      participants: [participant(owner()), me],
    });

    expect(notice(fixture)).toBe('basket.visit.accountNameless');
  });

  it('tells a guest the time and nothing else', async () => {
    // Rule C2: a guest is never shown register, and being kept takes an
    // account, so the "ask to be added" half is not said to them at all.
    const me = visitor(guest('p-9', 1), 240);
    const { fixture } = await render({ me, participants: [namedOwner(), me] });

    expect(notice(fixture)).toBe('basket.visit.guest');
  });

  it('says nothing at all to the owner or to a named person', async () => {
    const owned = await render({ participants: [participant(owner())] });
    expect(notice(owned.fixture)).toBeNull();

    const named = participant(registered());
    const invited = await render({
      me: named,
      participants: [namedOwner(), named],
    });
    expect(notice(invited.fixture)).toBeNull();
  });

  it('remembers a dismissal, for that basket, on that device', async () => {
    const me = visitor(registered(), 240);
    const { fixture } = await render({
      me,
      participants: [namedOwner(), me],
    });

    dismiss(fixture)?.click();
    fixture.detectChanges();

    expect(notice(fixture)).toBeNull();
  });

  it('insists under half an hour, and cannot be dismissed', async () => {
    const me = visitor(registered(), 10);
    const { fixture } = await render({
      me,
      participants: [namedOwner(), me],
    });

    expect(notice(fixture)).toBe('basket.visit.ending');
    expect(dismiss(fixture)).toBeNull();
  });

  it('comes back at the threshold, even on a basket nobody touched', async () => {
    // The whole reason there is a timer rather than a computed over the clock:
    // nothing else on this screen moves while somebody reads it, so a derived
    // value would cross the threshold silently.
    const me = visitor(registered(), 45);
    const { fixture } = await render({
      me,
      participants: [namedOwner(), me],
    });

    dismiss(fixture)?.click();
    fixture.detectChanges();
    expect(notice(fixture)).toBeNull();

    jest.advanceTimersByTime(16 * 60 * 1000);
    fixture.detectChanges();

    expect(notice(fixture)).toBe('basket.visit.ending');
  });

  it('clears its timer when the page goes', async () => {
    // Asserted against **this** timer's own handle rather than against the
    // pending count, which is not this page's alone: the composer debounces and
    // the acknowledger dwells, and both are running here too.
    //
    // The warning is set for thirty minutes before an end that is forty five
    // minutes out, so it is the one timer armed for exactly a quarter of an
    // hour.
    const warningWait = 15 * 60 * 1000;
    const realSetTimeout = globalThis.setTimeout;
    const armed: unknown[] = [];

    const setSpy = jest.spyOn(globalThis, 'setTimeout').mockImplementation(((
      handler: () => void,
      wait?: number
    ) => {
      const handle = realSetTimeout(handler, wait);
      if (wait === warningWait) {
        armed.push(handle);
      }
      return handle;
    }) as never);
    const clearSpy = jest.spyOn(globalThis, 'clearTimeout');

    try {
      const me = visitor(registered(), 45);
      const { fixture } = await render({
        me,
        participants: [namedOwner(), me],
      });
      expect(armed).toHaveLength(1);

      fixture.destroy();

      // A route provider's `DestroyRef` never fires in this app, so a timer set
      // anywhere but the component would still be pending here.
      expect(clearSpy.mock.calls.flat()).toContain(armed[0]);
    } finally {
      setSpy.mockRestore();
      clearSpy.mockRestore();
    }
  });

  describe('after it has ended', () => {
    const title = (fixture: ComponentFixture<BasketPage>) =>
      query(fixture, '.notice .notice-title')?.textContent?.trim() ?? null;
    const body = (fixture: ComponentFixture<BasketPage>) =>
      query(fixture, '.notice .notice-body')?.textContent?.trim() ?? null;

    /** The store answering a refusal: the state, and the reason behind it. */
    const ended = async (reason: BasketAccessEnded, me: BasketParticipant) => {
      const rendered = await render({
        me,
        participants: [namedOwner(), me],
        accessEnded: reason,
      });
      rendered.store.state.set('revoked');
      rendered.fixture.detectChanges();
      return rendered.fixture;
    };

    it('says the time ran out, and whom to ask, to an account holder', async () => {
      const fixture = await ended('EXPIRED', visitor(registered(), 240));

      expect(title(fixture)).toBe('basket.ended.title');
      expect(body(fixture)).toBe('basket.ended.bodyAccount');
    });

    it('asks a guest for a new link and never for an account', async () => {
      const fixture = await ended('EXPIRED', visitor(guest('p-9', 1), 240));

      expect(body(fixture)).toBe('basket.ended.bodyGuest');
    });

    it('says it was taken back when somebody was removed', async () => {
      const fixture = await ended('REMOVED', participant(registered()));

      expect(title(fixture)).toBe('basket.revoked.title');
      expect(body(fixture)).toBe('basket.revoked.body');
    });

    it('says the same when the refusal named no reason', async () => {
      // `UNKNOWN` is the socket being swept: the eviction event carries no
      // reason, so the ordinary sentence is the honest one.
      const fixture = await ended('UNKNOWN', visitor(registered(), 240));

      expect(title(fixture)).toBe('basket.revoked.title');
      expect(body(fixture)).toBe('basket.revoked.body');
    });

    it('offers one way on, home', async () => {
      // F6.8: the ended page had no control at all (velista 0154).
      const fixture = await ended('REMOVED', participant(registered()));

      const actions = [
        ...(fixture.nativeElement as HTMLElement).querySelectorAll(
          '.notice button'
        ),
      ];
      expect(actions.map((b) => b.textContent?.trim())).toEqual([
        'basket.goHome',
      ]);
      (actions[0] as HTMLButtonElement).click();
      expect(TestBed.inject(Router).navigateByUrl).toHaveBeenCalledWith(
        '/en/home'
      );
    });

    it('draws no visit notice and no second banner over it', async () => {
      // F6.7: "you are on this list until" stayed above "no longer on this
      // list", and the socket's latch drew the sentence a second time.
      const me = visitor(guest('p-9', 1), 240);
      const rendered = await render({
        me,
        participants: [namedOwner(), me],
        accessEnded: 'REMOVED',
        revoked: true,
      });
      rendered.store.state.set('revoked');
      rendered.fixture.detectChanges();

      expect(query(rendered.fixture, 'lib-visit-notice')).toBeNull();
      expect(query(rendered.fixture, '.stale')).toBeNull();
      expect(title(rendered.fixture)).toBe('basket.revoked.title');
    });

    it('draws no visit notice when only the socket has said so', async () => {
      // The removal's event latches `revoked` while the read is still `ready`,
      // and the page draws "no longer on this list" from that alone.
      const me = visitor(guest('p-9', 1), 240);
      const { fixture, store } = await render({
        me,
        participants: [namedOwner(), me],
      });
      expect(query(fixture, 'lib-visit-notice')).not.toBeNull();

      store.revoked.set(true);
      fixture.detectChanges();

      expect(query(fixture, 'lib-visit-notice')).toBeNull();
    });
  });

  it('draws no visit notice on a finished basket', async () => {
    const me = visitor(guest('p-9', 1), 240);
    const { fixture } = await render({
      me,
      participants: [namedOwner(), me],
      finished: true,
    });

    expect(query(fixture, 'lib-visit-notice')).toBeNull();
  });
});

/**
 * A basket URL opened by somebody who is not on it (velista `0154`, target 6).
 *
 * F5.4: both readers were told "You are no longer on this list" with no way on.
 */
describe('a basket the reader cannot open', () => {
  const titleOf = (fixture: ComponentFixture<BasketPage>) =>
    query(fixture, '.notice .notice-title')?.textContent?.trim() ?? null;

  const opened = async (
    state: 'needsSignIn' | 'notYours',
    signedIn: boolean
  ) => {
    const rendered = await render({ signedIn });
    rendered.store.state.set(state);
    rendered.fixture.detectChanges();
    return rendered.fixture;
  };

  const press = (fixture: ComponentFixture<BasketPage>) => {
    const action = query(fixture, '.notice button') as HTMLButtonElement;
    action.click();
    return action.textContent?.trim();
  };

  it('asks a signed out reader to sign in, and to come back here', async () => {
    const fixture = await opened('needsSignIn', false);

    expect(titleOf(fixture)).toBe('basket.needsSignIn.title');
    expect(press(fixture)).toBe('basket.needsSignIn.action');
    expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(
      ['/en/auth/login'],
      { queryParams: { returnUrl: '/en/shopping-lists/basket-saturday' } }
    );
  });

  it('tells a signed in stranger it is not theirs, and goes home', async () => {
    const fixture = await opened('notYours', true);

    expect(titleOf(fixture)).toBe('basket.notYours.title');
    expect(press(fixture)).toBe('basket.goHome');
    expect(TestBed.inject(Router).navigateByUrl).toHaveBeenCalledWith(
      '/en/home'
    );
  });

  it('draws no "not updating" banner over it', async () => {
    // A reader with no place on the basket has no socket either.
    const rendered = await render({ signedIn: false, live: false });
    rendered.store.state.set('needsSignIn');
    rendered.fixture.detectChanges();

    expect(query(rendered.fixture, '.stale')).toBeNull();
  });
});

/**
 * The same page, drawing the basket that is always there (velista `0091`,
 * section 3).
 *
 * **One component and one template.** What differs is a heading, a sentence,
 * four absent controls and two words of an empty state, and every one of them
 * comes off `selectBasketSurface`, so these tests are about the page reading that
 * model rather than about the model itself.
 */
/**
 * Create your shopping list is offered over a basket (velista `0130`, section 6.1),
 * and what it makes is a basket: the sheet at `shopping-lists/<a>/sheet/get` leaves
 * for `shopping-lists/<b>`. Those are one route, so the router keeps this page and
 * changes the id under it.
 */
describe('another basket at the same route', () => {
  const moveTo = (basketId: string): void => {
    (
      TestBed.inject(ActivatedRoute).paramMap as unknown as BehaviorSubject<
        ReturnType<typeof convertToParamMap>
      >
    ).next(convertToParamMap({ basketId }));
  };

  it('lets the old basket go and opens the new one', async () => {
    const { store } = await render();
    expect(store.opened).toEqual(['basket-saturday']);

    moveTo('basket-sunday');

    expect(store.leave).toHaveBeenCalledTimes(1);
    expect(store.opened).toEqual(['basket-saturday', 'basket-sunday']);
  });

  it('does nothing when the id did not change', async () => {
    const { store } = await render();

    moveTo('basket-saturday');

    expect(store.leave).not.toHaveBeenCalled();
    expect(store.opened).toEqual(['basket-saturday']);
  });

  it('is not about the basket that is always there, which has no id', async () => {
    const { store } = await render({ kind: 'LIVE' });

    moveTo('basket-sunday');

    expect(store.opened).toEqual(['live']);
  });

  /**
   * The page is kept, so what it remembers by itself has to be let go by hand: the
   * stores are emptied by `leave`, and nothing else is.
   */
  describe('what the page itself remembered about the old one', () => {
    const served = [
      {
        listId: 'l-weekly',
        name: 'Weekly shop',
        zoneId: 'z1',
        zoneName: 'Flat',
      },
    ];

    it('says nothing more about it, and leaves no refusal under a row', async () => {
      // The live region stays in the DOM, so the last sentence about the old
      // basket would sit in it for as long as the new one is open.
      const { fixture, store } = await render({
        lines: [line('Milk', { left: 5 })],
      });
      const row = () =>
        fixture.debugElement.query(By.directive(BasketRowComponent))
          .componentInstance as BasketRowComponent;
      store.settle.mockResolvedValue(null);

      row().settle.emit();
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();
      expect(query(fixture, '.said')?.textContent?.trim()).not.toBe('');
      expect(row().notice()).not.toBeNull();

      moveTo('basket-sunday');
      fixture.detectChanges();

      expect(query(fixture, '.said')?.textContent?.trim()).toBe('');
      expect(row().notice()).toBeNull();
    });

    it('does not carry a reopen that failed onto the next banner', async () => {
      const { fixture } = await render({
        finished: true,
        lines: [line('Milk')],
        statusWriteLands: false,
      });

      query(fixture, '.finished-action')?.click();
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();
      expect(query(fixture, '.finished-failed')).not.toBeNull();

      moveTo('basket-sunday');
      fixture.detectChanges();

      expect(query(fixture, '.finished-failed')).toBeNull();
    });

    it('drops a reopen answered after the page moved on', async () => {
      const { fixture, store } = await render({
        finished: true,
        lines: [line('Milk')],
        statusWriteLands: false,
      });

      query(fixture, '.finished-action')?.click();
      moveTo('basket-sunday');
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();

      expect(query(fixture, '.finished-failed')).toBeNull();
      expect(store.refresh).not.toHaveBeenCalled();
    });

    it('empties the field, and the search of the old rows with it', async () => {
      const { fixture } = await render({
        lines: [line('Milk'), line('Eggs')],
        served,
      });

      typeInto(fixture, 'milk');
      expect(TestBed.inject(BasketViewStore).query()).toBe('milk');

      moveTo('basket-sunday');
      fixture.detectChanges();

      expect(field(fixture).value).toBe('');
      expect(TestBed.inject(BasketViewStore).query()).toBe('');
      expect(fixture.componentInstance['suggestions']()).toEqual([]);
    });
  });
});

describe('the basket that is always there', () => {
  const someLines = [line('Milk', { left: 2 }), line('Eggs')];

  it('opens the caller’s own basket, with no id to open it by', async () => {
    const { store } = await render({ kind: 'LIVE', lines: someLines });

    expect(store.opened).toEqual(['live']);
  });

  it('draws no finish control, because it is never finished', async () => {
    const { fixture } = await render({
      kind: 'LIVE',
      lines: someLines,
      me: participant(owner()),
    });

    expect(basketDoors(TestBed.inject(BasketStore)).canFinish()).toBe(false);
    expect(query(fixture, '.finish')).toBeNull();
  });

  it('never asks whether the trip is over', async () => {
    // Every line settled is not a status change here and finishes nothing: the
    // basket has no end to reach.
    const { fixture } = await render({
      kind: 'LIVE',
      lines: someLines,
      unsettled: 0,
    });

    expect(query(fixture, '.prompt')).toBeNull();
  });

  it('draws no finished banner and no reopen', async () => {
    // `finished: true` is refused by the model rather than by the template: a
    // `LIVE` basket is always `OPEN`, so the banner has nothing to say.
    const { fixture } = await render({
      kind: 'LIVE',
      lines: someLines,
      finished: true,
    });

    expect(query(fixture, '.finished')).toBeNull();
  });

  it('draws no faces, because the server keeps no presence room for it', async () => {
    const { fixture } = await render({
      kind: 'LIVE',
      lines: someLines,
      present: [owner(), guest('p-9', 1)],
      participants: [participant(owner())],
    });

    expect(query(fixture, '.faces')).toBeNull();
  });

  it('keeps the way into the people sheet, which it can still answer', async () => {
    // Velista `0094` section 7. The faces are a claim about who is here right
    // now and a `LIVE` basket has no presence room to make it from, but it can
    // be shared and can have named people on it, so the sheet has something to
    // say and the menu keeps the door to it. This used to be gated on
    // presence, which left the basket that is always there with no way in at
    // all.
    const { fixture } = await render({
      kind: 'LIVE',
      lines: someLines,
      participants: [participant(owner())],
    });

    expect(basketDoors(TestBed.inject(BasketStore)).hasPeople()).toBe(true);
    expect(query(fixture, MENU)).not.toBeNull();
  });

  it('still offers the owner the share sheet: both kinds are shareable', async () => {
    const { fixture } = await render({
      kind: 'LIVE',
      lines: someLines,
      me: participant(owner()),
    });

    expect(query(fixture, '.share')).not.toBeNull();
  });

  it('draws no sentence under the heading (velista 0116)', async () => {
    const { fixture } = await render({ kind: 'LIVE', lines: someLines });

    expect(query(fixture, '.hint')).toBeNull();
  });

  it('says what is left rather than counting a trip', async () => {
    const { fixture } = await render({
      kind: 'LIVE',
      lines: someLines,
      unsettled: 12,
      progress: { done: 3, unavailable: 0, total: 15 },
    });

    expect(text(fixture)).toContain('basket.live.leftAndGot');
    expect(text(fixture)).not.toContain('basket.progress');
  });

  it('says a different thing when there is nothing to buy', async () => {
    const { fixture } = await render({ kind: 'LIVE', lines: [] });

    expect(text(fixture)).toContain('basket.live.empty');
    expect(text(fixture)).toContain('basket.live.emptyHint');
  });

  it('keeps every row a generated basket would draw', async () => {
    // The rows, the amounts and the settle sheet are the same screen. Only the
    // header and the two sentences differ.
    const { fixture } = await render({ kind: 'LIVE', lines: someLines });

    expect(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.lines li')
    ).toHaveLength(2);
  });
});

/**
 * What changed while the shopper was not looking (velista `0093`).
 *
 * Three things this page owns and each is a different mistake. The **banner**
 * is the server's count and sits under the sticky bar rather than inside it, so
 * the bar keeps its height. The **counts** leave a `REMOVED` row out, in one
 * selector, so the tools bar and the chip row cannot disagree. And the prompt
 * does not congratulate anybody over a basket of rows that have all left.
 */
describe('what changed on the lists', () => {
  const banner = (fixture: ComponentFixture<BasketPage>) =>
    (fixture.nativeElement as HTMLElement).querySelector('lib-changes-banner');

  it('says how many are new to this viewer', async () => {
    const { fixture } = await render({
      lines: [line('zl-1')],
      unseenChanges: 3,
    });

    expect(banner(fixture)).not.toBeNull();
    expect(banner(fixture)?.textContent).toContain('basket.changes.banner');
  });

  it('draws nothing at all when the server says nothing is new', async () => {
    const { fixture } = await render({ lines: [line('zl-1')] });

    expect(banner(fixture)).toBeNull();
  });

  it('sits under the tools bar and outside it, so the bar keeps its height', async () => {
    // Inside the sticky bar the banner would push the search and the chips
    // down a phone every time a line moved on somebody else's list (velista
    // `0079`, sections 2 and 3).
    const { fixture } = await render({
      lines: [line('zl-1')],
      unseenChanges: 1,
    });
    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('lib-list-tools lib-changes-banner')).toBeNull();
    const tools = host.querySelector('lib-list-tools');
    expect(
      tools?.compareDocumentPosition(banner(fixture) as Node) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('opens the sheet at the basket’s own sheet URL', async () => {
    const { fixture, store } = await render({
      lines: [line('zl-1')],
      unseenChanges: 2,
    });

    (
      (fixture.nativeElement as HTMLElement).querySelector(
        'lib-changes-banner button'
      ) as HTMLButtonElement
    ).click();

    expect(store.navigate).toHaveBeenCalledWith(
      ['sheet', 'changes'],
      expect.anything()
    );
  });

  it('is drawn on a finished basket too, because what changed is still worth reading', async () => {
    const { fixture } = await render({
      lines: [line('zl-1')],
      finished: true,
      unseenChanges: 1,
    });

    expect(banner(fixture)).not.toBeNull();
  });

  it('is drawn on no basket that failed to load', async () => {
    // The whole rows branch is behind `ready`, and the banner is inside it:
    // a count over a basket nobody can see is a sentence about nothing.
    const { fixture } = await render({ revoked: true, unseenChanges: 4 });

    expect(banner(fixture)).toBeNull();
  });

  it('leaves a REMOVED row out of the results’ count', async () => {
    const { fixture } = await render({
      lines: [
        line('zl-1'),
        { ...line('zl-2'), state: 'REMOVED', entries: [] },
        line('zl-3'),
      ],
      served: [
        { listId: 'l-weekly', name: 'Weekly', zoneId: 'z1', zoneName: 'Flat' },
      ],
    });

    typeInto(fixture, 'zl');

    // Two countable rows of the three drawn: a row somebody took off the basket is
    // information about it rather than a thing to buy.
    expect(
      (fixture.nativeElement as HTMLElement).querySelectorAll(
        '.results lib-basket-row'
      )
    ).toHaveLength(3);
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.results-count')
        ?.textContent
    ).toContain('2');
  });

  it('still draws the removed row, so nobody wonders where the line went', async () => {
    const { fixture } = await render({
      lines: [line('zl-1'), { ...line('zl-2'), state: 'REMOVED', entries: [] }],
    });

    expect(
      (fixture.nativeElement as HTMLElement).querySelectorAll('lib-basket-row')
    ).toHaveLength(2);
  });

  it('leaves the progress sentence exactly as the server counted it', async () => {
    // Never recounted here (velista `0060`, section 4). The server's progress
    // already excludes a `REMOVED` row, and a second count on this side is how
    // one screen comes to disagree with itself.
    const { fixture } = await render({
      lines: [line('zl-1'), { ...line('zl-2'), state: 'REMOVED', entries: [] }],
      progress: { done: 1, unavailable: 0, total: 1 },
      unsettled: 0,
      echoValues: true,
    });

    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.progress')
        ?.textContent
    ).toContain('"total":1');
  });

  it('asks nothing of a basket whose rows have all left', async () => {
    // "All done?" over a basket holding nothing but rows that left its coverage
    // would congratulate somebody for shopping nobody did.
    const { fixture } = await render({
      lines: [{ ...line('zl-1'), state: 'REMOVED', entries: [] }],
      unsettled: 0,
    });

    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.prompt')
    ).toBeNull();
  });
});

/**
 * The composer, back with a list to put things on (velista `0092`, section 7).
 *
 * Two things are worth asserting and the rest is the list page's composer
 * unchanged.
 *
 * **Who gets one**, which is the rule velista `0053` section 2 is reversed by: a
 * guest was given the field because an added line had no target and changed
 * nothing shared. Every line has a target now, so the safety argument is gone and
 * the control goes with it. A sentence explaining that would be an invitation to
 * register, which the product rule forbids, so the dock is simply absent.
 *
 * **That the add names a list**, because a line with no list is a line with
 * nowhere to be.
 */
describe('the composer and the list it adds to', () => {
  const served = [
    {
      listId: 'l-weekly',
      name: 'Weekly shop',
      zoneId: 'z1',
      zoneName: 'Flat',
    },
    {
      listId: 'l-parents',
      name: 'Groceries',
      zoneId: 'z2',
      zoneName: 'Home',
    },
  ];

  const dock = (fixture: ComponentFixture<BasketPage>) =>
    (fixture.nativeElement as HTMLElement).querySelector('.composer-dock');

  describe('who gets one', () => {
    it('draws it for the owner with a list to write', async () => {
      const { fixture } = await render({ served: [served[0]] });
      expect(dock(fixture)).not.toBeNull();
    });

    it('draws it for a registered participant with a list to write', async () => {
      const { fixture } = await render({
        me: participant(registered()),
        served: [served[0]],
      });

      expect(dock(fixture)).not.toBeNull();
    });

    it('draws nothing at all for a guest', async () => {
      // No dock, no field and **no sentence about it**: velista `0038` section
      // 2.1 refuses to draw an invitation that cannot be accepted, and the
      // product rule that a guest is never pushed to register forbids the
      // explanation.
      const { fixture } = await render({
        me: participant(guest('p-guest-1', 1)),
        served: [],
      });

      expect(dock(fixture)).toBeNull();
      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          'lib-line-composer'
        )
      ).toBeNull();
    });

    it('draws nothing for an account holder with nowhere to put a line', async () => {
      // Not a second way of saying the condition above. A registered co shopper
      // on somebody else's basket may hold `WRITE` on none of its lists.
      const { fixture } = await render({
        me: participant(registered()),
        served: [],
      });

      expect(dock(fixture)).toBeNull();
    });

    it('draws nothing on a finished trip', async () => {
      const { fixture } = await render({ finished: true, served: [served[0]] });
      expect(dock(fixture)).toBeNull();
    });
  });

  /**
   * Velista `0116`, which reverses `0110` and `0113`: no chip, no remembered list and
   * no lock. The field always takes words, and the plus or a card's add button asks
   * which list, every time. The pick is the add.
   */
  describe('the list picker', () => {
    const options = () => [
      ...document.querySelectorAll<HTMLButtonElement>('.pop .option'),
    ];
    const composer = (fixture: ComponentFixture<BasketPage>) =>
      fixture.debugElement.query(By.directive(LineComposer))
        .componentInstance as LineComposer;
    const plus = (fixture: ComponentFixture<BasketPage>) =>
      query(fixture, 'lib-line-composer .send') as HTMLButtonElement;

    afterEach(() => {
      // The picker lives in the top layer, next to its anchor, and a fixture that
      // is torn down with it open would leave it for the next test to find.
      TestBed.resetTestingModule();
    });

    it('draws no chip and no lock: the field takes words with no list chosen', async () => {
      const { fixture } = await render({ served });

      expect(query(fixture, '.target')).toBeNull();
      expect(field(fixture).readOnly).toBe(false);
      expect(field(fixture).hasAttribute('aria-disabled')).toBe(false);
      expect(field(fixture).hasAttribute('aria-describedby')).toBe(false);
    });

    it('asks the catalog with no list chosen', async () => {
      const { fixture } = await render({ served });
      const suggest = jest.spyOn(TestBed.inject(BasketStore), 'suggest');

      typeInto(fixture, 'milk');
      await new Promise((done) => setTimeout(done, SUGGEST_DEBOUNCE_MS + 50));

      expect(suggest).toHaveBeenCalledWith('milk');
    });

    it('opens on the plus with every list this reader can add to, in order', async () => {
      const { fixture, store } = await render({ served });
      typeInto(fixture, 'Batteries');

      plus(fixture).click();
      fixture.detectChanges();

      expect(
        options().map((one) => one.querySelector('.name')?.textContent)
      ).toEqual(['Weekly shop', 'Groceries']);
      // Asking adds nothing, and the words wait in the field for the answer.
      expect(store.addLine).not.toHaveBeenCalled();
      expect(field(fixture).value).toBe('Batteries');
    });

    it('opens below the composer’s plus, at the top of the page (velista 0189)', async () => {
      const { fixture } = await render({ served });
      typeInto(fixture, 'Batteries');

      plus(fixture).click();
      fixture.detectChanges();

      const picker = fixture.debugElement.query(By.directive(ListPicker))
        .componentInstance as ListPicker;
      expect(picker.side()).toBe('below');
      expect(options()).toHaveLength(2);
    });

    it('opens for a single list too', async () => {
      const { fixture } = await render({ served: [served[0]] });
      typeInto(fixture, 'Batteries');

      plus(fixture).click();
      fixture.detectChanges();

      expect(options()).toHaveLength(1);
    });

    it('adds to the picked list, then clears the field and keeps focus in it', async () => {
      const { fixture, store } = await render({ served });
      typeInto(fixture, 'Batteries');
      plus(fixture).click();
      fixture.detectChanges();

      options()[1]?.click();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(store.addLine).toHaveBeenCalledWith({
        targetListId: 'l-parents',
        content: 'Batteries',
        // Typed words state no amount and no unit (velista 0185), and say the
        // page can ask which line (velista 0170).
        askIfAmbiguous: true,
        // Every add asks what a raise took into the ask (velista `0208`).
        reportExtra: true,
      });
      expect(field(fixture).value).toBe('');
      expect(document.activeElement).toBe(field(fixture));
      expect(options()).toHaveLength(0);
    });

    it('sends a card’s product set as itemIds, and lets it be asked about (the ruling of 2026-11-16)', async () => {
      const { fixture, store } = await render({ served });
      const card = document.createElement('button');
      document.body.append(card);
      composer(fixture).submitted.emit({
        content: 'Milk',
        quantity: 1,
        itemIds: ['i-1', 'i-2'],
        anchor: card,
      });
      fixture.detectChanges();

      options()[0]?.click();
      await fixture.whenStable();

      expect(store.addLine).toHaveBeenCalledWith({
        targetListId: 'l-weekly',
        content: 'Milk',
        quantity: 1,
        itemIds: ['i-1', 'i-2'],
        askIfAmbiguous: true,
        // Every add asks what a raise took into the ask (velista `0208`).
        reportExtra: true,
      });
      card.remove();
    });

    it('closes on Escape, hands focus back to the plus and keeps the words', async () => {
      const { fixture, store } = await render({ served });
      typeInto(fixture, 'Batteries');
      plus(fixture).click();
      fixture.detectChanges();

      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
      fixture.detectChanges();

      expect(options()).toHaveLength(0);
      expect(document.activeElement).toBe(plus(fixture));
      expect(field(fixture).value).toBe('Batteries');
      expect(store.addLine).not.toHaveBeenCalled();
    });

    it('closes when the words change, so a pick never adds the old ones', async () => {
      const { fixture } = await render({ served });
      typeInto(fixture, 'Batteries');
      plus(fixture).click();
      fixture.detectChanges();

      typeInto(fixture, 'Batteries AA');

      expect(options()).toHaveLength(0);
    });

    it('says what arrived, once, in the screen’s own region', async () => {
      const { fixture } = await render({ served });
      typeInto(fixture, 'Batteries');
      plus(fixture).click();
      fixture.detectChanges();

      options()[0]?.click();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(query(fixture, '.said')?.textContent).toContain(
        'basket.added.announced'
      );
    });

    it('says what went wrong, and puts the words back', async () => {
      const { fixture, store } = await render({ served });
      store.addLine.mockResolvedValueOnce(null);
      typeInto(fixture, 'Batteries');
      plus(fixture).click();
      fixture.detectChanges();

      options()[0]?.click();
      await fixture.whenStable();
      fixture.detectChanges();

      // Losing six characters is nothing; losing the item somebody just
      // remembered in an aisle is the failure this screen cannot afford.
      expect(query(fixture, '.said')?.textContent).toContain('basket.error');
      expect(field(fixture).value).toBe('Batteries');
    });

    /**
     * Velista `0170`, target 6, and `0230`: after a pick, a name that list holds turns
     * the same popover into the question of which line.
     */
    describe('a typed name already on the picked list (velista 0170)', () => {
      const refusal = () =>
        new GatewayError({
          code: 'line_add_needs_choice',
          status: 409,
          correlationId: 'ref',
          details: {
            lines: [
              {
                lineId: 'zl-a',
                content: 'Leche entera',
                named: true,
                quantity: 2,
                itemIds: ['item-a'],
                productGroupId: null,
                approvalStatus: 'APPROVED',
                outcome: 'RAISED',
                resultingQuantity: 3,
              },
              {
                lineId: 'zl-b',
                content: 'Leche entera',
                named: true,
                quantity: 0,
                itemIds: ['item-b'],
                productGroupId: null,
                approvalStatus: 'APPROVED',
                outcome: 'RAISED',
                resultingQuantity: 1,
              },
            ],
          },
        });
      const choiceRows = () => [
        ...document.querySelectorAll<HTMLButtonElement>('.pop .row'),
      ];

      async function asked() {
        const itemNames = fakeItemNames({
          items: [
            {
              id: 'item-a',
              pieceCount: null,
              quantityStep: null,
              name: { es: 'Leche entera', en: 'Whole milk' },
              brand: 'Hacendado',
              size: 1,
              unit: 'LITER',
              productGroupId: null,
              categories: [],
              offer: null,
              chainPrices: [],
              imageUrl: null,
              packCount: null,
              unitBasis: null,
              approxWeight: null,
            },
          ],
        });
        const rendered = await render({ served, itemNames });
        const { fixture, store } = rendered;
        store.addLine.mockImplementationOnce(() => {
          store.error.set(refusal());
          return Promise.resolve(null);
        });
        typeInto(fixture, 'Leche entera');
        plus(fixture).click();
        fixture.detectChanges();
        options()[0]?.click();
        await fixture.whenStable();
        fixture.detectChanges();
        return { ...rendered, itemNames };
      }

      it('swaps the lists for the lines, in place, with the picked list above the title', async () => {
        const { fixture, itemNames } = await asked();

        // The lists are gone and the lines are in the same popover.
        expect(options()).toHaveLength(0);
        expect(document.querySelectorAll('.pop')).toHaveLength(1);
        expect(document.querySelector('.pop .back')?.textContent).toContain(
          'Weekly shop'
        );
        expect(document.querySelector('.pop .title')?.textContent).toContain(
          'basket.addChoice.title'
        );
        // One row per line and "A new line" last.
        expect(choiceRows()).toHaveLength(3);
        // Each row says what a choice makes of it, a wanted line too (velista 0230).
        expect(choiceRows()[0].querySelector('.count')?.textContent).toMatch(
          /2\s*→\s*3/
        );
        expect(choiceRows()[1].querySelector('.count')?.textContent).toMatch(
          /0\s*→\s*1/
        );
        expect(choiceRows()[2].classList.contains('new')).toBe(true);
        // One lookup of the products named, for their brand and size.
        expect(itemNames.asked).toContainEqual(['item-a', 'item-b']);
        // The words wait in the field.
        expect(field(fixture).value).toBe('Leche entera');
      });

      /** Two soups with no product, one kept at 0, so the read names no category of it. */
      async function askedAboutSoups() {
        const categories = fakeCategoryStore();
        const rendered = await render({ served, categories });
        const { fixture, store } = rendered;
        store.categoryNames.set(new Map([['cat-other', 'Other']]));
        const soup = (
          lineId: string,
          quantity: number,
          categoryId: unknown
        ) => ({
          lineId,
          content: 'Soup',
          named: true,
          quantity,
          itemIds: [],
          productGroupId: null,
          categoryId,
          approvalStatus: 'APPROVED',
          outcome: quantity === 0 ? 'RAISED' : 'ALREADY_ON_LIST',
          resultingQuantity: 1,
        });
        store.addLine.mockImplementationOnce(() => {
          store.error.set(
            new GatewayError({
              code: 'line_add_needs_choice',
              status: 409,
              correlationId: 'ref',
              details: {
                lines: [
                  soup('zl-0', 0, 'cat-root'),
                  soup('zl-1', 1, 'cat-other'),
                  soup('zl-2', 1, null),
                ],
              },
            })
          );
          return Promise.resolve(null);
        });
        typeInto(fixture, 'Soup');
        expect(categories.ensured()).toBe(0);
        plus(fixture).click();
        fixture.detectChanges();
        options()[0]?.click();
        await fixture.whenStable();
        fixture.detectChanges();
        return { ...rendered, categories };
      }

      const said = () => choiceRows().map((each) => each.textContent ?? '');

      it('never says "No category" for a line that has one, and asks for the tree (velista 0226)', async () => {
        const { fixture, categories } = await askedAboutSoups();

        expect(categories.ensured()).toBe(1);
        // Nothing can name the first yet, so it says nothing.
        expect(said()[1]).not.toContain('basket.category.none');
        expect(said()[2]).toContain('Other');
        expect(said()[0]).toContain('basket.category.none');

        categories.land(PAGE_TREE);
        fixture.detectChanges();
        expect(said()[1]).toContain('Groceries');
      });

      it('says "Unknown category" for one the tree was read without (velista 0226)', async () => {
        const { fixture, categories } = await askedAboutSoups();
        categories.land([]);
        fixture.detectChanges();
        expect(said()[1]).toContain('basket.category.unknown');
        // The read of the basket names this one.
        expect(said()[2]).toContain('Other');
        expect(said()[0]).toContain('basket.category.none');
      });

      it('offers "No category" alone when the tree cannot be read, taken by the line that has none (velista 0230, D7)', async () => {
        const { fixture, store, categories } = await askedAboutSoups();
        categories.fail();
        fixture.detectChanges();

        expect(said()[3]).toContain('list.addChoice.newLine');
        choiceRows()[3]?.click();
        fixture.detectChanges();

        const options = document.querySelectorAll<HTMLInputElement>(
          '.pop [role="radiogroup"] input'
        );
        expect(options).toHaveLength(1);
        expect(options[0].getAttribute('aria-disabled')).toBe('true');
        expect(
          document.querySelector('.pop [role="status"]')?.textContent?.trim()
        ).toBe('list.addChoice.step.noCatalogTaken');
        options[0].click();
        await fixture.whenStable();
        expect(store.addLine).toHaveBeenCalledTimes(1);
      });

      it('shows a chosen line the add could not raise, and says no error (velista 0230, target 6)', async () => {
        const { fixture, store } = await askedAboutSoups();
        expect(choiceRows()[0].getAttribute('aria-label')).toBe(
          'list.addChoice.rowShown'
        );
        store.addLine.mockResolvedValueOnce({
          entries: [entry(null, 'zl-2', 1, { content: 'Soup' })],
          skippedCount: 0,
          addOutcome: 'alreadyOnList',
        });

        choiceRows()[0]?.click();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(store.addLine).toHaveBeenLastCalledWith(
          expect.objectContaining({ intoLineId: 'zl-2' })
        );
        expect(document.querySelector('.pop')).toBeNull();
        // No row of this basket draws the line, so it is said under the field.
        const under = query(fixture, 'lib-line-composer')?.textContent;
        expect(under).toContain('basket.add.alreadyOn');
        expect(under).not.toContain('basket.error');
        expect(field(fixture).value).toBe('');
      });

      it('sends the chosen line, then closes and clears the field', async () => {
        const { fixture, store } = await asked();

        choiceRows()[1]?.click();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(store.addLine).toHaveBeenLastCalledWith({
          targetListId: 'l-weekly',
          content: 'Leche entera',
          intoLineId: 'zl-b',
          // Every add asks what a raise took into the ask (velista `0208`).
          reportExtra: true,
        });
        expect(document.querySelector('.pop')).toBeNull();
        expect(field(fixture).value).toBe('');
      });

      describe('a new line goes in a category (velista 0230)', () => {
        const radios = () => [
          ...document.querySelectorAll<HTMLInputElement>(
            '.pop [role="radiogroup"] input'
          ),
        ];
        const note = () =>
          document.querySelector('.pop [role="status"]')?.textContent?.trim();
        async function onStep() {
          const rendered = await asked();
          choiceRows()[2]?.click();
          rendered.fixture.detectChanges();
          return rendered;
        }
        async function press(at: number, fixture: ComponentFixture<unknown>) {
          radios()[at]?.click();
          await fixture.whenStable();
          fixture.detectChanges();
        }
        const refuse = (
          store: Awaited<ReturnType<typeof asked>>['store'],
          code: GatewayError['code'],
          status: number
        ) =>
          store.addLine.mockImplementationOnce(() => {
            store.error.set(
              new GatewayError({ code, status, correlationId: 'ref' })
            );
            return Promise.resolve(null);
          });

        it('asks which category first, in the same popover, and sends nothing', async () => {
          const { store } = await onStep();

          expect(document.querySelectorAll('.pop')).toHaveLength(1);
          expect(radios().length).toBeGreaterThan(1);
          expect(document.querySelector('.pop .title')?.textContent).toContain(
            'list.addChoice.step.title'
          );
          expect(store.addLine).toHaveBeenCalledTimes(1);
        });

        it('sends "No category" as a null, then closes and clears the field', async () => {
          const { fixture, store } = await onStep();

          await press(0, fixture);

          expect(store.addLine).toHaveBeenLastCalledWith({
            targetListId: 'l-weekly',
            content: 'Leche entera',
            newLine: true,
            categoryId: null,
            // Every add asks what a raise took into the ask (velista `0208`).
            reportExtra: true,
          });
          expect(document.querySelector('.pop')).toBeNull();
          expect(field(fixture).value).toBe('');
        });

        it('sends the category that was pressed', async () => {
          const { fixture, store } = await onStep();

          await press(1, fixture);

          expect(store.addLine).toHaveBeenLastCalledWith(
            expect.objectContaining({
              newLine: true,
              categoryId: expect.any(String),
            })
          );
        });

        it('stays on the step and marks a category taken meanwhile', async () => {
          const { fixture, store } = await onStep();
          refuse(store, 'line_category_taken', 409);

          await press(1, fixture);

          expect(note()).toBe('list.addChoice.step.categoryTaken');
          expect(radios()[1].getAttribute('aria-disabled')).toBe('true');
          expect(field(fixture).value).toBe('Leche entera');
        });

        it('stays on the step when the category cannot be checked', async () => {
          const { fixture, store } = await onStep();
          refuse(store, 'catalog_unavailable', 503);

          await press(1, fixture);

          expect(note()).toBe('list.addChoice.step.noCatalog');
          expect(radios()[0].getAttribute('aria-disabled')).toBeNull();
          expect(radios()[1].getAttribute('aria-disabled')).toBe('true');
          await press(0, fixture);
          expect(store.addLine).toHaveBeenLastCalledWith(
            expect.objectContaining({ newLine: true, categoryId: null })
          );
          expect(document.querySelector('.pop')).toBeNull();
        });

        it('stays on the step for any other failure, and says the next one again', async () => {
          const { fixture, store } = await onStep();
          refuse(store, 'internal', 500);
          await press(1, fixture);
          expect(note()).toBe('list.addChoice.step.failed');

          let answer: () => void = () => undefined;
          store.addLine.mockImplementationOnce(
            () => new Promise((resolve) => (answer = () => resolve(null)))
          );
          radios()[1]?.click();
          fixture.detectChanges();
          expect(note()).toBe('');

          answer();
          await fixture.whenStable();
          fixture.detectChanges();
          expect(note()).toBe('list.addChoice.step.failed');
          expect(field(fixture).value).toBe('Leche entera');
        });

        it.each([
          ['forbidden', 403, 'basket.error.accessChanged'],
          ['conflict', 409, 'basket.error.refused'],
        ] as const)(
          'stays on the step and says why for a refusal: %s (plan 0228)',
          async (code, status, words) => {
            const { fixture, store } = await onStep();
            refuse(store, code, status);

            await press(1, fixture);

            expect(note()).toBe(words);
            expect(radios()[1].getAttribute('aria-disabled')).toBeNull();
            expect(field(fixture).value).toBe('Leche entera');
          }
        );

        it('forgets the sentence once the step is left', async () => {
          const { fixture, store } = await onStep();
          refuse(store, 'line_category_taken', 409);
          await press(1, fixture);

          document.querySelector<HTMLButtonElement>('.pop .back')?.click();
          fixture.detectChanges();
          choiceRows()[2]?.click();
          fixture.detectChanges();

          expect(note()).toBe('');
          // What is taken stays taken.
          expect(radios()[1].getAttribute('aria-disabled')).toBe('true');
        });

        it('says that the trip is over on the page, where the field and the picker go', async () => {
          const { fixture, store } = await onStep();
          refuse(store, 'basket_finished', 409);

          await press(1, fixture);

          expect(document.querySelector('.pop')).toBeNull();
          expect(query(fixture, '.said')?.textContent).toContain(
            'basket.error.basketFinished'
          );
        });
      });

      it('closes the question and says that access changed, when it went while the question was open (velista 0230)', async () => {
        const { fixture, store } = await asked();
        store.addLine.mockImplementationOnce(() => {
          store.error.set(
            new GatewayError({
              code: 'forbidden',
              status: 403,
              correlationId: 'ref',
            })
          );
          return Promise.resolve(null);
        });

        choiceRows()[0]?.click();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(document.querySelector('.pop')).toBeNull();
        expect(query(fixture, 'lib-line-composer')?.textContent).toContain(
          'basket.error.accessChanged'
        );
        expect(query(fixture, '.is-took')).toBeNull();
        expect(field(fixture).value).toBe('Leche entera');
      });

      it('closes the question and says under the field that the chosen line went', async () => {
        const { fixture, store } = await asked();
        store.addLine.mockImplementationOnce(() => {
          store.error.set(
            new GatewayError({
              code: 'not_found',
              status: 404,
              correlationId: 'gone',
            })
          );
          return Promise.resolve(null);
        });

        choiceRows()[1]?.click();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(document.querySelector('.pop')).toBeNull();
        // A sentence of its own, not the basket being gone, and never "try again".
        expect(query(fixture, 'lib-line-composer')?.textContent).toContain(
          'list.addChoice.lineGone'
        );
        expect(query(fixture, '.said')?.textContent ?? '').not.toContain(
          'basket.error'
        );
        expect(field(fixture).value).toBe('Leche entera');
      });

      it('asks about a card too, with no new line to offer, and never sends one', async () => {
        const rendered = await render({ served });
        const { fixture, store } = rendered;
        store.addLine.mockImplementationOnce(() => {
          store.error.set(refusal());
          return Promise.resolve(null);
        });
        const card = document.createElement('button');
        document.body.append(card);
        composer(fixture).submitted.emit({
          content: 'Leche entera',
          quantity: 1,
          itemIds: ['item-a'],
          anchor: card,
        });
        fixture.detectChanges();
        options()[0]?.click();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(choiceRows()).toHaveLength(2);
        expect(choiceRows().some((row) => row.classList.contains('new'))).toBe(
          false
        );

        choiceRows()[0]?.click();
        await fixture.whenStable();
        expect(store.addLine).toHaveBeenLastCalledWith({
          targetListId: 'l-weekly',
          content: 'Leche entera',
          quantity: 1,
          itemIds: ['item-a'],
          intoLineId: 'zl-a',
          // Every add asks what a raise took into the ask (velista `0208`).
          reportExtra: true,
        });
        card.remove();
      });

      it('goes back to the lists, unchanged, and keeps the words', async () => {
        const { fixture } = await asked();

        (document.querySelector('.pop .back') as HTMLButtonElement).click();
        fixture.detectChanges();

        expect(
          options().map((one) => one.querySelector('.name')?.textContent)
        ).toEqual(['Weekly shop', 'Groceries']);
        expect(choiceRows()).toHaveLength(0);
        expect(field(fixture).value).toBe('Leche entera');
      });

      describe('a card found by typed words', () => {
        async function cardAsked() {
          const rendered = await render({ served });
          const { fixture, store } = rendered;
          store.addLine.mockImplementationOnce(() => {
            store.error.set(refusal());
            return Promise.resolve(null);
          });
          // The search words stay in the field: picking a card does not clear it.
          typeInto(fixture, 'lech');
          const card = document.createElement('button');
          document.body.append(card);
          composer(fixture).submitted.emit({
            content: 'Leche entera Pascual',
            quantity: 1,
            itemIds: ['item-a'],
            anchor: card,
          });
          fixture.detectChanges();
          options()[0]?.click();
          await fixture.whenStable();
          fixture.detectChanges();
          return { ...rendered, card };
        }

        const queryOf = (fixture: ComponentFixture<BasketPage>) =>
          (
            fixture.componentInstance as unknown as { _query: () => string }
          )._query();

        it('goes back to the lists with the typed words in the field and the typeahead on them, never the card’s name', async () => {
          const { fixture, store, card } = await cardAsked();
          expect(choiceRows()).toHaveLength(2);

          (document.querySelector('.pop .back') as HTMLButtonElement).click();
          fixture.detectChanges();

          expect(field(fixture).value).toBe('lech');
          // The search is still the one that found the card, as before the pick.
          expect(queryOf(fixture)).toBe('lech');
          expect(
            options().map((one) => one.querySelector('.name')?.textContent)
          ).toEqual(['Weekly shop', 'Groceries']);
          card.remove();

          // A plus now adds the typed words, not the card's name with no product.
          store.addLine.mockClear();
          (
            fixture.componentInstance as unknown as { dismissPicker(): void }
          ).dismissPicker();
          fixture.detectChanges();
          plus(fixture).click();
          fixture.detectChanges();
          options()[0]?.click();
          await fixture.whenStable();
          expect(store.addLine).toHaveBeenLastCalledWith(
            expect.objectContaining({ content: 'lech' })
          );
          expect(store.addLine.mock.lastCall?.[0]).not.toHaveProperty(
            'itemIds'
          );
        });

        it('puts the typed words back, not the card’s name, when the chosen line fails', async () => {
          const { fixture, store, card } = await cardAsked();
          store.addLine.mockImplementationOnce(() => {
            store.error.set(
              new GatewayError({
                code: 'not_found',
                status: 404,
                correlationId: 'gone',
              })
            );
            return Promise.resolve(null);
          });

          choiceRows()[0]?.click();
          await fixture.whenStable();
          fixture.detectChanges();

          expect(document.querySelector('.pop')).toBeNull();
          expect(field(fixture).value).toBe('lech');
          expect(queryOf(fixture)).toBe('lech');
          card.remove();
        });
      });

      it('marks the row of the line a raise went to', async () => {
        const raised = line('zl-a');
        const { fixture, store } = await render({ served, lines: [raised] });
        store.addLine.mockResolvedValueOnce(rowResult(raised));
        typeInto(fixture, 'Leche entera');
        plus(fixture).click();
        fixture.detectChanges();
        options()[0]?.click();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(
          (fixture.nativeElement as HTMLElement).querySelector(
            'lib-basket-row .amount-text.took'
          )
        ).not.toBeNull();
        expect(query(fixture, '.said')?.textContent).toContain(
          'list.addChoice.merged'
        );
      });

      it('says the raised row as it draws it, its name and its number', async () => {
        const WHOLE_MILK: BasketProduct = {
          id: 'i-milk',
          packCount: null,
          pieceCount: null,
          quantityStep: null,
          name: { en: 'Whole milk', es: 'Whole milk' },
          brand: null,
          imageUrl: null,
          size: null,
          unit: null,
          offer: null,
          offers: [],
          atShop: null,
          productGroupId: null,
          categories: [],
          sectionIds: [],
          approxWeight: null,
        };
        const milk = line('Leche entera', {
          productId: 'i-milk',
          left: 8,
          entries: [entry(null, 'zl-milk', 8, { content: 'Leche entera' })],
        });
        const { fixture, store } = await render({
          served,
          lines: [milk],
          products: new Map([['i-milk', WHOLE_MILK]]),
          echoValues: true,
        });
        // The answer names the line with its own words and number, which the
        // row does not draw.
        store.addLine.mockResolvedValueOnce({
          entries: [entry(null, 'zl-milk', 4, { content: 'Leche entera' })],
          skippedCount: 0,
        });
        typeInto(fixture, 'Leche entera');
        plus(fixture).click();
        fixture.detectChanges();
        options()[0]?.click();
        await fixture.whenStable();
        fixture.detectChanges();

        const said = query(fixture, '.said')?.textContent ?? '';
        expect(said).toContain('list.addChoice.merged');
        expect(said).toContain('"name":"Whole milk"');
        expect(said).toContain('"quantity":"8"');
      });

      /** Velista `0185`: an add that met a line already asked for adds nothing. */
      describe('an add that meets a line already on the list (velista 0185)', () => {
        const WHOLE_MILK: BasketProduct = {
          id: 'i-milk',
          packCount: null,
          pieceCount: null,
          name: { en: 'Whole milk', es: 'Whole milk' },
          brand: null,
          imageUrl: null,
          size: null,
          unit: null,
          offer: null,
          offers: [],
          atShop: null,
          productGroupId: null,
          categories: [],
          sectionIds: [],
          approxWeight: null,
        };
        const milk = line('Leche entera', {
          productId: 'i-milk',
          left: 8,
          entries: [entry(null, 'zl-milk', 8, { content: 'Leche entera' })],
        });

        async function met(lineIds: readonly string[]) {
          const rendered = await render({
            served,
            lines: [milk],
            products: new Map([['i-milk', WHOLE_MILK]]),
            echoValues: true,
          });
          rendered.store.addLine.mockResolvedValueOnce({
            entries: lineIds.map((lineId) =>
              entry(null, lineId, 8, { content: 'Leche entera' })
            ),
            skippedCount: 0,
            addOutcome: 'alreadyOnList',
          });
          typeInto(rendered.fixture, 'Leche entera');
          plus(rendered.fixture).click();
          rendered.fixture.detectChanges();
          options()[0]?.click();
          await rendered.fixture.whenStable();
          rendered.fixture.detectChanges();
          return rendered;
        }

        it('finds the row by its lines, marks it, and says it is already on that list', async () => {
          const { fixture } = await met(['zl-milk']);

          const host = fixture.nativeElement as HTMLElement;
          const row = host.querySelector('li[data-line-ids~="zl-milk"]');
          expect(row).not.toBeNull();
          expect(row?.querySelector('.took, .is-took')).not.toBeNull();
          const said = query(fixture, '.said')?.textContent ?? '';
          expect(said).toContain('basket.add.alreadyOn');
          expect(said).toContain('"name":"Whole milk"');
          expect(said).toContain('"list":"Weekly shop"');
          // The words go, as on any add that landed, and nothing is said under the field.
          expect(field(fixture).value).toBe('');
          expect(host.querySelector('lib-line-composer .notice')).toBeNull();
        });

        it('says it again when the same add meets the same line a second time', async () => {
          const { fixture, store } = await met(['zl-milk']);
          expect(query(fixture, '.said')?.textContent ?? '').toContain(
            'basket.add.alreadyOn'
          );

          store.addLine.mockResolvedValueOnce({
            entries: [entry(null, 'zl-milk', 8, { content: 'Leche entera' })],
            skippedCount: 0,
            addOutcome: 'alreadyOnList',
          });
          typeInto(fixture, 'Leche entera');
          plus(fixture).click();
          fixture.detectChanges();
          options()[0]?.click();
          await fixture.whenStable();
          fixture.detectChanges();
          // The same text twice is no change to the region: it is emptied first and
          // filled again after a short gap.
          expect(query(fixture, '.said')?.textContent?.trim() ?? '').toBe('');

          await new Promise((resolve) => setTimeout(resolve, 300));
          fixture.detectChanges();
          expect(query(fixture, '.said')?.textContent ?? '').toContain(
            'basket.add.alreadyOn'
          );
        });

        /** Owner ruling 45 of 2026-11-16: the refusal shows the line it names. */
        async function refused(lineId: string) {
          const rendered = await render({
            served,
            lines: [milk],
            products: new Map([['i-milk', WHOLE_MILK]]),
            echoValues: true,
          });
          rendered.store.addLine.mockImplementationOnce(() => {
            rendered.store.error.set(
              new GatewayError({
                code: 'line_unit_differs',
                status: 409,
                correlationId: 'ref',
                details: {
                  line: {
                    lineId,
                    content: 'Leche entera',
                    unit: 'MILLILITER',
                    quantity: 1500,
                  },
                  unit: 'UNIT',
                  index: null,
                },
              })
            );
            return Promise.resolve(null);
          });
          const card = document.createElement('button');
          document.body.append(card);
          composer(rendered.fixture).submitted.emit({
            content: 'Leche',
            quantity: 1,
            unit: 'UNIT',
            itemIds: ['i-milk'],
            named: false,
            anchor: card,
          });
          rendered.fixture.detectChanges();
          options()[0]?.click();
          await rendered.fixture.whenStable();
          rendered.fixture.detectChanges();
          card.remove();
          return rendered;
        }

        it('marks and scrolls to the line a refusal for another unit names', async () => {
          const original = Element.prototype.scrollIntoView;
          const scrolled: string[] = [];
          Element.prototype.scrollIntoView = function (this: HTMLElement) {
            scrolled.push(this.dataset['lineIds'] ?? '');
          };
          const rect = jest
            .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
            .mockImplementation(function (this: HTMLElement) {
              const below = this.dataset['lineIds'] !== undefined;
              return {
                top: below ? 900 : 0,
                bottom: below ? 950 : 800,
              } as DOMRect;
            });
          try {
            const { fixture } = await refused('zl-milk');

            const host = fixture.nativeElement as HTMLElement;
            const row = host.querySelector('li[data-line-ids~="zl-milk"]');
            expect(row?.querySelector('.took, .is-took')).not.toBeNull();
            expect(scrolled).toEqual(['zl-milk']);
            expect(
              host.querySelector('lib-line-composer .notice-text')?.textContent
            ).toContain('basket.error.addUnitDiffers.MILLILITER');
          } finally {
            Element.prototype.scrollIntoView = original;
            rect.mockRestore();
          }
        });

        it('says the refusal alone when no drawn row holds the line it names', async () => {
          const original = Element.prototype.scrollIntoView;
          const scrolled: string[] = [];
          Element.prototype.scrollIntoView = function (this: HTMLElement) {
            scrolled.push(this.dataset['lineIds'] ?? '');
          };
          try {
            const { fixture } = await refused('zl-elsewhere');

            const host = fixture.nativeElement as HTMLElement;
            expect(host.querySelector('.took, .is-took')).toBeNull();
            expect(scrolled).toEqual([]);
            expect(
              host.querySelector('lib-line-composer .notice-text')?.textContent
            ).toContain('basket.error.addUnitDiffers.MILLILITER');
          } finally {
            Element.prototype.scrollIntoView = original;
          }
        });

        it('says why a chosen line in another unit was refused, marks it, and gives the focus back (backend 0299)', async () => {
          const { fixture, store } = await render({
            served,
            lines: [milk],
            products: new Map([['i-milk', WHOLE_MILK]]),
            echoValues: true,
          });
          const refuseWith = (code: GatewayError['code'], details: object) =>
            store.addLine.mockImplementationOnce(() => {
              store.error.set(
                new GatewayError({
                  code,
                  status: 409,
                  correlationId: 'ref',
                  details: { ...details },
                })
              );
              return Promise.resolve(null);
            });
          const held = {
            lineId: 'zl-milk',
            content: 'Leche entera',
            quantity: 8,
            unit: 'MILLILITER',
          };
          refuseWith('line_add_needs_choice', {
            lines: ['zl-milk', 'zl-other'].map((lineId) => ({
              ...held,
              lineId,
              named: true,
              itemIds: ['i-milk'],
              productGroupId: null,
              approvalStatus: 'APPROVED',
              outcome: 'RAISED',
              resultingQuantity: 9,
            })),
          });
          const before = store.rows();
          typeInto(fixture, 'lech');
          const card = document.createElement('button');
          document.body.append(card);
          composer(fixture).submitted.emit({
            content: 'Leche',
            quantity: 1,
            unit: 'UNIT',
            itemIds: ['i-milk'],
            named: false,
            anchor: card,
          });
          fixture.detectChanges();
          options()[0]?.click();
          await fixture.whenStable();
          fixture.detectChanges();

          refuseWith('line_unit_differs', {
            line: held,
            unit: 'UNIT',
            index: null,
          });
          const row = choiceRows()[0];
          row?.focus();
          row?.click();
          await fixture.whenStable();
          fixture.detectChanges();

          expect(store.addLine).toHaveBeenLastCalledWith(
            expect.objectContaining({ intoLineId: 'zl-milk' })
          );
          expect(document.querySelector('.pop')).toBeNull();
          const host = fixture.nativeElement as HTMLElement;
          const notice = host.querySelector('lib-line-composer .notice');
          expect(notice?.textContent).toContain(
            'basket.error.addUnitDiffers.MILLILITER'
          );
          expect(
            notice?.querySelectorAll('button:not(.notice-dismiss)')
          ).toHaveLength(0);
          expect(
            host.querySelector(
              'li[data-line-ids~="zl-milk"] :is(.took, .is-took)'
            )
          ).not.toBeNull();
          // The add and the choice, and nothing sent again after the refusal.
          expect(store.addLine).toHaveBeenCalledTimes(2);
          expect(store.rows()).toEqual(before);
          // In the field with the words that found the card, as after a line that went.
          expect(field(fixture).value).toBe('lech');
          expect(document.activeElement).toBe(field(fixture));
          card.remove();
        });

        it('says it under the field when no drawn row holds the line', async () => {
          const { fixture } = await met(['zl-elsewhere']);

          const notice = (fixture.nativeElement as HTMLElement).querySelector(
            'lib-line-composer .notice-text'
          );
          expect(notice?.textContent).toContain('basket.add.alreadyOn');
          // Said once: the notice speaks in its own region, so the page's does not.
          expect(query(fixture, '.said')?.textContent ?? '').not.toContain(
            'basket.add.alreadyOn'
          );
        });

        it('says nothing on a basket the page followed to while the add was out', async () => {
          const { fixture, store } = await render({
            served,
            lines: [milk],
            products: new Map([['i-milk', WHOLE_MILK]]),
            echoValues: true,
          });
          let answer: (value: unknown) => void = () => undefined;
          store.addLine.mockImplementationOnce(
            () => new Promise((resolve) => (answer = resolve))
          );
          typeInto(fixture, 'Leche entera');
          plus(fixture).click();
          fixture.detectChanges();
          options()[0]?.click();
          fixture.detectChanges();

          const basket = TestBed.inject(BasketStore).basket as unknown as {
            update: (fn: (value: { id: string }) => { id: string }) => void;
          };
          basket.update((value) => ({ ...value, id: 'basket-sunday' }));
          answer({
            entries: [entry(null, 'zl-elsewhere', 8, { content: 'Leche' })],
            skippedCount: 0,
            addOutcome: 'alreadyOnList',
          });
          await fixture.whenStable();
          fixture.detectChanges();

          const host = fixture.nativeElement as HTMLElement;
          expect(host.querySelector('lib-line-composer .notice')).toBeNull();
          expect(query(fixture, '.said')?.textContent ?? '').not.toContain(
            'basket.add.alreadyOn'
          );
        });
      });

      it('says why under the field when a card the list counts in another unit is refused (velista 0185)', async () => {
        const { fixture, store } = await render({ served, echoValues: true });
        store.addLine.mockImplementationOnce(() => {
          store.error.set(
            new GatewayError({
              code: 'line_unit_differs',
              status: 409,
              correlationId: 'ref',
              details: {
                line: {
                  lineId: 'zl-milk',
                  content: 'Leche entera',
                  unit: 'MILLILITER',
                  quantity: 1500,
                },
                unit: 'UNIT',
                index: null,
              },
            })
          );
          return Promise.resolve(null);
        });
        const card = document.createElement('button');
        document.body.append(card);
        composer(fixture).submitted.emit({
          content: 'Leche',
          quantity: 1,
          unit: 'UNIT',
          itemIds: ['i-milk'],
          named: false,
          anchor: card,
        });
        fixture.detectChanges();
        options()[0]?.click();
        await fixture.whenStable();
        fixture.detectChanges();

        const notice = (fixture.nativeElement as HTMLElement).querySelector(
          'lib-line-composer .notice-text'
        );
        expect(notice?.textContent).toContain(
          'basket.error.addUnitDiffers.MILLILITER'
        );
        expect(notice?.textContent).toContain('"name":"Leche entera"');
        expect(notice?.textContent).toContain('"list":"Weekly shop"');
        // The typed words come back, which here were none: never the card's
        // name, which a plus would add as words with no product. The generic
        // sentence is not said.
        expect(field(fixture).value).toBe('');
        expect(query(fixture, '.said')?.textContent ?? '').not.toContain(
          'basket.error'
        );
        card.remove();
      });

      it('titles the question with the line as it is stored, not as it was typed', async () => {
        const { fixture, store } = await render({ served, echoValues: true });
        store.addLine.mockImplementationOnce(() => {
          store.error.set(refusal());
          return Promise.resolve(null);
        });
        typeInto(fixture, 'leche ENTERA');
        plus(fixture).click();
        fixture.detectChanges();
        options()[0]?.click();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(document.querySelector('.pop .title')?.textContent).toContain(
          '"name":"Leche entera"'
        );
      });

      it('clears the words of an add that lands after its popover was waved away', async () => {
        const { fixture, store } = await render({ served });
        let land: (value: BasketRowResult) => void = () => undefined;
        store.addLine.mockImplementationOnce(
          () =>
            new Promise<BasketRowResult>((resolve) => {
              land = resolve;
            })
        );
        typeInto(fixture, 'Pan');
        plus(fixture).click();
        fixture.detectChanges();
        options()[0]?.click();
        fixture.detectChanges();

        // A press outside, or Escape, while the add is out.
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
        );
        fixture.detectChanges();
        expect(document.querySelector('.pop')).toBeNull();
        expect(field(fixture).value).toBe('Pan');

        land(rowResult(line('Pan')));
        await fixture.whenStable();
        fixture.detectChanges();

        // Pressing the plus again would add it a second time.
        expect(field(fixture).value).toBe('');
        expect(query(fixture, '.said')?.textContent ?? '').not.toContain(
          'basket.error'
        );
      });

      it('stays quiet and keeps the words when the question comes back after a dismissal', async () => {
        const { fixture, store } = await render({ served });
        let land: () => void = () => undefined;
        store.addLine.mockImplementationOnce(
          () =>
            new Promise<null>((resolve) => {
              land = () => {
                store.error.set(refusal());
                resolve(null);
              };
            })
        );
        typeInto(fixture, 'Leche entera');
        plus(fixture).click();
        fixture.detectChanges();
        options()[0]?.click();
        fixture.detectChanges();
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
        );
        fixture.detectChanges();

        land();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(document.querySelector('.pop')).toBeNull();
        expect(field(fixture).value).toBe('Leche entera');
        expect(query(fixture, '.said')?.textContent ?? '').not.toContain(
          'basket.error'
        );
      });
    });
  });

  describe('a sentence a sheet handed over', () => {
    it('says it in the one region this screen has', async () => {
      // A demand taken to zero takes the row out of the basket, the sheet over it
      // dismisses itself, and this page is what is left with a live region
      // (velista `0092`, section 6.2).
      const { fixture, store } = await render({ served: [served[0]] });

      store.handedOver.set({
        text: 'Sourdough loaf is no longer asked for.',
        seq: 1,
      });
      fixture.detectChanges();

      expect(
        (fixture.nativeElement as HTMLElement).querySelector('.said')
          ?.textContent
      ).toContain('Sourdough loaf is no longer asked for.');
    });
  });
});

/**
 * **Nothing on the basket removes a row** (velista `0092`, section 2).
 *
 * A basket has nothing of its own to remove: it holds no lines, and a row is the
 * covered lines that share a name. Removing one is an act on a **list**, on the
 * list page, behind that page's own rule; a `REMOVED` row is how the basket shows
 * that somebody did it, and drawing that row is velista `0093`.
 *
 * So this scans the scope's own templates rather than asserting about one screen.
 * A delete control is the kind of thing that arrives by analogy with the list
 * page, in a component nobody thought to write a test for, and the honest guard
 * is the one that reads every file.
 */
describe('no control on the basket removes a row', () => {
  const scope = join(__dirname, '..');

  function templates(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((held) => {
      const path = join(dir, held.name);
      if (held.isDirectory()) {
        return templates(path);
      }
      return held.isFile() && held.name.endsWith('.html') ? [path] : [];
    });
  }

  it('draws no delete or trash glyph anywhere in the scope', () => {
    const offenders = templates(scope).filter((path) => {
      const html = readFileSync(path, 'utf8');
      return /<lib-trash-icon|<lib-delete-icon/.test(html);
    });

    expect(offenders).toEqual([]);
  });

  it('calls no store method that would take a row away', () => {
    // The store has none of these and never had: the names are asserted so that
    // adding one is a red spec rather than a quiet capability.
    const offenders = templates(scope).filter((path) => {
      const html = readFileSync(path, 'utf8');
      return /\b(removeRow|deleteRow|hideRow|dropRow)\s*\(/.test(html);
    });

    expect(offenders).toEqual([]);
  });
});

/**
 * The lines a suggestion card names on the basket (velista `0101`, section 4): one
 * per entry of each row holding the product, the list above it, and the settle
 * sheet's demand write when one is stepped.
 */
describe('BasketPage: the lines a suggestion card names (velista 0101)', () => {
  const MILK: CatalogSuggestion = {
    kind: 'item',
    item: {
      id: 'item-milk',
      pieceCount: null,
      quantityStep: null,
      name: { es: 'Leche entera', en: 'Whole milk' },
      brand: 'Hacendado',
      size: 1,
      unit: 'LITER',
      productGroupId: null,
      categories: [
        {
          id: 'cat-milk',
          parentId: 'cat-eggs-milk-and-butter',
          slug: 'milk',
          name: { en: 'Milk', es: 'Leche' },
        },
      ],
      offer: null,
      chainPrices: [],
      imageUrl: null,
      packCount: null,
      unitBasis: null,
      approxWeight: null,
    },
  };

  interface CardSurface {
    holdingsOf(): (suggestion: CatalogSuggestion) => readonly {
      lineId: string;
      text: string;
      listName: string | null;
      quantity: number;
      editable: boolean;
    }[];
    productLink(): ((itemId: string) => string) | null;
    changeHolding(change: {
      holding: { lineId: string; text?: string };
      from: number;
      to: number;
      repeat: boolean;
    }): void;
  }

  const milk = () =>
    line('Milk', {
      productId: 'item-milk',
      entries: [
        entry('l-groceries', 'zl-1', 2),
        entry('l-hidden', 'zl-2', 1, { demandEditable: false }),
      ],
    });

  it('names each entry, with the list above it where this reader was served it', async () => {
    const { fixture } = await render({
      lines: [milk(), line('Bread')],
      served: SERVED,
    });
    const page = fixture.componentInstance as unknown as CardSurface;

    expect(
      page
        .holdingsOf()(MILK)
        .map((held) => [
          held.lineId,
          held.text,
          held.listName,
          held.quantity,
          held.editable,
        ])
    ).toEqual([
      ['zl-1', 'Milk', 'Groceries', 2, true],
      ['zl-2', 'Milk', null, 1, false],
    ]);
  });

  it('marks each entry busy while a write to its row is in flight, as the row’s own stepper is', async () => {
    const { fixture } = await render({ lines: [milk()], served: SERVED });
    const page = fixture.componentInstance as unknown as CardSurface;
    const store = TestBed.inject(BasketStore) as unknown as {
      rows: () => readonly { rowKey: string; productId: string | null }[];
      busyRows: WritableSignal<ReadonlySet<string>>;
    };
    const busyOf = () =>
      page
        .holdingsOf()(MILK)
        .map((held) => (held as { busy?: boolean }).busy);

    expect(busyOf()).toEqual([false, false]);

    const row = store.rows().find((one) => one.productId === 'item-milk');
    store.busyRows.set(new Set([row?.rowKey ?? '']));

    expect(busyOf()).toEqual([true, true]);
  });

  it('sends the settle sheet’s demand write for the stepped entry', async () => {
    const { fixture } = await render({ lines: [milk()], served: SERVED });
    const page = fixture.componentInstance as unknown as CardSurface;
    const store = TestBed.inject(BasketStore) as unknown as {
      setDemand: jest.Mock;
    };

    // Three presses are one run, and one write with the run's first from (velista
    // `0188`, section 5.6).
    jest.useFakeTimers();
    try {
      page.changeHolding({
        holding: { lineId: 'zl-1' },
        from: 2,
        to: 3,
        repeat: false,
      });
      page.changeHolding({
        holding: { lineId: 'zl-1' },
        from: 3,
        to: 4,
        repeat: false,
      });
      page.changeHolding({
        holding: { lineId: 'zl-1' },
        from: 4,
        to: 5,
        repeat: true,
      });
      expect(store.setDemand).not.toHaveBeenCalled();
      jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
    } finally {
      jest.useRealTimers();
    }

    // Sent under its own line (backend `0201`, section 4), whichever row holds it.
    expect(store.setDemand).toHaveBeenCalledTimes(1);
    expect(store.setDemand).toHaveBeenCalledWith({
      lineId: 'zl-1',
      quantity: 5,
      from: 2,
    });
  });

  it('shows the whole ask and sends the new whole ask, never what is left (velista 0200)', async () => {
    const { fixture } = await render({
      lines: [
        line('Milk', {
          productId: 'item-milk',
          entries: [entry('l-groceries', 'zl-1', 1, { bought: 2, asked: 3 })],
        }),
      ],
      served: SERVED,
    });
    const page = fixture.componentInstance as unknown as CardSurface;
    const store = TestBed.inject(BasketStore) as unknown as {
      setDemand: jest.Mock;
    };

    // Asks 3 with 2 bought, so 1 is left: the card shows 3.
    expect(
      page
        .holdingsOf()(MILK)
        .map((held) => held.quantity)
    ).toEqual([3]);

    jest.useFakeTimers();
    try {
      page.changeHolding({
        holding: { lineId: 'zl-1' },
        from: 3,
        to: 4,
        repeat: false,
      });
      jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
    } finally {
      jest.useRealTimers();
    }

    // One plus sends the whole ask 4, never 2, with the left the run started from.
    expect(store.setDemand).toHaveBeenCalledTimes(1);
    expect(store.setDemand).toHaveBeenCalledWith({
      lineId: 'zl-1',
      quantity: 4,
      from: 1,
    });
  });

  it('keeps drawing the run’s amount until its demand write answers', async () => {
    const { fixture } = await render({ lines: [milk()], served: SERVED });
    const page = fixture.componentInstance as unknown as CardSurface;
    const store = TestBed.inject(BasketStore) as unknown as {
      setDemand: jest.Mock;
    };
    let answer: (result: null) => void = () => undefined;
    store.setDemand.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    const shown = () =>
      page
        .holdingsOf()(MILK)
        .find((held) => held.lineId === 'zl-1')?.quantity;

    jest.useFakeTimers();
    try {
      page.changeHolding({
        holding: { lineId: 'zl-1' },
        from: 2,
        to: 3,
        repeat: false,
      });
      jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
    } finally {
      jest.useRealTimers();
    }

    // The run is closed and its write is on its way: still 3, not the stored 2.
    expect(store.setDemand).toHaveBeenCalledTimes(1);
    expect(shown()).toBe(3);

    // A refusal leaves the stored amount, which is drawn again.
    answer(null);
    for (let tick = 0; tick < 6; tick++) {
      await Promise.resolve();
    }
    expect(shown()).toBe(2);
  });

  it('says the line is no longer asked for when the answer no longer holds it', async () => {
    const { fixture } = await render({ lines: [milk()], served: SERVED });
    const page = fixture.componentInstance as unknown as CardSurface;
    const store = TestBed.inject(BasketStore) as unknown as {
      setDemand: jest.Mock;
    };
    store.setDemand.mockResolvedValue({ entries: [], skippedCount: 0 });

    jest.useFakeTimers();
    try {
      page.changeHolding({
        holding: { lineId: 'zl-1' },
        from: 2,
        to: 0,
        repeat: false,
      });
      jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
    } finally {
      jest.useRealTimers();
    }
    for (let tick = 0; tick < 6; tick++) {
      await Promise.resolve();
    }
    fixture.detectChanges();

    expect(text(fixture)).toContain('basket.demand.nothingLeft');
  });

  it('names an entry by its own line, which can differ from the row (velista 0139)', async () => {
    const { fixture } = await render({
      lines: [
        line('Milk', {
          productId: 'item-milk',
          entries: [
            entry('l-groceries', 'zl-1', 2, { content: 'Leche para el café' }),
          ],
        }),
      ],
      served: SERVED,
    });
    const page = fixture.componentInstance as unknown as CardSurface;

    expect(
      page
        .holdingsOf()(MILK)
        .map((held) => held.text)
    ).toEqual(['Leche para el café']);
  });

  describe("a line's step (velista 0186, decision A)", () => {
    // Rice by the kilo stepped by 250 g, which the basket read names, and a
    // second rice the same line holds, stepped by 100 g, which it does not.
    const riceItem = (id: string, quantityStep: number): CatalogItem => ({
      ...MILK.item,
      id,
      quantityStep,
      size: null,
      unit: 'KILOGRAM',
      categories: [],
    });
    const RICE_ITEM = riceItem('item-rice', 250);
    const OTHER_RICE = riceItem('item-rice-2', 100);
    const RICE: CatalogSuggestion = { kind: 'item', item: RICE_ITEM };
    const RICE_PRODUCT: BasketProduct = {
      id: RICE_ITEM.id,
      packCount: null,
      pieceCount: null,
      quantityStep: 250,
      name: RICE_ITEM.name,
      brand: null,
      size: null,
      unit: 'KILOGRAM',
      imageUrl: null,
      offer: null,
      offers: [],
      atShop: null,
      productGroupId: null,
      categories: [],
      sectionIds: null,
      approxWeight: null,
    };
    const riceRow = (itemIds: readonly string[]) =>
      line('Rice', {
        productId: RICE_ITEM.id,
        unit: 'GRAM',
        entries: [
          entry('l-groceries', 'zl-1', 1000, {
            unit: 'GRAM',
            itemIds: [...itemIds],
          }),
        ],
      });
    const stepOf = (fixture: ComponentFixture<BasketPage>) =>
      (
        fixture.componentInstance as unknown as {
          holdingsOf(): (
            suggestion: CatalogSuggestion
          ) => readonly { step?: number | null }[];
        }
      )
        .holdingsOf()(RICE)
        .map((held) => held.step ?? null);

    it('steps a line of two products by the smaller step, and reads the one the basket did not name', async () => {
      const itemNames = fakeItemNames({ items: [OTHER_RICE] });
      const { fixture } = await render({
        lines: [riceRow([RICE_ITEM.id, OTHER_RICE.id])],
        products: new Map([[RICE_ITEM.id, RICE_PRODUCT]]),
        served: SERVED,
        itemNames,
      });

      expect(stepOf(fixture)).toEqual([100]);
      expect(itemNames.asked).toContainEqual([OTHER_RICE.id]);
    });

    it("steps a line of one product by that product's step, and reads nothing", async () => {
      const itemNames = fakeItemNames();
      const { fixture } = await render({
        lines: [riceRow([RICE_ITEM.id])],
        products: new Map([[RICE_ITEM.id, RICE_PRODUCT]]),
        served: SERVED,
        itemNames,
      });

      expect(stepOf(fixture)).toEqual([250]);
      expect(itemNames.asked.flat()).not.toContain(RICE_ITEM.id);
    });

    it('steps by the default while the records load, then by the line', async () => {
      const records = signal<ReadonlyMap<string, CatalogItem>>(new Map());
      const itemNames = {
        ...fakeItemNames(),
        nameOf: (itemId: string) => records().get(itemId) ?? null,
      };
      // The basket read names neither rice (catalog unreachable), and the card
      // is a product with no step of its own.
      const { fixture } = await render({
        lines: [riceRow([RICE_ITEM.id, OTHER_RICE.id])],
        served: SERVED,
        itemNames,
      });
      const plain: CatalogSuggestion = {
        kind: 'item',
        item: { ...RICE_ITEM, quantityStep: null },
      };
      const stepNow = () =>
        (
          fixture.componentInstance as unknown as {
            holdingsOf(): (
              suggestion: CatalogSuggestion
            ) => readonly { step?: number | null }[];
          }
        )
          .holdingsOf()(plain)
          .map((held) => held.step ?? null);

      expect(stepNow()).toEqual([null]);

      records.set(new Map([[OTHER_RICE.id, OTHER_RICE]]));

      expect(stepNow()).toEqual([100]);
    });
  });

  it('holds nothing for a product no row is, even when a line lists it', async () => {
    const { fixture } = await render({
      lines: [
        line('Oat drink', {
          productId: 'item-oat',
          entries: [
            entry('l-groceries', 'zl-3', 1, {
              itemIds: ['item-oat', 'item-milk'],
            }),
          ],
        }),
      ],
      served: SERVED,
    });
    const page = fixture.componentInstance as unknown as CardSurface;

    expect(page.holdingsOf()(MILK)).toEqual([]);
  });

  it('links to the product for an account, and to nothing for a guest', async () => {
    const owned = await render({ lines: [milk()] });
    // The product's own page (velista `0134`). Its back control pops, so it
    // lands back on this basket.
    expect(
      (
        owned.fixture.componentInstance as unknown as CardSurface
      ).productLink()?.('item-milk')
    ).toMatch(/\/catalog\/products\/item-milk$/);

    const visiting = await render({
      lines: [milk()],
      me: participant(guest('p-1', 1)),
    });
    expect(
      (
        visiting.fixture.componentInstance as unknown as CardSurface
      ).productLink()
    ).toBeNull();
  });
});

/**
 * Only what I usually buy here, on the page (velista `0104`).
 *
 * The message under a kept row, and the empty state when the filter hides every
 * row, with the one button that turns it off.
 */
describe('BasketPage: what you usually buy here', () => {
  const MERCADONA: BasketShop = {
    id: 'loc-mayor',
    supermarketId: 'sm-merca',
    chain: { en: 'Mercadona', es: 'Mercadona' },
    label: null,
    address: 'Calle Mayor 3',
    city: 'Córdoba',
    postalCode: '14001',
    inProfile: true,
  };

  function usual(
    content: string,
    state: 'NEVER_BOUGHT' | 'NO_SHOP_KNOWN' | 'ELSEWHERE' | 'HERE',
    bought = 0,
    of = 0
  ): BasketRow {
    return line(content, { usual: { state, bought, of } });
  }

  function drawnRows(fixture: ComponentFixture<BasketPage>) {
    return fixture.debugElement
      .queryAll(By.directive(BasketRowComponent))
      .map((node) => node.componentInstance as BasketRowComponent);
  }

  it('hands a kept row its message only while the switch is on', async () => {
    const { fixture } = await render({
      lines: [usual('Eggs', 'HERE', 2, 6), usual('Milk', 'ELSEWHERE', 0, 6)],
      readAtShop: MERCADONA,
    });

    expect(drawnRows(fixture).map((drawn) => drawn.usual())).toEqual([
      null,
      null,
    ]);

    TestBed.inject(BasketViewStore).setUsual(true);
    fixture.detectChanges();

    expect(drawnRows(fixture).map((drawn) => drawn.row().content)).toEqual([
      'Eggs',
    ]);
    expect(drawnRows(fixture)[0].usual()).toEqual({ bought: 2, of: 6 });
  });

  it('says why it hid everything, and turns itself off from the button', async () => {
    const { fixture } = await render({
      lines: [
        usual('Milk', 'ELSEWHERE', 0, 6),
        usual('Bread', 'NO_SHOP_KNOWN', 0, 3),
      ],
      readAtShop: MERCADONA,
    });
    const view = TestBed.inject(BasketViewStore);

    view.setUsual(true);
    fixture.detectChanges();

    expect(drawnRows(fixture)).toHaveLength(0);
    expect(text(fixture)).toContain('basket.view.usual.emptyTitle');
    expect(text(fixture)).toContain('basket.view.usual.emptyNote');
    expect(text(fixture)).not.toContain('basket.view.none');

    const button = fixture.debugElement.query(By.css('.empty-action'));
    (button.nativeElement as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(view.usual()).toBe(false);
    expect(drawnRows(fixture)).toHaveLength(2);
  });
});

describe('similar products on the basket', () => {
  const OFFER = {
    price: 1.2,
    currency: 'EUR',
    unitPrice: 1.2,
    unitPriceLabel: 'EUR/L',
    comparablePrice: null,
    comparableBasis: null,
    piecePrice: null,
    observedAt: null,
    sourceKind: 'OFFICIAL_WEB' as const,
    stale: false,
    priceScopeId: 's1',
  };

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
    categories: [
      {
        id: 'cat-milk',
        parentId: 'cat-eggs-milk-and-butter',
        slug: 'milk',
        name: { en: 'Milk', es: 'Leche' },
      },
    ],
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
    categories: [
      {
        id: 'cat-milk',
        parentId: 'cat-eggs-milk-and-butter',
        slug: 'milk',
        name: { en: 'Milk', es: 'Leche' },
      },
    ],
    offer: { ...OFFER, price: unitPrice, unitPrice },
    chainPrices: [],
    imageUrl: null,
    packCount: null,
    unitBasis: null,
    approxWeight: null,
  });

  const milkRow = (listId: string | null) =>
    line('Milk', {
      productId: 'i-milk',
      entries: [entry(listId, 'zl-Milk')],
    });

  function drawn(fixture: ComponentFixture<BasketPage>): BasketRowComponent {
    return fixture.debugElement.query(By.directive(BasketRowComponent))
      .componentInstance as BasketRowComponent;
  }

  const cheaperGroup = () =>
    fakeGroupMembers({
      members: { 'g-milk': [member('i-milk', 1.2), member('i-oat', 0.9)] },
    });

  it('opens the change sheet for all lists from the cheaper mark (velista 0140)', async () => {
    const groupMembers = cheaperGroup();
    const { fixture, store } = await render({
      lines: [milkRow('l-groceries')],
      served: SERVED,
      products: new Map([['i-milk', GROUPED]]),
      groupMembers,
    });

    expect(drawn(fixture).canChange()).toBe(true);
    expect(groupMembers.asked.map((read) => read.groupIds)).toEqual([
      ['g-milk'],
    ]);

    drawn(fixture).changeProduct.emit();

    expect(store.navigate).toHaveBeenCalledWith(
      ['sheet', 'rows', 'row-Milk', 'change'],
      expect.anything()
    );
  });

  it('draws no control where the cheaper mark is not drawn', async () => {
    const { fixture } = await render({
      lines: [milkRow('l-groceries')],
      served: SERVED,
      products: new Map([['i-milk', GROUPED]]),
      groupMembers: fakeGroupMembers({
        members: { 'g-milk': [member('i-milk', 1.2), member('i-oat', 1.5)] },
      }),
    });

    expect(drawn(fixture).canChange()).toBe(false);
  });

  it('draws no control on a list the reader may not write, or with no group', async () => {
    const unserved = await render({
      lines: [milkRow(null)],
      served: SERVED,
      products: new Map([['i-milk', GROUPED]]),
      groupMembers: cheaperGroup(),
    });
    expect(drawn(unserved.fixture).canChange()).toBe(false);

    const ungrouped = await render({
      lines: [milkRow('l-groceries')],
      served: SERVED,
      products: new Map([['i-milk', { ...GROUPED, productGroupId: null }]]),
      groupMembers: cheaperGroup(),
    });
    expect(drawn(ungrouped.fixture).canChange()).toBe(false);
  });

  it('offers a guest no change and reads no group for one', async () => {
    const groupMembers = cheaperGroup();
    const { fixture } = await render({
      me: participant(guest('p-9', 1)),
      lines: [milkRow('l-groceries')],
      served: SERVED,
      products: new Map([['i-milk', GROUPED]]),
      groupMembers,
    });

    expect(drawn(fixture).canChange()).toBe(false);
    expect(groupMembers.asked).toEqual([]);
  });

  it('marks a product another member of its group beats on price', async () => {
    const cheaper = await render({
      lines: [milkRow('l-groceries')],
      served: SERVED,
      products: new Map([['i-milk', GROUPED]]),
      groupMembers: fakeGroupMembers({
        members: { 'g-milk': [member('i-milk', 1.2), member('i-oat', 0.9)] },
      }),
    });
    expect(drawn(cheaper.fixture).groupCheaper()).toBe(true);

    const best = await render({
      lines: [milkRow('l-groceries')],
      served: SERVED,
      products: new Map([['i-milk', GROUPED]]),
      groupMembers: fakeGroupMembers({
        members: { 'g-milk': [member('i-milk', 1.2), member('i-oat', 1.5)] },
      }),
    });
    expect(drawn(best.fixture).groupCheaper()).toBe(false);
  });

  /*
   * The cheaper mark under W3 (velista 0183, section 3; backend 0246 W3): the
   * cost of what the row asks for, among the members that can serve its unit.
   * The scenarios and their numbers are those of `line-products.spec.ts` and of
   * the backend's `cheapestOf` spec (`basket-rules.spec.ts`).
   */
  describe('by the cost of the row amount (velista 0183, W3)', () => {
    type Sizing = {
      readonly unit: string;
      readonly size: number | null;
      readonly approxWeight: number | null;
      readonly price: number;
      readonly piecePrice?: number | null;
    };
    const LOOSE = (perKilo: number): Sizing => ({
      unit: 'KILOGRAM',
      size: null,
      approxWeight: null,
      price: perKilo,
    });
    const PIECE_700_G: Sizing = {
      unit: 'KILOGRAM',
      size: null,
      approxWeight: 700,
      price: 1.99,
      piecePrice: 1.39,
    };
    const MELON_AS_ONE: Sizing = {
      unit: 'UNIT',
      size: null,
      approxWeight: 1800,
      price: 2.5,
    };
    const EGGS: Sizing = {
      unit: 'UNIT',
      size: 6,
      approxWeight: null,
      price: 1.1,
    };
    const BUNCH: Sizing = {
      unit: 'UNIT',
      size: null,
      approxWeight: null,
      price: 2.78,
    };

    const offerOf = (sizing: Sizing) => ({
      ...OFFER,
      price: sizing.price,
      // A unit price that would say the opposite, which W3 never reads.
      unitPrice: 0.01,
      piecePrice: sizing.piecePrice ?? null,
    });
    const productOf = (id: string, sizing: Sizing): BasketProduct => ({
      ...GROUPED,
      id,
      unit: sizing.unit,
      size: sizing.size,
      approxWeight: sizing.approxWeight,
      productGroupId: 'g-fruit',
      offer: offerOf(sizing),
    });
    const memberOf = (id: string, sizing: Sizing): CatalogItem => ({
      ...member(id, sizing.price),
      unit: sizing.unit as CatalogItem['unit'],
      size: sizing.size,
      approxWeight: sizing.approxWeight,
      productGroupId: 'g-fruit',
      offer: offerOf(sizing) as CatalogItem['offer'],
    });

    async function marked(
      unit: LineUnit,
      asked: number,
      shown: Sizing,
      other: Sizing
    ): Promise<boolean> {
      const { fixture } = await render({
        lines: [
          line('Fruit', {
            productId: 'i-shown',
            unit,
            left: asked,
            entries: [entry('l-groceries', 'zl-Fruit', asked)],
          }),
        ],
        served: SERVED,
        products: new Map([['i-shown', productOf('i-shown', shown)]]),
        groupMembers: fakeGroupMembers({
          members: {
            'g-fruit': [memberOf('i-shown', shown), memberOf('i-other', other)],
          },
        }),
      });
      return drawn(fixture).groupCheaper();
    }

    it('marks two 700 g pieces at 1,39 against loose at 1,99 the kilo on a 1000 g row', async () => {
      // 2,78 for the two pieces a kilo needs against 1,99 for the kilo.
      expect(await marked('GRAM', 1000, PIECE_700_G, LOOSE(1.99))).toBe(true);
      expect(await marked('GRAM', 1000, LOOSE(1.99), PIECE_700_G)).toBe(false);
    });

    it('still marks the piece on a 500 g row, where loose costs 1,00', async () => {
      expect(await marked('GRAM', 500, PIECE_700_G, LOOSE(1.99))).toBe(true);
    });

    it('marks loose at 1,49 the kilo against a 1,8 kg piece priced as one at 2,50 on an 1800 g row', async () => {
      // 2,68 loose against 2,50 for the whole melon.
      expect(await marked('GRAM', 1800, LOOSE(1.49), MELON_AS_ONE)).toBe(true);
      expect(await marked('GRAM', 1800, MELON_AS_ONE, LOOSE(1.49))).toBe(false);
    });

    it('never lets a loose product earn the mark on a count row, nor a counted pack on a weight row', async () => {
      expect(await marked('UNIT', 2, BUNCH, LOOSE(0.5))).toBe(false);
      expect(await marked('GRAM', 500, LOOSE(9.95), EGGS)).toBe(false);
    });
  });
});

/**
 * The aisles of the shop you are in (velista `0120`): the headings in the shop's
 * order, the band after them, and the explanation behind its info control.
 */
describe('BasketPage: the aisles of the shop you are in', () => {
  const MERCADONA: BasketShop = {
    id: 'loc-mayor',
    supermarketId: 'sm-merca',
    chain: { en: 'Mercadona', es: 'Mercadona' },
    label: null,
    address: 'Calle Mayor 3',
    city: 'Córdoba',
    postalCode: '14001',
    inProfile: true,
  };

  function item(
    id: string,
    name: string,
    category: string,
    parent: string,
    sectionIds: readonly string[]
  ): BasketProduct {
    return {
      id,
      packCount: null,
      pieceCount: null,
      quantityStep: null,
      name: { en: name, es: name },
      brand: null,
      imageUrl: null,
      size: null,
      unit: null,
      offer: null,
      offers: [],
      atShop: null,
      productGroupId: null,
      categories: [
        {
          id: `cat-${category}`,
          parentId: `cat-${parent}`,
          slug: category,
          name: { en: category, es: category },
        },
      ],
      sectionIds,
      approxWeight: null,
    };
  }

  const PRODUCTS = new Map([
    [
      'i-pizza',
      item('i-pizza', 'Pizza', 'frozen-pizzas', 'prepared-meals-and-pizzas', [
        'sec-frozen',
        'sec-pizzas',
      ]),
    ],
    [
      'i-apple',
      item('i-apple', 'Apple', 'apples-and-pears', 'fruit-and-vegetables', [
        'sec-fruit',
      ]),
    ],
    ['i-oil', item('i-oil', 'Olive oil', 'oils', 'oils-sauces-and-spices', [])],
  ]);

  const LINES = [
    line('Olive oil', { productId: 'i-oil' }),
    line('Pizza', { productId: 'i-pizza' }),
    line('Apple', { productId: 'i-apple' }),
  ];

  function section(id: string, name: string) {
    return {
      id,
      slug: id,
      name: { en: name, es: name },
      position: 0,
      categoryIds: [],
    };
  }

  const WALK = [
    section('sec-fruit', 'Fruit'),
    section('sec-pizzas', 'Pizzas'),
    section('sec-frozen', 'Frozen'),
  ];

  function headings(fixture: ComponentFixture<BasketPage>): string[] {
    return Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
        '.group-title > span:first-child'
      )
    ).map((node) => node.textContent?.trim() ?? '');
  }

  async function atMercadona(landed = true) {
    const shopSections = fakeShopSectionsStore(
      landed ? { 'loc-mayor': WALK } : {}
    );
    const rendered = await render({
      lines: LINES,
      products: PRODUCTS,
      readAtShop: MERCADONA,
      shopSections,
    });
    TestBed.inject(BasketViewStore).setGrouping('category');
    rendered.fixture.detectChanges();
    return { ...rendered, shopSections };
  }

  it('draws the shop’s aisles in its order, a row in two of them in both, then the band and the rest', async () => {
    const { fixture } = await atMercadona();

    expect(headings(fixture)).toEqual([
      'Fruit',
      'Pizzas',
      'Frozen',
      'Oils, sauces and spices',
    ]);
    const band = query(fixture, '.uncovered-band');
    expect(band?.textContent).toContain('basket.group.uncovered');
    // The band sits between the last aisle and the first parent, in document order.
    expect(band?.nextElementSibling?.textContent).toContain(
      'Oils, sauces and spices'
    );
    // A paragraph, not a heading: moving by heading reads one flat run of groups.
    expect(band?.querySelector('h1, h2, h3')).toBeNull();
  });

  it('draws by category, with no band, until the shop’s aisles land', async () => {
    const { fixture, shopSections } = await atMercadona(false);

    expect(headings(fixture)).toEqual([
      'Oils, sauces and spices',
      'Prepared meals and pizzas',
      'Fruit and vegetables',
    ]);
    expect(query(fixture, '.uncovered-band')).toBeNull();

    shopSections.land('loc-mayor', WALK);
    fixture.detectChanges();

    expect(headings(fixture)).toEqual([
      'Fruit',
      'Pizzas',
      'Frozen',
      'Oils, sauces and spices',
    ]);
  });

  it('draws the rows with no heading until the tree lands, then the parents', async () => {
    const categories = fakeCategoryStore();
    const rendered = await render({
      lines: LINES,
      products: PRODUCTS,
      readAtShop: MERCADONA,
      categories,
    });
    TestBed.inject(BasketViewStore).setGrouping('category');
    rendered.fixture.detectChanges();

    expect(headings(rendered.fixture)).toEqual([]);
    expect(rendered.fixture.nativeElement.textContent).toContain('Olive oil');

    categories.land(PAGE_TREE);
    rendered.fixture.detectChanges();

    expect(headings(rendered.fixture)).toEqual([
      'Oils, sauces and spices',
      'Prepared meals and pizzas',
      'Fruit and vegetables',
    ]);
  });

  it('opens the explanation from the info control, and closes it on a second press', async () => {
    const { fixture } = await atMercadona();
    const control = query(fixture, '.uncovered-info') as HTMLButtonElement;

    expect(control.getAttribute('aria-label')).toBe(
      'basket.group.uncoveredInfo'
    );
    expect(control.getAttribute('aria-expanded')).toBe('false');
    expect(document.body.textContent).not.toContain(
      'basket.group.uncoveredWhere'
    );

    control.click();
    fixture.detectChanges();

    expect(control.getAttribute('aria-expanded')).toBe('true');
    expect(document.body.textContent).toContain('basket.group.uncoveredWhy');
    expect(document.body.textContent).toContain('basket.group.uncoveredWhere');
    expect(
      document.querySelector(
        '[role="dialog"][aria-labelledby="basket-uncovered-label"]'
      )
    ).not.toBeNull();

    control.click();
    fixture.detectChanges();

    expect(control.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('BasketPage: the map of the shop you are in', () => {
  const EL_JAMON: BasketShop = {
    id: 'loc-jamon',
    supermarketId: 'sm-jamon',
    chain: { en: 'El Jamón', es: 'El Jamón' },
    label: null,
    address: 'Avenida de Cádiz 12',
    city: 'Córdoba',
    postalCode: '14013',
    inProfile: true,
  };

  const MILK: BasketProduct = {
    id: 'i-milk',
    packCount: null,
    pieceCount: null,
    quantityStep: null,
    name: { en: 'Milk', es: 'Leche' },
    brand: null,
    imageUrl: null,
    size: null,
    unit: null,
    offer: null,
    offers: [],
    atShop: null,
    productGroupId: null,
    categories: [],
    sectionIds: ['sec-dairy'],
    approxWeight: null,
  };

  function detail(hasMap: boolean): ShopDetailRead {
    return {
      kind: 'shop',
      shop: {
        id: 'loc-jamon',
        supermarketId: 'sm-jamon',
        chain: { en: 'El Jamón', es: 'El Jamón' },
        label: null,
        address: 'Avenida de Cádiz 12',
        city: 'Córdoba',
        postalCode: '14013',
        footprintM2: 1187,
        hasMap,
        sections: [],
      },
    };
  }

  /** What `ShopMapStore` keeps on the device after opening a map. */
  function keptMap(locationId: string, until: Date): string {
    return JSON.stringify({
      version: 1,
      locationId,
      until: until.toISOString(),
      body: MEMORY_SHOP_MAPS['loc-tejares'],
      basket: 'live:u-1',
      lines: [],
    });
  }

  async function atElJamon(options: {
    readonly hasMap: boolean | 'failed';
    readonly me?: BasketParticipant;
    readonly storage?: Map<string, string>;
  }) {
    const shopDetails = fakeShopDetailStore({
      'loc-jamon':
        options.hasMap === 'failed'
          ? { kind: 'failed' }
          : detail(options.hasMap),
    });
    const shopSections = fakeShopSectionsStore({
      'loc-jamon': [
        {
          id: 'sec-dairy',
          slug: 'dairy',
          name: { en: 'Dairy', es: 'Lácteos' },
          position: 0,
          categoryIds: [],
        },
      ],
    });
    const rendered = await render({
      lines: [line('Milk', { productId: 'i-milk' })],
      products: new Map([['i-milk', MILK]]),
      readAtShop: EL_JAMON,
      shopDetails,
      shopSections,
      ...(options.me === undefined ? {} : { me: options.me }),
      ...(options.storage === undefined ? {} : { storage: options.storage }),
    });
    return { ...rendered, shopDetails };
  }

  it('asks whether the shop the basket is read at has a map', async () => {
    const { shopDetails } = await atElJamon({ hasMap: false });

    expect(shopDetails.ensured()).toContain('loc-jamon');
  });

  it('holds exactly share, the map and the menu in the header (velista 0202)', async () => {
    const { fixture } = await atElJamon({ hasMap: true });

    expect(headerActions(fixture)).toEqual([
      'basket.share.open',
      'basket.map.openLabel',
      'basket.more.open',
    ]);
  });

  it('offers the map in the header when that shop has one', async () => {
    const { fixture } = await atElJamon({ hasMap: true });
    const button = query(fixture, 'lib-page-header button.map');

    // A glyph and no word, so the title keeps its width; the label names it.
    expect(button?.textContent?.trim()).toBe('');
    expect(button?.getAttribute('aria-label')).toBe('basket.map.openLabel');
  });

  it('offers the map kept on this device when the shop read fails, as it does with no signal', async () => {
    const storage = new Map([
      [
        StorageKeys.shopMap,
        keptMap('loc-jamon', new Date(Date.now() + 60 * 60 * 1000)),
      ],
    ]);
    const { fixture } = await atElJamon({ hasMap: 'failed', storage });

    expect(query(fixture, 'lib-page-header button.map')).not.toBeNull();
  });

  it('offers no kept map once its time is up, or one of another shop', async () => {
    const late = new Map([
      [StorageKeys.shopMap, keptMap('loc-jamon', new Date(Date.now() - 1000))],
    ]);
    expect(
      query(
        (await atElJamon({ hasMap: 'failed', storage: late })).fixture,
        'lib-page-header button.map'
      )
    ).toBeNull();

    const other = new Map([
      [
        StorageKeys.shopMap,
        keptMap('loc-other', new Date(Date.now() + 60 * 60 * 1000)),
      ],
    ]);
    expect(
      query(
        (await atElJamon({ hasMap: 'failed', storage: other })).fixture,
        'lib-page-header button.map'
      )
    ).toBeNull();
  });

  it('offers nothing when the shop has no map', async () => {
    const { fixture } = await atElJamon({ hasMap: false });

    expect(query(fixture, 'lib-page-header button.map')).toBeNull();
  });

  it('offers a guest nothing, because the shop read needs an account', async () => {
    const { fixture } = await atElJamon({
      hasMap: true,
      me: participant(guest('p-9', 1)),
    });

    expect(query(fixture, 'lib-page-header button.map')).toBeNull();
  });

  it('draws it between share and the menu', async () => {
    // The order the plan fixes (velista `0130`, section 6.1).
    const { fixture } = await atElJamon({ hasMap: true });
    const actions = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll(
        'lib-page-header .actions button'
      )
    ).map((button) => button.className.split(' ')[0]);

    expect(actions).toEqual(['share', 'map', 'more']);
  });

  it('pushes the map, counting from this basket', async () => {
    const { fixture } = await atElJamon({ hasMap: true });
    const go = TestBed.inject(Router).navigateByUrl as jest.Mock;
    go.mockClear();

    query(fixture, 'lib-page-header button.map')?.click();

    expect(go).toHaveBeenCalledWith(
      '/en/shops/loc-jamon/map?basket=basket-saturday'
    );
  });

  it('names the section a row is found in, under the product', async () => {
    const { fixture } = await atElJamon({ hasMap: true });
    TestBed.inject(BasketViewStore).setGrouping('none');
    fixture.detectChanges();

    expect(
      query(fixture, 'lib-basket-row .facts-status')?.textContent
    ).toContain('Dairy');
  });

  it('leaves it to the heading while the basket is grouped by aisle', async () => {
    const { fixture } = await atElJamon({ hasMap: true });
    TestBed.inject(BasketViewStore).setGrouping('category');
    fixture.detectChanges();

    expect(query(fixture, 'lib-basket-row .section')).toBeNull();
  });
});

/**
 * Velista `0142`: a row somebody bought outside this shopping list, on the page.
 *
 * Crossed out, last, counted nowhere, and still a way into its sheet. A row that
 * outside buys only lowered is today's row with nothing added.
 */
describe('a row bought outside this shopping list (velista 0142)', () => {
  const butter = () =>
    line('Butter', {
      left: 0,
      bought: 0,
      asked: 0,
      boughtElsewhere: 2,
      state: 'BOUGHT_ELSEWHERE',
      note: 'BOUGHT_ON_ANOTHER_BASKET',
      noteAt: new Date('2026-10-04T10:00:00.000Z'),
      entries: [
        entry(null, 'zl-Butter', 0, {
          boughtElsewhere: 2,
          state: 'BOUGHT_ELSEWHERE',
        }),
      ],
    });

  it('draws it crossed out, last, with where it was bought and no control', async () => {
    const { fixture, store } = await render({
      lines: [butter(), line('Milk', { left: 2 })],
    });
    const page = fixture.nativeElement as HTMLElement;

    const rows = [...page.querySelectorAll('lib-basket-row')];
    expect(rows).toHaveLength(2);
    const last = rows[1];
    expect(last.querySelector('.row.is-removed')).not.toBeNull();
    expect(last.textContent).toContain('basket.line.boughtFromAnotherList');
    expect(last.querySelector('.status')).toBeNull();
    expect(last.querySelector('.amount')).toBeNull();
    expect(store.revert).not.toHaveBeenCalled();
  });

  it('keeps today\u2019s row, with no caption, when something is left', async () => {
    const { fixture } = await render({
      lines: [line('Milk', { left: 2, boughtElsewhere: 1 })],
    });
    const page = fixture.nativeElement as HTMLElement;

    expect(page.querySelector('lib-basket-row .row.is-removed')).toBeNull();
    expect(page.querySelector('lib-basket-row .bar')).not.toBeNull();
    expect(page.querySelector('lib-basket-row .amount-text')).not.toBeNull();
    expect(text(fixture)).not.toContain('basket.line.alreadyBought');
  });
});

/**
 * What the lines cost, on the page (velista `0132`, section 9).
 *
 * The sum has its own spec and so does each part that draws it. What is left for
 * the page is the one decision it makes: **which of the three parts is on
 * screen**, and what it hands the popover to name.
 */
describe('BasketPage: what the lines cost (velista 0132)', () => {
  const MERCADONA: BasketShop = {
    id: 'loc-mayor',
    supermarketId: 'sm-merca',
    chain: { en: 'Mercadona', es: 'Mercadona' },
    label: null,
    address: 'Calle Mayor 3',
    city: 'Córdoba',
    postalCode: '14001',
    inProfile: true,
  };

  /** A product priced at 1.35 anywhere, and at the chosen shop when told so. */
  function yogurt(atShop: number | null = null): BasketProduct {
    return {
      id: 'item-yogurt',
      packCount: null,
      pieceCount: null,
      quantityStep: null,
      name: { en: 'Yogurt', es: 'Yogur' },
      brand: null,
      imageUrl: null,
      size: null,
      unit: null,
      offer: {
        price: 1.35,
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
      atShop:
        atShop === null
          ? null
          : {
              priceScopeId: 's-merca',
              price: atShop,
              currency: 'EUR',
              available: null,
            },
      productGroupId: null,
      categories: [],
      sectionIds: null,
      approxWeight: null,
    };
  }

  const priced = (atShop: number | null = null) =>
    new Map<string, BasketProduct>([['item-yogurt', yogurt(atShop)]]);

  /** Two yogurts with a product, and a line that is only words. */
  const lines = (): readonly BasketRow[] => [
    line('Yogurt', { left: 2, productId: 'item-yogurt' }),
    line('Candles'),
  ];

  const served = [
    { listId: 'l-weekly', name: 'Weekly shop', zoneId: 'z1', zoneName: 'Flat' },
  ];

  const NUMBER = 'lib-list-tools lib-basket-total';
  const NOTE = 'lib-no-prices-note';

  // A popover is drawn beside the page and not inside it, so one left open
  // would still be in the document for the next test to find.
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('draws the number with a priced line, no bar, and no small row', async () => {
    const { fixture } = await render({
      lines: lines(),
      products: priced(),
      echoValues: true,
    });

    // Two at 1.35: the number is the sum of the rows under it.
    expect(query(fixture, NUMBER)?.textContent).toContain('"amount":"€2.70"');
    // The bar went with velista 0189; the number stays (decision K).
    expect(query(fixture, 'lib-basket-total-bar')).toBeNull();
    expect(query(fixture, '.total-bar')).toBeNull();
    expect(query(fixture, NOTE)).toBeNull();
  });

  it('puts the number before the filter', async () => {
    const { fixture } = await render({ lines: lines(), products: priced() });
    TestBed.inject(BasketViewStore).setOrder('alpha');
    fixture.detectChanges();

    // Then the view button and the filter (velista 0202).
    const number = query(fixture, NUMBER);
    const next = number?.nextElementSibling;
    expect(next?.tagName.toLowerCase()).toBe('lib-view-picker');
    expect(next?.nextElementSibling?.classList).toContain('tool');
  });

  it('keeps the tools row, the chips and the small row off the edges of the screen', () => {
    // The column's inline padding is zero, so its rows reach the edges, and
    // nothing in the tools bar is a row. jsdom lays nothing out, so the
    // stylesheet is the half a spec can see.
    const css = readFileSync(
      join(__dirname, 'basket-page.scss'),
      'utf8'
    ).replace(/\/\/.*$/gm, '');
    const gutter = 'var(--app-space-5)';

    expect(/lib-list-tools\s*\{([^}]*)\}/.exec(css)?.[1]).toContain(
      `padding-inline-start: ${gutter}`
    );
    expect(/\.chips\s*\{([^}]*)\}/.exec(css)?.[1]).toContain(
      `margin-inline-end: ${gutter}`
    );
    expect(css).not.toContain('.total-bar');
    expect(/\.no-prices\s*\{([^}]*)\}/.exec(css)?.[1]).toContain(
      `padding-inline: ${gutter}`
    );
  });

  it('draws the small row with no priced line, and no number and no bar', async () => {
    const { fixture } = await render({
      lines: [line('Candles'), line('Batteries')],
      unseenChanges: 1,
    });

    expect(query(fixture, NUMBER)).toBeNull();

    // In the scroll, under the field, and above the changes banner. The head block
    // is the column's first row (velista 0189).
    const note = query(fixture, NOTE);
    expect(note?.parentElement?.matches('main.page')).toBe(true);
    expect(note?.previousElementSibling?.classList).toContain('page-top');
    expect(note?.nextElementSibling?.tagName).toBe('LIB-CHANGES-BANNER');
  });

  it('draws none of the three on an empty basket', async () => {
    const { fixture } = await render({ lines: [] });

    expect(query(fixture, 'lib-basket-total')).toBeNull();
    expect(query(fixture, 'lib-basket-total-bar')).toBeNull();
    expect(query(fixture, NOTE)).toBeNull();
  });

  it('keeps the number while the composer holds words, and drops the small row', async () => {
    const withPrice = await render({
      lines: lines(),
      products: priced(),
      served,
    });
    typeInto(withPrice.fixture, 'yog');

    // The tools row stays while typing since velista 0189, and the number with it.
    expect(query(withPrice.fixture, 'lib-basket-total')).not.toBeNull();
    expect(query(withPrice.fixture, 'lib-basket-total-bar')).toBeNull();

    const without = await render({ lines: [line('Candles')], served });
    expect(query(without.fixture, NOTE)).not.toBeNull();
    typeInto(without.fixture, 'can');

    expect(query(without.fixture, NOTE)).toBeNull();
  });

  it('opens the popover from the number', async () => {
    const { fixture } = await render({ lines: lines(), products: priced() });
    const number = query(fixture, `${NUMBER} button`) as HTMLButtonElement;

    expect(number.getAttribute('aria-expanded')).toBe('false');
    expect(document.body.textContent).not.toContain('basket.total.why');

    number.click();
    fixture.detectChanges();

    expect(number.getAttribute('aria-expanded')).toBe('true');
    expect(
      document.querySelector(
        '[role="dialog"][aria-labelledby="basket-total-title"]'
      )
    ).not.toBeNull();
    expect(document.body.textContent).toContain('basket.total.why');
  });

  describe('the chain the popover names', () => {
    async function popover(options: Options): Promise<string> {
      const { fixture } = await render({ ...options, echoValues: true });
      (query(fixture, `${NUMBER} button`) as HTMLButtonElement).click();
      fixture.detectChanges();
      return document.querySelector('.pop')?.textContent ?? '';
    }

    it('is none with no shop chosen', async () => {
      const words = await popover({ lines: lines(), products: priced() });

      expect(words).toContain(
        'basket.total.withPrice:{"count":1,"products":1}'
      );
    });

    it('is the chosen shop’s while the rows quote that shop', async () => {
      const words = await popover({
        lines: lines(),
        products: priced(1.5),
        readAtShop: MERCADONA,
      });

      expect(words).toContain(
        'basket.total.withPriceAt:{"count":1,"products":1,"chain":"Mercadona"}'
      );
      // And the sum is that shop's price, as the row's is: two at 1.50.
      expect(words).toContain('"amount":"€3.00"');
    });

    /**
     * Velista `0153`: a chosen shop that prices nothing here adds no price, so
     * there is no number to name it beside. The cheapest price at another chain
     * is not borrowed under its chip, and the small row says there is no price.
     */
    it('draws no number at a chosen shop that prices nothing here, and the small row instead', async () => {
      const { fixture } = await render({
        lines: lines(),
        products: priced(),
        readAtShop: MERCADONA,
      });

      expect(query(fixture, NUMBER)).toBeNull();
      expect(query(fixture, NOTE)).not.toBeNull();
      expect(
        (
          fixture.debugElement.query(By.directive(NoPricesNote))
            .componentInstance as NoPricesNote
        ).shopChosen()
      ).toBe(true);
    });
  });

  describe('the small row', () => {
    const note = (fixture: ComponentFixture<BasketPage>) =>
      fixture.debugElement.query(By.directive(NoPricesNote))
        .componentInstance as NoPricesNote;

    it('is told the reader is a guest, who cannot open a line', async () => {
      const asOwner = await render({ lines: [line('Candles')] });
      expect(note(asOwner.fixture).guest()).toBe(false);

      const asGuest = await render({
        lines: [line('Candles')],
        me: participant(guest('p-9', 1)),
      });
      expect(note(asGuest.fixture).guest()).toBe(true);
    });

    it('is told of a shop only while the rows quote that shop', async () => {
      const anywhere = await render({ lines: [line('Candles')] });
      expect(note(anywhere.fixture).shopChosen()).toBe(false);

      // The shop prices the yogurt, and the one line the filter leaves is a
      // product it is known not to have, so nothing on screen adds a price.
      const absent: BasketProduct = {
        ...yogurt(),
        id: 'item-coffee',
        offer: null,
        atShop: {
          priceScopeId: null,
          price: null,
          currency: null,
          available: false,
        },
      };
      const atShop = await render({
        lines: [
          line('Yogurt', { productId: 'item-yogurt' }),
          line('Coffee', { productId: 'item-coffee' }),
        ],
        products: new Map([
          ['item-yogurt', yogurt(1.5)],
          ['item-coffee', absent],
        ]),
        readAtShop: MERCADONA,
      });
      // The store's own search and not the field, so the page keeps its body.
      TestBed.inject(BasketViewStore).search('coffee');
      atShop.fixture.detectChanges();

      expect(note(atShop.fixture).shopChosen()).toBe(true);
    });
  });
});

/**
 * The first buy of a trip asks where you are (velista `0141`, section 1). The page
 * holds the buy, opens the question over itself, and the answer writes it.
 */
describe('the first buy asks where you are', () => {
  function firstRow(fixture: ComponentFixture<BasketPage>): BasketRowComponent {
    return fixture.debugElement.query(By.directive(BasketRowComponent))
      .componentInstance as BasketRowComponent;
  }

  async function settleWrites(
    fixture: ComponentFixture<BasketPage>
  ): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
  }

  const milk = () => line('Milk', { left: 5 });

  it('holds the circle of a row and opens the question, writing nothing yet', async () => {
    const { fixture, store } = await render({
      lines: [milk()],
      storage: new Map(),
    });

    firstRow(fixture).settle.emit();
    await settleWrites(fixture);

    expect(store.settle).not.toHaveBeenCalled();
    expect(store.navigate).toHaveBeenCalledWith(
      ['sheet', 'shop'],
      expect.anything()
    );
    // It waits in the page's holder: the release is what writes it.
    await fixture.debugElement.injector.get(HeldBuy).release();
    expect(store.settle).toHaveBeenCalledTimes(1);
  });

  it('writes the held buy once the answer releases it', async () => {
    const { fixture, store } = await render({
      lines: [milk()],
      storage: new Map(),
    });
    firstRow(fixture).settle.emit();
    await settleWrites(fixture);

    await fixture.debugElement.injector.get(HeldBuy).release();

    expect(store.settle).toHaveBeenCalledWith(
      'row-Milk',
      expect.objectContaining({ outcome: 'BOUGHT', quantity: 5, from: 5 })
    );
  });

  /**
   * A held buy keeps the `from` and the row key of the press. A patch that moves
   * or re-keys the row while the question is open makes the server refuse it, and
   * the row stays unbought. The row says so, on the row as it now stands.
   */
  describe('a held buy the server refuses', () => {
    const stale = () =>
      new GatewayError({
        code: 'stale_quantity' as ErrorCode,
        status: 409,
        correlationId: 'ref-held',
      });
    // Milk under a new anchor: the old key is now one of its entries' line ids.
    const rekeyed = () =>
      line('Milk', {
        rowKey: 'row-Milk-2',
        left: 3,
        entries: [entry(null, 'row-Milk', 3, { content: 'Milk' })],
      });

    function refuseWith(store: FakeStore, write: jest.Mock): void {
      write.mockImplementation(() => {
        store.error.set(stale());
        store.rows.set([rekeyed()]);
        return Promise.resolve(null);
      });
    }

    it('says so on the row after the circle', async () => {
      const { fixture, store } = await render({
        lines: [milk()],
        storage: new Map(),
      });
      refuseWith(store, store.settle);

      firstRow(fixture).settle.emit();
      await settleWrites(fixture);
      await fixture.debugElement.injector.get(HeldBuy).release();
      fixture.detectChanges();

      expect(firstRow(fixture).row().rowKey).toBe('row-Milk-2');
      expect(firstRow(fixture).notice()).toMatchObject({
        key: 'basket.error.staleLine',
        count: 3,
      });
    });

    it('says so on the row for a buy the settle sheet held', async () => {
      // The sheet is gone once the question replaced it, so it hands the
      // refusal to the holder, which the page answers.
      const { fixture, store } = await render({
        lines: [milk()],
        storage: new Map(),
      });
      store.error.set(stale());
      store.rows.set([rekeyed()]);
      fixture.detectChanges();

      fixture.debugElement.injector.get(HeldBuy).refused('row-Milk');
      fixture.detectChanges();

      expect(firstRow(fixture).notice()).toMatchObject({
        key: 'basket.error.staleLine',
        count: 3,
      });
      expect(query(fixture, '.said')?.textContent).toContain(
        'basket.error.staleLine'
      );
    });

    it('says nothing when the held buy lands', async () => {
      const { fixture } = await render({
        lines: [milk()],
        storage: new Map(),
      });

      firstRow(fixture).settle.emit();
      await settleWrites(fixture);
      await fixture.debugElement.injector.get(HeldBuy).release();
      fixture.detectChanges();

      expect(firstRow(fixture).notice()).toBeNull();
    });
  });

  it('does not ask once the trip answered, and writes at once', async () => {
    const { fixture, store } = await render({
      lines: [milk()],
      storage: new Map([
        [
          StorageKeys.basketView,
          JSON.stringify({
            version: 1,
            shopAnswered: {
              value: true,
              until: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
            },
          }),
        ],
      ]),
    });

    firstRow(fixture).settle.emit();
    await settleWrites(fixture);

    expect(store.settle).toHaveBeenCalledTimes(1);
    expect(store.navigate).not.toHaveBeenCalledWith(
      ['sheet', 'shop'],
      expect.anything()
    );
  });
});

/**
 * A tap takes back any buy made through the basket, whoever made it (the owner's
 * change of 2026-12-03, which replaced velista `0151`), and a refused tap says
 * why.
 */
describe("the row's tap and somebody else's buy", () => {
  function row(fixture: ComponentFixture<BasketPage>): BasketRowComponent {
    return fixture.debugElement.query(By.directive(BasketRowComponent))
      .componentInstance as BasketRowComponent;
  }

  async function settleWrites(
    fixture: ComponentFixture<BasketPage>
  ): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
  }

  const me = participant(owner('p-me'));

  /** Three bought: one by `first` at ten, two by `second` five minutes on. */
  const shared = (first: string, second: string) =>
    line('Milk', {
      left: 0,
      bought: 3,
      state: 'DONE',
      touchedBy: second,
      entries: [
        entry('l-a', 'row-Milk', 0, {
          bought: 1,
          asked: 1,
          state: 'DONE',
          act: {
            participantId: first,
            at: '2026-10-16T10:00:00Z',
            outcome: 'BOUGHT',
          },
        }),
        entry('l-b', 'zl-b', 0, {
          bought: 2,
          asked: 2,
          state: 'DONE',
          act: {
            participantId: second,
            at: '2026-10-16T10:05:00Z',
            outcome: 'BOUGHT',
          },
        }),
      ],
    });

  it('takes back the whole buy when the newest units are this person’s', async () => {
    const { fixture, store } = await render({
      lines: [shared('p-other', 'p-me')],
      me,
    });

    row(fixture).revert.emit();
    await settleWrites(fixture);

    expect(store.revert.mock.calls[0][1]).toEqual({
      target: 'UNITS',
      units: 3,
      from: 3,
    });
  });

  /**
   * Velista `0184`, criterion 6: two 750 g packs on a line that asked a kilo are
   * one buy of 1500, of which 1000 met the ask. The tick takes the whole buy
   * back; the server gives the line back only what met the ask (backend `0274`).
   * Nothing here reads the ask as a ceiling.
   */
  it('takes the whole buy back when it went above the ask (velista 0184)', async () => {
    const { fixture, store } = await render({
      lines: [
        line('Bananas', {
          unit: 'GRAM',
          left: 0,
          bought: 1500,
          asked: 1000,
          state: 'DONE',
          touchedBy: 'p-me',
          entries: [
            entry('l-a', 'row-Bananas', 0, {
              unit: 'GRAM',
              bought: 1500,
              asked: 1000,
              state: 'DONE',
              act: {
                participantId: 'p-me',
                at: '2026-12-02T10:00:00Z',
                outcome: 'BOUGHT',
              },
            }),
          ],
        }),
      ],
      me,
    });

    row(fixture).revert.emit();
    await settleWrites(fixture);

    expect(store.revert.mock.calls[0][1]).toEqual({
      target: 'UNITS',
      units: 1500,
      from: 1500,
    });
  });

  it('takes back the whole buy when the newest units are somebody else', async () => {
    const { fixture, store } = await render({
      lines: [shared('p-me', 'p-other')],
      me,
    });

    row(fixture).revert.emit();
    await settleWrites(fixture);

    expect(store.revert.mock.calls[0][1]).toEqual({
      target: 'UNITS',
      units: 3,
      from: 3,
    });
    expect(store.navigate).not.toHaveBeenCalledWith(
      ['sheet', 'rows', 'row-Milk', 'settle'],
      expect.anything()
    );
  });

  /** The owner's change of 2026-12-03, which replaced velista `0151`. */
  it.each([
    ['Ben', participant(owner('p-ben'))],
    ['a guest', participant(guest('p-guest', 1))],
  ])(
    'Ana bought and %s presses the round control: the row’s amount goes, and no sheet opens',
    async (_who, reader) => {
      const { fixture, store } = await render({
        lines: [shared('p-ana', 'p-ana')],
        me: reader,
      });
      TestBed.inject(ListRowsStore).setLayout('compact');
      fixture.detectChanges();

      (fixture.nativeElement as HTMLElement)
        .querySelector<HTMLButtonElement>('lib-basket-row button.status')
        ?.click();
      await settleWrites(fixture);

      expect(store.revert).toHaveBeenCalledTimes(1);
      expect(store.revert.mock.calls[0][1]).toEqual({
        target: 'UNITS',
        units: 3,
        from: 3,
      });
      expect(store.navigate).not.toHaveBeenCalledWith(
        ['sheet', 'rows', 'row-Milk', 'settle'],
        expect.anything()
      );
    }
  );

  it.each([
    ['Ben', participant(owner('p-ben'))],
    ['a guest', participant(guest('p-guest', 1))],
  ])(
    'Ana bought and %s presses Bought on the default row: the row’s amount goes, and no sheet opens',
    async (_who, reader) => {
      const { fixture, store } = await render({
        lines: [shared('p-ana', 'p-ana')],
        me: reader,
      });

      (fixture.nativeElement as HTMLElement)
        .querySelector<HTMLButtonElement>('lib-basket-row .part-bought')
        ?.click();
      await settleWrites(fixture);

      expect(store.revert).toHaveBeenCalledTimes(1);
      expect(store.revert.mock.calls[0][1]).toEqual({
        target: 'UNITS',
        units: 3,
        from: 3,
      });
      expect(store.navigate).not.toHaveBeenCalledWith(
        ['sheet', 'rows', 'row-Milk', 'settle'],
        expect.anything()
      );
    }
  );

  it('says so on the row when a tick lands on a finished trip', async () => {
    const { fixture, store } = await render({
      lines: [line('Milk', { left: 5 })],
    });
    store.settle.mockImplementation(() => {
      store.error.set(
        new GatewayError({
          code: 'basket_finished' as ErrorCode,
          status: 409,
          correlationId: 'ref-1',
        })
      );
      return Promise.resolve(null);
    });

    row(fixture).settle.emit();
    await settleWrites(fixture);

    expect(row(fixture).notice()?.key).toBe('basket.error.basketFinished');
    expect(query(fixture, '.said')?.textContent).toContain(
      'basket.error.basketFinished'
    );
  });
});

/**
 * Velista `0208`, stage 4 (target states 18 and 19; specs 17 and 18): a catalog
 * card's rising ask asks about the extra on its stepper, and an add of "Add or
 * find" that raised a line over extra hands its question to the row's "Lists and
 * amounts".
 */
describe('BasketPage: the basket asks about the extra (velista 0208)', () => {
  const MILK_CARD: CatalogSuggestion = {
    kind: 'item',
    item: {
      id: 'item-milk',
      pieceCount: null,
      quantityStep: null,
      name: { es: 'Leche entera', en: 'Whole milk' },
      brand: 'Hacendado',
      size: 1,
      unit: 'LITER',
      productGroupId: null,
      categories: [],
      offer: null,
      chainPrices: [],
      imageUrl: null,
      packCount: null,
      unitBasis: null,
      approxWeight: null,
    },
  };
  /** The owner's example: the list asks 3, this shopping list bought 5. */
  const OWN: AbsorbedExtra = {
    above: 2,
    countable: 2,
    buyers: [{ userId: 'u-1' }],
  };
  const SEEN = { left: 0, bought: 5, asked: 3 };
  const ANSWERED = { left: 2, bought: 5, asked: 7 };

  const milkRow = (numbers: Partial<BasketRowEntry>) =>
    line('Milk', {
      rowKey: 'row-milk',
      productId: 'item-milk',
      entries: [entry('l-groceries', 'zl-1', 0, numbers)],
    });

  interface Surface {
    holdingsOf(): (
      suggestion: CatalogSuggestion
    ) => readonly (SuggestionHolding & { quantity: number })[];
    suggestions: WritableSignal<readonly CatalogSuggestion[]>;
    changeHolding(change: SuggestionHoldingChange): void;
  }

  const hostOf = (fixture: ComponentFixture<BasketPage>) =>
    fixture.debugElement.injector.get(ExtraAskHost);

  const turns = async () => {
    for (let turn = 0; turn < 12; turn++) {
      await Promise.resolve();
    }
  };

  afterEach(() => {
    jest.useRealTimers();
    TestBed.resetTestingModule();
  });

  describe("a catalog card's stepper (0208 spec 17)", () => {
    async function withCard() {
      const rendered = await render({
        lines: [milkRow(SEEN)],
        served: SERVED,
        echoValues: true,
      });
      const { fixture, store } = rendered;
      const page = fixture.componentInstance as unknown as Surface;
      typeInto(fixture, 'Leche');
      page.suggestions.set([MILK_CARD]);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      const card = query(fixture, '.catalog [data-card]') as HTMLElement;
      const stepper = card.querySelector<HTMLElement>(
        'li[data-line="zl-1"] > lib-quantity-stepper'
      ) as HTMLElement;
      let release: () => void = () => undefined;
      const setDemand = (
        TestBed.inject(BasketStore) as unknown as { setDemand: jest.Mock }
      ).setDemand;
      setDemand.mockImplementation(
        () =>
          new Promise((resolve) => {
            release = () => {
              const answered = milkRow(ANSWERED);
              store.rows.set([answered]);
              resolve({ ...rowResult(answered), extra: OWN });
            };
          })
      );
      return {
        ...rendered,
        page,
        card,
        stepper,
        setDemand,
        release: () => release(),
      };
    }

    /** Two presses of the card's plus, written after the quiet beat. */
    function plusTwice(page: Surface, card: HTMLElement) {
      const [holding] = page.holdingsOf()(MILK_CARD);
      jest.useFakeTimers();
      try {
        for (const [from, to] of [
          [3, 4],
          [4, 5],
        ]) {
          page.changeHolding({
            holding: holding as SuggestionHolding,
            from,
            to,
            repeat: false,
            cardKey: card.dataset['card'] as string,
          });
        }
        jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
      } finally {
        jest.useRealTimers();
      }
    }

    const shown = (page: Surface) =>
      page
        .holdingsOf()(MILK_CARD)
        .find((held) => held.lineId === 'zl-1')?.quantity;

    it('reports a rising ask, draws the run until the answer, then asks with 7 and 5 on its stepper', async () => {
      const { fixture, page, card, stepper, setDemand, release } =
        await withCard();
      plusTwice(page, card);

      expect(setDemand).toHaveBeenCalledWith({
        lineId: 'zl-1',
        quantity: 5,
        from: 0,
        reportExtra: true,
      });
      expect(shown(page)).toBe(5);
      expect(hostOf(fixture).asked()).toBeNull();

      release();
      await turns();

      const host = hostOf(fixture);
      expect(host.asked()?.shown).toBe(true);
      expect(shown(page)).toBe(7);
      expect(host.asked()?.quantity).toBe(7);
      expect(host.asked()?.anchor).toBe(stepper);
      expect(host.asked()?.keepInSight).toBe(card);
      expect(host.asked()?.side).toBe('below');
      expect(host.words()?.question).toContain('list.extra.boughtByYou');
      expect(host.words()?.question).toContain(
        'list.extra.ask:{"asked":"7","left":"5"}'
      );
    });

    it('"Count the extra" sends the basket count with the answered left', async () => {
      const { fixture, page, card, store, release } = await withCard();
      plusTwice(page, card);
      release();
      await turns();

      hostOf(fixture).answerCount();
      await turns();

      expect(store.countExtra).toHaveBeenCalledWith('row-milk', 'zl-1', 2, 2);
    });

    it('never reports a lowering', async () => {
      const { page, card, setDemand } = await withCard();
      const [holding] = page.holdingsOf()(MILK_CARD);
      jest.useFakeTimers();
      try {
        page.changeHolding({
          holding: holding as SuggestionHolding,
          from: 3,
          to: 2,
          repeat: false,
          cardKey: card.dataset['card'] as string,
        });
        jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
      } finally {
        jest.useRealTimers();
      }

      expect(setDemand).toHaveBeenCalledWith({
        lineId: 'zl-1',
        quantity: 2,
        from: 0,
      });
    });

    it('asks nothing when the results no longer draw the card, and the ask set stands', async () => {
      const { fixture, page, card, store, release } = await withCard();
      plusTwice(page, card);
      page.suggestions.set([]);
      fixture.detectChanges();
      release();
      await turns();

      expect(hostOf(fixture).asked()).toBeNull();
      expect(store.countExtra).not.toHaveBeenCalled();
    });

    it('asks nothing when a sheet is over the page', async () => {
      const { fixture, page, card, release } = await withCard();
      plusTwice(page, card);
      (
        TestBed.inject(ActivatedRoute) as unknown as { firstChild: unknown }
      ).firstChild = { snapshot: {} };
      release();
      await turns();

      expect(hostOf(fixture).asked()).toBeNull();
    });

    it('drops its question when a sheet opens over the page, and the ask set stands', async () => {
      const { fixture, page, card, store, release } = await withCard();
      plusTwice(page, card);
      release();
      await turns();
      expect(hostOf(fixture).asked()).not.toBeNull();

      // What the page's outlet calls as a sheet's route activates.
      fixture.componentInstance.onSheetOpened();
      await turns();

      expect(hostOf(fixture).asked()).toBeNull();
      expect(store.countExtra).not.toHaveBeenCalled();
    });

    it('reports nothing for a rising run the teardown flushes', async () => {
      const { fixture, page, card, setDemand } = await withCard();
      const [holding] = page.holdingsOf()(MILK_CARD);
      jest.useFakeTimers();
      try {
        page.changeHolding({
          holding: holding as SuggestionHolding,
          from: 3,
          to: 4,
          repeat: false,
          cardKey: card.dataset['card'] as string,
        });
        fixture.destroy();
      } finally {
        jest.useRealTimers();
      }

      expect(setDemand).toHaveBeenCalledTimes(1);
      expect(setDemand).toHaveBeenCalledWith({
        lineId: 'zl-1',
        quantity: 4,
        from: 0,
      });
    });

    it('asks nothing when the page went before the answer, and never throws', async () => {
      const { fixture, page, release } = await withCard();
      const ask = jest.spyOn(hostOf(fixture), 'ask');
      const [holding] = page.holdingsOf()(MILK_CARD);
      // The write itself, awaited: a question on a page that went would reject it.
      const sending = (
        fixture.componentInstance as unknown as {
          _sendHolding: (
            holding: SuggestionHolding,
            run: { from: number; to: number },
            card: string
          ) => Promise<void>;
        }
      )._sendHolding(holding as SuggestionHolding, { from: 3, to: 5 }, 'card');

      fixture.destroy();
      release();

      await expect(sending).resolves.toBeUndefined();
      expect(ask).not.toHaveBeenCalled();
    });
  });

  describe('an add of "Add or find" that raised a line (0208 spec 18)', () => {
    const options = () => [
      ...document.querySelectorAll<HTMLButtonElement>('.pop .option'),
    ];
    const plus = (fixture: ComponentFixture<BasketPage>) =>
      query(fixture, 'lib-line-composer .send') as HTMLButtonElement;

    async function added(
      extra: AbsorbedExtra | null,
      newLine = false,
      /** Words typed into the field the add left focused, before its answer. */
      next?: string
    ) {
      const rendered = await render({
        // A line at 0 this basket did not draw is new to the client: only the read
        // the add asks for names its row.
        lines: newLine ? [] : [milkRow({ left: 0, bought: 5, asked: 5 })],
        served: SERVED,
      });
      const { fixture, store } = rendered;
      const handoff = fixture.debugElement.injector.get(ExtraAskHandoff);
      const raised = milkRow({ left: 2, bought: 5, asked: 7 });
      store.refresh.mockImplementation(async () => {
        store.rows.set([raised]);
      });
      store.addLine.mockImplementationOnce(async () => {
        if (!newLine) {
          store.rows.set([raised]);
        }
        return {
          ...rowResult(raised),
          addOutcome: 'raised',
          ...(extra === null ? {} : { extra }),
        };
      });
      let held: unknown = 'not navigated';
      store.navigate.mockImplementation(
        async (commands: readonly unknown[]) => {
          if (commands.length > 0) {
            held = handoff.take('row-milk');
          }
          return true;
        }
      );
      typeInto(fixture, 'Leche');
      plus(fixture).click();
      fixture.detectChanges();
      options()[0]?.click();
      if (next !== undefined) {
        typeInto(fixture, next);
      }
      await fixture.whenStable();
      await turns();
      fixture.detectChanges();
      return { ...rendered, handoff, held: () => held };
    }

    it('records its own depth for a change of product from the sheet it opens, and keeps it past its destroy', async () => {
      const { fixture } = await added(OWN);
      const landings = TestBed.inject(ChangeLandingStore);
      const basket = { basketId: 'basket-saturday' };
      const asking = milkRow({ left: 2, bought: 5, asked: 7 });

      // Unwatched, `AppHistory` stands on -1: the sheet pushed over it is 0.
      expect(landings.pageBelow(basket, asking, 0)).toBe(-1);
      // Not for another basket at the same depths.
      expect(landings.pageBelow({ basketId: 'b-other' }, asking, 0)).toBeNull();

      // The catalog that chooses destroys the page; the page drawn again under
      // the sheet, back from it, still stands on -1.
      fixture.destroy();
      expect(landings.pageBelow(basket, asking, 0)).toBe(-1);
    });

    it('opens nothing while the person types the next item, and the ask set stands', async () => {
      const { store, handoff } = await added(OWN, false, 'Pan');

      expect(store.navigate).not.toHaveBeenCalledWith(
        sheetSegments('rows', 'row-milk', 'lists'),
        expect.anything()
      );
      expect(handoff.take('row-milk')).toBeNull();
      expect(store.countExtra).not.toHaveBeenCalled();
    });

    it('sends the flag, hands the question over and opens the row\'s "Lists and amounts"', async () => {
      const { store, held, handoff } = await added(OWN);

      expect(store.addLine).toHaveBeenCalledWith(
        expect.objectContaining({ reportExtra: true })
      );
      expect(store.navigate).toHaveBeenCalledWith(
        sheetSegments('rows', 'row-milk', 'lists'),
        expect.anything()
      );
      expect(held()).toEqual({
        rowKey: 'row-milk',
        lineId: 'zl-1',
        extra: OWN,
      });
      // Nothing is left for a sheet opened later.
      expect(handoff.take('row-milk')).toBeNull();
    });

    it('waits for the read that names a line new to this basket, then opens its view', async () => {
      const { store, held } = await added(OWN, true);

      expect(store.refresh).toHaveBeenCalled();
      expect(held()).toEqual({
        rowKey: 'row-milk',
        lineId: 'zl-1',
        extra: OWN,
      });
    });

    it('opens nothing for a raise that offers nothing to count', async () => {
      const { store } = await added({ above: 1, countable: 0, buyers: [] });

      expect(store.navigate).not.toHaveBeenCalledWith(
        sheetSegments('rows', 'row-milk', 'lists'),
        expect.anything()
      );
    });

    it('opens nothing for a raise with no report', async () => {
      const { store } = await added(null);

      expect(store.navigate).not.toHaveBeenCalledWith(
        sheetSegments('rows', 'row-milk', 'lists'),
        expect.anything()
      );
    });
  });
});

describe('BasketPage: the default row (velista 0211, specs 9 and 14)', () => {
  async function settle(fixture: ComponentFixture<BasketPage>): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
  }

  /** Milk, bought out by the owner, whose act stands on its entry. */
  const boughtByMe = () =>
    line('Milk', {
      left: 0,
      bought: 2,
      state: 'DONE',
      touchedBy: 'p-owner',
      entries: [
        entry(null, 'zl-Milk', 0, {
          content: 'Milk',
          bought: 2,
          asked: 2,
          state: 'DONE',
          act: {
            participantId: 'p-owner',
            outcome: 'BOUGHT',
            at: '2026-12-01T10:00:00Z',
          },
        } as Partial<BasketRowEntry>),
      ],
    });

  const pressSecond = (fixture: ComponentFixture<BasketPage>) =>
    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('lib-basket-row .part-second')
      ?.click();

  it('draws the main list in the store’s layout, and a choice changes those rows', async () => {
    const { fixture } = await render({ lines: [line('Milk')] });
    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('lib-basket-row .bar')).not.toBeNull();
    TestBed.inject(ListRowsStore).setLayout('compact');
    fixture.detectChanges();
    expect(host.querySelector('lib-basket-row .bar')).toBeNull();
    expect(host.querySelector('lib-basket-row button.status')).not.toBeNull();
  });

  it('keeps the typing results compact whatever the picker says', () => {
    const html = readFileSync(join(__dirname, 'basket-page.html'), 'utf8');

    expect(html.match(/layout="compact"/g)).toHaveLength(1);
    // The view picker's and the main list's.
    expect(html.match(/\[layout\]="listRows\.layout\(\)"/g)).toHaveLength(2);
  });

  it('sends Not today over my buy with the units drawn, and says the buy was taken back', async () => {
    const { fixture, store } = await render({ lines: [boughtByMe()] });

    pressSecond(fixture);
    await settle(fixture);

    expect(store.skip).toHaveBeenCalledWith('row-Milk', 2);
    expect(
      query(fixture, 'lib-basket-row .line-notice')?.textContent
    ).toContain('basket.defaultRow.skippedOverBuy');
  });

  it('draws the sheet’s They had none over my buy under the row, and says it', async () => {
    // Velista `0211`, target state 9: the notice says it, as Not today over a
    // buy does, and the page's live region says it too.
    const { fixture, store } = await render({ lines: [boughtByMe()] });

    store.handedOver.set({
      text: 'The buy was taken back. They had none',
      seq: 1,
      notice: { rowKey: 'row-Milk', key: 'basket.defaultRow.noneOverBuy' },
    });
    fixture.detectChanges();

    expect(
      query(fixture, 'lib-basket-row .line-notice')?.textContent
    ).toContain('basket.defaultRow.noneOverBuy');
    expect(query(fixture, '.said')?.textContent).toContain(
      'The buy was taken back. They had none'
    );
  });

  it('says the stale sentence when the numbers moved', async () => {
    const { fixture, store } = await render({ lines: [boughtByMe()] });
    store.skip.mockResolvedValueOnce(null);
    store.error.set(
      new GatewayError({
        code: 'stale_quantity',
        status: 409,
        correlationId: 'ref',
      })
    );

    pressSecond(fixture);
    await settle(fixture);

    expect(
      query(fixture, 'lib-basket-row .line-notice')?.textContent
    ).toContain('basket.error.staleLine');
  });

  /** The owner's change of 2026-12-03, which replaced velista `0151`. */
  it.each([
    ['Ben', participant(owner('p-ben'))],
    ['a guest', participant(guest('p-guest', 1))],
  ])(
    'sends Not today over the owner’s buy for %s too, with the units drawn',
    async (_who, reader) => {
      const { fixture, store } = await render({
        lines: [boughtByMe()],
        me: reader,
      });
      const second = (
        fixture.nativeElement as HTMLElement
      ).querySelector<HTMLButtonElement>('lib-basket-row .part-second');

      expect(second?.hasAttribute('aria-disabled')).toBe(false);
      pressSecond(fixture);
      await settle(fixture);

      expect(store.skip).toHaveBeenCalledWith('row-Milk', 2);
      expect(store.navigate).not.toHaveBeenCalledWith(
        ['sheet', 'rows', 'row-Milk', 'settle'],
        expect.anything()
      );
    }
  );

  it('opens the comments sheet of the row', async () => {
    const { fixture, store } = await render({ lines: [line('Milk')] });

    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('lib-basket-row .part-comments')
      ?.click();

    expect(store.navigate).toHaveBeenLastCalledWith(
      ['sheet', 'rows', 'row-Milk', 'comments'],
      expect.anything()
    );
  });

  describe('a supermarket chosen from the row (velista 0211, target state 7)', () => {
    const choose = (
      fixture: ComponentFixture<BasketPage>,
      row: BasketRow,
      id: string | null
    ) =>
      (
        fixture.componentInstance as unknown as {
          chooseSupermarket(row: BasketRow, id: string | null): Promise<void>;
        }
      ).chooseSupermarket(row, id);

    const two = (a: string | null, b: string | null) =>
      line('Milk', {
        entries: [
          entry(null, 'zl-a', 1, { preferredSupermarketId: a }),
          entry(null, 'zl-b', 1, { preferredSupermarketId: b }),
        ],
      });

    it('writes it on every line, and offers Undo of the one value they had', async () => {
      const milk = two(null, null);
      const { fixture, store } = await render({ lines: [milk] });

      await choose(fixture, milk, 'chain-dia');
      fixture.detectChanges();

      expect(store.chooseRowSupermarket).toHaveBeenCalledWith(
        'row-Milk',
        'chain-dia',
        undefined
      );
      expect(
        query(fixture, 'lib-basket-row .supermarket-notice')?.textContent
      ).toContain('basket.defaultRow.chosen');

      query(fixture, 'lib-basket-row .notice-undo')?.click();
      await settle(fixture);
      expect(store.chooseRowSupermarket).toHaveBeenLastCalledWith(
        'row-Milk',
        null,
        ['zl-a', 'zl-b']
      );
    });

    it('offers no Undo when the lines disagreed before', async () => {
      const milk = two('chain-dia', 'chain-merca');
      const { fixture } = await render({ lines: [milk] });

      await choose(fixture, milk, 'chain-dia');
      fixture.detectChanges();

      expect(
        query(fixture, 'lib-basket-row .supermarket-notice')
      ).not.toBeNull();
      expect(query(fixture, 'lib-basket-row .notice-undo')).toBeNull();
    });

    it('says a refusal in the same place, with no Undo', async () => {
      const milk = two(null, null);
      const { fixture, store } = await render({ lines: [milk] });
      store.chooseRowSupermarket.mockResolvedValueOnce(null);
      store.error.set(
        new GatewayError({
          code: 'basket_row_supermarket_locked',
          status: 409,
          correlationId: 'ref',
        })
      );

      await choose(fixture, milk, 'chain-dia');
      fixture.detectChanges();

      expect(
        query(fixture, 'lib-basket-row .supermarket-notice')?.textContent
      ).toContain('basket.defaultRow.locked');
      expect(query(fixture, 'lib-basket-row .notice-undo')).toBeNull();
    });
  });
});

/** Velista `0226`, targets 16, 20 and 21. */
describe('BasketPage: rows of one name in other categories (velista 0226)', () => {
  const soup = (key: string, categoryId: string | null, listId: string) =>
    line('Soup', {
      rowKey: key,
      categoryId,
      entries: [entry(listId, `zl-${key}`, 1, { content: 'Soup' })],
    });
  const SOUPS = [
    soup('dish', 'c-dish', 'l-groceries'),
    line('Bread'),
    soup('none', null, 'l-weekly'),
  ];
  const buttons = (fixture: ComponentFixture<BasketPage>) => [
    ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
      '[data-category-button]'
    ),
  ];

  async function soups() {
    const rendered = await render({ lines: SOUPS, served: SERVED });
    rendered.store.categoryNames.set(new Map([['c-dish', 'Prepared meals']]));
    rendered.fixture.detectChanges();
    return rendered;
  }

  afterEach(() => jest.useRealTimers());

  it('names the category of the two rows, and nothing on the third', async () => {
    const { fixture } = await soups();
    expect(
      buttons(fixture).map((each) =>
        each.querySelector('.category-name')?.textContent?.trim()
      )
    ).toEqual(['Prepared meals', 'basket.category.none']);
  });

  it('goes to the row of a namesake: into view, marked for 2.5 s, with the focus', async () => {
    const { fixture } = await soups();
    jest.useFakeTimers();
    const [dish, none] = buttons(fixture);
    const target = none.closest('li') as HTMLElement;
    const scrolled = jest.fn();
    target.scrollIntoView = scrolled;
    target.getBoundingClientRect = () =>
      ({ top: 9000, bottom: 9100 }) as DOMRect;

    dish.click();
    fixture.detectChanges();
    TestBed.tick();
    const [namesake] = [
      ...document.querySelectorAll<HTMLElement>('[data-row-namesakes] button'),
    ];
    expect(namesake.textContent).toContain('Weekly shop · Home');
    namesake.click();
    fixture.detectChanges();
    TestBed.tick();

    expect(document.querySelector('[data-row-namesakes]')).toBeNull();
    expect(scrolled).toHaveBeenCalledWith({
      block: 'nearest',
      behavior: 'auto',
    });
    expect(none.classList).toContain('took');
    expect(dish.classList).not.toContain('took');
    expect(document.activeElement).toBe(none);

    jest.advanceTimersByTime(2500);
    fixture.detectChanges();
    expect(none.classList).not.toContain('took');
  });

  /** Go to the second soup, whose row stands here on a column from 0 to 600. */
  function jumpTo(fixture: ComponentFixture<BasketPage>, top: number) {
    const column = query(fixture, 'main.page') as HTMLElement;
    column.getBoundingClientRect = () => ({ top: 0, bottom: 600 }) as DOMRect;
    const [dish, none] = buttons(fixture);
    const target = none.closest('li') as HTMLElement;
    const scrolled = jest.fn();
    target.scrollIntoView = scrolled;
    target.getBoundingClientRect = () => ({ top, bottom: top + 60 }) as DOMRect;
    dish.click();
    fixture.detectChanges();
    TestBed.tick();
    document.querySelector<HTMLElement>('[data-row-namesakes] button')?.click();
    fixture.detectChanges();
    TestBed.tick();
    return { column, scrolled };
  }

  /** The pinned field, 80 high at the top of the column. */
  function pinned(fixture: ComponentFixture<BasketPage>) {
    const dock = query(fixture, '.composer-dock') as HTMLElement;
    dock.getBoundingClientRect = () =>
      ({ top: 0, bottom: 80, height: 80 }) as DOMRect;
  }

  it.each([
    ['above the view', -500, true],
    ['behind the pinned field', 30, true],
    ['right under the pinned field', 80, false],
  ])('keeps a row %s clear of the field', async (_where, top, scrolls) => {
    const { fixture } = await soups();
    pinned(fixture);

    const { column, scrolled } = jumpTo(fixture, top);

    expect(scrolled).toHaveBeenCalledTimes(scrolls ? 1 : 0);
    // The rows keep the field's height clear above them when they are scrolled to.
    expect(column.style.getPropertyValue('--basket-dock-size')).toBe('80px');
    const css = readFileSync(join(__dirname, 'basket-page.scss'), 'utf8');
    expect(css).toMatch(
      /\[data-line-ids\]\s*\{[^}]*scroll-margin-block-start:\s*calc\(\s*var\(--basket-dock-size, 0px\) \+ var\(--app-space-2\)\s*\)/
    );
  });

  it('keeps nothing clear on a page with no field', async () => {
    // Served no list, as a guest is: there is nowhere to put a line.
    const { fixture } = await render({ lines: SOUPS, served: [] });
    expect(query(fixture, '.composer-dock')).toBeNull();

    const { column, scrolled } = jumpTo(fixture, 30);

    expect(scrolled).not.toHaveBeenCalled();
    expect(column.style.getPropertyValue('--basket-dock-size')).toBe('0px');
  });

  it('puts the list filter back when it hides the row', async () => {
    const { fixture } = await soups();
    const view = TestBed.inject(BasketViewStore);
    // The only list kept is the one of the first row.
    view.toggleList('l-weekly');
    fixture.detectChanges();
    expect(buttons(fixture)).toHaveLength(1);

    buttons(fixture)[0].click();
    fixture.detectChanges();
    TestBed.tick();
    document.querySelector<HTMLElement>('[data-row-namesakes] button')?.click();
    fixture.detectChanges();
    TestBed.tick();

    expect(buttons(fixture)).toHaveLength(2);
    expect(buttons(fixture)[1].classList).toContain('took');
  });

  it('grouped by list, names each line of the other row with the amount it draws, and goes to that one', async () => {
    const shared = line('Soup', {
      rowKey: 'none',
      categoryId: null,
      asked: 5,
      left: 5,
      entries: [
        entry('l-groceries', 'zl-one', 2, { content: 'Soup' }),
        entry('l-weekly', 'zl-two', 3, { content: 'Soup' }),
      ],
    });
    const { fixture, store } = await render({
      lines: [SOUPS[0], shared],
      served: SERVED,
    });
    store.categoryNames.set(new Map([['c-dish', 'Prepared meals']]));
    TestBed.inject(BasketViewStore).setGrouping('list');
    fixture.detectChanges();
    expect(buttons(fixture)).toHaveLength(3);

    buttons(fixture)[0].click();
    fixture.detectChanges();
    TestBed.tick();
    const others = [
      ...document.querySelectorAll<HTMLElement>('[data-row-namesakes] button'),
    ];
    expect(
      others.map((each) => each.querySelector('.amount')?.textContent?.trim())
    ).toEqual(['2', '3']);

    others[1].click();
    fixture.detectChanges();
    TestBed.tick();
    const marked = buttons(fixture).filter((each) =>
      each.classList.contains('took')
    );
    expect(marked).toHaveLength(1);
    expect(
      marked[0].closest('[data-line-ids]')?.getAttribute('data-line-ids')
    ).toBe('zl-two');
  });

  describe('a row whose category left the tree', () => {
    const ORPHAN = [
      soup('gone', 'c-gone', 'l-groceries'),
      soup('none', null, 'l-weekly'),
    ];
    const named = (fixture: ComponentFixture<BasketPage>) =>
      buttons(fixture).map((each) =>
        each.querySelector('.category-name')?.textContent?.trim()
      );

    it('asks for the tree in any grouping, and says "Unknown category" once it is read', async () => {
      const categories = fakeCategoryStore();
      const { fixture } = await render({
        lines: ORPHAN,
        served: SERVED,
        categories,
      });
      expect(categories.ensured()).toBe(1);
      // Its mark stands alone until then: it has a category, and nobody can say it.
      expect(named(fixture)).toEqual([undefined, 'basket.category.none']);

      categories.land(PAGE_TREE);
      fixture.detectChanges();
      expect(named(fixture)).toEqual([
        'basket.category.unknown',
        'basket.category.none',
      ]);

      // The popover of the other row says it too.
      buttons(fixture)[1].click();
      fixture.detectChanges();
      TestBed.tick();
      expect(
        document.querySelector('[data-row-namesakes] button .category')
          ?.textContent
      ).toContain('basket.category.unknown');
    });

    it('says nothing of a category when the tree could not be read, on the row and in the popover', async () => {
      const categories = fakeCategoryStore();
      const { fixture } = await render({
        lines: ORPHAN,
        served: SERVED,
        categories,
      });
      categories.fail();
      fixture.detectChanges();
      expect(named(fixture)).toEqual([undefined, 'basket.category.none']);
      expect(categories.ensured()).toBe(1);

      buttons(fixture)[1].click();
      fixture.detectChanges();
      TestBed.tick();
      const other = document.querySelector('[data-row-namesakes] button');
      expect(other?.querySelector('.category')).toBeNull();
      expect(other?.querySelector('.where')?.textContent).toBe(
        'Groceries · Home'
      );
    });

    it('keeps the mark and the popover on two rows that both have no words', async () => {
      const categories = fakeCategoryStore();
      const { fixture } = await render({
        lines: [ORPHAN[0], soup('lost', 'c-lost', 'l-weekly')],
        served: SERVED,
        categories,
      });
      categories.fail();
      fixture.detectChanges();
      expect(named(fixture)).toEqual([undefined, undefined]);
      for (const each of buttons(fixture)) {
        expect(each.querySelector('lib-warning-icon')).not.toBeNull();
        expect(each.getAttribute('aria-label')).toBe(
          'basket.category.labelUnnamed'
        );
      }

      buttons(fixture)[0].click();
      fixture.detectChanges();
      TestBed.tick();
      expect(
        document.querySelectorAll('[data-row-namesakes] button')
      ).toHaveLength(1);
    });

    it('asks for no tree when the read named every category', async () => {
      const categories = fakeCategoryStore();
      const { fixture, store } = await render({ served: SERVED, categories });
      store.categoryNames.set(new Map([['c-dish', 'Prepared meals']]));
      store.rows.set(SOUPS);
      fixture.detectChanges();
      expect(named(fixture)).toEqual([
        'Prepared meals',
        'basket.category.none',
      ]);
      expect(categories.ensured()).toBe(0);
    });
  });

  it('goes to the row its sheet asked for, once the sheet has gone', async () => {
    const { fixture } = await soups();
    fixture.debugElement.injector
      .get(RowJump)
      .ask({ rowKey: 'none', lineId: null });
    fixture.debugElement
      .query(By.directive(RouterOutlet))
      .injector.get(RouterOutlet)
      .deactivateEvents.emit(null);
    fixture.detectChanges();
    TestBed.tick();
    expect(buttons(fixture)[1].classList).toContain('took');
  });

  it('grouped by list, goes to the one line its sheet asked for', async () => {
    const plain = line('Soup', {
      rowKey: 'none',
      categoryId: null,
      asked: 5,
      left: 5,
      entries: [
        entry('l-groceries', 'zl-one', 2, { content: 'Soup' }),
        entry('l-weekly', 'zl-two', 3, { content: 'Soup' }),
      ],
    });
    const { fixture } = await render({
      lines: [SOUPS[0], plain],
      served: SERVED,
    });
    TestBed.inject(BasketViewStore).setGrouping('list');
    fixture.detectChanges();
    fixture.debugElement.injector
      .get(RowJump)
      .ask({ rowKey: 'none', lineId: 'zl-two' });
    fixture.debugElement
      .query(By.directive(RouterOutlet))
      .injector.get(RouterOutlet)
      .deactivateEvents.emit(null);
    fixture.detectChanges();
    TestBed.tick();

    expect(
      buttons(fixture)
        .filter((each) => each.classList.contains('took'))
        .map((each) =>
          each.closest('[data-line-ids]')?.getAttribute('data-line-ids')
        )
    ).toEqual(['zl-two']);
  });
});
