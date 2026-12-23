import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  ActivatedRoute,
  convertToParamMap,
  Router,
  RouterOutlet,
} from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorService,
  RokuTranslatorTestingModule,
} from '@portfolio/localization/rokutranslator-angular';
import {
  ASSISTANT_SERVICE,
  AssistantMemory,
  CATALOG_SERVICE,
  CatalogMemory,
  DroppedWrites,
  DUE_LINE_SERVICE,
  DueLineStore,
  fakeCategoryStore,
  fakeItemNames,
  fakeLineStore,
  fakeListStore,
  fakeMemberNames,
  fakeOperatorSettingsStore,
  fakePresenceStore,
  fakeShoppingProfileStore,
  fakeZoneStore,
  GatewayError,
  LINE_SERVICE,
  LineStore,
  LIST_SERVICE,
  ListRowsStore,
  ListViewStore,
  MEMORY_OPERATOR_SETTINGS,
  NetworkError,
  overlayKey,
  ProductPickStore,
  provideFakeCategoryStore,
  provideFakeItemNames,
  provideFakeLineStore,
  provideFakeListStore,
  provideFakeMemberNames,
  provideFakeOperatorSettingsStore,
  provideFakePresenceStore,
  provideFakeSessionStore,
  provideFakeShoppingProfileStore,
  provideFakeZoneStore,
  REALTIME_CLIENT,
  RealtimeMemory,
  TRIP_SERVICE,
  TripStore,
  type AssistantServiceI,
  type DroppedWriteDraft,
  type DueLineServiceI,
  type FakeCategoryStore,
  type FakeItemNames,
  type FakeLineStore,
  type FakeListStore,
  type FakeOperatorSettingsStore,
  type FakePresenceOptions,
  type FakeShoppingProfileStore,
  type LineServiceI,
  type ListServiceI,
  type TripServiceI,
} from '@portfolio/velista/data-access';
import type {
  AbsorbedExtra,
  AddLineOptions,
  CatalogItem,
  CatalogSuggestion,
  CategoryNode,
  DueLine,
  Line,
  LineRowVm,
  LineUnit,
  ListAccessEntry,
  ListPermission,
  Membership,
  MyZone,
  ShoppingListSummary,
  Trip,
  TripPage,
  TripRow,
  ZoneRole,
} from '@portfolio/velista/models';
import {
  ADD_CHOICE_STEP_FRESH,
  DEFAULT_LIST_VIEW_STATE,
  EXTRA_ASK_FLASH_MS,
  QUANTITY_CLEAR_LOCK_MAX_MS,
  QUANTITY_REEL_PX_PER_UNIT,
  QUANTITY_STEP_QUIET_MS,
} from '@portfolio/velista/models';
import {
  AppResumed,
  NOTIFICATION_TONE,
  PageReturn,
  provideFakeBrowserFacade,
  provideVelistaTesting,
  StorageKeys,
} from '@portfolio/velista/platform';
import {
  AnchoredPopover,
  DueLineRow,
  ExtraAskHost,
  LineComposer,
  LineList,
  LineRow,
  ListHeader,
  PageHeader,
  TOOK_DURATION_MS,
  TripGroup,
  type LineComposerSubmit,
  type SuggestionHolding,
} from '@portfolio/velista/ui';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BehaviorSubject } from 'rxjs';
import { compile } from 'sass';
import { LineSheetEvents } from '../line-detail-sheet/line-sheet-events';
import { TripBuySheetEvents } from '../trip-buy-sheet/trip-buy-sheet-events';
import { ListPage } from './list-page';

const ZONE_ID = '8f14e45f-ceea-4e2c-9e0b-9c1a6a3f2b71';
const LIST_ID = '3c9a1d02-5f47-4b8e-9a1c-7d2e6b4f0a35';
/** `provideFakeSessionStore` answers as this user, so the caller is the list's creator. */
const ME = 'user-1';

/** The permission sets plan 0030 section 4 tabulates, named as the plan names them. */
const READ_ONLY: readonly ListPermission[] = ['READ'];
const WRITER: readonly ListPermission[] = ['READ', 'WRITE'];
const DECIDER: readonly ListPermission[] = ['READ', 'DECIDE'];
const ADMIN: readonly ListPermission[] = ['READ', 'WRITE', 'DECIDE', 'MANAGE'];

function zone(role: ZoneRole = 'MEMBER'): MyZone {
  return {
    id: ZONE_ID,
    name: 'Flat 3B',
    status: 'ACTIVE',
    ownerUserId: 'u-owner',
    myRole: role,
    myStatus: 'APPROVED',
    counts: {
      memberCount: 3,
      listCount: 2,
      pendingRequestCount: 0,
      firstPendingRequesterName: null,
    },
    lists: [],
  };
}

/** One approved membership, which is where a viewer's role comes from. */
function member(userId: string, username: string, role: ZoneRole): Membership {
  return {
    id: `m-${userId}`,
    zoneId: ZONE_ID,
    userId,
    username,
    role,
    status: 'APPROVED',
  };
}

function list(
  overrides: Partial<ShoppingListSummary> = {}
): ShoppingListSummary {
  return {
    id: LIST_ID,
    zoneId: ZONE_ID,
    name: 'Weekly shop',
    createdByUserId: ME,
    autoApproveLines: false,
    lineCount: 12,
    wantedCount: 7,
    // Everything, so a spec that is not about permissions reads as it did before plan
    // 0030. One that is says so by passing `permissions`.
    myPermissions: ADMIN,
    ...overrides,
  };
}

function line(id: string, overrides: Partial<Line> = {}): Line {
  return {
    id,
    listId: LIST_ID,
    content: 'Sourdough loaf',
    named: true,
    quantity: 1,
    itemIds: [],
    itemId: null,
    position: 1,
    // One minute older per position, so a spec that orders by position reads
    // the same in the list order (velista `0223`).
    joinedAt: new Date(
      Date.UTC(2026, 0, 1) - (overrides.position ?? 1) * 60_000
    ),
    approvalStatus: 'APPROVED',
    status: 'PENDING',
    createdByUserId: ME,
    approvedByUserId: ME,
    version: 1,
    ...overrides,
  };
}

interface Options {
  /** The catalog's tree, when a spec needs a category to have a name. */
  readonly categories?: FakeCategoryStore;
  readonly role?: ZoneRole;
  /**
   * What the server says this caller may do on the list (plan 0030, section 3).
   *
   * It replaces `role` as the input every permission question on this page turns on.
   * `role` survives for the one thing it is still about, which is the group, and no
   * longer decides anything here: group staff arrive holding all four.
   */
  readonly permissions?: readonly ListPermission[];
  readonly autoApproveLines?: boolean;
  readonly lists?: readonly ShoppingListSummary[];
  /** Defaults to `loaded`: a list opened from the group page, already cached. */
  readonly listsState?: 'idle' | 'loading' | 'loaded' | 'failed';
  readonly lines?: readonly Line[];
  readonly linesState?: 'idle' | 'loading' | 'loaded' | 'failed';
  readonly complete?: boolean;
  readonly storage?: Map<string, string>;
  /** Who the server says is here, which the header and the rows draw (plan 0022). */
  readonly presence?: FakePresenceOptions;
  /** User id to the name they go by in this zone, since presence carries ids alone. */
  readonly names?: Readonly<Record<string, string>>;
  /**
   * The zone's memberships, which is where a role comes from.
   *
   * Separate from `names` rather than folded into it, because the two arrive from
   * different requests in production and the header has to read well in the window
   * where a name has resolved and a role has not.
   */
  readonly members?: readonly Membership[];
  /** `?line=`, which a link in an assistant reply carries (plan 0032, section 8). */
  readonly line?: string;
  /** The products the catalog can name, for the category view (velista `0082`). */
  readonly items?: readonly CatalogItem[];
  /** Products whose read failed (velista `0145`, section 7). */
  readonly failedItems?: readonly string[];
  /**
   * The first page of trips, or a failure (velista `0088`), or `'pending'` for a read
   * that never answers. None by default.
   */
  readonly trips?: TripPage | 'fail' | 'pending';
  /** Each trip's rows, by trip id. */
  readonly tripRows?: Readonly<Record<string, readonly TripRow[]>>;
  /** What the list suggests, or a failure (velista `0089`). Nothing by default. */
  readonly due?: readonly DueLine[] | 'fail';
  /** `?search=1`, the open search (velista `0109`). */
  readonly search?: boolean;
  /** Whether the socket is up as the page builds. Up by default. */
  readonly connected?: boolean;
  /** What `PageReturn` hands back, which makes this arrival a return to the page. */
  readonly returned?: unknown;
  /** Writes an earlier document of this tab lost to the network (velista `0159`). */
  readonly dropped?: readonly DroppedWriteDraft[];
  /**
   * What the lines read answers. Set, the page gets the real `LineStore` over a
   * service that answers this, in place of the fake (velista `0158`, item 6).
   */
  readonly lineRead?: readonly Line[];
  /** What the real `LineStore`'s service writes with, beside `lineRead`. */
  readonly lineWrites?: Partial<LineServiceI>;
  /** What the read of the lines failed with, beside `linesState: 'failed'`. */
  readonly linesError?: unknown;
  /** What the read of the group failed with, on a group that is not cached (velista 0156). */
  readonly zoneError?: unknown;
  /** The groups the zone store holds, when not the one group of this list. */
  readonly zones?: readonly MyZone[];
  /** A sheet URL over the page: the route has a child (velista 0156). */
  readonly sheetOpen?: boolean;
  /** What `GET /v1/lists/:id/access` answers (velista `0152`). Nobody by default. */
  readonly access?: readonly ListAccessEntry[];
  /** What the deployment states about itself (velista `0172`). Ready by default. */
  readonly operator?: FakeOperatorSettingsStore;
}

/** A root of the catalog's tree. */
function categoryRoot(id: string, name: string): CategoryNode {
  return {
    id,
    parentId: null,
    slug: id,
    name: { en: name, es: name },
    position: 0,
    itemCount: 0,
  };
}

async function render(options: Options = {}): Promise<{
  fixture: ComponentFixture<ListPage>;
  lines: FakeLineStore;
  lists: FakeListStore;
  /** The zone store the page reads the group's name from. */
  zones: ReturnType<typeof fakeZoneStore>;
  realtime: RealtimeMemory;
  storage: Map<string, string>;
  router: {
    navigate: jest.Mock;
    navigateByUrl: jest.Mock;
    createUrlTree: jest.Mock;
    serializeUrl: jest.Mock;
  };
  /** The route the page was given, whose query a spec can move as the router would. */
  activatedRoute: ReturnType<typeof route>;
  tone: { play: jest.Mock };
  profiles: FakeShoppingProfileStore;
  itemNames: FakeItemNames;
  view: ListViewStore;
  trips: TripStore;
  tripCalls: { heads: number; rows: string[] };
  dueCalls: { reads: number };
  /** The app's resume count, which a spec bumps to bring the app back. */
  resumes: ReturnType<typeof signal<number>>;
  /** What the page kept for a return to it, and under which key. */
  returns: { keep: jest.Mock; recall: jest.Mock };
}> {
  TestBed.resetTestingModule();

  const returns = {
    keep: jest.fn(),
    recall: jest.fn(() => options.returned ?? null),
  };

  const tone = { play: jest.fn() };

  const zones =
    options.zoneError === undefined
      ? fakeZoneStore({
          zones: options.zones ?? [zone(options.role ?? 'MEMBER')],
        })
      : failedZoneStore(options.zoneError);
  const lists = fakeListStore({
    lists: options.lists ?? [
      list({
        myPermissions: options.permissions ?? ADMIN,
        autoApproveLines: options.autoApproveLines ?? false,
      }),
    ],
    state: options.listsState ?? 'loaded',
  });
  const lines = fakeLineStore({
    lines: options.lines ?? [line('ln-1')],
    state: options.linesState ?? 'loaded',
    complete: options.complete ?? true,
    error: options.linesError,
  });
  const realtime = new RealtimeMemory();
  realtime.setConnected(options.connected ?? true);
  const resumes = signal(0);
  const itemNames = fakeItemNames({
    items: options.items ?? [],
    failed: options.failedItems ?? [],
  });
  const profiles = fakeShoppingProfileStore();
  const storage = options.storage ?? new Map<string, string>();
  const tripCalls = { heads: 0, rows: [] as string[] };
  const tripService: TripServiceI = {
    listTrips: async () => {
      tripCalls.heads += 1;
      if (options.trips === 'fail') {
        throw new Error('offline');
      }
      if (options.trips === 'pending') {
        return new Promise<never>(() => undefined);
      }
      return options.trips ?? { live: [], items: [], nextCursor: null };
    },
    listTripRows: async (_listId, _kind, tripId) => {
      tripCalls.rows.push(tripId);
      return { items: options.tripRows?.[tripId] ?? [], nextCursor: null };
    },
  };
  const dueCalls = { reads: 0 };
  const dueService: DueLineServiceI = {
    listDueLines: async () => {
      dueCalls.reads += 1;
      if (options.due === 'fail') {
        throw new Error('offline');
      }
      return options.due ?? [];
    },
  };
  const router = {
    navigate: jest.fn().mockResolvedValue(true),
    navigateByUrl: jest.fn().mockResolvedValue(true),
    // What `ListSearchNavigation.close` builds its fallback with (velista `0109`).
    // The URL itself is `list-search.spec.ts`'s subject, against a real router.
    createUrlTree: jest.fn((commands: unknown, extras: unknown) => ({
      commands,
      extras,
    })),
    serializeUrl: jest.fn(() => '/velista/en/zones/z/lists/l'),
    // What the row's choice of a product builds its URL with (velista `0145`).
    parseUrl: jest.fn((url: string) => ({ url, queryParams: {} })),
    url: '/velista/en/zones/z/lists/l',
  };
  const activatedRoute = route(
    options.line,
    options.search === true ? { search: '1' } : {},
    options.sheetOpen ?? false
  );
  await TestBed.configureTestingModule({
    imports: [ListPage, RokuTranslatorTestingModule.forTesting()],
    providers: [
      provideVelistaTesting({ basePath: '/velista' }),
      provideFakeBrowserFacade(storage),
      provideFakeZoneStore(zones),
      provideFakeListStore(lists),
      ...(options.lineRead === undefined
        ? [provideFakeLineStore(lines)]
        : [
            LineStore,
            {
              provide: LINE_SERVICE,
              useValue: {
                listLines: async () => ({
                  items: options.lineRead ?? [],
                  nextCursor: null,
                }),
                ...options.lineWrites,
                // A row's raise reports the extra (velista `0208`). A spec that
                // answers only the plain write answers it with no report.
                ...(options.lineWrites?.addQuantity !== undefined &&
                options.lineWrites.raiseReportingExtra === undefined
                  ? {
                      raiseReportingExtra: async (
                        lineId: string,
                        delta: number,
                        unit: LineUnit
                      ) => ({
                        line: await (
                          options.lineWrites
                            ?.addQuantity as LineServiceI['addQuantity']
                        )(lineId, delta, unit),
                        extra: null,
                      }),
                    }
                  : {}),
              } as Partial<LineServiceI>,
            },
          ]),
      // What the route provides beside the page (velista `0082`), real, over the
      // fakes above, so a spec asserts what the page draws of a real view.
      ListViewStore,
      // How this device draws the rows (velista `0191`), real, over the storage above.
      ListRowsStore,
      // Beside it on the route (velista `0088`), real, over a service the spec answers.
      TripStore,
      { provide: TRIP_SERVICE, useValue: tripService },
      // The page provides `DueLineStore` itself (velista `0089`); the service is the
      // app's, answered here by the spec.
      { provide: DUE_LINE_SERVICE, useValue: dueService },
      provideFakeItemNames(itemNames),
      // The catalog opened to choose a product from a row (velista `0145`).
      ProductPickStore,
      // The tree has not landed, so the category view is in first appearance order
      // and named from the products (velista `0118`).
      provideFakeCategoryStore(options.categories),
      provideFakeMemberNames(
        fakeMemberNames(
          { 'user-toni': 'Toni', ...options.names },
          options.members ?? []
        )
      ),
      // Plan 0022: the header's viewers and the editor on a row.
      provideFakePresenceStore(fakePresenceStore(options.presence)),
      provideFakeSessionStore('REGISTERED'),
      // What decides the field's microphone (velista `0174`).
      provideFakeOperatorSettingsStore(
        options.operator ?? fakeOperatorSettingsStore()
      ),
      { provide: REALTIME_CLIENT, useValue: realtime },
      { provide: AppResumed, useValue: { resumes } },
      { provide: Router, useValue: router },
      { provide: PageReturn, useValue: returns },
      { provide: RokuLocaleStore, useValue: { locale: signal('en') } },
      { provide: ActivatedRoute, useValue: activatedRoute },
      // The composer's microphone posts through this (plan 0038). Every test in
      // this file is about the typed path, so it is the in-memory service rather
      // than a stub: a real implementation that never gets called is cheaper to
      // keep true than a hand written one that drifts.
      { provide: ASSISTANT_SERVICE, useClass: AssistantMemory },
      // The composer's suggestions (plan 0043, section 6). In memory rather than a
      // stub for the reason the assistant above it is: every spec here is about the
      // typed path, and a real implementation nobody calls is cheaper to keep honest
      // than a mock that has to be re-taught what a suggestion looks like.
      { provide: CATALOG_SERVICE, useClass: CatalogMemory },
      // The scope those suggestions are narrowed to (plan 0047, section 3): the
      // composer passes the active profile's id, so the store has to be here even
      // for the specs that never open the dropdown.
      provideFakeShoppingProfileStore(profiles),
      // The blip that says a recording left the device. A fake, so a spec can ask
      // whether it was played without a browser and without making a noise.
      { provide: NOTIFICATION_TONE, useValue: tone },
      // Who else holds an empty private list (velista `0152`, item 4).
      {
        provide: LIST_SERVICE,
        useValue: {
          getListAccess: async () => options.access ?? [],
        } as unknown as ListServiceI,
      },
    ],
  }).compileComponents();

  for (const dropped of options.dropped ?? []) {
    TestBed.inject(DroppedWrites).record(dropped);
  }

  const fixture = TestBed.createComponent(ListPage);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();

  return {
    fixture,
    lines,
    lists,
    zones,
    realtime,
    storage,
    router,
    activatedRoute,
    tone,
    profiles,
    itemNames,
    resumes,
    returns,
    view: TestBed.inject(ListViewStore),
    trips: TestBed.inject(TripStore),
    tripCalls,
    dueCalls,
  };
}

/**
 * The shape `route-params.ts` reads: real `paramMap` and `queryParamMap` observables
 * plus a snapshot of each.
 *
 * The query half arrived with plan 0032: a chat reply links to a line as `?line=`,
 * because none of this page's three line sheets simply shows a line and all three do
 * something to one.
 */
function route(
  line?: string,
  extra: Record<string, string> = {},
  sheetOpen = false
) {
  const map = convertToParamMap({ zoneId: ZONE_ID, listId: LIST_ID });
  const paramMap = new BehaviorSubject(map);
  const queryOf = (params: Record<string, string>) =>
    convertToParamMap(line === undefined ? params : { line, ...params });
  const queryParamMap = new BehaviorSubject(queryOf(extra));
  const snapshot = {
    paramMap: map,
    queryParamMap: queryParamMap.value,
    parent: null,
  };

  return {
    paramMap,
    queryParamMap,
    snapshot,
    parent: null,
    // A sheet URL is a child route of the page (velista 0156).
    firstChild: sheetOpen ? { snapshot: {} } : null,
    /**
     * The URL's query changing under the page, as a navigation or the phone's back
     * button changes it (velista `0109`). `?line=` is kept, as the router keeps it.
     */
    setQuery(params: Record<string, string>): void {
      snapshot.queryParamMap = queryOf(params);
      queryParamMap.next(snapshot.queryParamMap);
    },
    /** Another list of the same group, as a navigation between them moves it. */
    setList(listId: string): void {
      snapshot.paramMap = convertToParamMap({ zoneId: ZONE_ID, listId });
      paramMap.next(snapshot.paramMap);
    },
  };
}

/**
 * A group that is not cached and whose read failed (velista 0156): the shape the real
 * `ZoneStore` leaves after `loadZone` on an uncached id that answered an error.
 */
function failedZoneStore(error: unknown) {
  const fake = fakeZoneStore({ zones: [], error });
  return {
    ...fake,
    zoneState: signal(new Map([[ZONE_ID, 'failed' as const]])).asReadonly(),
    loadZone: async () => undefined,
  };
}

function query(fixture: ComponentFixture<ListPage>, selector: string) {
  return fixture.nativeElement.querySelector(selector) as HTMLElement | null;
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

/**
 * The page header's controls (velista `0130`), found by the names a screen reader
 * hears. The testing translator answers with the key, so the key is the name.
 */
function backControl(fixture: ComponentFixture<ListPage>) {
  return query(fixture, 'lib-page-header [aria-label="list.header.back"]');
}

/** The filter action, whose name changes once something is on. */
function filterAction(fixture: ComponentFixture<ListPage>) {
  return query(
    fixture,
    'lib-page-header button[libPageHeaderAction][aria-label^="basket.view.open"]'
  );
}

/** The count over the filter's glyph, or null when nothing is on. */
function filterBadge(fixture: ComponentFixture<ListPage>): number | null {
  const badge = filterAction(fixture)?.querySelector('.badge');
  return badge == null ? null : Number(badge.textContent);
}

/** The view picker's button (velista `0202`). */
function viewAction(fixture: ComponentFixture<ListPage>) {
  return query(
    fixture,
    'lib-page-header lib-view-picker button[libPageHeaderAction][aria-label="view.title"]'
  );
}

function settingsAction(fixture: ComponentFixture<ListPage>) {
  return query(
    fixture,
    'lib-page-header button[libPageHeaderAction][aria-label="list.settings.title"]'
  );
}

describe('ListPage', () => {
  /**
   * Velista `0174`, targets 1 and 2: the one field offers its microphone only where
   * the deployment can transcribe and the assistant is on, because the recording goes
   * to the assistant. Unknown is off.
   */
  describe('the microphone in the one field', () => {
    const settings = (features: {
      transcription: boolean;
      assistant: boolean;
    }) => ({
      ...MEMORY_OPERATOR_SETTINGS,
      features: { ...MEMORY_OPERATOR_SETTINGS.features, ...features },
    });

    function mic(fixture: ComponentFixture<ListPage>): Element | null {
      return query(fixture, 'lib-line-composer lib-mic-icon');
    }

    it('is offered with both flags on', async () => {
      const { fixture } = await render();

      expect(fixture.componentInstance.voiceOffered()).toBe(true);
      expect(mic(fixture)).not.toBeNull();
    });

    it.each([
      [{ transcription: false, assistant: true }],
      [{ transcription: true, assistant: false }],
      [{ transcription: false, assistant: false }],
    ])('is not drawn with %o', async (features) => {
      const { fixture } = await render({
        operator: fakeOperatorSettingsStore(settings(features)),
      });

      expect(fixture.componentInstance.voiceOffered()).toBe(false);
      expect(mic(fixture)).toBeNull();
      expect(query(fixture, 'lib-line-composer')).not.toBeNull();
    });

    it('is not drawn until the settings answer', async () => {
      const operator = fakeOperatorSettingsStore(null);
      const { fixture } = await render({ operator });

      expect(mic(fixture)).toBeNull();

      operator.land(MEMORY_OPERATOR_SETTINGS);
      fixture.detectChanges();

      expect(mic(fixture)).not.toBeNull();
    });

    it('is not drawn when the settings could not be read', async () => {
      const operator = fakeOperatorSettingsStore(null);
      operator.fail();
      const { fixture } = await render({ operator });

      expect(fixture.componentInstance.voiceOffered()).toBe(false);
      expect(mic(fixture)).toBeNull();
    });
  });

  /**
   * Plan 0038 section 5 shipped this strip's markup with no stylesheet and no way to
   * tell its two kinds of message apart, so a failure and a confirmation drew as the
   * same run of unstyled text floating above a pinned composer.
   *
   * jsdom has no layout, so the sharing of one surface is asserted as the structure
   * that produces it: the strip and the composer are in the same pinned container,
   * and since velista 0189 that container is in the head block, the column's first
   * rows, and the only sticky rule on the page.
   */
  describe('the voice strip shares the composer container', () => {
    it('puts the strip and the field in one dock, the strip under the field', async () => {
      const { fixture } = await render();
      fixture.componentInstance.onRecordingFailed();
      fixture.detectChanges();

      const dock = query(fixture, '.composer-dock');
      const strip = query(fixture, '.voice-strip');

      expect(dock).not.toBeNull();
      expect(strip).not.toBeNull();
      expect(dock?.contains(strip)).toBe(true);
      expect(dock?.querySelector('lib-line-composer')).not.toBeNull();
      // Under the field (decision E), which is what "after the composer" means in
      // markup.
      const composer = dock?.querySelector('lib-line-composer') as Node;
      const relation = strip?.compareDocumentPosition(composer) ?? 0;

      expect(relation & Node.DOCUMENT_POSITION_PRECEDING).not.toBe(0);

      // The head block holds the header and the dock, as the column's first rows.
      const top = query(fixture, 'main.page > .page-top');
      expect(top?.querySelector('lib-list-header')).not.toBeNull();
      expect(top?.contains(dock)).toBe(true);
      const header = top?.querySelector('lib-list-header') as Node;
      expect(
        header.compareDocumentPosition(dock as Node) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).not.toBe(0);

      // Only the field is pinned: the head block draws no box, so the dock's sticky
      // pin holds for the whole column, and the dock has its own ground and room
      // under it so the rows do not run into its edge.
      const css = readFileSync(
        join(__dirname, 'list-page.scss'),
        'utf8'
      ).replace(/\/\/.*$/gm, '');
      expect(css).toMatch(/\.page-top\s*\{[^}]*display:\s*contents/);
      expect(css).toMatch(/\.composer-dock\s*\{[^}]*position:\s*sticky/);
      expect(css).toMatch(/\.composer-dock\s*\{[^}]*padding:/);
      expect(css).toMatch(/\.composer-dock\s*\{[^}]*background:/);
      expect(css.match(/position:\s*sticky/g)).toHaveLength(1);
    });

    it('draws no progress, no To buy heading and no reorder action (velista 0189)', async () => {
      const { fixture } = await render({
        permissions: ADMIN,
        lines: [line('ln-1'), line('ln-2', { quantity: 0 })],
      });

      expect(query(fixture, '.progress-line')).toBeNull();
      expect(query(fixture, '.progress')).toBeNull();
      expect(query(fixture, 'lib-to-buy-heading')).toBeNull();
      expect(query(fixture, '.grip-handle')).toBeNull();
      expect(query(fixture, '.reorder-done')).toBeNull();
      expect(rows(fixture).length).toBeGreaterThan(0);
    });

    it('colours a failure, so it is not read as a confirmation', async () => {
      const { fixture } = await render();
      fixture.componentInstance.onRecordingFailed();
      fixture.detectChanges();

      expect(fixture.componentInstance.voiceStrip()?.failed).toBe(true);
      expect(query(fixture, '.voice-strip')?.classList).toContain('failed');
    });

    it('plays a sound the moment a recording leaves the device', async () => {
      // The eyes are the sense that is busy: somebody holding a fridge door open is
      // looking into it, and the microphone no longer closes to mark the moment.
      const { fixture, tone } = await render();

      expect(tone.play).not.toHaveBeenCalled();

      await fixture.componentInstance.addAloud({
        blob: new Blob(['audio'], { type: 'audio/webm' }),
        mimeType: 'audio/webm',
        durationSeconds: 3,
      });

      expect(tone.play).toHaveBeenCalledTimes(1);
    });

    it('says why the assistant could not answer, rather than only that it did not', async () => {
      // A cluster with no model provider answers 501 for ever. The strip used to say
      // "That did not send", which describes a network and not a deployment.
      const { fixture } = await render();
      jest
        .spyOn(TestBed.inject(ASSISTANT_SERVICE), 'askAboutList')
        .mockRejectedValue(
          new GatewayError({
            code: 'not_configured',
            status: 501,
            correlationId: 'cid-1',
          })
        );

      await fixture.componentInstance.addAloud({
        blob: new Blob(['audio'], { type: 'audio/webm' }),
        mimeType: 'audio/webm',
        durationSeconds: 3,
      });

      expect(fixture.componentInstance.voiceStrip()).toMatchObject({
        messageKey: 'list.add.voiceUnavailable',
        failed: true,
      });
    });

    it('does not claim nothing was added when it cannot know', async () => {
      // The duplicate. A proxy gives up on a turn that is still running, the assistant
      // finishes and writes the lines seconds later, and somebody who was told nothing
      // happened says it again.
      const { fixture } = await render();
      jest
        .spyOn(TestBed.inject(ASSISTANT_SERVICE), 'askAboutList')
        .mockRejectedValue(
          new GatewayError({
            code: 'internal',
            status: 504,
            correlationId: 'cid-1',
          })
        );

      await fixture.componentInstance.addAloud({
        blob: new Blob(['audio'], { type: 'audio/webm' }),
        mimeType: 'audio/webm',
        durationSeconds: 3,
      });

      expect(fixture.componentInstance.voiceStrip()).toMatchObject({
        messageKey: 'list.add.voiceUnsure',
        failed: true,
      });
    });

    it('leaves a confirmation quiet', async () => {
      // The other half of the same rule: a confirmation that shouts is one people
      // learn to dismiss unread.
      const { fixture } = await render();
      fixture.componentInstance.voiceStrip.set({
        heard: 'add olives',
        reply: 'Added olives.',
        messageKey: null,
        failed: false,
      });
      fixture.detectChanges();

      expect(query(fixture, '.voice-strip')?.classList).not.toContain('failed');
    });
  });

  /**
   * Velista `0079`, sections 5 and 7: a recording takes seconds to work out, and the
   * screen says so and holds the composer for all of them.
   */
  describe('while the assistant works out a recording', () => {
    type Reply = Awaited<ReturnType<AssistantServiceI['askAboutList']>>;

    const RECORDING = {
      blob: new Blob(['audio'], { type: 'audio/webm' }),
      mimeType: 'audio/webm',
      durationSeconds: 3,
    };

    /** Hold the assistant's answer until the test hands it over. */
    function holdTheAnswer(): (reply: Reply) => void {
      let answer: (reply: Reply) => void = () => undefined;
      jest
        .spyOn(TestBed.inject(ASSISTANT_SERVICE), 'askAboutList')
        .mockReturnValue(
          new Promise<Reply>((resolve) => {
            answer = resolve;
          })
        );
      return (reply) => answer(reply);
    }

    const HEARD = { heard: 'add olives', text: 'Added olives.' } as Reply;

    it('says it is working until the reply lands, then shows the reply', async () => {
      const { fixture } = await render();
      const answer = holdTheAnswer();

      const sent = fixture.componentInstance.addAloud(RECORDING);
      fixture.detectChanges();

      expect(fixture.componentInstance.voiceStrip()).toMatchObject({
        messageKey: 'list.add.working',
        failed: false,
        working: true,
      });
      const working = query(fixture, '.voice-strip .voice-working');
      expect(working?.textContent).toContain('list.add.working');
      expect(working?.querySelector('lib-spinner-icon')).not.toBeNull();
      // Inside the strip's own polite region, so the reply replacing it is announced.
      expect(query(fixture, '.voice-strip')?.getAttribute('aria-live')).toBe(
        'polite'
      );

      answer(HEARD);
      await sent;
      fixture.detectChanges();

      expect(query(fixture, '.voice-working')).toBeNull();
      expect(query(fixture, '.voice-reply')?.textContent).toContain(
        'Added olives.'
      );
    });

    it('stays busy when a typed add lands while a recording is still out', async () => {
      const { fixture } = await render();
      const page = fixture.componentInstance;
      const answer = holdTheAnswer();

      const spoken = page.addAloud(RECORDING);
      await page.add({ content: 'Olives', quantity: 1 });
      fixture.detectChanges();

      expect(page.composerBusy()).toBe(true);
      expect(
        fixture.debugElement
          .query(By.directive(LineComposer))
          .componentInstance.busy()
      ).toBe(true);

      answer(HEARD);
      await spoken;

      expect(page.composerBusy()).toBe(false);
    });
  });

  describe('rule L2: the lines never wait for the name', () => {
    it('issues both requests without ordering between them', async () => {
      // Two independent calls. `GET /v1/lists/:id/lines` needs only the list id, while
      // naming the list means paging the zone's lists. Sequencing them would make
      // somebody in an aisle wait for a heading before seeing what to buy.
      const { lines, lists } = await render({ lists: [] });

      expect(lines.loadCount()).toBeGreaterThan(0);
      // Either kind of read: this page loads a cold zone and refreshes a warm one, and
      // which one it chose is not what this test is about.
      expect(lists.readCount()).toBeGreaterThan(0);
    });

    it('renders the lines on a cold arrival, before the name exists', async () => {
      // A cold arrival is a zone whose lists have not arrived yet, which is not the
      // same as a zone whose lists arrived without this one in them. The second is
      // access being withdrawn and is asserted below.
      const { fixture } = await render({ lists: [], listsState: 'idle' });

      expect(query(fixture, 'lib-line-list')).not.toBeNull();
    });

    it('does not call the page gone before it has read the zone’s lists', async () => {
      // The cache is not evidence until this visit refreshed it: absence from a stale
      // cache and absence because access was withdrawn look identical.
      const { fixture } = await render({ lists: [], listsState: 'idle' });

      expect(fixture.nativeElement.textContent).not.toContain('list.gone');
    });

    it('calls the page gone once the lists came back without it', async () => {
      const { fixture } = await render({ lists: [], listsState: 'loaded' });

      expect(fixture.nativeElement.textContent).toContain(
        'list.error.notAvailable'
      );
    });

    it('shows the name on the first frame when it was cached', async () => {
      const { fixture } = await render();

      expect(fixture.nativeElement.textContent).toContain('Weekly shop');
    });
  });

  describe('the comment badge on a cold load (velista 0158, item 6)', () => {
    it('draws the count the lines read carries', async () => {
      // The real store over a read that counts, which is what a reload is: no
      // comment page loaded and no event watched, and the badge still shows.
      const { fixture } = await render({
        lineRead: [
          line('ln-1', { commentCount: 2 }),
          line('ln-2', { position: 2, commentCount: null }),
        ],
      });
      await fixture.whenStable();
      fixture.detectChanges();

      const badges = fixture.debugElement.queryAll(By.css('.comment-count'));
      expect(badges).toHaveLength(1);
      // The glyph's stub reads as text in a spec, so the number is matched at the end.
      expect(badges[0].nativeElement.textContent.trim()).toMatch(/(^|\s)2$/);
    });
  });

  /**
   * Velista `0130`. The page drew a grey block where the name would be and changed
   * height when the list arrived. The header is `PageHeader` now, outside the scroller
   * and in every state, and what a cold arrival shows is the word for the kind of page.
   */
  describe('the one page header (velista 0130)', () => {
    it('titles a cold arrival List, and then with the name, in the same h1', async () => {
      const { fixture, lists } = await render({
        lists: [],
        listsState: 'idle',
      });

      const title = query(fixture, 'lib-page-header h1');
      expect(title?.textContent?.trim()).toBe('list.header.title');
      // No grey block standing in for the name, anywhere on the page.
      expect(query(fixture, '.name-skeleton')).toBeNull();

      lists.set([list()]);
      lists.setState('loaded');
      fixture.detectChanges();

      // The same element with different words in it, which is what keeps the header
      // the size it was.
      expect(query(fixture, 'lib-page-header h1')).toBe(title);
      expect(title?.textContent?.trim()).toBe('Weekly shop');
    });

    it('is the only h1 and the only header element, and sits before the scroller', async () => {
      const { fixture } = await render();
      const host = fixture.nativeElement as HTMLElement;

      expect(host.querySelectorAll('h1')).toHaveLength(1);
      expect(host.querySelectorAll('header')).toHaveLength(1);
      expect(query(fixture, 'main lib-page-header')).toBeNull();
      // The head block is the scroller's first rows (velista 0189).
      const next = query(fixture, 'lib-page-header')?.nextElementSibling;
      expect(next?.matches('main.page')).toBe(true);
    });

    it('goes back through the page, by the name the back button always had', async () => {
      const { fixture, router } = await render();

      backControl(fixture)?.click();
      await fixture.whenStable();

      expect(router.navigateByUrl).toHaveBeenCalledWith(
        `/velista/en/zones/${ZONE_ID}`,
        { replaceUrl: true }
      );
    });

    it('is drawn while the lines load, with the name when it is cached', async () => {
      const { fixture } = await render({ linesState: 'loading' });

      expect(query(fixture, 'lib-page-header h1')?.textContent?.trim()).toBe(
        'Weekly shop'
      );
      expect(backControl(fixture)).not.toBeNull();
      // Nothing to filter yet, and nothing said about what the caller may manage.
      expect(filterAction(fixture)).toBeNull();
      expect(settingsAction(fixture)).toBeNull();
    });

    it('is drawn on a list that is gone, with no actions, above the body’s own way out', async () => {
      const { fixture } = await render({ lists: [], listsState: 'loaded' });

      expect(query(fixture, 'lib-page-header h1')?.textContent?.trim()).toBe(
        'list.header.title'
      );
      expect(backControl(fixture)).not.toBeNull();
      expect(filterAction(fixture)).toBeNull();
      expect(settingsAction(fixture)).toBeNull();
      expect(query(fixture, 'main .state-action')?.textContent?.trim()).toBe(
        'list.header.back'
      );
    });

    it('is drawn when the lines could not be read', async () => {
      const { fixture, lines } = await render();

      // The read failing on a retry, which reports through the same path as the first.
      lines.setState('failed', new Error('offline'));
      await fixture.componentInstance.retryLoad();
      fixture.detectChanges();

      expect(query(fixture, 'lib-error-state')).not.toBeNull();
      expect(query(fixture, 'lib-page-header h1')?.textContent?.trim()).toBe(
        'list.header.title'
      );
      expect(backControl(fixture)).not.toBeNull();
      expect(filterAction(fixture)).toBeNull();
      expect(settingsAction(fixture)).toBeNull();
    });

    it('puts the view button first, then the filter, then the settings (velista 0202)', async () => {
      const { fixture } = await render({ permissions: ADMIN });

      const actions = Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll(
          'lib-page-header button[libPageHeaderAction]'
        )
      );

      expect(actions).toEqual([
        viewAction(fixture),
        filterAction(fixture),
        settingsAction(fixture),
      ]);
      expect(
        viewAction(fixture)?.querySelector('lib-view-icon')
      ).not.toBeNull();
      expect(
        filterAction(fixture)?.querySelector('lib-filter-icon')
      ).not.toBeNull();
      expect(query(fixture, 'lib-list-tools')).toBeNull();
    });

    it('offers no filter on an empty list', async () => {
      const { fixture } = await render({ lines: [] });

      expect(filterAction(fixture)).toBeNull();
      // The settings are about the list and not about its lines.
      expect(settingsAction(fixture)).not.toBeNull();
    });

    it('opens the filter sheet and the settings sheet from the header', async () => {
      const { fixture, router } = await render({ permissions: ADMIN });

      filterAction(fixture)?.click();
      settingsAction(fixture)?.click();

      expect(router.navigate).toHaveBeenCalledTimes(2);
    });
  });

  /**
   * The reel's write, which replaced ticking off (velista plan 0043, section 4.1).
   *
   * What is asserted is the **delta**, because that is what the page is responsible
   * for passing on: the reel has already snapped, already waited out its idle beat and
   * already collapsed however many drags happened inside it into one number. A page
   * that sent two increments where the gesture produced one settled adjustment is a
   * defect a recorded end state would hide.
   */
  describe('moving a quantity', () => {
    it('sends the delta it was handed, once', async () => {
      const { fixture, lines } = await render({
        lines: [line('ln-1', { quantity: 2 })],
      });

      await fixture.componentInstance.changeQuantity({
        lineId: 'ln-1',
        delta: 3,
      });

      expect(lines.calls).toContainEqual({
        kind: 'quantity',
        lineId: 'ln-1',
        delta: 3,
      });
    });

    it('sends a negative delta the same way', async () => {
      const { fixture, lines } = await render({
        lines: [line('ln-1', { quantity: 4 })],
      });

      await fixture.componentInstance.changeQuantity({
        lineId: 'ln-1',
        delta: -4,
      });

      expect(lines.calls).toContainEqual({
        kind: 'quantity',
        lineId: 'ln-1',
        delta: -4,
      });
    });

    describe('a run of presses (velista 0188, section 4)', () => {
      const press = (from: number, to: number) => ({
        lineId: 'ln-1',
        step: { from, to, repeat: false },
      });
      const writes = (calls: readonly unknown[]) =>
        calls.filter((call) => (call as { kind?: string }).kind === 'quantity');

      afterEach(() => jest.useRealTimers());

      it('sends three presses as one write of 75 after the quiet beat', async () => {
        const { fixture, lines } = await render({
          lines: [line('ln-1', { quantity: 750, unit: 'GRAM' })],
        });
        jest.useFakeTimers();
        const page = fixture.componentInstance;

        page.stepQuantity(press(750, 775));
        page.stepQuantity(press(775, 800));
        page.stepQuantity(press(800, 825));
        jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS - 1);
        expect(writes(lines.calls)).toEqual([]);

        jest.advanceTimersByTime(1);
        expect(writes(lines.calls)).toEqual([
          { kind: 'quantity', lineId: 'ln-1', delta: 75, reportExtra: true },
        ]);
      });

      it('draws the run on the row while the stored line has not moved', async () => {
        const { fixture } = await render({
          lines: [line('ln-1', { quantity: 2 })],
        });
        jest.useFakeTimers();

        fixture.componentInstance.stepQuantity(press(2, 3));
        fixture.detectChanges();

        // The row's stepper: the composer's own comes first in the page since the
        // field moved to the top (velista 0189).
        const stepper = (fixture.nativeElement as HTMLElement).querySelector(
          'lib-line-row lib-quantity-stepper'
        );
        expect(stepper?.getAttribute('data-value')).toBe('3');
      });

      it('says nothing of its own after a write: the stepper says the amount', async () => {
        const { fixture } = await render({
          lines: [line('ln-1', { quantity: 2 })],
        });
        jest.useFakeTimers();

        fixture.componentInstance.stepQuantity(press(2, 3));
        jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
        await Promise.resolve();
        await Promise.resolve();

        expect(fixture.componentInstance.announcement()).toBe('');
      });

      it('writes its open run when the page goes away', async () => {
        const { fixture, lines } = await render({
          lines: [line('ln-1', { quantity: 2 })],
        });
        jest.useFakeTimers();

        fixture.componentInstance.stepQuantity(press(2, 3));
        fixture.componentInstance.stepQuantity(press(3, 4));
        fixture.destroy();

        expect(writes(lines.calls)).toEqual([
          { kind: 'quantity', lineId: 'ln-1', delta: 2 },
        ]);
      });

      it('writes a reel step at once, in one write (velista 0203)', async () => {
        const { fixture, lines } = await render({
          lines: [line('ln-1', { quantity: 950, unit: 'GRAM' })],
        });
        jest.useFakeTimers();

        fixture.componentInstance.reelQuantity({
          lineId: 'ln-1',
          step: { from: 950, to: 1100, repeat: false },
        });

        expect(writes(lines.calls)).toEqual([
          { kind: 'quantity', lineId: 'ln-1', delta: 150, reportExtra: true },
        ]);
        expect(fixture.componentInstance.quantityRuns.pending().size).toBe(0);
        jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
        expect(writes(lines.calls)).toHaveLength(1);
      });

      it('does not lock a row a reel took to 0: the reel has no trash (velista 0203)', async () => {
        const { fixture, lines } = await render({
          lines: [line('ln-1', { quantity: 3 })],
        });
        jest.useFakeTimers();

        fixture.componentInstance.reelQuantity({
          lineId: 'ln-1',
          step: { from: 3, to: 0, repeat: false },
        });

        expect(writes(lines.calls)).toEqual([
          { kind: 'quantity', lineId: 'ln-1', delta: -3 },
        ]);
        expect(fixture.componentInstance.clearing().size).toBe(0);
      });

      it('passes the reel of a compact row up to the page', async () => {
        const { fixture, lines } = await render({
          lines: [line('ln-1', { quantity: 2 })],
        });
        jest.useFakeTimers();
        const row = fixture.debugElement.query(By.directive(LineRow))
          .componentInstance as LineRow;

        row.quantityReeled.emit({
          lineId: 'ln-1',
          step: { from: 2, to: 5, repeat: false },
        });

        expect(writes(lines.calls)).toEqual([
          { kind: 'quantity', lineId: 'ln-1', delta: 3, reportExtra: true },
        ]);
      });

      it("writes the line's open run before its sheet opens", async () => {
        const { fixture, lines, router } = await render({
          lines: [line('ln-1', { quantity: 2 })],
        });
        jest.useFakeTimers();

        fixture.componentInstance.stepQuantity(press(2, 3));
        fixture.componentInstance.openLine('ln-1');

        // Sent at once, before the sheet reads the line, and not again after.
        expect(writes(lines.calls)).toEqual([
          { kind: 'quantity', lineId: 'ln-1', delta: 1, reportExtra: true },
        ]);
        expect(router.navigate).toHaveBeenCalledWith(
          ['sheet', 'lines', 'ln-1', 'detail'],
          expect.anything()
        );
        jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
        expect(writes(lines.calls)).toHaveLength(1);
      });

      it('writes the trash at once, with every press of the run before it (velista 0199)', async () => {
        const { fixture, lines } = await render({
          lines: [line('ln-1', { quantity: 3 })],
        });
        jest.useFakeTimers();
        const page = fixture.componentInstance;

        page.stepQuantity(press(3, 2));
        page.stepQuantity(press(2, 1));
        expect(writes(lines.calls)).toEqual([]);

        // The trash: the press from 1 to 0. Written in the same task, no beat.
        page.stepQuantity(press(1, 0));
        expect(writes(lines.calls)).toEqual([
          { kind: 'quantity', lineId: 'ln-1', delta: -3 },
        ]);

        jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
        expect(writes(lines.calls)).toHaveLength(1);
      });

      it('waits the quiet beat for a press to 1 (velista 0199)', async () => {
        const { fixture, lines } = await render({
          lines: [line('ln-1', { quantity: 2 })],
        });
        jest.useFakeTimers();

        fixture.componentInstance.stepQuantity(press(2, 1));
        expect(writes(lines.calls)).toEqual([]);

        jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
        expect(writes(lines.calls)).toEqual([
          { kind: 'quantity', lineId: 'ln-1', delta: -1 },
        ]);
      });
    });

    describe('the trash locks the row until its write answers (velista 0199)', () => {
      const trash = (lineId: string, from = 1) => ({
        lineId,
        step: { from, to: 0, repeat: false },
      });
      const LINES = [
        line('ln-1', { quantity: 2, position: 1 }),
        line('ln-2', { content: 'Bananas', quantity: 1, position: 2 }),
        line('ln-3', { quantity: 3, position: 3 }),
      ];
      const rowOf = (fixture: ComponentFixture<ListPage>, id: string) =>
        (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
          `li.line[data-line-id="${id}"]`
        );
      const turns = async () => {
        for (let turn = 0; turn < 20; turn += 1) {
          await Promise.resolve();
        }
      };

      /**
       * The real `LineStore` over a service whose quantity writes are held until the
       * spec answers them: the store patches the amount before the request goes out,
       * and snaps it back with the failed note when the request fails.
       */
      const three = async () => {
        const sent: { lineId: string; delta: number }[] = [];
        let answer: (ok: boolean) => void = () => undefined;
        const answered = new Promise<boolean>((resolve) => (answer = resolve));
        const rendered = await render({
          lineRead: LINES,
          lineWrites: {
            addQuantity: async (lineId, delta) => {
              sent.push({ lineId, delta });
              const held = LINES.find((one) => one.id === lineId) as Line;
              if (!(await answered)) {
                throw new Error('offline');
              }
              return {
                ...held,
                quantity: held.quantity + delta,
                version: held.version + 1,
              };
            },
          },
        });
        await rendered.fixture.whenStable();
        rendered.fixture.detectChanges();
        return {
          ...rendered,
          sent,
          release: () => answer(true),
          fail: () => answer(false),
        };
      };

      afterEach(() => jest.useRealTimers());

      it('keeps the row drawn in To buy at 0, locked, while the write is out', async () => {
        const { fixture, sent, release } = await three();
        jest.useFakeTimers();
        const page = fixture.componentInstance;

        page.stepQuantity(trash('ln-2'));
        fixture.detectChanges();

        // Sent in the press's own task: the trash never waits the quiet beat.
        expect(sent).toEqual([{ lineId: 'ln-2', delta: -1 }]);
        expect(page.clearing().has('ln-2')).toBe(true);
        expect(page.drawnLines().map((row) => row.id)).toEqual([
          'ln-1',
          'ln-2',
          'ln-3',
        ]);
        const row = rowOf(fixture, 'ln-2')?.querySelector<HTMLElement>('.row');
        expect(row?.classList).toContain('clearing');
        expect(row?.getAttribute('aria-busy')).toBe('true');
        expect(row?.getAttribute('aria-disabled')).toBe('true');
        expect(
          rowOf(fixture, 'ln-2')
            ?.querySelector('lib-quantity-stepper')
            ?.getAttribute('data-value')
        ).toBe('0');
        expect(page.announcement()).toBe('');

        release();
        await turns();
      });

      it('ignores a second press on the locked row', async () => {
        const { fixture, sent, release } = await three();
        jest.useFakeTimers();
        const page = fixture.componentInstance;

        page.stepQuantity(trash('ln-2'));
        fixture.detectChanges();
        rowOf(fixture, 'ln-2')
          ?.querySelector<HTMLElement>('.step.plus')
          ?.click();
        page.stepQuantity({
          lineId: 'ln-2',
          step: { from: 0, to: 1, repeat: false },
        });
        jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);

        expect(sent).toEqual([{ lineId: 'ln-2', delta: -1 }]);
        release();
        await turns();
      });

      it('hides the row after the answer and moves focus to the next row', async () => {
        const { fixture, release } = await three();
        jest.useFakeTimers();
        rowOf(fixture, 'ln-2')
          ?.querySelector<HTMLElement>('.step.minus')
          ?.focus();

        fixture.componentInstance.stepQuantity(trash('ln-2'));
        fixture.detectChanges();
        expect(rowOf(fixture, 'ln-2')).not.toBeNull();

        release();
        await turns();
        fixture.detectChanges();
        fixture.detectChanges();

        expect(fixture.componentInstance.clearing().size).toBe(0);
        expect(rowOf(fixture, 'ln-2')).toBeNull();
        expect(document.activeElement).toBe(
          rowOf(fixture, 'ln-3')?.querySelector('.step.minus')
        );
        expect(fixture.componentInstance.announcement()).toBe(
          'list.line.hiddenAtZero'
        );
      });

      it('draws the row back at its stored amount, unlocked, when the write failed', async () => {
        const { fixture, fail } = await three();
        jest.useFakeTimers();

        fixture.componentInstance.stepQuantity(trash('ln-2'));
        fixture.detectChanges();

        fail();
        await turns();
        fixture.detectChanges();

        expect(fixture.componentInstance.clearing().size).toBe(0);
        const row = rowOf(fixture, 'ln-2')?.querySelector<HTMLElement>('.row');
        expect(row?.classList).not.toContain('clearing');
        expect(row?.getAttribute('aria-disabled')).toBeNull();
        expect(
          rowOf(fixture, 'ln-2')
            ?.querySelector('lib-quantity-stepper')
            ?.getAttribute('data-value')
        ).toBe('1');
        expect(
          rowOf(fixture, 'ln-2')?.querySelector('.notice.failed')
        ).not.toBeNull();
        expect(fixture.componentInstance.announcement()).toBe('');
      });

      it('locks the row in a search too, and leaves it drawn at 0 after the answer', async () => {
        const { fixture, release } = await three();
        const page = fixture.componentInstance;
        page.onComposerQuery('banan');
        fixture.detectChanges();
        jest.useFakeTimers();

        page.stepQuantity(trash('ln-2'));
        fixture.detectChanges();
        expect(
          rowOf(fixture, 'ln-2')?.querySelector('.row')?.classList
        ).toContain('clearing');

        release();
        await turns();
        fixture.detectChanges();

        expect(page.clearing().size).toBe(0);
        expect(page.drawnLines().map((row) => [row.id, row.quantity])).toEqual([
          ['ln-2', 0],
        ]);
        expect(
          rowOf(fixture, 'ln-2')?.querySelector('.row')?.classList
        ).not.toContain('clearing');
        expect(page.announcement()).toBe('');
      });

      describe('the lock has a ceiling (the owner, 2026-11-23)', () => {
        const stepperValue = (
          fixture: ComponentFixture<ListPage>,
          id = 'ln-2'
        ) =>
          rowOf(fixture, id)
            ?.querySelector('lib-quantity-stepper')
            ?.getAttribute('data-value');
        const rowEl = (fixture: ComponentFixture<ListPage>, id = 'ln-2') =>
          rowOf(fixture, id)?.querySelector<HTMLElement>('.row');
        const locked = (fixture: ComponentFixture<ListPage>, id = 'ln-2') =>
          rowEl(fixture, id)?.classList.contains('clearing');

        /**
         * The real `LineStore` over a server that answers each quantity write when the
         * spec says so, in the order the spec says: a write that succeeds applies its
         * delta to the server's line and moves its version by one.
         */
        const held = async () => {
          const server = new Map(
            LINES.map((one) => [one.id, { ...one }] as const)
          );
          const calls: {
            lineId: string;
            delta: number;
            answer: (ok: boolean) => void;
          }[] = [];
          const rendered = await render({
            lineRead: LINES,
            lineWrites: {
              addQuantity: async (lineId, delta) => {
                let answer: (ok: boolean) => void = () => undefined;
                const answered = new Promise<boolean>(
                  (resolve) => (answer = resolve)
                );
                calls.push({ lineId, delta, answer });
                if (!(await answered)) {
                  throw new Error('offline');
                }
                const now = server.get(lineId) as Line;
                const next = {
                  ...now,
                  quantity: Math.max(0, now.quantity + delta),
                  version: now.version + 1,
                };
                server.set(lineId, next);
                return next;
              },
            },
          });
          await rendered.fixture.whenStable();
          rendered.fixture.detectChanges();
          return {
            ...rendered,
            sent: () => calls.map(({ lineId, delta }) => ({ lineId, delta })),
            release: (index: number, ok: boolean) => calls[index].answer(ok),
            answer: async (index: number, ok: boolean) => {
              calls[index].answer(ok);
              await turns();
              rendered.fixture.detectChanges();
              rendered.fixture.detectChanges();
            },
          };
        };

        const pastCeiling = (fixture: ComponentFixture<ListPage>) => {
          jest.advanceTimersByTime(QUANTITY_CLEAR_LOCK_MAX_MS);
          fixture.detectChanges();
        };

        it('is two minutes', () => {
          expect(QUANTITY_CLEAR_LOCK_MAX_MS).toBe(120_000);
        });

        it('keeps the row locked until the ceiling', async () => {
          const { fixture, answer } = await held();
          jest.useFakeTimers();

          fixture.componentInstance.stepQuantity(trash('ln-2'));
          jest.advanceTimersByTime(QUANTITY_CLEAR_LOCK_MAX_MS - 1);
          fixture.detectChanges();

          expect(locked(fixture)).toBe(true);
          expect(rowEl(fixture)?.getAttribute('aria-disabled')).toBe('true');
          await answer(0, true);
        });

        it('ends the lock at the ceiling and keeps the row drawn at 0 in its place, with no notice', async () => {
          const { fixture, sent, answer } = await held();
          jest.useFakeTimers();
          const page = fixture.componentInstance;

          page.stepQuantity(trash('ln-2'));
          pastCeiling(fixture);

          expect(page.clearing().size).toBe(0);
          expect(locked(fixture)).toBe(false);
          expect(rowEl(fixture)?.getAttribute('aria-disabled')).toBeNull();
          // Still saving, because the write is still out.
          expect(rowEl(fixture)?.getAttribute('aria-busy')).toBe('true');
          expect(stepperValue(fixture)).toBe('0');
          expect(page.drawnLines().map((row) => row.id)).toEqual([
            'ln-1',
            'ln-2',
            'ln-3',
          ]);
          expect(rowOf(fixture, 'ln-2')?.querySelector('.notice')).toBeNull();
          // The request is not cancelled, and nothing else is sent.
          expect(sent()).toEqual([{ lineId: 'ln-2', delta: -1 }]);
          await answer(0, true);
        });

        it('takes a plus after the ceiling as an ordinary step from 0', async () => {
          const { fixture, sent, answer } = await held();
          jest.useFakeTimers();
          const page = fixture.componentInstance;

          page.stepQuantity(trash('ln-2'));
          pastCeiling(fixture);
          page.stepQuantity({
            lineId: 'ln-2',
            step: { from: 0, to: 1, repeat: false },
          });
          fixture.detectChanges();
          expect(stepperValue(fixture)).toBe('1');

          jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
          fixture.detectChanges();

          expect(stepperValue(fixture)).toBe('1');
          expect(sent()).toEqual([
            { lineId: 'ln-2', delta: -1 },
            { lineId: 'ln-2', delta: 1 },
          ]);
          await answer(0, true);
          await answer(1, true);
        });

        it('hides the row on a late success and leaves focus where the person is', async () => {
          const { fixture, answer } = await held();
          jest.useFakeTimers();
          const page = fixture.componentInstance;
          rowOf(fixture, 'ln-2')
            ?.querySelector<HTMLElement>('.step.minus')
            ?.focus();

          page.stepQuantity(trash('ln-2'));
          pastCeiling(fixture);
          const elsewhere = rowOf(fixture, 'ln-1')?.querySelector<HTMLElement>(
            '.step.plus'
          );
          elsewhere?.focus();

          await answer(0, true);

          expect(rowOf(fixture, 'ln-2')).toBeNull();
          expect(page.drawnLines().map((row) => row.id)).toEqual([
            'ln-1',
            'ln-3',
          ]);
          expect(document.activeElement).toBe(elsewhere);
        });

        it('applies a late success after a raise as the store applies two writes in flight', async () => {
          const { fixture, answer } = await held();
          jest.useFakeTimers();
          const page = fixture.componentInstance;

          page.stepQuantity(trash('ln-2'));
          pastCeiling(fixture);
          page.stepQuantity({
            lineId: 'ln-2',
            step: { from: 0, to: 1, repeat: false },
          });
          jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
          fixture.detectChanges();

          // The trash's answer lands first. The two writes share the store's one
          // overlay for the line's quantity, so this answer drops the raise's overlay
          // and draws the server's 0 until the raise answers. That is the store's
          // handling of any two writes of one line in flight, not this page's.
          await answer(0, true);
          expect(rowOf(fixture, 'ln-2')).toBeNull();

          // The raise was sent against the version the line had before the trash
          // answered, so the server's line is two versions on and the store reports
          // it as overwritten, at the amount the person raised it to.
          await answer(1, true);
          expect(stepperValue(fixture)).toBe('1');
          expect(
            rowOf(fixture, 'ln-2')?.querySelector('.notice.overwritten')
          ).not.toBeNull();
        });

        it("shows the store's own failed notice on a late failure", async () => {
          const { fixture, answer } = await held();
          jest.useFakeTimers();
          const page = fixture.componentInstance;

          page.stepQuantity(trash('ln-2'));
          pastCeiling(fixture);
          await answer(0, false);

          expect(locked(fixture)).toBe(false);
          expect(stepperValue(fixture)).toBe('1');
          expect(
            rowOf(fixture, 'ln-2')?.querySelector('.notice.failed')
          ).not.toBeNull();
          expect(page.announcement()).toBe('');
        });

        it('keeps two lines being cleared apart', async () => {
          const { fixture, answer } = await held();
          jest.useFakeTimers();
          const page = fixture.componentInstance;

          page.stepQuantity(trash('ln-2'));
          jest.advanceTimersByTime(QUANTITY_CLEAR_LOCK_MAX_MS / 2);
          page.stepQuantity(trash('ln-1', 2));
          jest.advanceTimersByTime(QUANTITY_CLEAR_LOCK_MAX_MS / 2);
          fixture.detectChanges();
          expect(locked(fixture, 'ln-2')).toBe(false);
          expect(locked(fixture, 'ln-1')).toBe(true);

          await answer(0, true);
          expect(rowOf(fixture, 'ln-2')).toBeNull();
          expect(locked(fixture, 'ln-1')).toBe(true);

          pastCeiling(fixture);
          expect(locked(fixture, 'ln-1')).toBe(false);
          expect(stepperValue(fixture, 'ln-1')).toBe('0');
          await answer(1, true);
          expect(rowOf(fixture, 'ln-1')).toBeNull();
        });

        it('clears the timer when the write answers before the ceiling', async () => {
          const { fixture, answer } = await held();
          jest.useFakeTimers();
          const page = fixture.componentInstance;

          page.stepQuantity(trash('ln-2'));
          expect(page['_locks'].has('ln-2')).toBe(true);
          await answer(0, true);

          expect(page['_locks'].size).toBe(0);
          pastCeiling(fixture);
          expect(page.clearing().size).toBe(0);
          expect(page['_lingering']().size).toBe(0);
          expect(rowOf(fixture, 'ln-2')).toBeNull();
        });

        it('lets no answer of an older trash touch a newer one', async () => {
          const { fixture, answer } = await held();
          jest.useFakeTimers();
          const page = fixture.componentInstance;

          page.stepQuantity(trash('ln-2'));
          pastCeiling(fixture);
          page.stepQuantity({
            lineId: 'ln-2',
            step: { from: 0, to: 1, repeat: false },
          });
          jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
          await answer(1, true);
          page.stepQuantity(trash('ln-2'));
          fixture.detectChanges();
          expect(locked(fixture)).toBe(true);

          // The first trash answers late, while the second is still out.
          await answer(0, true);
          expect(page.clearing().has('ln-2')).toBe(true);
          expect(page['_locks'].has('ln-2')).toBe(true);

          await answer(2, true);
          expect(page.clearing().size).toBe(0);
          expect(page['_lingering']().size).toBe(0);
          expect(page['_locks'].size).toBe(0);
        });

        it('only ends the lock in a search', async () => {
          const { fixture, answer } = await held();
          const page = fixture.componentInstance;
          page.onComposerQuery('banan');
          fixture.detectChanges();
          jest.useFakeTimers();

          page.stepQuantity(trash('ln-2'));
          pastCeiling(fixture);

          expect(locked(fixture)).toBe(false);
          expect(
            page.drawnLines().map((row) => [row.id, row.quantity])
          ).toEqual([['ln-2', 0]]);
          await answer(0, true);
          expect(
            page.drawnLines().map((row) => [row.id, row.quantity])
          ).toEqual([['ln-2', 0]]);
        });

        it('clears the timer when the page goes away', async () => {
          const { fixture, release } = await held();
          jest.useFakeTimers();

          const page = fixture.componentInstance;
          page.stepQuantity(trash('ln-2'));
          expect(page['_locks'].has('ln-2')).toBe(true);
          fixture.destroy();

          expect(page['_locks'].size).toBe(0);
          // Past the ceiling, nothing fires on the page that went away.
          jest.advanceTimersByTime(QUANTITY_CLEAR_LOCK_MAX_MS);
          expect(page['_lingering']().size).toBe(0);
          release(0, true);
          await turns();
        });
      });
    });

    describe('a line lowered to 0 is hidden (velista 0192)', () => {
      const lower = (lineId: string, from: number) => ({
        lineId,
        step: { from, to: 0, repeat: false },
      });
      const three = () =>
        render({
          lines: [
            line('ln-1', { quantity: 2, position: 1 }),
            line('ln-2', { content: 'Bananas', quantity: 1, position: 2 }),
            line('ln-3', { quantity: 3, position: 3 }),
          ],
        });
      const rowOf = (fixture: ComponentFixture<ListPage>, id: string) =>
        (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
          `li.line[data-line-id="${id}"]`
        );
      // The trash's write answers before its row is hidden (velista 0199), so the
      // answer is awaited too.
      const settle = async (fixture: ComponentFixture<ListPage>) => {
        await jest.advanceTimersByTimeAsync(QUANTITY_STEP_QUIET_MS);
        fixture.detectChanges();
        fixture.detectChanges();
      };

      afterEach(() => jest.useRealTimers());

      it('leaves the list with one write and nothing deleted, and says it once', async () => {
        const { fixture, lines } = await three();
        jest.useFakeTimers();

        fixture.componentInstance.stepQuantity(lower('ln-2', 1));
        await settle(fixture);

        expect(rowOf(fixture, 'ln-2')).toBeNull();
        expect(lines.calls).toEqual([
          { kind: 'quantity', lineId: 'ln-2', delta: -1 },
        ]);
        expect(lines.linesIn(LIST_ID).map((held) => held.id)).toContain('ln-2');
        expect(fixture.componentInstance.announcement()).toBe(
          'list.line.hiddenAtZero'
        );
      });

      it('moves focus to the same control of the next row', async () => {
        const { fixture } = await three();
        jest.useFakeTimers();
        rowOf(fixture, 'ln-2')
          ?.querySelector<HTMLElement>('.step.minus')
          ?.focus();

        fixture.componentInstance.stepQuantity(lower('ln-2', 1));
        await settle(fixture);

        expect(document.activeElement).toBe(
          rowOf(fixture, 'ln-3')?.querySelector('.step.minus')
        );
      });

      it('moves focus to the previous row when the last row left', async () => {
        const { fixture } = await three();
        jest.useFakeTimers();
        rowOf(fixture, 'ln-3')
          ?.querySelector<HTMLElement>('.step.minus')
          ?.focus();

        fixture.componentInstance.stepQuantity(lower('ln-3', 3));
        await settle(fixture);

        expect(document.activeElement).toBe(
          rowOf(fixture, 'ln-2')?.querySelector('.step.minus')
        );
      });

      it('moves focus to the heading when no row is left', async () => {
        const { fixture } = await render({
          lines: [line('ln-1', { quantity: 1 })],
        });
        jest.useFakeTimers();
        rowOf(fixture, 'ln-1')
          ?.querySelector<HTMLElement>('.step.minus')
          ?.focus();

        fixture.componentInstance.stepQuantity(lower('ln-1', 1));
        await settle(fixture);

        expect(document.activeElement).toBe(
          (fixture.nativeElement as HTMLElement).querySelector(
            'lib-page-header h1'
          )
        );
      });

      it('leaves focus alone when it was not in the row', async () => {
        const { fixture } = await three();
        jest.useFakeTimers();
        const other = rowOf(fixture, 'ln-1')?.querySelector<HTMLElement>(
          '.step.plus'
        );
        other?.focus();

        fixture.componentInstance.stepQuantity(lower('ln-2', 1));
        await settle(fixture);

        expect(document.activeElement).toBe(other);
      });

      it('writes an open run to 0 when the page goes away, and still tears the page down', async () => {
        const { fixture, lines, returns } = await three();
        jest.useFakeTimers();

        fixture.componentInstance.stepQuantity(lower('ln-2', 1));
        expect(() => fixture.destroy()).not.toThrow();

        expect(lines.calls).toEqual([
          { kind: 'quantity', lineId: 'ln-2', delta: -1 },
        ]);
        // The page's own teardown, which runs after the runs are written.
        expect(returns.keep).toHaveBeenCalled();
        expect(fixture.componentInstance.announcement()).toBe('');
      });

      /** The text of every polite region on the page, trimmed. */
      const politeRegions = (fixture: ComponentFixture<ListPage>) =>
        Array.from(
          (fixture.nativeElement as HTMLElement).querySelectorAll(
            '[aria-live="polite"]'
          )
        ).map((region) => region.textContent?.trim() ?? '');
      const region = (fixture: ComponentFixture<ListPage>) =>
        (fixture.nativeElement as HTMLElement)
          .querySelector('main > p.live')
          ?.textContent?.trim();

      /**
       * Lowers ln-2 to 0, raises it again through the search, and lowers it a second
       * time, so the same sentence waits for its gap in an emptied region.
       */
      const repeatWaiting = async (fixture: ComponentFixture<ListPage>) => {
        const page = fixture.componentInstance;
        page.stepQuantity(lower('ln-2', 1));
        await settle(fixture);
        expect(region(fixture)).toBe('list.line.hiddenAtZero');

        page.onComposerQuery('banan');
        fixture.detectChanges();
        page.stepQuantity({
          lineId: 'ln-2',
          step: { from: 0, to: 1, repeat: false },
        });
        jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
        page.onComposerQuery('');
        fixture.detectChanges();
        expect(rowOf(fixture, 'ln-2')).not.toBeNull();
        expect(page.announcement()).toBe('list.line.hiddenAtZero');

        page.stepQuantity(lower('ln-2', 1));
        // Emptied in the render that takes the row away and filled a moment later,
        // so a screen reader hears a change. The trash is written at once (velista
        // 0199): only its answer is awaited, and no timer runs.
        for (let turn = 0; turn < 10; turn += 1) {
          await Promise.resolve();
        }
        fixture.detectChanges();
        fixture.detectChanges();
        expect(region(fixture)).toBe('');
      };

      it('says the sentence again when the same line is lowered to 0 a second time', async () => {
        const { fixture } = await three();
        jest.useFakeTimers();

        await repeatWaiting(fixture);
        jest.advanceTimersByTime(1_000);
        fixture.detectChanges();
        expect(region(fixture)).toBe('list.line.hiddenAtZero');
      });

      it('drops the waiting repeat when the page goes away inside the gap', async () => {
        const { fixture } = await three();
        jest.useFakeTimers();

        await repeatWaiting(fixture);
        fixture.destroy();
        jest.advanceTimersByTime(1_000);

        expect(fixture.componentInstance.announcement()).toBe('');
      });

      it('drops the waiting repeat for a newer sentence inside the gap', async () => {
        const { fixture } = await three();
        jest.useFakeTimers();
        const page = fixture.componentInstance;
        page.stepQuantity(lower('ln-1', 2));
        await settle(fixture);
        expect(page.announcement()).toBe('list.line.hiddenAtZero');

        // Both runs are written on the same beat: the first is the same sentence
        // again and waits for its gap, the second is said at once.
        const set = jest.spyOn(page['_announcement'], 'set');
        page.stepQuantity(lower('ln-2', 1));
        page.stepQuantity(lower('ln-3', 3));
        await settle(fixture);
        const said = set.mock.calls.length;
        expect(page.announcement()).toBe('list.line.hiddenAtZero');

        jest.advanceTimersByTime(1_000);
        expect(set.mock.calls.length).toBe(said);
      });

      it('drops the waiting repeat when another message is said inside the gap', async () => {
        const { fixture, trips } = await three();
        jest.useFakeTimers();
        jest
          .spyOn(trips, 'loadMore')
          .mockResolvedValue({ state: 'failed', added: 0 } as never);
        const page = fixture.componentInstance;

        await repeatWaiting(fixture);
        await page.loadOlderTrips();
        expect(page.announcement()).toBe('list.trips.olderFailed');

        jest.advanceTimersByTime(1_000);
        fixture.detectChanges();
        expect(page.announcement()).toBe('list.trips.olderFailed');
        expect(region(fixture)).toBe('list.trips.olderFailed');
      });

      it('says the sentence when the last row a view setting left is lowered', async () => {
        const { fixture, view } = await render({
          lines: [line('ln-1', { content: 'Bananas', quantity: 1 })],
        });
        view.setOrder('alpha');
        fixture.detectChanges();
        // The region is there before anything is said, so its text is a change.
        expect(politeRegions(fixture)).toContain('');
        jest.useFakeTimers();

        fixture.componentInstance.stepQuantity(lower('ln-1', 1));
        await settle(fixture);

        expect(query(fixture, '.state-title')?.textContent?.trim()).toBe(
          'list.view.none'
        );
        expect(
          politeRegions(fixture).filter(
            (text) => text === 'list.line.hiddenAtZero'
          )
        ).toHaveLength(1);
      });

      describe('from the line sheet (velista 0192, owner ruling of 2026-11-16)', () => {
        /** The sheet's accepted save to 0, as the store and the sheet report it. */
        const savedToZero = (
          fixture: ComponentFixture<ListPage>,
          lines: FakeLineStore,
          lineId: string
        ) => {
          lines.set(
            lines
              .linesIn(LIST_ID)
              .map((held) =>
                held.id === lineId ? { ...held, quantity: 0, version: 2 } : held
              )
          );
          fixture.detectChanges();
          TestBed.inject(LineSheetEvents).lowered(lineId);
          fixture.detectChanges();
          fixture.detectChanges();
        };
        const closeSheet = (
          fixture: ComponentFixture<ListPage>,
          lineId: string
        ) => {
          (document.activeElement as HTMLElement | null)?.blur();
          TestBed.inject(LineSheetEvents).closed(lineId);
          fixture.detectChanges();
          fixture.detectChanges();
        };

        it('says the sentence once, and focus that went back to the gone row moves to the next row', async () => {
          const { fixture, lines } = await three();
          rowOf(fixture, 'ln-2')?.querySelector<HTMLElement>('.row')?.focus();
          fixture.componentInstance.openLine('ln-2');

          savedToZero(fixture, lines, 'ln-2');

          expect(rowOf(fixture, 'ln-2')).toBeNull();
          expect(fixture.componentInstance.announcement()).toBe(
            'list.line.hiddenAtZero'
          );
          expect(region(fixture)).toBe('list.line.hiddenAtZero');

          closeSheet(fixture, 'ln-2');
          expect(document.activeElement).toBe(
            rowOf(fixture, 'ln-3')?.querySelector('.row')
          );

          // Said once: the closing sheet says nothing more.
          expect(fixture.componentInstance.announcement()).toBe(
            'list.line.hiddenAtZero'
          );
        });

        it('moves focus to the previous row, else the heading, when no row follows', async () => {
          const { fixture, lines } = await render({
            lines: [line('ln-1', { quantity: 1 })],
          });
          rowOf(fixture, 'ln-1')?.querySelector<HTMLElement>('.row')?.focus();
          fixture.componentInstance.openLine('ln-1');

          savedToZero(fixture, lines, 'ln-1');
          closeSheet(fixture, 'ln-1');

          expect(document.activeElement).toBe(
            (fixture.nativeElement as HTMLElement).querySelector(
              'lib-page-header h1'
            )
          );
        });

        it('says nothing and moves no focus when the save did not lower the line', async () => {
          const { fixture } = await three();
          rowOf(fixture, 'ln-2')?.querySelector<HTMLElement>('.row')?.focus();
          fixture.componentInstance.openLine('ln-2');

          // A failed save tells the page nothing; the sheet just closes.
          closeSheet(fixture, 'ln-2');

          expect(fixture.componentInstance.announcement()).toBe('');
          expect(document.activeElement).toBe(document.body);
        });

        describe('the amount the sheet wrote as it closed (velista 0219)', () => {
          it('13. a failed write on a line at 0 shows the sentence with its name', async () => {
            const { fixture } = await render({
              lines: [line('ln-1', { content: 'Bananas', quantity: 0 })],
            });
            const translate = jest.spyOn(
              TestBed.inject(RokuTranslatorService),
              't'
            );
            const events = TestBed.inject(LineSheetEvents);
            fixture.componentInstance.openLine('ln-1');

            events.closing('ln-1');
            closeSheet(fixture, 'ln-1');
            events.closeWritten('ln-1', {
              state: 'failed',
              line: line('ln-1', { content: 'Bananas', quantity: 0 }),
              error: new NetworkError('c1', 'lines.write'),
            });
            fixture.detectChanges();

            expect(fixture.componentInstance.composerNotice()).toBe(
              'list.detail.notSavedOnClose'
            );
            expect(
              query(fixture, 'lib-line-composer .notice-text')?.textContent
            ).toBe('list.detail.notSavedOnClose');
            expect(translate).toHaveBeenCalledWith(
              'list.detail.notSavedOnClose',
              undefined,
              expect.anything(),
              { name: 'Bananas' }
            );
          });

          it('14. a write on close that lowers to 0 says it once and places the focus', async () => {
            const { fixture, lines } = await three();
            const events = TestBed.inject(LineSheetEvents);
            rowOf(fixture, 'ln-2')?.querySelector<HTMLElement>('.row')?.focus();
            fixture.componentInstance.openLine('ln-2');

            // The sheet goes first, its answer after: the order of a real close.
            events.closing('ln-2');
            lines.set(
              lines
                .linesIn(LIST_ID)
                .map((held) =>
                  held.id === 'ln-2'
                    ? { ...held, quantity: 0, version: 2 }
                    : held
                )
            );
            closeSheet(fixture, 'ln-2');
            expect(fixture.componentInstance.announcement()).toBe('');

            events.closeWritten('ln-2', { state: 'lowered' });
            fixture.detectChanges();
            fixture.detectChanges();

            expect(rowOf(fixture, 'ln-2')).toBeNull();
            expect(fixture.componentInstance.announcement()).toBe(
              'list.line.hiddenAtZero'
            );
            expect(
              politeRegions(fixture).filter(
                (text) => text === 'list.line.hiddenAtZero'
              )
            ).toHaveLength(1);
            expect(document.activeElement).toBe(
              rowOf(fixture, 'ln-3')?.querySelector('.row')
            );
          });
        });

        it('says nothing for a sheet opened from the search, whose row stays drawn', async () => {
          const { fixture, lines } = await three();
          const page = fixture.componentInstance;
          page.onComposerQuery('banan');
          fixture.detectChanges();
          page.openLine('ln-2');

          savedToZero(fixture, lines, 'ln-2');

          expect(rowOf(fixture, 'ln-2')).not.toBeNull();
          expect(page.announcement()).toBe('');
        });
      });

      it('says it through one polite region of its own, outside the lists', async () => {
        const { fixture } = await three();

        expect(
          (fixture.nativeElement as HTMLElement).querySelectorAll(
            'lib-line-list > [aria-live]'
          )
        ).toHaveLength(0);
        expect(region(fixture)).toBe('');
      });

      it('decides after the write when a unit correction held the step back', async () => {
        const { fixture, lines } = await three();
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => (release = resolve));
        const write = lines.addQuantity.bind(lines);
        jest
          .spyOn(lines, 'addQuantity')
          .mockImplementation(async (lineId, delta) => {
            await held;
            return write(lineId, delta);
          });
        jest.useFakeTimers();
        rowOf(fixture, 'ln-2')
          ?.querySelector<HTMLElement>('.step.minus')
          ?.focus();

        fixture.componentInstance.stepQuantity(lower('ln-2', 1));
        await settle(fixture);
        expect(rowOf(fixture, 'ln-2')).not.toBeNull();
        expect(fixture.componentInstance.announcement()).toBe('');

        release();
        for (let turn = 0; turn < 10; turn += 1) {
          await Promise.resolve();
        }
        fixture.detectChanges();
        fixture.detectChanges();

        expect(rowOf(fixture, 'ln-2')).toBeNull();
        expect(document.activeElement).toBe(
          rowOf(fixture, 'ln-3')?.querySelector('.step.minus')
        );
        expect(fixture.componentInstance.announcement()).toBe(
          'list.line.hiddenAtZero'
        );
      });

      it('says nothing and moves no focus for a line another device lowered', async () => {
        const { fixture, lines } = await three();
        const minus = rowOf(fixture, 'ln-2')?.querySelector<HTMLElement>(
          '.step.minus'
        );
        minus?.focus();

        lines.set(
          lines
            .linesIn(LIST_ID)
            .map((held) =>
              held.id === 'ln-2' ? { ...held, quantity: 0, version: 2 } : held
            )
        );
        fixture.detectChanges();
        await fixture.whenStable();

        expect(rowOf(fixture, 'ln-2')).toBeNull();
        expect(fixture.componentInstance.announcement()).toBe('');
      });

      it('is found by the search at 0, and stepping it up puts it back on the list', async () => {
        const { fixture } = await render({
          lines: [
            line('ln-1', { content: 'Bread', quantity: 2 }),
            line('ln-2', { content: 'Bananas', quantity: 0 }),
          ],
        });
        const page = fixture.componentInstance;
        expect(page.drawnLines().map((row) => row.id)).toEqual(['ln-1']);

        page.onComposerQuery('banan');
        fixture.detectChanges();
        expect(page.drawnLines().map((row) => [row.id, row.quantity])).toEqual([
          ['ln-2', 0],
        ]);

        jest.useFakeTimers();
        page.stepQuantity({
          lineId: 'ln-2',
          step: { from: 0, to: 1, repeat: false },
        });
        jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
        page.onComposerQuery('');
        fixture.detectChanges();

        // A raise from 0 joins the list again, so it is drawn first (velista 0223).
        expect(page.drawnLines().map((row) => row.id)).toEqual([
          'ln-2',
          'ln-1',
        ]);
        expect(page.announcement()).toBe('');
      });

      it('stays drawn in the search results at 0, and says nothing', async () => {
        const { fixture } = await render({
          lines: [line('ln-2', { content: 'Bananas', quantity: 1 })],
        });
        const page = fixture.componentInstance;
        page.onComposerQuery('banan');
        fixture.detectChanges();
        jest.useFakeTimers();

        page.stepQuantity(lower('ln-2', 1));
        await settle(fixture);

        expect(page.drawnLines().map((row) => [row.id, row.quantity])).toEqual([
          ['ln-2', 0],
        ]);
        expect(page.announcement()).toBe('');
      });
    });

    it('opens the line rather than repeating a write that failed', async () => {
      // The failed write was a delta this page no longer holds, and re-sending a
      // guessed one would move the number by an amount nobody asked for a second time.
      const { fixture, router } = await render();

      fixture.componentInstance.retry('ln-1');

      // The sheet, relative to the list page, exactly as every other sheet is opened.
      expect(router.navigate).toHaveBeenCalledWith(
        ['sheet', 'lines', 'ln-1', 'detail'],
        expect.anything()
      );
    });
  });

  // Plan 0030, section 5, and acceptance item 7. Rule L3 became the server's: a line is
  // created APPROVED when its author holds DECIDE (backend plan 0037, section 2), so the
  // work here is subtraction, and what is left to assert is that nothing follows the add.
  describe('adding a line', () => {
    it('adds, and never approves afterwards, for somebody who decides', async () => {
      const { fixture, lines } = await render({ permissions: ADMIN });

      await fixture.componentInstance.add({ content: 'Milk', quantity: 2 });

      expect(lines.calls).toEqual([
        {
          kind: 'add',
          content: 'Milk',
          quantity: 2,
          // Typed words say the page can ask which line (velista 0170).
          options: { askIfAmbiguous: true, reportExtra: true },
        },
      ]);
    });

    it('does not approve a writer’s line either', async () => {
      const { fixture, lines } = await render({ permissions: WRITER });

      await fixture.componentInstance.add({ content: 'Milk', quantity: 1 });

      expect(lines.calls).toEqual([
        {
          kind: 'add',
          content: 'Milk',
          quantity: 1,
          options: { askIfAmbiguous: true, reportExtra: true },
        },
      ]);
    });

    it('never approves anything on any frame, whatever came back', async () => {
      // The defect this removes is one frame wide: a row that arrived PENDING grew two
      // decision buttons and lost them again. There is no client-side approve left to
      // fire, whatever the response says.
      const { fixture, lines } = await render({ permissions: ADMIN });
      lines.setAddedApproval('PENDING');

      await fixture.componentInstance.add({ content: 'Milk', quantity: 1 });

      expect(lines.calls.some((call) => call.kind === 'approval')).toBe(false);
    });

    it('says nothing when the add itself fails', async () => {
      const { fixture, lines } = await render({ role: 'OWNER' });
      lines.setWriteOutcome('failed');

      await fixture.componentInstance.add({ content: 'Milk', quantity: 1 });

      expect(lines.calls).toEqual([
        {
          kind: 'add',
          content: 'Milk',
          quantity: 1,
          options: { askIfAmbiguous: true, reportExtra: true },
        },
      ]);
    });

    it('lets a card be asked about too, as typed words are (the ruling of 2026-11-16)', async () => {
      const { fixture, lines } = await render({ permissions: ADMIN });

      await fixture.componentInstance.add({
        content: 'Leche entera',
        quantity: 1,
        itemIds: ['item-a'],
        named: false,
      });

      expect(lines.calls).toEqual([
        {
          kind: 'add',
          content: 'Leche entera',
          quantity: 1,
          itemIds: ['item-a'],
          named: false,
          options: { askIfAmbiguous: true, reportExtra: true },
        },
      ]);
    });
  });

  /**
   * A typed name already on the list (velista `0170`, `0230`): a raise keeps its row
   * and marks it, and a name the server asks about asks which line, against the plus.
   */
  describe('a typed name already on the list (velista 0170)', () => {
    const MILKS = [
      line('ln-whole', {
        content: 'Leche entera',
        named: false,
        itemIds: ['item-a'],
        quantity: 2,
        position: 1,
      }),
      line('ln-other', {
        content: 'Leche entera',
        named: false,
        itemIds: ['item-b'],
        quantity: 0,
        position: 2,
      }),
      line('ln-bread', { content: 'Pan', position: 3 }),
    ];
    const ITEM_A: CatalogItem = {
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
      unitBasis: null,
      chainPrices: [],
      imageUrl: null,
      packCount: null,
      approxWeight: null,
    };
    const refusal = () =>
      new GatewayError({
        code: 'line_add_needs_choice',
        status: 409,
        correlationId: 'ref',
        details: {
          lines: MILKS.slice(0, 2).map((held) => ({
            lineId: held.id,
            content: held.content,
            named: held.named,
            quantity: held.quantity,
            itemIds: held.itemIds,
            productGroupId: null,
            approvalStatus: 'APPROVED',
            outcome: 'RAISED',
            resultingQuantity: held.quantity + 1,
          })),
        },
      });

    /** Two categories of the catalog, read: a new line goes in one of them. */
    const SHELVES = () =>
      fakeCategoryStore([
        categoryRoot('c-dish', 'Prepared meals'),
        categoryRoot('c-rice', 'Rice and pasta'),
      ]);

    function field(fixture: ComponentFixture<ListPage>): HTMLInputElement {
      return query(
        fixture,
        'lib-line-composer input.field'
      ) as HTMLInputElement;
    }
    function plus(fixture: ComponentFixture<ListPage>): HTMLButtonElement {
      return query(fixture, 'lib-line-composer .send') as HTMLButtonElement;
    }
    async function typeAndAdd(
      fixture: ComponentFixture<ListPage>,
      text: string
    ): Promise<void> {
      const input = field(fixture);
      input.value = text;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      plus(fixture).click();
      fixture.detectChanges();
      // The add's answer, then the render it causes.
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();
    }
    const choiceRows = () => [
      ...document.querySelectorAll<HTMLButtonElement>('.pop .row'),
    ];

    afterEach(() => {
      // The question lives in the top layer, next to its anchor.
      TestBed.resetTestingModule();
      jest.useRealTimers();
    });

    it.each([
      [undefined, true],
      [true, true],
      [false, false],
    ])(
      'offers a new line unless the server said no: %s (backend 0298)',
      async (newLineOffered, offered) => {
        const { fixture, lines } = await render({
          lines: MILKS,
          items: [ITEM_A],
          categories: SHELVES(),
        });
        const asked = refusal();
        lines.answerAddWith({
          state: 'failed',
          error: new GatewayError({
            code: 'line_add_needs_choice',
            status: 409,
            correlationId: 'ref',
            details: { ...(asked.details as object), newLineOffered },
          }),
        });

        await typeAndAdd(fixture, 'Leche entera');

        expect(choiceRows()).toHaveLength(offered ? 3 : 2);
      }
    );

    it('tells lines of one name apart by their category, with no new line on offer (velista 0226)', async () => {
      const soups = [
        line('ln-dish', { content: 'Soup', categoryId: 'c-dish' }),
        line('ln-rice', { content: 'Soup', categoryId: 'c-rice' }),
        line('ln-gone', { content: 'Soup', categoryId: 'c-gone' }),
        line('ln-none', { content: 'Soup', categoryId: null }),
      ];
      const { fixture, lines } = await render({
        lines: soups,
        categories: fakeCategoryStore([
          categoryRoot('c-dish', 'Prepared meals'),
          categoryRoot('c-rice', 'Rice and pasta'),
        ]),
      });
      lines.answerAddWith({
        state: 'failed',
        error: new GatewayError({
          code: 'line_add_needs_choice',
          status: 409,
          correlationId: 'ref',
          details: {
            newLineOffered: false,
            lines: soups.map((held) => ({
              lineId: held.id,
              content: held.content,
              named: true,
              quantity: 1,
              itemIds: [],
              productGroupId: null,
              categoryId: held.categoryId,
              approvalStatus: 'APPROVED',
              outcome: 'ALREADY_ON_LIST',
              resultingQuantity: 1,
            })),
          },
        }),
      });

      await typeAndAdd(fixture, 'Soup');

      expect(
        choiceRows().map(
          (each) => each.querySelector('.product')?.textContent?.trim() ?? null
        )
      ).toEqual([
        // The line with no category is first (velista 0230, target 4).
        'list.page.categoryNone',
        'Prepared meals',
        'Rice and pasta',
        // It left the tree, which is not the same as a line with none.
        'list.page.categoryUnknown',
      ]);
    });

    it('says nothing of a category while the tree is not read (velista 0226)', async () => {
      const { fixture, lines } = await render({
        lines: [
          line('ln-dish', { content: 'Soup', categoryId: 'c-dish' }),
          line('ln-none', { content: 'Soup', categoryId: null }),
        ],
        categories: fakeCategoryStore(),
      });
      const asked = refusal();
      lines.answerAddWith({
        state: 'failed',
        error: new GatewayError({
          code: 'line_add_needs_choice',
          status: 409,
          correlationId: 'ref',
          details: {
            newLineOffered: false,
            lines: ['c-dish', null].map((categoryId, at) => ({
              ...(asked.details as { lines: object[] }).lines[0],
              lineId: `ln-${at}`,
              content: 'Soup',
              named: true,
              itemIds: [],
              categoryId,
            })),
          },
        }),
      });

      await typeAndAdd(fixture, 'Soup');

      expect(
        choiceRows().map(
          (each) => each.querySelector('.product')?.textContent?.trim() ?? null
        )
      ).toEqual(['list.page.categoryNone', '']);
    });

    it('says a raised weight line in its unit: 1.25 kg, not 1250 (velista 0182)', async () => {
      const { fixture, lines } = await render({
        lines: [
          line('ln-bread', {
            content: 'Pan',
            position: 3,
            quantity: 1250,
            unit: 'GRAM',
          }),
        ],
      });
      lines.answerAddWith({ state: 'raised', lineId: 'ln-bread' });
      const t = jest.spyOn(TestBed.inject(RokuTranslatorService), 't');

      await typeAndAdd(fixture, 'Pan');

      const call = t.mock.calls.find(
        ([key]) => key === 'list.addChoice.merged'
      );
      expect(call?.[3]).toEqual(
        expect.objectContaining({ quantity: expect.stringMatching(/ kg$/) })
      );
    });

    /** Velista `0185`: an add that meets a line already asked for adds nothing. */
    describe('an add that meets a line already on the list (velista 0185)', () => {
      it('draws no row, marks every line it met, and says the first is already on the list', async () => {
        jest.useFakeTimers();
        const { fixture, lines } = await render({
          lines: MILKS,
          items: [ITEM_A],
        });
        lines.answerAddWith({
          state: 'alreadyOnList',
          lineIds: ['ln-bread', 'ln-whole'],
        });
        const t = jest.spyOn(TestBed.inject(RokuTranslatorService), 't');

        await typeAndAdd(fixture, 'Pan');
        await Promise.resolve();
        fixture.detectChanges();

        const page = fixture.componentInstance;
        expect(lines.linesIn().map((held) => held.id)).toEqual([
          'ln-whole',
          'ln-other',
          'ln-bread',
        ]);
        expect([...page.tookLines()]).toEqual(['ln-bread', 'ln-whole']);
        for (const id of ['ln-bread', 'ln-whole']) {
          expect(
            (
              query(
                fixture,
                `[data-line-id="${id}"] lib-quantity-stepper`
              ) as HTMLElement
            ).classList.contains('is-took')
          ).toBe(true);
        }
        expect(page.announcement()).toBe('list.add.alreadyOn');
        expect(
          t.mock.calls.find(([key]) => key === 'list.add.alreadyOn')?.[3]
        ).toEqual({ name: 'Pan' });
        // The words go and the search closes, as after any add.
        expect(field(fixture).value).toBe('');
        // Every met line is drawn, so nothing is said under the field.
        expect(page.composerNotice()).toBeNull();

        jest.advanceTimersByTime(TOOK_DURATION_MS);
        expect(page.tookLines().size).toBe(0);
      });

      it('names a drawn line and passes over lines at 0 it is not drawing, for an answer nobody was asked (rule 5)', async () => {
        jest.useFakeTimers();
        const { fixture, lines } = await render({
          lines: MILKS,
          items: [ITEM_A],
        });
        // A replayed add: every match, the one at 0 first.
        lines.answerAddWith({
          state: 'alreadyOnList',
          lineIds: ['ln-other', 'ln-whole'],
        });
        const t = jest.spyOn(TestBed.inject(RokuTranslatorService), 't');

        await typeAndAdd(fixture, 'Leche entera');
        await Promise.resolve();
        fixture.detectChanges();

        const page = fixture.componentInstance;
        // The drawn line is marked, the one at 0 is not drawn and nothing says it.
        expect(
          query(
            fixture,
            '[data-line-id="ln-whole"] lib-quantity-stepper'
          )?.classList.contains('is-took')
        ).toBe(true);
        expect(query(fixture, '[data-line-id="ln-other"]')).toBeNull();
        expect(
          t.mock.calls.find(([key]) => key === 'list.add.alreadyOn')?.[3]
        ).toEqual({ name: 'Whole milk' });
        expect(page.announcement()).toBe('list.add.alreadyOn');
        expect(page.composerNotice()).toBeNull();
      });

      it('says it again when the same add meets the same line a second time', async () => {
        jest.useFakeTimers();
        const { fixture, lines } = await render({
          lines: MILKS,
          items: [ITEM_A],
        });
        lines.answerAddWith({ state: 'alreadyOnList', lineIds: ['ln-bread'] });
        const page = fixture.componentInstance;

        await typeAndAdd(fixture, 'Pan');
        await Promise.resolve();
        fixture.detectChanges();
        expect(page.announcement()).toBe('list.add.alreadyOn');

        lines.answerAddWith({ state: 'alreadyOnList', lineIds: ['ln-bread'] });
        await typeAndAdd(fixture, 'Pan');
        await Promise.resolve();
        fixture.detectChanges();
        // The same text twice is no change to the region: it is emptied first and
        // filled again after a short gap.
        expect(page.announcement()).toBe('');

        jest.advanceTimersByTime(1_000);
        expect(page.announcement()).toBe('list.add.alreadyOn');
      });

      it('scrolls to the first met line that is drawn', async () => {
        const original = Element.prototype.scrollIntoView;
        const scrolled: string[] = [];
        Element.prototype.scrollIntoView = function (this: HTMLElement) {
          scrolled.push(this.dataset['lineId'] ?? '');
        };
        try {
          const { fixture, lines } = await render({
            lines: MILKS,
            items: [ITEM_A],
          });
          lines.answerAddWith({
            state: 'alreadyOnList',
            lineIds: ['ln-bread', 'ln-whole'],
          });
          // Out of view: below the column's frame.
          jest
            .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
            .mockImplementation(function (this: HTMLElement) {
              const below = this.dataset['lineId'] !== undefined;
              return {
                top: below ? 900 : 0,
                bottom: below ? 950 : 800,
              } as DOMRect;
            });

          await typeAndAdd(fixture, 'Pan');
          await fixture.whenStable();

          expect(scrolled).toEqual(['ln-bread']);
        } finally {
          Element.prototype.scrollIntoView = original;
          jest.restoreAllMocks();
        }
      });

      it('says it under the field when the page draws none of the lines it met', async () => {
        const { fixture, lines } = await render({
          lines: MILKS,
          items: [ITEM_A],
        });
        // A line the page has not loaded, past the pages it read.
        lines.answerAddWith({
          state: 'alreadyOnList',
          lineIds: [],
          unseen: [line('ln-far', { content: 'Pan de molde', position: 400 })],
        });

        await typeAndAdd(fixture, 'Pan de molde');
        await fixture.whenStable();
        fixture.detectChanges();

        expect(fixture.componentInstance.composerNotice()).toBe(
          'list.add.alreadyOn'
        );
        expect(
          query(fixture, 'lib-line-composer .notice-text')?.textContent
        ).toBe('list.add.alreadyOn');
        // Said once: the notice speaks in its own region, so the list's does not.
        expect(fixture.componentInstance.announcement()).not.toBe(
          'list.add.alreadyOn'
        );

        // The next words take it away.
        const input = field(fixture);
        input.value = 'H';
        input.dispatchEvent(new Event('input'));
        fixture.detectChanges();
        expect(fixture.componentInstance.composerNotice()).toBeNull();
      });

      it('draws no row for a card a loaded line holds, at any amount (decision I)', async () => {
        const { fixture, lines } = await render({
          lines: MILKS,
          items: [ITEM_A],
        });

        expect(lines.drawsBeforeAnswer('list-1', 'Leche', ['item-a'])).toBe(
          false
        );
        // A line kept at zero is raised where it stands, so no row is drawn either.
        expect(lines.drawsBeforeAnswer('list-1', 'Leche', ['item-b'])).toBe(
          false
        );
        expect(lines.drawsBeforeAnswer('list-1', 'Leche', ['item-z'])).toBe(
          true
        );
        fixture.detectChanges();
      });
    });

    it('says why under the field when a card the list counts in another unit is refused (velista 0185)', async () => {
      const { fixture, lines } = await render({
        lines: MILKS,
        items: [ITEM_A],
      });
      lines.answerAddWith({
        state: 'failed',
        error: new GatewayError({
          code: 'line_unit_differs',
          status: 409,
          correlationId: 'ref',
          details: {
            line: {
              lineId: 'ln-whole',
              content: 'Leche entera',
              unit: 'MILLILITER',
              quantity: 2,
            },
            unit: 'UNIT',
            index: null,
          },
        }),
      });
      const t = jest.spyOn(TestBed.inject(RokuTranslatorService), 't');

      const composer = fixture.debugElement.query(By.directive(LineComposer))
        .componentInstance as LineComposer;
      composer.submitted.emit({
        content: 'Leche',
        quantity: 1,
        unit: 'UNIT',
        itemIds: ['item-c'],
        named: false,
        anchor: plus(fixture),
      });
      await fixture.whenStable();
      fixture.detectChanges();

      expect(fixture.componentInstance.composerNotice()).toBe(
        'list.error.addUnitDiffers.MILLILITER'
      );
      expect(
        t.mock.calls.find(
          ([key]) => key === 'list.error.addUnitDiffers.MILLILITER'
        )?.[3]
      ).toEqual({ name: 'Leche entera' });
      // Nothing was made, and the words are back in the field.
      expect(lines.linesIn().map((held) => held.id)).toEqual([
        'ln-whole',
        'ln-other',
        'ln-bread',
      ]);
      expect(field(fixture).value).toBe('Leche');
      expect(fixture.componentInstance.announcement()).not.toContain(
        'list.error'
      );
    });

    const unitRefusal = (lineId = 'ln-whole') =>
      new GatewayError({
        code: 'line_unit_differs',
        status: 409,
        correlationId: 'ref',
        details: {
          line: {
            lineId,
            content: 'Leche entera',
            unit: 'MILLILITER',
            quantity: 2,
          },
          unit: 'UNIT',
          index: null,
        },
      });

    /** Owner ruling 45 of 2026-11-16: the refusal shows the line it names. */
    describe('a refusal for another unit shows the line it names', () => {
      it('marks the line and scrolls to it, and keeps the sentence under the field', async () => {
        const original = Element.prototype.scrollIntoView;
        const scrolled: string[] = [];
        Element.prototype.scrollIntoView = function (this: HTMLElement) {
          scrolled.push(this.dataset['lineId'] ?? '');
        };
        try {
          const { fixture, lines } = await render({
            lines: MILKS,
            items: [ITEM_A],
          });
          lines.answerAddWith({ state: 'failed', error: unitRefusal() });
          jest
            .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
            .mockImplementation(function (this: HTMLElement) {
              const below = this.dataset['lineId'] !== undefined;
              return {
                top: below ? 900 : 0,
                bottom: below ? 950 : 800,
              } as DOMRect;
            });

          sendCard(fixture);
          await fixture.whenStable();
          fixture.detectChanges();

          const page = fixture.componentInstance;
          expect([...page.tookLines()]).toEqual(['ln-whole']);
          expect(
            (
              query(
                fixture,
                '[data-line-id="ln-whole"] lib-quantity-stepper'
              ) as HTMLElement
            ).classList.contains('is-took')
          ).toBe(true);
          expect(scrolled).toEqual(['ln-whole']);
          expect(page.composerNotice()).toBe(
            'list.error.addUnitDiffers.MILLILITER'
          );
        } finally {
          Element.prototype.scrollIntoView = original;
          jest.restoreAllMocks();
        }
      });

      it('says the sentence alone for a line the page does not draw, hidden at 0', async () => {
        const original = Element.prototype.scrollIntoView;
        const scrolled: string[] = [];
        Element.prototype.scrollIntoView = function (this: HTMLElement) {
          scrolled.push(this.dataset['lineId'] ?? '');
        };
        try {
          const { fixture, lines } = await render({
            lines: MILKS,
            items: [ITEM_A],
          });
          lines.answerAddWith({
            state: 'failed',
            error: unitRefusal('ln-other'),
          });

          sendCard(fixture);
          await fixture.whenStable();
          fixture.detectChanges();

          expect(query(fixture, '[data-line-id="ln-other"]')).toBeNull();
          expect(scrolled).toEqual([]);
          expect(fixture.componentInstance.composerNotice()).toBe(
            'list.error.addUnitDiffers.MILLILITER'
          );
        } finally {
          Element.prototype.scrollIntoView = original;
        }
      });
    });

    const sendCard = (fixture: ComponentFixture<ListPage>) =>
      (
        fixture.debugElement.query(By.directive(LineComposer))
          .componentInstance as LineComposer
      ).submitted.emit({
        content: 'Leche',
        quantity: 1,
        unit: 'UNIT',
        itemIds: ['item-c'],
        named: false,
        anchor: plus(fixture),
      });

    it('takes the sentence away on the next send, also one that is not drawn and fails (velista 0185)', async () => {
      const { fixture, lines } = await render({
        lines: MILKS,
        items: [ITEM_A],
      });
      lines.answerAddWith({ state: 'failed', error: unitRefusal() });
      sendCard(fixture);
      await fixture.whenStable();
      fixture.detectChanges();
      expect(fixture.componentInstance.composerNotice()).not.toBeNull();

      // A name a loaded line carries is not drawn, so `sent()` waits for an answer
      // that never comes: the send fails. Sent as the composer sends it, with no
      // new words typed, which would take the sentence away by themselves.
      lines.answerAddWith({
        state: 'failed',
        error: new GatewayError({
          code: 'internal',
          status: 500,
          correlationId: 'ref',
        }),
      });
      (
        fixture.debugElement.query(By.directive(LineComposer))
          .componentInstance as LineComposer
      ).submitted.emit({ content: 'Pan', anchor: plus(fixture) });
      for (let tick = 0; tick < 10; tick++) {
        await Promise.resolve();
      }
      fixture.detectChanges();

      expect(lines.calls.filter((call) => call.kind === 'add')).toHaveLength(2);
      expect(fixture.componentInstance.composerNotice()).toBeNull();
    });

    it('says no refusal on a list the page moved to while the add was out (velista 0185)', async () => {
      const { fixture, lines, activatedRoute } = await render({
        lines: MILKS,
        items: [ITEM_A],
      });
      lines.holdAdds();
      lines.answerAddWith({ state: 'failed', error: unitRefusal() });
      sendCard(fixture);
      fixture.detectChanges();

      activatedRoute.setList('list-2');
      fixture.detectChanges();
      lines.releaseAdds();
      // The held answer, then each step of the add after it.
      for (let tick = 0; tick < 10; tick++) {
        await Promise.resolve();
      }
      fixture.detectChanges();

      expect(lines.calls.filter((call) => call.kind === 'add')).toHaveLength(1);
      expect(fixture.componentInstance.composerNotice()).toBeNull();
    });

    it('draws each row of the question from 0 to one step of its own unit (velista 0185)', async () => {
      const { fixture, lines } = await render({
        lines: [
          line('ln-a', {
            content: 'Plátanos',
            named: false,
            itemIds: ['item-a'],
            quantity: 0,
            unit: 'GRAM',
            position: 1,
          }),
          line('ln-b', {
            content: 'Plátanos',
            named: false,
            itemIds: ['item-b'],
            quantity: 0,
            position: 2,
          }),
        ],
        items: [ITEM_A],
      });
      lines.answerAddWith({
        state: 'failed',
        error: new GatewayError({
          code: 'line_add_needs_choice',
          status: 409,
          correlationId: 'ref',
          details: {
            lines: [
              {
                lineId: 'ln-a',
                content: 'Plátanos',
                named: false,
                quantity: 0,
                unit: 'GRAM',
                itemIds: ['item-a'],
                productGroupId: null,
                approvalStatus: 'APPROVED',
              },
              {
                lineId: 'ln-b',
                content: 'Plátanos',
                named: false,
                quantity: 0,
                unit: 'UNIT',
                itemIds: ['item-b'],
                productGroupId: null,
                approvalStatus: 'APPROVED',
              },
            ],
          },
        }),
      });

      await typeAndAdd(fixture, 'Plátanos');

      expect(
        choiceRows().map((row) => row.querySelector('.count')?.textContent)
      ).toEqual([
        expect.stringMatching(/0 g\s*→\s*25 g/),
        expect.stringMatching(/0\s*→\s*1/),
        // A new line waits for the categories, and has no amount.
        undefined,
      ]);
    });

    it('marks the raised row where it stands, for 2.5 s, and says where the units went', async () => {
      jest.useFakeTimers();
      const { fixture, lines } = await render({
        lines: MILKS,
        items: [ITEM_A],
      });
      lines.answerAddWith({ state: 'raised', lineId: 'ln-bread' });

      await typeAndAdd(fixture, 'Pan');

      const page = fixture.componentInstance;
      expect([...page.tookLines()]).toEqual(['ln-bread']);
      // No row was drawn for it, and the raised row is where it was.
      expect(lines.linesIn().map((held) => held.id)).toEqual([
        'ln-whole',
        'ln-other',
        'ln-bread',
      ]);
      const raised = query(
        fixture,
        '[data-line-id="ln-bread"] lib-quantity-stepper'
      ) as HTMLElement;
      expect(raised.classList.contains('is-took')).toBe(true);
      expect(page.announcement()).toBe('list.addChoice.merged');
      expect(field(fixture).value).toBe('');

      jest.advanceTimersByTime(TOOK_DURATION_MS);
      fixture.detectChanges();

      expect(page.tookLines().size).toBe(0);
      expect(raised.classList.contains('is-took')).toBe(false);
    });

    it('keeps the words in the field while the answer is out, for a name the list holds', async () => {
      const { fixture, lines } = await render({ lines: MILKS });
      lines.holdAdds();

      const input = field(fixture);
      input.value = 'Pan';
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      plus(fixture).click();
      fixture.detectChanges();

      expect(field(fixture).value).toBe('Pan');
      lines.releaseAdds();
    });

    it('clears the field at once for a name the list does not hold', async () => {
      const { fixture, lines } = await render({ lines: MILKS });
      lines.holdAdds();

      const input = field(fixture);
      input.value = 'Huevos';
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      plus(fixture).click();
      fixture.detectChanges();

      expect(field(fixture).value).toBe('');
      lines.releaseAdds();
    });

    it('asks which line against the plus, with a row per line and a new line last', async () => {
      const { fixture, lines, itemNames } = await render({
        lines: MILKS,
        items: [ITEM_A],
        categories: SHELVES(),
      });
      lines.answerAddWith({ state: 'failed', error: refusal() });

      await typeAndAdd(fixture, 'Leche entera');

      expect(choiceRows()).toHaveLength(3);
      expect(document.querySelector('.pop .title')?.textContent).toContain(
        'list.addChoice.title'
      );
      const first = choiceRows()[0];
      // The name the list row draws (velista 0144): a line made from a product
      // shows the product's, in the reader's language, with its brand and size.
      expect(first.querySelector('.name')?.textContent?.trim()).toBe(
        'Whole milk'
      );
      expect(first.querySelector('.product')).not.toBeNull();
      // A product this page does not hold has no product line yet.
      expect(choiceRows()[1].querySelector('.product')).toBeNull();
      // Each row says what a choice makes of it, a wanted line too (velista 0230).
      expect(first.querySelector('.count')?.textContent).toMatch(/2\s*→\s*3/);
      expect(first.getAttribute('aria-label')).toBe('list.addChoice.row');
      expect(choiceRows()[1].querySelector('.count')?.textContent).toMatch(
        /0\s*→\s*1/
      );
      expect(choiceRows()[2].classList.contains('new')).toBe(true);
      // Focus moves to the first row, and the words wait in the field.
      expect(document.activeElement).toBe(first);
      expect(field(fixture).value).toBe('Leche entera');
      // The products named are looked up once.
      expect(itemNames.asked).toContainEqual(['item-a', 'item-b']);
    });

    it('opens the question below the composer’s plus, at the top of the page (velista 0189)', async () => {
      const { fixture, lines } = await render({
        lines: MILKS,
        items: [ITEM_A],
      });
      lines.answerAddWith({ state: 'failed', error: refusal() });

      await typeAndAdd(fixture, 'Leche entera');

      expect(fixture.componentInstance.choiceSide()).toBe('below');
      const popover = fixture.debugElement.query(
        (node) => node.name === 'lib-anchored-popover'
      );
      expect(popover.componentInstance.side()).toBe('below');
    });

    it('brings a new line’s row into view, nearest, once, when it is out of view (velista 0189)', async () => {
      const scrollIntoView = jest.fn();
      const originalScroll = Element.prototype.scrollIntoView;
      const originalRect = HTMLElement.prototype.getBoundingClientRect;
      Element.prototype.scrollIntoView = scrollIntoView;
      // The column is 600px tall, and the new line lands below its foot.
      HTMLElement.prototype.getBoundingClientRect = function (
        this: HTMLElement
      ) {
        const at = (top: number, bottom: number) =>
          ({
            top,
            bottom,
            left: 0,
            right: 0,
            width: 0,
            height: bottom - top,
            x: 0,
            y: top,
            toJSON: () => ({}),
          }) as DOMRect;
        if (this.matches('main.page')) {
          return at(0, 600);
        }
        if (this.dataset['lineId'] === 'server-id') {
          return at(900, 960);
        }
        return at(0, 0);
      };
      try {
        const { fixture } = await render({ lines: MILKS, items: [ITEM_A] });

        await typeAndAdd(fixture, 'Huevos');
        await fixture.whenStable();
        fixture.detectChanges();

        const scrolled = scrollIntoView.mock.contexts as HTMLElement[];
        expect(scrollIntoView).toHaveBeenCalledTimes(1);
        expect(scrollIntoView).toHaveBeenCalledWith({
          block: 'nearest',
          behavior: 'auto',
        });
        expect(scrolled[0].dataset['lineId']).toBe('server-id');
      } finally {
        Element.prototype.scrollIntoView = originalScroll;
        HTMLElement.prototype.getBoundingClientRect = originalRect;
      }
    });

    it('leaves the column alone after an add whose row is already in view', async () => {
      const scrollIntoView = jest.fn();
      const original = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = scrollIntoView;
      try {
        // jsdom lays nothing out, so every row reads as in view.
        const { fixture } = await render({ lines: MILKS, items: [ITEM_A] });

        await typeAndAdd(fixture, 'Huevos');
        await fixture.whenStable();

        expect(scrollIntoView).not.toHaveBeenCalled();
      } finally {
        Element.prototype.scrollIntoView = original;
      }
    });

    it('sends the chosen line as intoLineId', async () => {
      const { fixture, lines } = await render({
        lines: MILKS,
        items: [ITEM_A],
      });
      lines.answerAddWith({ state: 'failed', error: refusal() });
      await typeAndAdd(fixture, 'Leche entera');

      choiceRows()[1]?.click();
      await fixture.whenStable();
      fixture.detectChanges();

      // A typed name states no amount, also as an answer (velista 0185).
      expect(lines.calls.at(-1)).toEqual({
        kind: 'add',
        content: 'Leche entera',
        options: { intoLineId: 'ln-other', reportExtra: true },
      });
      expect(choiceRows()).toHaveLength(0);
    });

    it('shuts the question and says that the list can only be read, when access went while it was open (velista 0230)', async () => {
      const { fixture, lines } = await render({
        lines: MILKS,
        items: [ITEM_A],
      });
      lines.answerAddWith({ state: 'failed', error: refusal() });
      await typeAndAdd(fixture, 'Leche entera');
      lines.answerAddWith({
        state: 'failed',
        error: new GatewayError({
          code: 'forbidden',
          status: 403,
          correlationId: 'ref',
        }),
      });

      choiceRows()[0]?.click();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(document.querySelector('.pop')).toBeNull();
      expect(fixture.componentInstance.tookLines().size).toBe(0);
      expect(query(fixture, 'lib-line-composer')?.textContent).toContain(
        'list.error.readOnly'
      );
      expect(field(fixture).value).toBe('Leche entera');
      // The row that was pressed went with the focus.
      expect(document.activeElement).toBe(plus(fixture));
    });

    describe('a new line goes in a category (velista 0230)', () => {
      const radios = () => [
        ...document.querySelectorAll<HTMLInputElement>(
          '.pop [role="radiogroup"] input'
        ),
      ];
      const note = () =>
        document.querySelector('.pop [role="status"]')?.textContent?.trim();
      const failed = (
        code: GatewayError['code'],
        status: number,
        details?: object
      ) =>
        ({
          state: 'failed',
          error: new GatewayError({
            code,
            status,
            correlationId: 'ref',
            details: details as never,
          }),
        }) as const;

      async function onStep(categories = SHELVES()) {
        const rendered = await render({
          lines: MILKS,
          items: [ITEM_A],
          categories,
        });
        rendered.lines.answerAddWith({ state: 'failed', error: refusal() });
        await typeAndAdd(rendered.fixture, 'Leche entera');
        choiceRows()[2]?.click();
        rendered.fixture.detectChanges();
        return { ...rendered, categories };
      }
      async function press(fixture: ComponentFixture<ListPage>, at: number) {
        radios()[at]?.click();
        await fixture.whenStable();
        fixture.detectChanges();
      }

      it('reads the tree when the question opens, and opens the step with nothing sent', async () => {
        const { lines, categories } = await onStep();

        // Once by the view of the list, which every page opens with, and once here.
        expect(categories.ensured()).toBe(2);
        // "No category" and the two of the tree.
        expect(radios()).toHaveLength(3);
        expect(lines.calls.filter((call) => call.kind === 'add')).toHaveLength(
          1
        );
      });

      it.each([
        [0, null],
        [2, 'c-rice'],
      ])(
        'sends option %s as newLine in category %s, then closes and clears the field',
        async (at, categoryId) => {
          const { fixture, lines } = await onStep();

          await press(fixture, at);

          expect(lines.calls.at(-1)).toEqual({
            kind: 'add',
            content: 'Leche entera',
            options: { newLine: true, categoryId },
          });
          expect(document.querySelector('.pop')).toBeNull();
          expect(field(fixture).value).toBe('');
        }
      );

      it('stays open while it is sent, and sends once', async () => {
        const { fixture, lines } = await onStep();
        lines.holdAdds();

        radios()[1]?.click();
        fixture.detectChanges();
        radios()[2]?.click();
        fixture.detectChanges();

        expect(radios()).toHaveLength(3);
        expect(lines.calls.filter((call) => call.kind === 'add')).toHaveLength(
          2
        );
        lines.releaseAdds();
        await new Promise((resolve) => setTimeout(resolve));
        fixture.detectChanges();
        expect(document.querySelector('.pop')).toBeNull();
      });

      it('stays on the step and marks a category taken meanwhile', async () => {
        const { fixture, lines } = await onStep();
        lines.answerAddWith(
          failed('line_category_taken', 409, {
            lineId: 'ln-new',
            categoryId: 'c-dish',
          })
        );

        await press(fixture, 1);

        expect(note()).toBe('list.addChoice.step.categoryTaken');
        expect(radios()[1].getAttribute('aria-disabled')).toBe('true');
        expect(radios()[2].getAttribute('aria-disabled')).toBeNull();
        expect(field(fixture).value).toBe('Leche entera');

        // Another one still answers.
        await press(fixture, 2);
        expect(document.querySelector('.pop')).toBeNull();
      });

      it.each([
        ['catalog_unavailable', 503],
        ['validation_failed', 400],
      ] as const)(
        'stays on the step when the category cannot be checked: %s',
        async (code, status) => {
          const { fixture, lines } = await onStep();
          lines.answerAddWith(failed(code, status));

          await press(fixture, 1);

          expect(note()).toBe('list.addChoice.step.noCatalog');
          // Only "No category" still answers, and it does.
          expect(
            radios().map((each) => each.getAttribute('aria-disabled'))
          ).toEqual([null, 'true', 'true']);
          await press(fixture, 0);
          expect(lines.calls.at(-1)).toMatchObject({
            options: { newLine: true, categoryId: null },
          });
          expect(document.querySelector('.pop')).toBeNull();
        }
      );

      it.each([
        ['a 500', failed('internal', 500), 'list.addChoice.step.failed'],
        // A refusal says why, in the page's own words for it (plan 0228).
        ['a 403', failed('forbidden', 403), 'list.error.readOnly'],
        ['a 409', failed('conflict', 409), 'list.error.refused'],
        [
          'no answer',
          { state: 'failed', error: new NetworkError('ref', 'add') } as const,
          'list.addChoice.step.failed',
        ],
      ])('stays on the step and says so for %s', async (_, answer, words) => {
        const { fixture, lines } = await onStep();
        lines.answerAddWith(answer);

        await press(fixture, 1);

        expect(note()).toBe(words);
        expect(radios()[1].getAttribute('aria-disabled')).toBeNull();
        expect(field(fixture).value).toBe('Leche entera');

        await press(fixture, 1);
        expect(document.querySelector('.pop')).toBeNull();
      });

      it('says the sentence of the server for a refusal with no words here (plan 0228)', async () => {
        const { fixture, lines } = await onStep();
        lines.answerAddWith({
          state: 'failed',
          error: new GatewayError({
            code: 'conflict',
            status: 409,
            correlationId: 'ref',
            serverMessage: 'Otra persona lo ha cambiado.',
          }),
        });

        await press(fixture, 1);

        expect(note()).toBe('Otra persona lo ha cambiado.');
      });

      it('says a second refusal again, and none after the step was left', async () => {
        const { fixture, lines } = await onStep();
        lines.answerAddWith(failed('internal', 500));
        await press(fixture, 1);
        lines.answerAddWith(failed('internal', 500));
        lines.holdAdds();
        radios()[1]?.click();
        fixture.detectChanges();
        // Empty while it is out, so the same words are said again.
        expect(note()).toBe('');

        lines.releaseAdds();
        await new Promise((resolve) => setTimeout(resolve));
        fixture.detectChanges();
        expect(note()).toBe('list.addChoice.step.failed');

        document.querySelector<HTMLButtonElement>('.pop .back')?.click();
        fixture.detectChanges();
        choiceRows()[2]?.click();
        fixture.detectChanges();
        expect(radios()).toHaveLength(3);
        expect(note()).toBe('');
      });

      it('holds the question open against Escape while a new line is sent', async () => {
        const { fixture, lines } = await onStep();
        lines.answerAddWith(failed('line_category_taken', 409));
        lines.holdAdds();
        radios()[1]?.click();
        fixture.detectChanges();

        for (const from of [radios()[1], document.body]) {
          from.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: 'Escape',
              keyCode: 27,
              bubbles: true,
            })
          );
        }
        fixture.detectChanges();
        lines.releaseAdds();
        await new Promise((resolve) => setTimeout(resolve));
        fixture.detectChanges();

        expect(note()).toBe('list.addChoice.step.categoryTaken');
      });

      it('says a refusal under the field when the question was waved away before it', async () => {
        const { fixture, lines } = await onStep();
        lines.answerAddWith(failed('line_category_taken', 409));
        lines.holdAdds();
        radios()[1]?.click();
        fixture.detectChanges();

        fixture.componentInstance.closeChoice('outside');
        fixture.detectChanges();
        lines.releaseAdds();
        await new Promise((resolve) => setTimeout(resolve));
        fixture.detectChanges();

        expect(document.querySelector('.pop')).toBeNull();
        expect(query(fixture, 'lib-line-composer')?.textContent).toContain(
          'list.addChoice.step.categoryTaken'
        );
      });

      it('offers "No category" alone when the tree cannot be read, and sends it (D7)', async () => {
        const { fixture, lines, categories } =
          await onStep(fakeCategoryStore());
        // On its way: the row is there and answers nothing.
        expect(radios()).toHaveLength(0);
        expect(choiceRows()[2].getAttribute('aria-disabled')).toBe('true');

        categories.fail();
        fixture.detectChanges();
        choiceRows()[2]?.click();
        fixture.detectChanges();

        expect(radios()).toHaveLength(1);
        expect(note()).toBe('list.addChoice.step.noCatalog');
        await press(fixture, 0);
        expect(lines.calls.at(-1)).toEqual({
          kind: 'add',
          content: 'Leche entera',
          options: { newLine: true, categoryId: null },
        });
        expect(document.querySelector('.pop')).toBeNull();
      });
    });

    it('reads the tree for the rows only when two lines of one name hold no product (velista 0230, target 18)', async () => {
      const categories = fakeCategoryStore();
      const { fixture } = await render({ lines: MILKS, categories });
      // The view of the list asks once, for its grouping. The rows ask for nothing.
      expect(categories.ensured()).toBe(1);
      expect(query(fixture, 'lib-line-row .category')).toBeNull();
      TestBed.resetTestingModule();

      const other = fakeCategoryStore();
      const pair = await render({
        lines: [
          line('ln-none', { content: 'Soup', categoryId: null, position: 1 }),
          line('ln-dish', {
            content: 'soup',
            categoryId: 'c-dish',
            position: 2,
          }),
        ],
        categories: other,
      });
      expect(other.ensured()).toBe(2);
      expect(query(pair.fixture, 'lib-line-row .category')).toBeNull();

      other.land([categoryRoot('c-dish', 'Prepared meals')]);
      pair.fixture.detectChanges();
      expect(
        [
          ...(pair.fixture.nativeElement as HTMLElement).querySelectorAll(
            'lib-line-row .category'
          ),
        ].map((each) => each.textContent)
      ).toEqual(['list.page.categoryNone', 'Prepared meals']);
    });

    it('asks for the tree once more after a failed read, not once for every line that changes', async () => {
      const categories = fakeCategoryStore();
      const soup = (id: string, position: number) =>
        line(id, {
          content: 'Soup',
          categoryId: position === 1 ? null : 'c-dish',
          position,
        });
      const { fixture, lines } = await render({
        lines: [soup('ln-1', 1), soup('ln-2', 2)],
        categories,
      });
      const before = categories.ensured();

      categories.fail();
      fixture.detectChanges();
      await fixture.whenStable();
      expect(categories.ensured()).toBe(before + 1);

      categories.fail();
      for (let each = 0; each < 3; each += 1) {
        await lines.addQuantity('ln-1', 1);
        fixture.detectChanges();
        await fixture.whenStable();
      }
      expect(categories.ensured()).toBe(before + 1);
    });

    it('closes on Escape, hands focus back to the plus and keeps the words', async () => {
      const { fixture, lines } = await render({
        lines: MILKS,
        items: [ITEM_A],
      });
      lines.answerAddWith({ state: 'failed', error: refusal() });
      await typeAndAdd(fixture, 'Leche entera');

      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
      fixture.detectChanges();

      expect(choiceRows()).toHaveLength(0);
      expect(document.activeElement).toBe(plus(fixture));
      expect(field(fixture).value).toBe('Leche entera');
    });

    it('titles the question with the line as it is stored, not as it was typed', async () => {
      const { fixture, lines } = await render({
        lines: MILKS,
        items: [ITEM_A],
      });
      lines.answerAddWith({ state: 'failed', error: refusal() });

      await typeAndAdd(fixture, 'leche ENTERA');

      expect(choiceRows()).toHaveLength(3);
      expect(fixture.componentInstance.choiceName()).toBe('Leche entera');
    });

    it('closes the question and says that the chosen line went (the ruling of 2026-11-16)', async () => {
      const { fixture, lines } = await render({
        lines: MILKS,
        items: [ITEM_A],
      });
      lines.answerAddWith({ state: 'failed', error: refusal() });
      await typeAndAdd(fixture, 'Leche entera');

      // Backend 0260, rule 6: a chosen line the add no longer meets is the not found.
      lines.answerAddWith({
        state: 'failed',
        error: new GatewayError({
          code: 'not_found',
          status: 404,
          correlationId: 'gone',
        }),
      });
      choiceRows()[1]?.click();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(lines.calls.filter((call) => call.kind === 'add')).toHaveLength(2);
      expect(lines.calls.at(-1)).toEqual({
        kind: 'add',
        content: 'Leche entera',
        options: { intoLineId: 'ln-other', reportExtra: true },
      });
      expect(choiceRows()).toHaveLength(0);
      // A sentence of its own, never the list being gone and never "try again", drawn
      // under the field where a refused add says why, and said once by that region.
      expect(fixture.componentInstance.composerNotice()).toBe(
        'list.addChoice.lineGone'
      );
      expect(document.activeElement).toBe(plus(fixture));
      expect(
        query(fixture, 'lib-line-composer .notice-text')?.textContent
      ).toContain('list.addChoice.lineGone');
      expect(fixture.componentInstance.announcement()).not.toBe(
        'list.addChoice.lineGone'
      );
      expect(field(fixture).value).toBe('Leche entera');
    });

    it('shows and marks a chosen line already on the list, and says so once', async () => {
      const { fixture, lines } = await render({
        lines: MILKS,
        items: [ITEM_A],
      });
      lines.answerAddWith({ state: 'failed', error: refusal() });
      await typeAndAdd(fixture, 'Leche entera');

      lines.answerAddWith({ state: 'alreadyOnList', lineIds: ['ln-whole'] });
      choiceRows()[0]?.click();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(lines.calls.at(-1)).toEqual({
        kind: 'add',
        content: 'Leche entera',
        options: { intoLineId: 'ln-whole', reportExtra: true },
      });
      expect([...fixture.componentInstance.tookLines()]).toEqual(['ln-whole']);
      expect(fixture.componentInstance.announcement()).toBe(
        'list.add.alreadyOn'
      );
      expect(fixture.componentInstance.composerNotice()).toBeNull();
      expect(
        lines.linesIn().find((held) => held.id === 'ln-whole')?.quantity
      ).toBe(2);
    });

    it('raises and marks a chosen line at zero', async () => {
      const { fixture, lines } = await render({
        lines: MILKS,
        items: [ITEM_A],
      });
      lines.answerAddWith({ state: 'failed', error: refusal() });
      await typeAndAdd(fixture, 'Leche entera');

      lines.answerAddWith({ state: 'raised', lineId: 'ln-other' });
      choiceRows()[1]?.click();
      await fixture.whenStable();
      fixture.detectChanges();

      expect([...fixture.componentInstance.tookLines()]).toEqual(['ln-other']);
      expect(fixture.componentInstance.announcement()).toBe(
        'list.addChoice.merged'
      );
      expect(choiceRows()).toHaveLength(0);
    });

    it('asks about a chosen product too, with no new line to offer', async () => {
      const { fixture, lines } = await render({
        lines: MILKS,
        items: [ITEM_A],
      });
      lines.answerAddWith({ state: 'failed', error: refusal() });
      const card = document.createElement('button');
      document.body.append(card);

      await fixture.componentInstance.add({
        content: 'Leche entera',
        quantity: 1,
        unit: 'UNIT',
        itemIds: ['item-a'],
        named: false,
        anchor: card,
      });
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(lines.calls.at(-1)).toMatchObject({
        itemIds: ['item-a'],
        options: { askIfAmbiguous: true, reportExtra: true },
      });
      // Two lines, and no "A new line" for a product.
      expect(choiceRows()).toHaveLength(2);
      expect(choiceRows().some((row) => row.classList.contains('new'))).toBe(
        false
      );

      // A new line is never sent for it, whatever asks.
      const before = lines.calls.length;
      fixture.componentInstance.chooseNewLine();
      await fixture.whenStable();
      expect(lines.calls).toHaveLength(before);
    });

    it('says why a chosen line in another unit was refused, marks it, and gives the focus back (backend 0299)', async () => {
      const { fixture, lines } = await render({
        lines: MILKS,
        items: [ITEM_A],
      });
      const before = lines.linesIn();
      lines.answerAddWith({ state: 'failed', error: refusal() });
      const card = document.createElement('button');
      document.body.append(card);
      await fixture.componentInstance.add({
        content: 'Leche entera',
        quantity: 1,
        unit: 'UNIT',
        itemIds: ['item-a'],
        named: false,
        anchor: card,
      });
      await fixture.whenStable();
      fixture.detectChanges();

      lines.answerAddWith({ state: 'failed', error: unitRefusal() });
      const row = choiceRows()[0];
      row?.focus();
      row?.click();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(lines.calls.at(-1)).toMatchObject({
        options: { intoLineId: 'ln-whole' },
      });
      expect(choiceRows()).toHaveLength(0);
      const notice = query(fixture, 'lib-line-composer .notice');
      expect(notice?.textContent).toContain(
        'list.error.addUnitDiffers.MILLILITER'
      );
      expect(
        notice?.querySelectorAll('button:not(.notice-dismiss)')
      ).toHaveLength(0);
      expect([...fixture.componentInstance.tookLines()]).toEqual(['ln-whole']);
      expect(lines.linesIn()).toEqual(before);
      expect(document.activeElement).toBe(card);
      card.remove();
    });

    it('closes the question when the page moves to another list', async () => {
      const { fixture, lines, activatedRoute } = await render({
        lines: MILKS,
        items: [ITEM_A],
      });
      lines.answerAddWith({ state: 'failed', error: refusal() });
      await typeAndAdd(fixture, 'Leche entera');
      expect(fixture.componentInstance.addChoice()?.listId).toBe(LIST_ID);

      activatedRoute.setList('list-2');
      fixture.detectChanges();

      expect(fixture.componentInstance.addChoice()).toBeNull();
      expect(choiceRows()).toHaveLength(0);
    });

    it('leaves words typed while a drawn add was out, when its answer is the question', async () => {
      const { fixture, lines } = await render({
        lines: MILKS,
        items: [ITEM_A],
      });
      lines.holdAdds();
      lines.answerAddWith({ state: 'failed', error: refusal() });

      // A name no loaded line has, so its row is drawn and the field clears.
      const input = field(fixture);
      input.value = 'Huevos';
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      plus(fixture).click();
      fixture.detectChanges();
      expect(field(fixture).value).toBe('');

      field(fixture).value = 'Pan';
      field(fixture).dispatchEvent(new Event('input'));
      fixture.detectChanges();
      lines.releaseAdds();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(field(fixture).value).toBe('Pan');
    });
  });

  /**
   * Plan 0030, section 3.2, and acceptance items 1, 2 and 5.
   *
   * Every one of these is drawn on arrival now, from `myPermissions`, rather than after
   * a control has failed. The old versions of the first three each began by refusing a
   * write, which was the only way the client could learn anything.
   */
  describe('what the page draws, from certainty', () => {
    it('draws the composer for a writer', async () => {
      const { fixture } = await render({ permissions: WRITER });

      expect(query(fixture, 'lib-line-composer')).not.toBeNull();
    });

    it('draws no composer for a read-only caller, and says why on arrival', async () => {
      const { fixture } = await render({ permissions: READ_ONLY });

      expect(query(fixture, 'lib-line-composer')).toBeNull();
      expect(fixture.nativeElement.textContent).toContain(
        'list.readOnly.banner'
      );
    });

    it('gives a read-only caller a row that opens and a number that does not move', async () => {
      const { fixture } = await render({ permissions: READ_ONLY });

      expect(rows(fixture)[0]).toMatchObject({
        // The tap opens the detail sheet, and knowing is not a permission (section
        // 5.1). It followed `DECIDE` while the tap was the tick.
        interactive: true,
        adjustable: false,
        decidable: false,
      });
      // Everything on the list is still there to be read, which is the whole of READ.
      expect(fixture.nativeElement.textContent).toContain('Sourdough loaf');
    });

    it('draws no composer for somebody who only decides', async () => {
      const { fixture } = await render({ permissions: DECIDER });

      expect(query(fixture, 'lib-line-composer')).toBeNull();
    });

    it('tells a writer who does the buying, rather than looking broken', async () => {
      // A screen that takes a new line and then ignores a drag on it needs a sentence
      // naming whose job that is, and it is not an apology (section 7).
      const { fixture } = await render({ permissions: WRITER });

      expect(fixture.nativeElement.textContent).toContain(
        'list.buying.notMine'
      );
      expect(fixture.nativeElement.textContent).not.toContain(
        'list.readOnly.banner'
      );
    });

    it('says neither thing to somebody who can do both', async () => {
      const { fixture } = await render({ permissions: ADMIN });

      expect(query(fixture, 'lib-list-notice')).toBeNull();
    });

    it('gives a list admin the settings sheet, and a writer none', async () => {
      // Acceptance item 5, and its mirror. The overflow that opens the sheet is drawn
      // from `canManage` alone.
      const admin = await render({ permissions: ADMIN });
      expect(settingsAction(admin.fixture)).not.toBeNull();

      const writer = await render({ permissions: WRITER });
      expect(settingsAction(writer.fixture)).toBeNull();
    });

    it('does not move a quantity for somebody who may not decide', async () => {
      // The reel is read only for them, and the guard behind it is silent belt on
      // braces: the sentence explaining it is already on screen.
      const { fixture, lines } = await render({ permissions: WRITER });

      await fixture.componentInstance.changeQuantity({
        lineId: 'ln-1',
        delta: 1,
      });

      expect(lines.calls).toHaveLength(0);
    });
  });

  describe('what it remembers', () => {
    it('stores the zone and the list, not the list alone', async () => {
      // The list route needs both, and there is no `GET /v1/lists/:id` for an id on its
      // own to be resolved through (rule L1).
      const { storage } = await render();

      expect(storage.get(StorageKeys.lastList)).toBe(`${ZONE_ID}/${LIST_ID}`);
    });
  });

  describe('the sheets', () => {
    it('opens each one as a route relative to this page', async () => {
      const { fixture, router } = await render();

      fixture.componentInstance.openLine('ln-1');
      fixture.componentInstance.openSettings();

      const paths = router.navigate.mock.calls.map((call) => call[0]);
      // Every one under the `sheet` marker, which `_openSheet` adds so the callers
      // cannot each be the one that forgets it. Edit, comments and delete are not
      // here: they open from the detail sheet since velista plan 0083.
      expect(paths).toEqual([
        ['sheet', 'lines', 'ln-1', 'detail'],
        ['sheet', 'settings'],
      ]);
    });
  });

  describe('deciding a line', () => {
    it('sends the status rather than a boolean', async () => {
      // `SetApprovalDto` takes `approvalStatus`, so a boolean body is refused by the
      // whitelist before core sees it.
      const { fixture, lines } = await render({ role: 'OWNER' });

      await fixture.componentInstance.act({ action: 'reject', lineId: 'ln-1' });

      expect(lines.calls).toContainEqual({
        kind: 'approval',
        lineId: 'ln-1',
        status: 'REJECTED',
      });
    });

    it('puts a turned down line back with the same call', async () => {
      const { fixture, lines } = await render({ role: 'OWNER' });

      await fixture.componentInstance.act({
        action: 'restore',
        lineId: 'ln-1',
      });

      expect(lines.calls).toContainEqual({
        kind: 'approval',
        lineId: 'ln-1',
        status: 'APPROVED',
      });
    });
  });

  /**
   * Plan 0022, sections 2.1 and 3.4. The first test here is the one that matters: for
   * the whole of `0017` this page took the list room without announcing anybody in it,
   * so the server's viewer set was empty forever and no presence indicator anywhere in
   * the product could ever have something to draw.
   */
  describe('presence', () => {
    it('announces that somebody is looking at the list, and stops on the way out', async () => {
      const { fixture, realtime } = await render();

      expect(realtime.viewedLists.has(LIST_ID)).toBe(true);
      // The intent takes the room with it: the server refuses a presence intent from a
      // socket that is not in `list:{id}`, so the client holds both as one call.
      expect(realtime.rooms).toContain(`list:${LIST_ID}`);

      fixture.destroy();

      expect(realtime.viewedLists.has(LIST_ID)).toBe(false);
      expect(realtime.rooms).not.toContain(`list:${LIST_ID}`);
    });

    it('holds its list live in the line store, and lets go on the way out (velista 0169)', async () => {
      const { fixture, lines } = await render();

      // Held, so a reconnect reads the lines again at once rather than marking stale.
      expect(lines.holdLog).toEqual([`hold:${LIST_ID}`]);

      fixture.destroy();

      expect(lines.holdLog).toEqual([`hold:${LIST_ID}`, `release:${LIST_ID}`]);
    });

    it('names the other people shopping it, in the header', async () => {
      const { fixture } = await render({
        presence: { viewers: { [LIST_ID]: ['u2'] } },
        names: { u2: 'Ana' },
      });

      expect(header(fixture).viewers).toEqual([
        { userId: 'u2', name: 'Ana', role: null, since: null },
      ]);
    });

    // The caller is in the server's viewers, because this page now puts them there.
    // A header that told them they were shopping would be wrong about the one thing
    // it says, so the sentence is where the reader is dropped.
    it('leaves the reader out of it, now that the reader is really in there', async () => {
      const { fixture } = await render({
        presence: { viewers: { [LIST_ID]: ['u1', 'u2'] } },
        names: { u1: 'Me', u2: 'Ana' },
      });

      expect(header(fixture).viewers.map((viewer) => viewer.name)).toEqual([
        'Ana',
      ]);
    });

    // The panel the header opens draws a role beside each name, and the only role the
    // client can know for somebody else is their role in the zone: a list role is not
    // broadcast and no endpoint answers it.
    it('carries each viewer role from the zone memberships', async () => {
      const { fixture } = await render({
        presence: { viewers: { [LIST_ID]: ['u2'] } },
        names: { u2: 'Ana' },
        members: [member('u2', 'Ana', 'ADMIN')],
      });

      expect(header(fixture).viewers).toEqual([
        { userId: 'u2', name: 'Ana', role: 'ADMIN', since: null },
      ]);
    });

    // The members request is a second round trip, so there is a real window where a
    // name has resolved and a role has not. Falling back to MEMBER would demote an
    // owner for the length of it; the panel draws no chip instead.
    it('leaves the role null rather than guessing while the members are in flight', async () => {
      const { fixture } = await render({
        presence: { viewers: { [LIST_ID]: ['u2'] } },
        names: { u2: 'Ana' },
        members: [],
      });

      expect(header(fixture).viewers[0]?.role).toBeNull();
    });

    // Nothing on the wire says when somebody opened the list, so the store's own first
    // sighting is the only instant available and it is null until there is one.
    it('carries when the client first saw each viewer', async () => {
      const at = Date.parse('2026-08-28T15:04:00.000Z');
      const { fixture } = await render({
        presence: {
          viewers: { [LIST_ID]: ['u2'] },
          since: { [LIST_ID]: { u2: at } },
        },
        names: { u2: 'Ana' },
      });

      expect(header(fixture).viewers[0]?.since).toEqual(new Date(at));
    });

    it('says nothing rather than showing an id it could not resolve', async () => {
      const { fixture } = await render({
        presence: { viewers: { [LIST_ID]: ['u2'] } },
        names: {},
      });

      expect(header(fixture).viewers).toEqual([]);
    });

    it('names whoever is editing a line, on that line', async () => {
      const { fixture } = await render({
        lines: [line('ln-1'), line('ln-2', { position: 2 })],
        presence: { editors: { [LIST_ID]: { u2: 'ln-1' } } },
        names: { u2: 'Ana' },
      });

      expect(rows(fixture).map((row) => row.editor)).toEqual(['Ana', null]);
    });

    // Editing is announced by the sheet, so the caller's own intent comes back to
    // them through the store. Telling somebody that they are editing a line is the
    // same mistake as telling them they are shopping the list.
    it('does not name the reader as the editor of their own line', async () => {
      const { fixture } = await render({
        presence: { editors: { [LIST_ID]: { u1: 'ln-1' } } },
        names: { u1: 'Me' },
      });

      expect(rows(fixture)[0]?.editor).toBeNull();
    });
  });

  describe('the empty list', () => {
    it('says so, and offers the composer with focus', async () => {
      const { fixture } = await render({ lines: [] });

      expect(fixture.nativeElement.textContent).toContain('list.empty.title');
      expect(query(fixture, 'lib-line-composer')).not.toBeNull();
    });

    // Velista `0152`, item 4: "everyone here sees it" is false on a private list.
    const body = (fixture: ComponentFixture<ListPage>) =>
      (fixture.nativeElement as HTMLElement)
        .querySelector('.state-body')
        ?.textContent?.trim();

    async function emptyList(options: Options) {
      const rendered = await render({
        lines: [],
        members: [member('u1', 'Me', 'MEMBER')],
        ...options,
      });
      await Promise.resolve();
      await Promise.resolve();
      rendered.fixture.detectChanges();
      return rendered;
    }

    it('says nobody else has it when the list is private and nobody holds it', async () => {
      const { fixture } = await emptyList({
        lists: [list({ sharedWithZone: false, lineCount: 0 })],
        access: [{ membershipId: 'm-u1', permissions: ADMIN }],
      });

      expect(body(fixture)).toBe('list.empty.bodyPrivate');
    });

    it('keeps the shared wording when somebody else holds the private list', async () => {
      const { fixture } = await emptyList({
        lists: [list({ sharedWithZone: false, lineCount: 0 })],
        access: [
          { membershipId: 'm-u1', permissions: ADMIN },
          { membershipId: 'm-toni', permissions: ['READ'] },
        ],
      });

      expect(body(fixture)).toBe('list.empty.body');
    });

    // The settings sheet is a child route, so the page outlives it and must not keep
    // the answer it read before the sheet opened.
    const closeSheet = async (fixture: ComponentFixture<ListPage>) => {
      fixture.debugElement
        .query(By.directive(RouterOutlet))
        .injector.get(RouterOutlet)
        .deactivateEvents.emit({});
      fixture.detectChanges();
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();
    };

    it('reads again when a sheet closes, so a grant made there brings the shared wording back', async () => {
      const access: ListAccessEntry[] = [
        { membershipId: 'm-u1', permissions: ADMIN },
      ];
      const { fixture } = await emptyList({
        lists: [list({ sharedWithZone: false, lineCount: 0 })],
        access,
      });
      expect(body(fixture)).toBe('list.empty.bodyPrivate');

      // Toni was given a row in the settings sheet, which then closed.
      access.push({ membershipId: 'm-toni', permissions: ['READ'] });
      await closeSheet(fixture);

      expect(body(fixture)).toBe('list.empty.body');
    });

    it('reads again after the list is shared with the group and made private again', async () => {
      const access: ListAccessEntry[] = [
        { membershipId: 'm-u1', permissions: ADMIN },
      ];
      const { fixture, lists } = await emptyList({
        lists: [list({ sharedWithZone: false, lineCount: 0 })],
        access,
      });
      expect(body(fixture)).toBe('list.empty.bodyPrivate');

      lists.set([list({ sharedWithZone: true, lineCount: 0 })]);
      fixture.detectChanges();
      expect(body(fixture)).toBe('list.empty.body');

      // The flip on gave Toni a row, and turning it off took nothing back.
      access.push({ membershipId: 'm-toni', permissions: ['READ'] });
      lists.set([list({ sharedWithZone: false, lineCount: 0 })]);
      fixture.detectChanges();
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();

      expect(body(fixture)).toBe('list.empty.body');
    });

    it('keeps the shared wording on a list shared with the group', async () => {
      const { fixture } = await emptyList({
        lists: [list({ sharedWithZone: true, lineCount: 0 })],
      });

      expect(body(fixture)).toBe('list.empty.body');
    });
  });

  describe('a line a chat reply linked to (plan 0032, section 8)', () => {
    it('scrolls the row into view and marks it', async () => {
      const scrollIntoView = jest.fn();
      Element.prototype.scrollIntoView = scrollIntoView;

      const { fixture } = await render({
        line: 'ln-2',
        lines: [line('ln-1'), line('ln-2')],
      });

      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(fixture.componentInstance.markedLine()).toBe('ln-2');
      expect(query(fixture, '.line.marked')?.getAttribute('data-line-id')).toBe(
        'ln-2'
      );
    });

    it('centres and marks a row the catalog linked to past the first frame (velista 0185)', async () => {
      // "See it on the list" opens the list at a line far down it.
      const scrolled: { id: string; options: unknown }[] = [];
      const original = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (
        this: HTMLElement,
        options?: unknown
      ) {
        scrolled.push({ id: this.dataset['lineId'] ?? '', options });
      };
      const many = Array.from({ length: 40 }, (_, index) =>
        line(`ln-${index + 1}`, {
          content: `Line ${index + 1}`,
          position: index + 1,
        })
      );
      jest
        .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
        .mockImplementation(function (this: HTMLElement) {
          const index = Number(
            (this.dataset['lineId'] ?? 'ln-0').replace('ln-', '')
          );
          return { top: index * 60, bottom: index * 60 + 56 } as DOMRect;
        });
      try {
        const { fixture } = await render({ line: 'ln-35', lines: many });

        expect(scrolled).toEqual([
          { id: 'ln-35', options: { block: 'center', behavior: 'auto' } },
        ]);
        expect(fixture.componentInstance.markedLine()).toBe('ln-35');
        expect(
          query(fixture, '.line.marked')?.getAttribute('data-line-id')
        ).toBe('ln-35');
      } finally {
        Element.prototype.scrollIntoView = original;
        jest.restoreAllMocks();
      }
    });

    it('opens no sheet, which is the whole reason it is a query parameter', async () => {
      // All three of this page's line sheets **do** something to a line. A link in a
      // chat message that opened an edit form would have changed what the app is doing
      // because somebody wanted to look at something.
      const scrollIntoView = jest.fn();
      Element.prototype.scrollIntoView = scrollIntoView;

      const { fixture, router } = await render({
        line: 'ln-1',
        lines: [line('ln-1')],
      });

      expect(router.navigate).not.toHaveBeenCalled();
      expect(query(fixture, 'router-outlet')).not.toBeNull();
    });

    it('ignores an id that names no row it can see, and renders normally', async () => {
      // Deleted, or on a list this caller no longer sees: both look the same from
      // here, and a stale link should be inert rather than an error.
      const scrollIntoView = jest.fn();
      Element.prototype.scrollIntoView = scrollIntoView;

      const { fixture } = await render({
        line: 'ln-not-here',
        lines: [line('ln-1')],
      });

      expect(scrollIntoView).not.toHaveBeenCalled();
      expect(fixture.componentInstance.markedLine()).toBeNull();
      expect(query(fixture, '.line.marked')).toBeNull();
      // The page is otherwise exactly the page.
      expect(rows(fixture)).toHaveLength(1);
    });

    it('marks nothing at all on an ordinary arrival', async () => {
      const scrollIntoView = jest.fn();
      Element.prototype.scrollIntoView = scrollIntoView;

      const { fixture } = await render({ lines: [line('ln-1')] });

      expect(scrollIntoView).not.toHaveBeenCalled();
      expect(fixture.componentInstance.markedLine()).toBeNull();
    });
  });
});

/**
 * Velista `0205`: the group is the line under the page header's title, and the head
 * block above the field no longer draws it.
 */
describe('ListPage and the group under the title (velista 0205)', () => {
  afterEach(() => jest.restoreAllMocks());

  function subtitle(fixture: ComponentFixture<ListPage>) {
    return fixture.debugElement
      .query(By.directive(PageHeader))
      .componentInstance.subtitle() as string | null;
  }

  it('passes "in <group>" as the subtitle of the page header', async () => {
    const { fixture } = await render();

    // The testing translator answers with the key; the next spec reads the name.
    expect(subtitle(fixture)).toBe('list.header.inGroup');
    expect(
      query(fixture, 'lib-page-header .heading p.subtitle')?.textContent?.trim()
    ).toBe('list.header.inGroup');
    expect(query(fixture, 'lib-page-header h1')?.textContent?.trim()).toBe(
      'Weekly shop'
    );
  });

  it('reserves an empty line while the group is not known, then fills it', async () => {
    const { fixture, zones } = await render({ zones: [] });

    expect(subtitle(fixture)).toBe('');
    const title = query(fixture, 'lib-page-header h1');
    expect(query(fixture, 'lib-page-header p.subtitle')).not.toBeNull();

    const t = jest.spyOn(TestBed.inject(RokuTranslatorService), 't');
    zones.upsert(zone());
    fixture.detectChanges();

    expect(subtitle(fixture)).toBe('list.header.inGroup');
    const call = t.mock.calls.find(([key]) => key === 'list.header.inGroup');
    expect(call?.[3]).toEqual({ name: 'Flat 3B' });
    // The same h1 in the same stack: nothing was redrawn around the title.
    expect(query(fixture, 'lib-page-header h1')).toBe(title);
  });

  it('draws no subtitle where there is no list to name a group for', async () => {
    const { fixture } = await render({
      zoneError: new GatewayError({
        code: 'forbidden',
        status: 403,
        correlationId: 'cid-403',
      }),
    });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(subtitle(fixture)).toBeNull();
    expect(query(fixture, 'lib-page-header .subtitle')).toBeNull();
  });

  it('draws no group line in the head block', async () => {
    const { fixture } = await render();

    const top = query(fixture, '.page-top');
    expect(top?.querySelector('.in-group')).toBeNull();
    expect(top?.textContent).not.toContain('list.header.inGroup');
  });

  it('leaves the head block empty above the field with nobody else here', async () => {
    const { fixture } = await render();

    const block = query(fixture, '.page-top lib-list-header');
    expect(block?.classList).toContain('empty');
    expect(block?.textContent?.trim()).toBe('');
  });
});

/** The header the page handed down, which is where its presence joins are observable. */
function header(fixture: ComponentFixture<ListPage>) {
  return fixture.debugElement
    .query(By.directive(ListHeader))
    .componentInstance.header();
}

/** The rows the page handed down, in the order it put them in. */
function rows(fixture: ComponentFixture<ListPage>) {
  return fixture.debugElement
    .query(By.directive(LineList))
    .componentInstance.lines() as readonly LineRowVm[];
}

/**
 * Velista `0082`: the zone list can be searched, put in A to Z order, and narrowed to
 * one category at a time.
 */
describe('ListPage: searching and viewing one category', () => {
  function product(
    id: string,
    slug: string,
    parent: string,
    en: string,
    es: string
  ): CatalogItem {
    return {
      id,
      pieceCount: null,
      quantityStep: null,
      name: { es: id, en: id },
      brand: null,
      size: null,
      unit: 'UNIT',
      productGroupId: null,
      categories: [
        {
          id: `cat-${slug}`,
          parentId: `cat-${parent}`,
          slug,
          name: { en, es },
        },
      ],
      offer: null,
      unitBasis: null,
      chainPrices: [],
      imageUrl: null,
      packCount: null,
      approxWeight: null,
    };
  }

  const ITEMS = [
    product('milk', 'milk', 'eggs-milk-and-butter', 'Milk', 'Leche'),
    product(
      'carrot',
      'potatoes-and-carrots',
      'vegetables',
      'Potatoes and carrots',
      'Patatas y zanahorias'
    ),
  ];

  const LINES = [
    line('ln-milk', { content: 'Leche', position: 1, itemIds: ['milk'] }),
    line('ln-carrot', {
      content: 'Zanahorias',
      position: 2,
      itemIds: ['carrot'],
    }),
    line('ln-bags', { content: 'Bolsas', position: 3 }),
  ];

  it('draws the filter in the page header, with no chip row', async () => {
    const { fixture } = await render({ lines: LINES, items: ITEMS });

    expect(filterAction(fixture)).not.toBeNull();
    expect(query(fixture, 'lib-chip-row')).toBeNull();
  });

  it('reads the products of the loaded lines with their prices, and only new ones as lines arrive', async () => {
    const { fixture, lines, itemNames } = await render({
      lines: LINES,
      items: ITEMS,
    });

    expect(itemNames.refreshed).toEqual([['milk', 'carrot']]);

    // A line arriving, which is the same signal a socket event writes.
    await lines.addLine(LIST_ID, 'Pan', 1, ME, {}, ['bread']);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(itemNames.refreshed).toEqual([['milk', 'carrot'], ['bread']]);
  });

  it('draws the not live band for a refused zone room and not for a plain disconnect (plan 0168, D7)', async () => {
    const { fixture, realtime } = await render();

    realtime.setConnected(false);
    fixture.detectChanges();
    expect(header(fixture).live).toBe(true);

    realtime.refuse.add(ZONE_ID);
    realtime.subscribeZone(ZONE_ID);
    fixture.detectChanges();
    expect(header(fixture).live).toBe(false);
  });

  it('reads every product again once the socket comes back (velista 0145)', async () => {
    const { fixture, realtime, itemNames } = await render({
      lines: LINES,
      items: ITEMS,
    });

    realtime.setConnected(false);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(itemNames.refreshed).toHaveLength(1);

    realtime.setConnected(true);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(itemNames.refreshed).toEqual([
      ['milk', 'carrot'],
      ['milk', 'carrot'],
    ]);
  });

  it('does not read the products again on the first connect after the page builds (velista 0145)', async () => {
    const { fixture, realtime, itemNames } = await render({
      lines: LINES,
      items: ITEMS,
      connected: false,
    });
    expect(itemNames.refreshed).toHaveLength(1);

    realtime.setConnected(true);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(itemNames.refreshed).toEqual([['milk', 'carrot']]);
  });

  it('reads the products once when the app comes back and the socket reconnects after it (velista 0145)', async () => {
    const { fixture, realtime, itemNames, resumes } = await render({
      lines: LINES,
      items: ITEMS,
    });

    realtime.setConnected(false);
    resumes.update((count) => count + 1);
    fixture.detectChanges();
    await fixture.whenStable();
    realtime.setConnected(true);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(itemNames.refreshed).toEqual([
      ['milk', 'carrot'],
      ['milk', 'carrot'],
    ]);
  });

  it('reads the products again on a reconnect long after the app came back (velista 0145)', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      const { fixture, realtime, itemNames, resumes } = await render({
        lines: LINES,
        items: ITEMS,
      });

      resumes.update((count) => count + 1);
      fixture.detectChanges();
      await fixture.whenStable();
      realtime.setConnected(false);
      fixture.detectChanges();
      await fixture.whenStable();

      now.mockReturnValue(1_000_000 + 60_000);
      realtime.setConnected(true);
      fixture.detectChanges();
      await fixture.whenStable();

      expect(itemNames.refreshed).toHaveLength(3);
    } finally {
      now.mockRestore();
    }
  });

  it('counts A to Z and a picked category on the filter badge', async () => {
    const { fixture, view } = await render({ lines: LINES, items: ITEMS });

    // Nothing on: no badge, and the plain name.
    expect(filterBadge(fixture)).toBeNull();
    expect(filterAction(fixture)?.classList).not.toContain('is-on');
    expect(
      filterAction(fixture)?.querySelector('lib-filter-icon')
    ).not.toBeNull();
    expect(filterAction(fixture)?.getAttribute('aria-label')).toBe(
      'basket.view.open'
    );

    view.setOrder('alpha');
    fixture.detectChanges();
    expect(filterBadge(fixture)).toBe(1);
    // The funnel in the quiet amber (velista 0202).
    expect(filterAction(fixture)?.classList).toContain('is-on');
    // The name carries the count too, for whoever cannot see the badge.
    expect(filterAction(fixture)?.getAttribute('aria-label')).toBe(
      'basket.view.openCount'
    );

    view.setView('category');
    fixture.detectChanges();
    expect(filterBadge(fixture)).toBe(1);

    view.pickCategory('cat-milk');
    fixture.detectChanges();
    expect(filterBadge(fixture)).toBe(2);
  });

  it('draws only the picked category, under an h2 naming it from its data', async () => {
    const { fixture, view } = await render({ lines: LINES, items: ITEMS });

    view.pickCategory('cat-potatoes-and-carrots');
    fixture.detectChanges();

    expect(rows(fixture).map((row) => row.id)).toEqual(['ln-carrot']);
    const heading = query(fixture, 'h2.category-heading');
    expect(heading?.textContent?.trim()).toBe('Potatoes and carrots');
  });

  it('puts a line with no products under No category', async () => {
    const { fixture, view } = await render({ lines: LINES, items: ITEMS });

    view.pickCategory('NONE');
    fixture.detectChanges();

    expect(rows(fixture).map((row) => row.id)).toEqual(['ln-bags']);
    expect(query(fixture, 'h2.category-heading')?.textContent?.trim()).toBe(
      'list.view.noCategory'
    );
  });

  /**
   * Velista `0117`: the composer's field is the list's only search. Typing draws the
   * lines that match, then from the third character the catalog, in place of the
   * list, and the phone's back button empties the field through the entry the first
   * character pushed (rule F2).
   */
  describe('one field finds and adds (velista 0117)', () => {
    function field(fixture: ComponentFixture<ListPage>): HTMLInputElement {
      return query(
        fixture,
        'lib-line-composer input.field'
      ) as HTMLInputElement;
    }

    function typeInto(fixture: ComponentFixture<ListPage>, text: string): void {
      const input = field(fixture);
      input.value = text;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    }

    it('sets the store’s query and pushes search=1 on the first keystroke', async () => {
      const { fixture, router, activatedRoute, view } = await render({
        lines: LINES,
        items: ITEMS,
      });

      typeInto(fixture, 'l');

      expect(view.query()).toBe('l');
      expect(router.navigate).toHaveBeenCalledWith([], {
        relativeTo: activatedRoute,
        queryParams: { search: '1' },
        queryParamsHandling: 'merge',
      });
      // A push: nothing asked the router to replace the entry.
      expect(router.navigate.mock.calls[0][1]).not.toHaveProperty('replaceUrl');

      typeInto(fixture, 'le');
      expect(router.navigate).toHaveBeenCalledTimes(1);
    });

    it('draws the lines and no catalog for two characters, and both from three, lines first', async () => {
      const { fixture } = await render({ lines: LINES, items: ITEMS });

      // Not "le", which the carrot's category, "Vegetables", holds too: the search
      // matches a category's name since velista `0118`.
      typeInto(fixture, 'ch');

      expect(query(fixture, '.results-heading')?.textContent).toContain(
        'list.add.resultsOnList'
      );
      expect(rows(fixture).map((row) => row.id)).toEqual(['ln-milk']);
      expect(query(fixture, '.catalog')).toBeNull();

      typeInto(fixture, 'lec');

      const results = query(fixture, '.results') as HTMLElement;
      const headings = [...results.querySelectorAll('.results-heading')].map(
        (one) => one.textContent?.trim() ?? ''
      );
      expect(headings[0]).toContain('list.add.resultsOnList');
      expect(headings[1]).toBe('list.add.resultsCatalog');
      expect(query(fixture, '.catalog lib-suggestion-list')).not.toBeNull();
    });

    it('says so when nothing on the list matches', async () => {
      const { fixture } = await render({ lines: LINES, items: ITEMS });

      typeInto(fixture, 'zz');

      expect(query(fixture, '.results-heading')?.textContent?.trim()).toBe(
        'list.add.resultsNone'
      );
      expect(query(fixture, '.results lib-line-list')).toBeNull();
    });

    it('hides the filter while the results show, and draws it again after', async () => {
      const { fixture } = await render({ lines: LINES, items: ITEMS });

      typeInto(fixture, 'le');
      expect(filterAction(fixture)).toBeNull();

      typeInto(fixture, '');
      expect(filterAction(fixture)).not.toBeNull();
    });

    it('draws no search of its own beside the filter', async () => {
      const { fixture } = await render({ lines: LINES, items: ITEMS });

      expect(filterAction(fixture)).not.toBeNull();
      expect(query(fixture, '[aria-label="basket.search.open"]')).toBeNull();
    });

    it('empties the field and shows the list when back takes search=1 off', async () => {
      const { fixture, view, activatedRoute } = await render({
        lines: LINES,
        items: ITEMS,
      });
      typeInto(fixture, 'leche');
      // The push lands.
      activatedRoute.setQuery({ search: '1' });
      fixture.detectChanges();
      await fixture.whenStable();

      // The phone's back button: a popstate onto the entry without the parameter.
      activatedRoute.setQuery({});
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(field(fixture).value).toBe('');
      expect(view.query()).toBe('');
      expect(query(fixture, '.results')).toBeNull();
      expect(rows(fixture)).toHaveLength(LINES.length);
    });

    it('takes search=1 off through PageNavigation.back when the field is emptied', async () => {
      const { fixture, router, activatedRoute } = await render({
        lines: LINES,
        items: ITEMS,
      });
      typeInto(fixture, 'le');
      activatedRoute.setQuery({ search: '1' });
      fixture.detectChanges();
      await fixture.whenStable();

      typeInto(fixture, '');
      await fixture.whenStable();

      expect(router.createUrlTree).toHaveBeenCalledWith(
        ['.'],
        expect.objectContaining({
          queryParams: { search: null },
          queryParamsHandling: 'merge',
        })
      );
      // Nothing of this app is behind a spec's first entry, so the fallback
      // replaces, and never leaves the app.
      expect(router.navigateByUrl).toHaveBeenCalledWith(
        '/velista/en/zones/z/lists/l',
        { replaceUrl: true }
      );
    });

    it('empties the field on Escape, which takes the entry off the same way', async () => {
      const { fixture, router, activatedRoute } = await render({
        lines: LINES,
        items: ITEMS,
      });
      typeInto(fixture, 'le');
      activatedRoute.setQuery({ search: '1' });
      fixture.detectChanges();
      await fixture.whenStable();

      field(fixture).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape' })
      );
      fixture.detectChanges();
      await fixture.whenStable();

      expect(field(fixture).value).toBe('');
      expect(router.navigateByUrl).toHaveBeenCalledWith(
        '/velista/en/zones/z/lists/l',
        { replaceUrl: true }
      );
    });

    it('replaces search=1 away on a cold load with an empty field', async () => {
      const { router } = await render({
        lines: LINES,
        items: ITEMS,
        search: true,
      });

      expect(router.navigateByUrl).toHaveBeenCalledWith(
        '/velista/en/zones/z/lists/l',
        { replaceUrl: true }
      );
    });

    describe('coming back from another page', () => {
      const RETURNED = {
        view: {
          state: { ...DEFAULT_LIST_VIEW_STATE, order: 'alpha' },
          openTrips: new Set<string>(),
        },
        words: 'le',
        dueExpanded: false,
        scrollTop: 0,
      };

      it('comes back to the words, their results and the order it was left on', async () => {
        const { fixture, router, view, returns } = await render({
          lines: LINES,
          items: ITEMS,
          search: true,
          returned: RETURNED,
        });

        expect(returns.recall).toHaveBeenCalledWith(`list:${LIST_ID}`);
        expect(field(fixture).value).toBe('le');
        expect(query(fixture, '#list-results')).not.toBeNull();
        expect(view.order()).toBe('alpha');
        // The open search entry stays: the field holds the words it stands for.
        expect(router.navigateByUrl).not.toHaveBeenCalled();
      });

      it('leaves the words out on an entry whose search was closed', async () => {
        const { fixture, router, view } = await render({
          lines: LINES,
          items: ITEMS,
          returned: RETURNED,
        });

        expect(field(fixture).value).toBe('');
        expect(router.navigate).not.toHaveBeenCalled();
        expect(view.order()).toBe('alpha');
      });

      it('keeps the words and the view as it is left', async () => {
        const { fixture, activatedRoute, view, returns } = await render({
          lines: LINES,
          items: ITEMS,
        });
        view.setOrder('alpha');
        typeInto(fixture, 'le');
        activatedRoute.setQuery({ search: '1' });
        fixture.detectChanges();
        await fixture.whenStable();

        fixture.destroy();

        expect(returns.keep).toHaveBeenCalledWith(`list:${LIST_ID}`, {
          view: {
            state: { ...DEFAULT_LIST_VIEW_STATE, order: 'alpha' },
            openTrips: expect.any(Set),
          },
          words: 'le',
          dueExpanded: false,
          scrollTop: 0,
        });
      });
    });

    /**
     * Velista `0189`, section 4: the bar stays while somebody types, and the first
     * touch drag of the column takes the keyboard down instead. The words, the
     * results and `?search=1` stay.
     */
    it('releases the field on a touch drag of the column, and keeps the words and the results', async () => {
      const { fixture, router, activatedRoute } = await render({
        lines: LINES,
        items: ITEMS,
      });
      typeInto(fixture, 'le');
      activatedRoute.setQuery({ search: '1' });
      fixture.detectChanges();
      await fixture.whenStable();
      field(fixture).focus();
      router.navigate.mockClear();
      router.navigateByUrl.mockClear();

      touchDrag(query(fixture, '#list-results') as HTMLElement);
      fixture.detectChanges();
      await fixture.whenStable();

      expect(document.activeElement).not.toBe(field(fixture));
      expect(field(fixture).value).toBe('le');
      expect(query(fixture, '#list-results')).not.toBeNull();
      expect(router.navigate).not.toHaveBeenCalled();
      expect(router.navigateByUrl).not.toHaveBeenCalled();
    });

    it('changes nothing on a drag while the field has no focus', async () => {
      const { fixture } = await render({ lines: LINES, items: ITEMS });
      typeInto(fixture, 'le');
      const elsewhere = document.createElement('button');
      document.body.appendChild(elsewhere);
      elsewhere.focus();

      touchDrag(query(fixture, '#list-results') as HTMLElement);
      fixture.detectChanges();

      expect(document.activeElement).toBe(elsewhere);
      expect(field(fixture).value).toBe('le');
      expect(query(fixture, '#list-results')).not.toBeNull();
      elsewhere.remove();
    });

    it('takes the column back to where the field pins when the results first show, and not on a return', async () => {
      const scrollTo = jest.fn();
      const original = HTMLElement.prototype.scrollTo;
      HTMLElement.prototype.scrollTo = scrollTo;
      try {
        const { fixture } = await render({ lines: LINES, items: ITEMS });
        // Somebody far down the list. jsdom lays nothing out, so the viewers row
        // ends at 0 and that is where the field pins.
        Object.defineProperty(query(fixture, 'main.page'), 'scrollTop', {
          configurable: true,
          value: 400,
        });
        typeInto(fixture, 'le');
        await fixture.whenStable();

        expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });
        expect(scrollTo).toHaveBeenCalledTimes(1);

        // A second character is the same showing.
        typeInto(fixture, 'lec');
        await fixture.whenStable();
        expect(scrollTo).toHaveBeenCalledTimes(1);

        TestBed.resetTestingModule();
        scrollTo.mockClear();
        const back = await render({
          lines: LINES,
          items: ITEMS,
          search: true,
          returned: {
            view: {
              state: DEFAULT_LIST_VIEW_STATE,
              openTrips: new Set<string>(),
            },
            words: 'le',
            dueExpanded: false,
            scrollTop: 120,
          },
        });
        await back.fixture.whenStable();

        expect(scrollTo).not.toHaveBeenCalledWith({
          top: 0,
          behavior: 'auto',
        });
      } finally {
        HTMLElement.prototype.scrollTo = original;
      }
    });

    it('leaves a column that has not scrolled past the field where it is', async () => {
      // Back to the very top would bring the viewers row back over the field and
      // move the field under the thumb (velista 0189, decision G).
      const scrollTo = jest.fn();
      const original = HTMLElement.prototype.scrollTo;
      HTMLElement.prototype.scrollTo = scrollTo;
      try {
        const { fixture } = await render({ lines: LINES, items: ITEMS });
        typeInto(fixture, 'le');
        await fixture.whenStable();

        expect(scrollTo).not.toHaveBeenCalled();
      } finally {
        HTMLElement.prototype.scrollTo = original;
      }
    });

    it('clears the field, drops the results and keeps focus after an add', async () => {
      const { fixture, lines } = await render({ lines: LINES, items: ITEMS });
      field(fixture).focus();
      typeInto(fixture, 'Pan');

      (
        query(fixture, 'lib-line-composer form.composer') as HTMLFormElement
      ).dispatchEvent(new Event('submit'));
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(lines.linesIn(LIST_ID).map((one) => one.content)).toContain('Pan');
      expect(field(fixture).value).toBe('');
      expect(document.activeElement).toBe(field(fixture));
      expect(query(fixture, '.results')).toBeNull();
    });

    it('keeps the keyboard up: a press in the results does not take focus', async () => {
      const { fixture } = await render({ lines: LINES, items: ITEMS });
      typeInto(fixture, 'le');
      const press = new MouseEvent('mousedown', {
        bubbles: true,
        cancelable: true,
      });

      query(fixture, '.results lib-line-list')?.dispatchEvent(press);

      expect(press.defaultPrevented).toBe(true);
    });

    it('makes the field a search box that controls the results', async () => {
      const { fixture } = await render({ lines: LINES, items: ITEMS });

      expect(field(fixture).getAttribute('role')).toBe('searchbox');
      expect(field(fixture).getAttribute('aria-controls')).toBe('list-results');
      typeInto(fixture, 'le');
      expect(query(fixture, '#list-results')).not.toBeNull();
    });

    it('keeps search=1 on the filter sheet, so closing it comes back to the words', async () => {
      const { fixture, router, activatedRoute } = await render({
        lines: LINES,
        items: ITEMS,
        search: true,
      });

      fixture.componentInstance.openFilter();

      expect(router.navigate).toHaveBeenCalledWith(['sheet', 'filter'], {
        relativeTo: activatedRoute,
        queryParams: { search: '1' },
      });
    });
  });

  it('orders A to Z and hands the search down for the mark', async () => {
    const { fixture, view } = await render({ lines: LINES, items: ITEMS });

    view.setOrder('alpha');
    view.search('LECHE');
    fixture.detectChanges();

    expect(rows(fixture).map((row) => row.id)).toEqual(['ln-milk']);
    expect(
      fixture.debugElement
        .query(By.directive(LineList))
        .componentInstance.highlight()
    ).toBe('leche');
  });

  it('says so and offers Reset when the view leaves nothing to draw', async () => {
    const { fixture, view } = await render({
      lines: [LINES[0]],
      items: ITEMS,
    });

    view.pickCategory('cat-potatoes-and-carrots');
    fixture.detectChanges();

    expect(query(fixture, 'lib-line-list')).toBeNull();
    expect(query(fixture, '.state-title')?.textContent?.trim()).toBe(
      'list.view.none'
    );

    (query(fixture, '.state-action') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(rows(fixture).map((row) => row.id)).toEqual(['ln-milk']);
  });

  it('opens the filter sheet under the sheet marker', async () => {
    const { fixture, router } = await render({ lines: LINES, items: ITEMS });

    fixture.componentInstance.openFilter();

    expect(router.navigate).toHaveBeenCalledWith(
      ['sheet', 'filter'],
      expect.anything()
    );
  });

  it('gives the view store back when the page is left', async () => {
    const { fixture, view } = await render({ lines: LINES, items: ITEMS });
    view.search('leche');
    view.pickCategory('cat-milk');

    fixture.destroy();

    expect(view.query()).toBe('');
    expect(view.picked()).toBeNull();
  });
});

/** Velista `0088`: the zone list grouped by trip. */
describe('ListPage: a search keeps its rows still (velista 0223, test 10)', () => {
  const LINES = [
    line('apples', { content: 'Apples', position: 1 }),
    line('avocado', { content: 'Avocado', position: 2 }),
    line('almonds', { content: 'Almonds', position: 3 }),
    line('milk', { content: 'Milk', position: 4 }),
  ];
  const ids = (fixture: ComponentFixture<ListPage>) =>
    rows(fixture).map((row) => row.id);

  /** Almonds joins the list again, as a step from 0 or an event would make it. */
  function almondsJoins(lines: FakeLineStore): void {
    lines.set(
      lines
        .linesIn(LIST_ID)
        .map((held) =>
          held.id === 'almonds'
            ? { ...held, joinedAt: new Date(Date.UTC(2026, 0, 2)), version: 2 }
            : held
        )
    );
  }

  it('takes the snapshot when the words change, keeps it while they stay, and drops it when the field empties', async () => {
    const { fixture, lines, view } = await render({ lines: LINES });

    expect(fixture.componentInstance.searchRanks()).toBeUndefined();

    view.search('a');
    fixture.detectChanges();
    const taken = fixture.componentInstance.searchRanks();

    expect(taken).toBeDefined();
    expect(ids(fixture)).toEqual(['apples', 'avocado', 'almonds']);

    almondsJoins(lines);
    fixture.detectChanges();

    // The result that joined keeps its place, and the snapshot is the same one.
    expect(fixture.componentInstance.searchRanks()).toBe(taken);
    expect(ids(fixture)).toEqual(['apples', 'avocado', 'almonds']);

    view.search('');
    fixture.detectChanges();

    expect(fixture.componentInstance.searchRanks()).toBeUndefined();
    expect(ids(fixture)).toEqual(['almonds', 'apples', 'avocado', 'milk']);

    // New words take the order again.
    view.search('a');
    fixture.detectChanges();

    expect(fixture.componentInstance.searchRanks()).not.toBe(taken);
    expect(ids(fixture)).toEqual(['almonds', 'apples', 'avocado']);
  });
});

describe('ListPage: the zone list grouped by trip', () => {
  function trip(id: string, overrides: Partial<Trip> = {}): Trip {
    return {
      id,
      kind: 'BASKET',
      name: null,
      live: false,
      startedAt: new Date('2026-09-12T10:00:00.000Z'),
      lineCount: 1,
      boughtLineCount: 1,
      ...overrides,
    };
  }

  function tripRow(lineId: string, overrides: Partial<TripRow> = {}): TripRow {
    return {
      lineId,
      asked: 1,
      bought: 0,
      left: 1,
      outcome: 'NOT_BOUGHT',
      settledByUserId: null,
      ...overrides,
    };
  }

  async function settle(fixture: ComponentFixture<ListPage>): Promise<void> {
    for (let turn = 0; turn < 3; turn += 1) {
      await fixture.whenStable();
      fixture.detectChanges();
    }
  }

  function groups(fixture: ComponentFixture<ListPage>) {
    return fixture.debugElement
      .queryAll(By.directive(TripGroup))
      .map((found) => (found.componentInstance as TripGroup).group());
  }

  const LIVE = trip('b-live', { live: true, name: 'Thursday shop' });
  const PAST = trip('b-past', { name: 'Weekend shop' });

  const LINES = [
    line('bread', { content: 'Bread', position: 1, quantity: 2 }),
    line('rice', {
      content: 'Rice',
      position: 2,
      quantity: 1,
      claimed: true,
      claimedByUserId: 'user-toni',
    }),
    line('milk', {
      content: 'Milk',
      position: 3,
      quantity: 0,
      boughtCount: 4,
    }),
    line('saffron', {
      content: 'Saffron',
      position: 4,
      quantity: 0,
      boughtCount: 0,
    }),
    line('eggs', { content: 'Eggs', position: 5, quantity: 3 }),
  ];

  async function grouped() {
    const rendered = await render({
      lines: LINES,
      trips: { live: [LIVE], items: [PAST], nextCursor: null },
      tripRows: {
        'b-live': [tripRow('rice')],
        'b-past': [tripRow('milk', { outcome: 'BOUGHT', bought: 2, left: 0 })],
      },
    });
    await settle(rendered.fixture);
    return rendered;
  }

  it('costs one heads read and one rows read on arrival, the newest live trip open', async () => {
    const { fixture, tripCalls } = await grouped();

    expect(tripCalls.heads).toBe(1);
    expect(tripCalls.rows).toEqual(['b-live']);
    expect(groups(fixture).map((group) => [group.key, group.open])).toEqual([
      ['BASKET:b-live', true],
      ['BASKET:b-past', false],
    ]);
  });

  it('draws To buy first and a claimed line in its live trip, and no zero line never bought (velista 0192)', async () => {
    const { fixture } = await grouped();

    expect(rows(fixture).map((row) => row.id)).toEqual(['bread', 'eggs']);
    const [live] = groups(fixture);
    expect(live.rows?.map((row) => [row.lineId, row.mark])).toEqual([
      ['rice', 'claimed'],
    ]);
    expect(live.liveBy).toBe('Toni');
  });

  it("asks for a past trip's rows when it opens, and not again on a second opening", async () => {
    const { fixture, tripCalls } = await grouped();

    fixture.componentInstance.toggleTrip('BASKET:b-past');
    await settle(fixture);
    fixture.componentInstance.toggleTrip('BASKET:b-past');
    fixture.componentInstance.toggleTrip('BASKET:b-past');
    await settle(fixture);

    expect(tripCalls.rows).toEqual(['b-live', 'b-past']);
    expect(groups(fixture)[1].rows?.map((row) => row.lineId)).toEqual(['milk']);
  });

  it('reads every trip under a category and draws none that holds no line in it', async () => {
    const { fixture, tripCalls, view } = await grouped();

    // No line carries a product, so every line is "No category" and none is in this.
    view.pickCategory('dairy');
    await settle(fixture);

    expect(tripCalls.rows).toEqual(['b-live', 'b-past']);
    expect(groups(fixture)).toEqual([]);
  });

  // velista 0222, target 1: a trip row opens the sheet of that buy, not the line's.
  it('opens the sheet of the buy when a trip row is tapped', async () => {
    const { fixture, router } = await grouped();

    fixture.debugElement
      .query(By.directive(TripGroup))
      .triggerEventHandler('opened', {
        kind: 'BASKET',
        tripId: 'b-past',
        lineId: 'rice',
      });

    expect(router.navigate).toHaveBeenCalledWith(
      ['sheet', 'trips', 'basket', 'b-past', 'lines', 'rice'],
      expect.anything()
    );
  });

  // velista 0222, target 15: the sheet closes before its write answers, so the page
  // says what came of it.
  it('says how many are on the list after the sheet of a buy raised a line', async () => {
    const { fixture } = await grouped();

    TestBed.inject(TripBuySheetEvents).added('rice');
    fixture.detectChanges();

    expect(fixture.componentInstance.announcement()).toBe(
      'list.tripBuy.announced'
    );
  });

  it('says on the page that the raise from the sheet of a buy failed', async () => {
    const { fixture } = await grouped();

    TestBed.inject(TripBuySheetEvents).failed('rice');
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      'list.error'
    );
  });

  it('flattens the page while searching, and puts the groups back as they were (test 10)', async () => {
    const { fixture, view } = await grouped();
    fixture.componentInstance.toggleTrip('BASKET:b-past');
    await settle(fixture);

    view.search('milk');
    fixture.detectChanges();

    expect(groups(fixture)).toEqual([]);
    // A line at zero that lives only in an old trip is found, with its reel.
    expect(rows(fixture).map((row) => row.id)).toEqual(['milk']);

    view.search('');
    fixture.detectChanges();

    expect(groups(fixture).map((group) => group.open)).toEqual([true, true]);
  });

  it('keeps the lines usable when the trips fail, and offers a retry (test 13)', async () => {
    const { fixture, tripCalls } = await render({
      lines: LINES,
      trips: 'fail',
    });
    await settle(fixture);

    expect(rows(fixture).length).toBeGreaterThan(0);
    expect(query(fixture, '.trips-failed')?.textContent).toContain(
      'list.trips.failed'
    );

    (
      query(fixture, '.trips-failed .state-action') as HTMLButtonElement
    ).click();
    await settle(fixture);

    expect(tripCalls.heads).toBe(2);
  });

  it('draws nothing under the lines to buy when the list has no history', async () => {
    const { fixture } = await render({ lines: LINES });
    await settle(fixture);

    // No heading over them since velista 0189: "To buy" went with the reorder mode.
    expect(query(fixture, 'lib-to-buy-heading')).toBeNull();
    expect(groups(fixture)).toEqual([]);
    expect(query(fixture, '.trips-older')).toBeNull();
  });

  it('gives the trips back when the page is left', async () => {
    const { fixture, trips } = await grouped();

    fixture.destroy();

    expect(trips.state()).toBe('idle');
    expect(trips.live()).toEqual([]);
  });
});

describe('ListPage: the lines the list suggests (velista 0089)', () => {
  async function settle(fixture: ComponentFixture<ListPage>): Promise<void> {
    for (let turn = 0; turn < 3; turn += 1) {
      await fixture.whenStable();
      fixture.detectChanges();
    }
  }

  function due(lineId: string, overrides: Partial<DueLine> = {}): DueLine {
    return {
      lineId,
      reason: 'PERIOD',
      periodDays: 7,
      daysSinceBought: 5,
      tripsWith: null,
      tripsSeen: null,
      quantity: 2,
      ...overrides,
    };
  }

  const bought = { quantity: 0, boughtCount: 4 };

  const LINES = [
    line('bread', { content: 'Bread', position: 1, quantity: 2 }),
    line('eggs', { content: 'Eggs', position: 2, ...bought }),
    line('coffee', { content: 'Coffee', position: 3, ...bought }),
    line('saffron', {
      content: 'Saffron',
      position: 4,
      quantity: 0,
      boughtCount: 0,
    }),
    line('yogurt', { content: 'Yogurt', position: 5, ...bought }),
    line('butter', { content: 'Butter', position: 6, ...bought }),
    line('rice', { content: 'Rice', position: 7, ...bought }),
  ];

  const DUE = [
    due('coffee'),
    due('eggs', { quantity: 1 }),
    due('yogurt'),
    due('butter'),
    due('rice'),
  ];

  async function suggested(options: Options = {}) {
    const rendered = await render({ lines: LINES, due: DUE, ...options });
    await settle(rendered.fixture);
    return rendered;
  }

  function dueRows(fixture: ComponentFixture<ListPage>) {
    return fixture.debugElement
      .queryAll(By.directive(DueLineRow))
      .map((found) => (found.componentInstance as DueLineRow).row());
  }

  function lists(fixture: ComponentFixture<ListPage>) {
    return fixture.debugElement
      .queryAll(By.directive(LineList))
      .map((found) =>
        (found.componentInstance as LineList).lines().map((row) => row.id)
      );
  }

  function addButton(fixture: ComponentFixture<ListPage>, lineId: string) {
    const found = query(fixture, `[data-due-line-id="${lineId}"] .add`);
    if (found === null) {
      throw new Error(`no add button for ${lineId}`);
    }
    return found as HTMLButtonElement;
  }

  function plus(fixture: ComponentFixture<ListPage>, lineId: string) {
    return fixture.nativeElement.querySelectorAll(
      `[data-due-line-id="${lineId}"] lib-quantity-stepper .step`
    )[1] as HTMLButtonElement;
  }

  it('reads the due lines once the lines are in, and draws three after the wanted lines', async () => {
    const { fixture, dueCalls } = await suggested();

    expect(dueCalls.reads).toBe(1);
    // An h2 under the page's h1 since velista 0189 (decision J).
    expect(query(fixture, '.due-label')?.tagName).toBe('H2');
    expect(dueRows(fixture).map((row) => row.lineId)).toEqual([
      'coffee',
      'eggs',
      'yogurt',
    ]);
    // The zero line never bought is not drawn at rest (velista 0192), so nothing
    // is left for a list below the due rows.
    expect(lists(fixture)).toEqual([['bread']]);

    const section = query(fixture, 'section.due') as HTMLElement;
    const [wanted] = Array.from(
      fixture.nativeElement.querySelectorAll('lib-line-list')
    ) as HTMLElement[];
    expect(
      wanted.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('shows every due line after "Show more suggestions", and focuses the first new one', async () => {
    const { fixture } = await suggested();
    const more = query(fixture, '.due-more') as HTMLButtonElement;
    expect(more.textContent).toContain('list.due.more');

    more.click();
    await settle(fixture);

    expect(dueRows(fixture).map((row) => row.lineId)).toEqual([
      'coffee',
      'eggs',
      'yogurt',
      'butter',
      'rice',
    ]);
    expect(query(fixture, '.due-more')).toBeNull();
    expect(document.activeElement).toBe(addButton(fixture, 'butter'));
  });

  it('has no "Show more suggestions" at three or fewer', async () => {
    const { fixture } = await suggested({ due: DUE.slice(0, 3) });

    expect(dueRows(fixture)).toHaveLength(3);
    expect(query(fixture, '.due-more')).toBeNull();
  });

  it('gives a reader and a writer who may not decide no section (test 2)', async () => {
    for (const permissions of [READ_ONLY, WRITER]) {
      const { fixture } = await suggested({ permissions });

      expect(query(fixture, 'section.due')).toBeNull();
      expect(dueRows(fixture)).toEqual([]);
    }

    const { fixture } = await suggested({ permissions: DECIDER });
    expect(dueRows(fixture)).toHaveLength(3);
  });

  it('draws no section during a search, or when nothing is due (test 4)', async () => {
    const { fixture, view } = await suggested();

    expect(query(fixture, 'section.due')).not.toBeNull();

    view.search('coffee');
    fixture.detectChanges();
    expect(query(fixture, 'section.due')).toBeNull();

    const empty = await suggested({ due: [] });
    expect(query(empty.fixture, 'section.due')).toBeNull();
    expect(lists(empty.fixture)).toHaveLength(1);
  });

  it('says nothing when the read fails, and the lines still draw (section 3)', async () => {
    const { fixture } = await suggested({ due: 'fail' });

    expect(query(fixture, 'section.due')).toBeNull();
    // This list has no trip, so its bought lines at zero stay last in To buy rather
    // than on neither side (velista 0095, section 5). The zero line never bought is
    // not drawn at rest (velista 0192).
    expect(rows(fixture).map((row) => row.id)).toEqual([
      'bread',
      'eggs',
      'coffee',
      'yogurt',
      'butter',
      'rice',
    ]);
  });

  it('draws no line at 0 in To buy while the trips are loading, and keeps the due rows (velista 0192, owner ruling)', async () => {
    const loading = await suggested({ trips: 'pending', due: 'fail' });
    expect(rows(loading.fixture).map((row) => row.id)).toEqual(['bread']);

    const withDue = await suggested({ trips: 'pending' });
    expect(dueRows(withDue.fixture).map((row) => row.lineId)).toEqual([
      'coffee',
      'eggs',
      'yogurt',
    ]);
    expect(lists(withDue.fixture)).toEqual([['bread']]);
  });

  it('adds the suggested amount through the reel write, and the row stays in its place saying so (test 6)', async () => {
    const { fixture, lines } = await suggested();
    const scrolled = jest.fn();
    Element.prototype.scrollIntoView = scrolled;

    addButton(fixture, 'eggs').click();
    await settle(fixture);

    expect(lines.calls).toContainEqual({
      kind: 'quantity',
      lineId: 'eggs',
      delta: 1,
    });
    // The taken row stays where it was, and the next suggestion is drawn beside it.
    const rows = dueRows(fixture);
    expect(rows.map((row) => row.lineId)).toEqual([
      'coffee',
      'eggs',
      'yogurt',
      'butter',
    ]);
    expect(rows[1].added).toBe(1);
    expect(query(fixture, '[data-due-line-id="eggs"] .add')).toBeNull();
    // Now a wanted line, at its list position.
    expect(lists(fixture)[0]).toEqual(['bread', 'eggs']);
    expect(fixture.componentInstance.announcement()).toBe('list.due.added');
    // Focus stays on the taken row, and nothing scrolls to the line.
    expect(document.activeElement).toBe(
      query(fixture, '[data-due-line-id="eggs"] .body')
    );
    expect(scrolled).not.toHaveBeenCalled();
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it('goes to the line when a taken row is tapped', async () => {
    const { fixture } = await suggested();
    addButton(fixture, 'eggs').click();
    await settle(fixture);

    (
      query(fixture, '[data-due-line-id="eggs"] .body') as HTMLButtonElement
    ).click();
    await settle(fixture);

    expect(fixture.componentInstance.markedLine()).toBe('eggs');
    expect(document.activeElement).toBe(
      query(fixture, 'li.line[data-line-id="eggs"] .row')
    );
  });

  it('forgets the taken rows on another list', async () => {
    const { fixture, activatedRoute } = await suggested();
    addButton(fixture, 'eggs').click();
    await settle(fixture);
    expect(dueRows(fixture).some((row) => row.added !== undefined)).toBe(true);

    activatedRoute.setList('list-2');
    await settle(fixture);

    expect(dueRows(fixture).some((row) => row.added !== undefined)).toBe(false);
  });

  it('moves focus to the due row of a line lowered to 0 there, and says nothing (velista 0192)', async () => {
    const { fixture } = await suggested({
      lines: [
        line('bread', { content: 'Bread', position: 1, quantity: 2 }),
        line('eggs', { content: 'Eggs', position: 2, quantity: 1 }),
        line('milk', { content: 'Milk', position: 3, quantity: 3 }),
        line('coffee', { content: 'Coffee', position: 4, ...bought }),
      ],
      due: [due('eggs'), due('coffee')],
    });
    expect(lists(fixture)[0]).toEqual(['bread', 'eggs', 'milk']);
    jest.useFakeTimers();
    try {
      query(fixture, 'li.line[data-line-id="eggs"] .step.minus')?.focus();

      fixture.componentInstance.stepQuantity({
        lineId: 'eggs',
        step: { from: 1, to: 0, repeat: false },
      });
      // The trash is written at once and its row goes with the answer (velista 0199).
      await jest.advanceTimersByTimeAsync(QUANTITY_STEP_QUIET_MS);
      fixture.detectChanges();
      fixture.detectChanges();
    } finally {
      jest.useRealTimers();
    }

    expect(dueRows(fixture).map((row) => row.lineId)).toEqual([
      'eggs',
      'coffee',
    ]);
    expect(document.activeElement).toBe(
      query(fixture, '[data-due-line-id="eggs"] .step.minus')
    );
    expect(fixture.componentInstance.announcement()).toBe('');
  });

  it('says the sentence for a line lowered to 0 into a due row past the few drawn, and focuses the next row (velista 0192)', async () => {
    const { fixture } = await suggested({
      lines: [
        line('bread', { content: 'Bread', position: 1, quantity: 2 }),
        line('coffee', { content: 'Coffee', position: 2, ...bought }),
        line('yogurt', { content: 'Yogurt', position: 3, ...bought }),
        line('butter', { content: 'Butter', position: 4, ...bought }),
        line('eggs', { content: 'Eggs', position: 5, quantity: 1 }),
        line('milk', { content: 'Milk', position: 6, quantity: 3 }),
      ],
      due: [due('coffee'), due('yogurt'), due('butter'), due('eggs')],
    });
    expect(lists(fixture)[0]).toEqual(['bread', 'eggs', 'milk']);
    jest.useFakeTimers();
    try {
      query(fixture, 'li.line[data-line-id="eggs"] .step.minus')?.focus();

      fixture.componentInstance.stepQuantity({
        lineId: 'eggs',
        step: { from: 1, to: 0, repeat: false },
      });
      // The trash is written at once and its row goes with the answer (velista 0199).
      await jest.advanceTimersByTimeAsync(QUANTITY_STEP_QUIET_MS);
      fixture.detectChanges();
      fixture.detectChanges();
    } finally {
      jest.useRealTimers();
    }

    // Due now, behind "Show more suggestions", so not on screen.
    expect(dueRows(fixture).map((row) => row.lineId)).toEqual([
      'coffee',
      'yogurt',
      'butter',
    ]);
    expect(query(fixture, '.due-more')).not.toBeNull();
    expect(fixture.componentInstance.announcement()).toBe(
      'list.line.hiddenAtZero'
    );
    expect(document.activeElement).toBe(
      query(fixture, 'li.line[data-line-id="milk"] .step.minus')
    );
  });

  it('adds the amount chosen on the stepper', async () => {
    const { fixture, lines } = await suggested();

    // The stepper draws what the row hands it, so each press waits for the render.
    plus(fixture, 'coffee').click();
    fixture.detectChanges();
    plus(fixture, 'coffee').click();
    fixture.detectChanges();
    addButton(fixture, 'coffee').click();
    await settle(fixture);

    expect(lines.calls).toContainEqual({
      kind: 'quantity',
      lineId: 'coffee',
      delta: 4,
    });
  });

  it('does not add by itself when the amount changes, while the switch is off', async () => {
    const { fixture, lines } = await suggested();

    jest.useFakeTimers();
    try {
      plus(fixture, 'coffee').click();
      fixture.detectChanges();
      jest.advanceTimersByTime(10_000);
    } finally {
      jest.useRealTimers();
    }

    expect(fixture.componentInstance.dueAddsOnStep).toBe(false);
    expect(lines.calls.filter((call) => call.kind === 'quantity')).toEqual([]);
  });

  it('sends no flag for an add of a due row, and asks nothing (velista 0207, spec 18)', async () => {
    const { fixture, lines } = await suggested();
    lines.answerNextRaise({
      extra: { above: 1, countable: 1, buyers: [{ userId: null }] },
    });

    addButton(fixture, 'eggs').click();
    await settle(fixture);

    const raised = lines.calls.filter((call) => call.kind === 'quantity');
    expect(raised).toEqual([{ kind: 'quantity', lineId: 'eggs', delta: 1 }]);
    expect(fixture.componentInstance.extraAsk()).toBeNull();
  });

  it('brings the row back when the write fails (test 6)', async () => {
    const { fixture, lines } = await suggested();
    lines.setWriteOutcome('failed');

    addButton(fixture, 'eggs').click();
    await settle(fixture);

    expect(lines.calls).toContainEqual({
      kind: 'quantity',
      lineId: 'eggs',
      delta: 1,
    });
    expect(dueRows(fixture).map((row) => row.lineId)).toContain('eggs');
    expect(fixture.componentInstance.announcement()).not.toBe('list.due.added');
  });

  it('opens the line when a due row name is tapped', async () => {
    const { fixture, router } = await suggested();

    (
      query(fixture, '[data-due-line-id="coffee"] .body') as HTMLButtonElement
    ).click();

    expect(router.navigate).toHaveBeenCalledWith(
      ['sheet', 'lines', 'coffee', 'detail'],
      expect.anything()
    );
  });

  it('reads again on the shared signal, once per burst (test 8)', async () => {
    const { fixture, realtime, dueCalls } = await suggested();

    jest.useFakeTimers();
    try {
      realtime.emit('list.tripsChanged', { listId: LIST_ID });
      realtime.emit('list.tripsChanged', { listId: LIST_ID });
      jest.advanceTimersByTime(1000);
    } finally {
      jest.useRealTimers();
    }
    await settle(fixture);

    expect(dueCalls.reads).toBe(2);
  });

  it('gives the due lines back when the page is left', async () => {
    const { fixture } = await suggested();
    const store = fixture.debugElement.injector.get(DueLineStore);
    expect(store.lines()).toHaveLength(5);

    fixture.destroy();

    expect(store.lines()).toEqual([]);
    expect(store.listId()).toBeNull();
  });
});

/**
 * The words an answer is for (velista `0108`, target 1): what lets the composer
 * tell a finished search that found nothing from one still on its way.
 */
describe('ListPage: the words the suggestions answer (velista 0108)', () => {
  it('records them when the answer lands, and forgets them under three characters', async () => {
    const { fixture } = await render({ permissions: DECIDER });
    const page = fixture.componentInstance;

    expect(page.suggestedFor()).toBeNull();

    page.onComposerQuery('zzzz ');
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 250));
    fixture.detectChanges();

    expect(page.suggestions()).toEqual([]);
    expect(page.suggesting()).toBe(false);
    expect(page.suggestedFor()).toBe('zzzz');

    page.onComposerQuery('zz');
    fixture.detectChanges();

    expect(page.suggestedFor()).toBeNull();
  });
});

/**
 * The lines a suggestion card names (velista `0101`, section 4): a join over the
 * lines this page already holds, and the reel's own write when one is stepped.
 */
describe('ListPage: the lines a suggestion card names (velista 0101)', () => {
  const OAT: CatalogSuggestion = {
    kind: 'item',
    item: {
      id: 'item-oat',
      pieceCount: null,
      quantityStep: null,
      name: { es: 'Bebida de avena', en: 'Oat drink' },
      brand: 'Oatly',
      size: 1,
      unit: 'LITER',
      productGroupId: null,
      categories: [
        {
          id: 'cat-uncategorised',
          parentId: 'cat-other',
          slug: 'uncategorised',
          name: { en: 'Not yet categorised', es: 'Sin categoría' },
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
  const MILK: CatalogSuggestion = {
    kind: 'group',
    group: { id: 'group-milk', name: { es: 'Leche', en: 'Milk' } },
    itemIds: ['item-milk-1l'],
    offer: null,
    members: [],
    synonyms: { en: [], es: [] },
  };

  it('names the lines holding a product, and the lines following a group', async () => {
    const { fixture } = await render({
      permissions: DECIDER,
      lines: [
        line('ln-oat', {
          content: 'Avena',
          quantity: 2,
          itemIds: ['item-oat'],
        }),
        line('ln-milk', { content: 'Leche', productGroupId: 'group-milk' }),
        line('ln-bread'),
      ],
    });
    const holdingsOf = fixture.componentInstance.holdingsOf();

    expect(holdingsOf(OAT)).toEqual([
      {
        key: 'ln-oat',
        lineId: 'ln-oat',
        text: 'Avena',
        listName: null,
        quantity: 2,
        editable: true,
      },
    ]);
    expect(holdingsOf(MILK).map((held) => held.lineId)).toEqual(['ln-milk']);
  });

  it('lets only somebody who decides quantities step one', async () => {
    const { fixture } = await render({
      permissions: WRITER,
      lines: [line('ln-oat', { itemIds: ['item-oat'] })],
    });

    expect(fixture.componentInstance.holdingsOf()(OAT)[0]?.editable).toBe(
      false
    );
  });

  it('steps a line through the row’s own run, as one delta (velista 0188)', async () => {
    const { fixture, lines } = await render({
      permissions: DECIDER,
      lines: [line('ln-oat', { quantity: 2, itemIds: ['item-oat'] })],
    });
    const [holding] = fixture.componentInstance.holdingsOf()(OAT);
    if (holding === undefined) {
      throw new Error('no holding');
    }

    jest.useFakeTimers();
    fixture.componentInstance.changeHolding({
      holding,
      from: 2,
      to: 3,
      repeat: false,
    });
    fixture.componentInstance.changeHolding({
      holding,
      from: 3,
      to: 4,
      repeat: true,
    });
    jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
    jest.useRealTimers();

    expect(lines.calls).toContainEqual({
      kind: 'quantity',
      lineId: 'ln-oat',
      delta: 2,
    });
  });

  it('links a card to the product page (velista 0134)', async () => {
    const { fixture } = await render();

    // A page of its own, under the catalog. Its back control pops onto this list.
    expect(fixture.componentInstance.productLink()('item-oat')).toMatch(
      /\/catalog\/products\/item-oat$/
    );
  });
});

describe('ListPage: a row with no product (velista 0145)', () => {
  it('opens the catalog that chooses one product for the line, on its name', async () => {
    const { fixture, router } = await render({
      lines: [line('ln-bread', { content: 'Pan de molde', itemIds: [] })],
    });
    const pick = TestBed.inject(ProductPickStore);

    const plus = (fixture.nativeElement as HTMLElement).querySelector(
      'lib-line-row button.choose'
    ) as HTMLButtonElement;
    plus.click();
    fixture.detectChanges();

    expect(pick.request()).toEqual(
      expect.objectContaining({
        kind: 'one',
        lineId: 'ln-bread',
        chosenId: null,
      })
    );
    const [target] = router.navigateByUrl.mock.calls.at(-1) ?? [];
    expect((target as { url: string }).url).toMatch(
      /\/zones\/[^/]+\/lists\/[^/]+\/lines\/ln-bread\/product$/
    );
    expect((target as { queryParams: unknown }).queryParams).toEqual({
      q: 'Pan de molde',
    });
  });

  it('gives the line the product chosen, once it is back', async () => {
    const { fixture, lines } = await render({
      lines: [
        line('ln-bread', {
          content: 'Pan de molde',
          itemIds: [],
          groupItemIds: [],
        }),
      ],
    });
    const pick = TestBed.inject(ProductPickStore);

    fixture.componentInstance.chooseProduct('ln-bread');
    pick.choose('item-bread');
    pick.use();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(lines.calls).toContainEqual(
      expect.objectContaining({
        kind: 'update',
        lineId: 'ln-bread',
        itemIds: ['item-bread'],
      })
    );
    expect(pick.answer()).toBeNull();
  });

  it('opens the catalog that chooses the set when the line has a product by then (velista 0146)', async () => {
    const { fixture, router } = await render({
      lines: [line('ln-bread', { content: 'Pan', itemIds: ['item-bread'] })],
    });
    const pick = TestBed.inject(ProductPickStore);

    fixture.componentInstance.chooseProduct('ln-bread');

    expect(pick.request()).toEqual(
      expect.objectContaining({
        kind: 'set',
        lineId: 'ln-bread',
        chosenIds: ['item-bread'],
      })
    );
    expect(router.navigateByUrl.mock.calls.at(-1)?.[0]).toMatch(
      /\/zones\/[^/]+\/lists\/[^/]+\/lines\/ln-bread\/products$/
    );
  });

  it('writes nothing when the catalog was closed', async () => {
    const { fixture, lines } = await render({
      lines: [line('ln-bread', { itemIds: [] })],
    });
    const pick = TestBed.inject(ProductPickStore);

    fixture.componentInstance.chooseProduct('ln-bread');
    pick.cancel();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(lines.calls.some((call) => call.kind === 'update')).toBe(false);
  });

  it('says once that the products did not load, with a retry', async () => {
    const { fixture, itemNames } = await render({
      lines: [line('ln-milk', { itemIds: ['milk'] })],
      failedItems: ['milk'],
    });
    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelectorAll('.products-failed')).toHaveLength(1);
    (
      host.querySelector('.products-failed button') as HTMLButtonElement
    ).click();

    expect(itemNames.refreshed.at(-1)).toEqual(['milk']);
  });
});

/**
 * Velista `0159`: the reconnect reloads the page, and the inline note of a quantity
 * that did not save goes with it. The store wrote the change down first, and the page
 * it was made on says what was lost.
 */
describe('ListPage: a write the network dropped (velista 0159)', () => {
  function dropped(
    overrides: Partial<DroppedWriteDraft> = {}
  ): DroppedWriteDraft {
    return {
      page: `list:${LIST_ID}`,
      // Built as the store builds it, so a spec that settles the entry by its
      // subject would find it.
      subject: overlayKey('ln-1', 'quantity'),
      lineId: 'ln-1',
      key: 'list.dropped.quantity',
      args: { name: 'Pan de pueblo', delta: '+1' },
      replay: { kind: 'line-quantity', lineId: 'ln-1', delta: 1 },
      ...overrides,
    };
  }

  function notice(fixture: ComponentFixture<ListPage>) {
    return query(fixture, '.dropped');
  }

  /** How many lost changes the region holds. The region itself is always drawn. */
  function entries(fixture: ComponentFixture<ListPage>): number {
    return notice(fixture)?.querySelectorAll('.trips-failed').length ?? 0;
  }

  function action(fixture: ComponentFixture<ListPage>, name: string) {
    return [...(notice(fixture)?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent?.trim() === name
    ) as HTMLButtonElement | undefined;
  }

  it('names the change it lost, and sends it again through the normal path', async () => {
    const { fixture, lines } = await render({
      lines: [line('ln-1', { content: 'Pan de pueblo', quantity: 1 })],
      dropped: [dropped()],
    });

    expect(notice(fixture)?.textContent).toContain(
      'list.dropped.quantity.lost'
    );

    action(fixture, 'list.dropped.resend')?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(lines.calls).toContainEqual({
      kind: 'quantity',
      lineId: 'ln-1',
      delta: 1,
    });
    expect(entries(fixture)).toBe(0);
    // Read once and cleared: a reload now draws nothing.
    expect(TestBed.inject(DroppedWrites).take(`list:${LIST_ID}`)).toEqual([]);
  });

  it('offers no resend for a change that may have reached the server', async () => {
    const { fixture, lines } = await render({
      lines: [line('ln-1', { content: 'Pan de pueblo', quantity: 1 })],
      dropped: [dropped({ replay: null })],
    });

    expect(notice(fixture)?.textContent).toContain(
      'list.dropped.quantity.unsure'
    );
    expect(action(fixture, 'list.dropped.resend')).toBeUndefined();

    action(fixture, 'list.dropped.dismiss')?.click();
    fixture.detectChanges();

    expect(entries(fixture)).toBe(0);
    expect(lines.calls).not.toContainEqual(
      expect.objectContaining({ kind: 'quantity' })
    );
  });

  it('draws nothing for a change made on another list', async () => {
    const { fixture } = await render({
      dropped: [dropped({ page: 'list:another' })],
    });

    expect(entries(fixture)).toBe(0);
  });

  /**
   * The values the notice's sentence was asked for. The testing translator echoes the
   * key, so the words are read off the call: the spy is set after the first draw, and
   * a dismiss of an id nobody holds makes the notices read again.
   */
  function noticeValues(fixture: ComponentFixture<ListPage>) {
    const t = jest.spyOn(TestBed.inject(RokuTranslatorService), 't');
    fixture.componentInstance.dismissDropped('none');
    fixture.detectChanges();
    const call = t.mock.calls.find(([key]) =>
      key.startsWith('list.dropped.quantity.')
    );
    return call?.[3];
  }

  it('names a change to a weight line with its unit: +250 g, not +250 (velista 0182)', async () => {
    const { fixture } = await render({
      lines: [
        line('ln-1', { content: 'Plátanos', quantity: 750, unit: 'GRAM' }),
      ],
      dropped: [
        dropped({
          args: { name: 'Plátanos', delta: '+250', unit: 'GRAM' },
          replay: {
            kind: 'line-quantity',
            lineId: 'ln-1',
            delta: 250,
            unit: 'GRAM',
          },
        }),
      ],
    });

    expect(noticeValues(fixture)).toEqual(
      expect.objectContaining({ delta: '+250 g' })
    );
    expect(action(fixture, 'list.dropped.resend')).toBeDefined();
  });

  it('offers no resend once the line counts in another unit (velista 0182)', async () => {
    // A minus 250 g sent again after the line moved to pieces would take 250
    // pieces off, so the notice says the change may not have been saved.
    const { fixture, lines } = await render({
      lines: [line('ln-1', { content: 'Plátanos', quantity: 3, unit: 'UNIT' })],
      dropped: [
        dropped({
          args: { name: 'Plátanos', delta: '-250', unit: 'GRAM' },
          replay: {
            kind: 'line-quantity',
            lineId: 'ln-1',
            delta: -250,
            unit: 'GRAM',
          },
        }),
      ],
    });

    expect(notice(fixture)?.textContent).toContain(
      'list.dropped.quantity.unsure'
    );
    expect(action(fixture, 'list.dropped.resend')).toBeUndefined();
    await fixture.componentInstance.resendDropped(
      fixture.componentInstance.droppedNotices()[0].id
    );
    expect(lines.calls.some((call) => call.kind === 'quantity')).toBe(false);
  });

  it('keeps a count change a bare number, also from an entry with no unit', async () => {
    const { fixture } = await render({
      lines: [line('ln-1', { content: 'Pan de pueblo', quantity: 1 })],
      dropped: [dropped()],
    });

    expect(noticeValues(fixture)).toEqual(
      expect.objectContaining({ delta: '+1' })
    );
  });

  it('keeps the live region on the page before it has anything to say', async () => {
    // A region inserted already filled is often not announced, so it is there
    // empty and the sentence arrives into it.
    const { fixture } = await render({});

    expect(notice(fixture)?.getAttribute('role')).toBe('status');
    expect(entries(fixture)).toBe(0);
  });
});

/**
 * Velista 0156: a list this reader cannot read, or whose id names nothing, draws one
 * translated sentence and one way back, with no sheet over it. A 403 and a 404 keep
 * the same sentence, because a reader cannot tell them apart and must not learn which
 * lists exist.
 */
describe('ListPage: a list you cannot read says one thing (velista 0156)', () => {
  const forbidden = new GatewayError({
    code: 'forbidden',
    status: 403,
    correlationId: 'cid-403',
  });
  const missing = new GatewayError({
    code: 'not_found',
    status: 404,
    correlationId: 'cid-404',
  });

  it('draws the not available sentence on a 403 of the lines, and no raw key', async () => {
    const { fixture } = await render({
      linesState: 'failed',
      linesError: forbidden,
    });
    const text = fixture.nativeElement.textContent as string;

    expect(text).toContain('list.error.notAvailable');
    expect(text).not.toContain('list.gone');
    expect(query(fixture, 'lib-error-state')).toBeNull();
    expect(query(fixture, 'main .state-action')?.textContent?.trim()).toBe(
      'list.header.back'
    );
  });

  it('draws the same sentence on a 404, so the two cannot be told apart', async () => {
    const { fixture } = await render({
      linesState: 'failed',
      linesError: missing,
    });

    expect(query(fixture, 'main .state-body')?.textContent?.trim()).toBe(
      'list.error.notAvailable'
    );
  });

  it('takes the reader back to the group', async () => {
    const { fixture, router } = await render({
      linesState: 'failed',
      linesError: forbidden,
    });

    query(fixture, 'main .state-action')?.click();
    await fixture.whenStable();

    expect(router.navigateByUrl).toHaveBeenCalledWith(
      `/velista/en/zones/${ZONE_ID}`
    );
  });

  it('draws no sheet over a gone list, and replaces the sheet URL with the page', async () => {
    const { fixture, router, activatedRoute } = await render({
      linesState: 'failed',
      linesError: forbidden,
      sheetOpen: true,
    });

    expect(query(fixture, 'router-outlet')).toBeNull();
    expect(router.navigate).toHaveBeenCalledWith(['.'], {
      relativeTo: activatedRoute,
      replaceUrl: true,
    });
  });

  it('draws no sheet over a list the lists came back without', async () => {
    const { fixture } = await render({
      lists: [],
      listsState: 'loaded',
      sheetOpen: true,
    });

    expect(query(fixture, 'router-outlet')).toBeNull();
  });

  it('draws no sheet over a list whose lines failed for another reason', async () => {
    const { fixture } = await render({
      linesState: 'failed',
      linesError: new Error('offline'),
    });

    expect(query(fixture, 'lib-error-state')).not.toBeNull();
    expect(query(fixture, 'router-outlet')).toBeNull();
  });

  it('keeps the sheets over a list that loads or loaded, and leaves its URL alone', async () => {
    const loading = await render({ linesState: 'loading', sheetOpen: true });
    expect(query(loading.fixture, 'router-outlet')).not.toBeNull();

    const loaded = await render({ sheetOpen: true });
    expect(query(loaded.fixture, 'router-outlet')).not.toBeNull();
    expect(loaded.router.navigate).not.toHaveBeenCalled();
  });

  it('draws the sentence and never the lines when the group read is refused', async () => {
    for (const error of [forbidden, missing]) {
      const { fixture } = await render({ zoneError: error });
      await fixture.whenStable();
      fixture.detectChanges();

      expect(query(fixture, 'main .state-body')?.textContent?.trim()).toBe(
        'list.error.notAvailable'
      );
      expect(query(fixture, 'lib-line-list')).toBeNull();
      expect(query(fixture, 'lib-list-notice')).toBeNull();
    }
  });

  it('stays unreadable on another list of the same refused group', async () => {
    // Both lists in the group's answer, so only the group read can say the second one
    // is unreadable.
    const { fixture, activatedRoute } = await render({
      zoneError: forbidden,
      lists: [list({ myPermissions: ADMIN }), list({ id: 'list-2' })],
    });
    await fixture.whenStable();
    fixture.detectChanges();

    activatedRoute.setList('list-2');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(query(fixture, 'main .state-body')?.textContent?.trim()).toBe(
      'list.error.notAvailable'
    );
    expect(query(fixture, 'lib-line-list')).toBeNull();
  });

  it('keeps the lines when the group read fails for another reason', async () => {
    const { fixture } = await render({ zoneError: new Error('offline') });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(query(fixture, 'lib-line-list')).not.toBeNull();
  });
});

/**
 * Velista 0156: the gone block drew `list.gone.unshared`, a key plan 0083 had removed,
 * and the spec asserting it passed because the testing translator echoes keys. So this
 * walks every translation key the list page and the line pages name in their templates
 * and asserts each exists in both locale files, read from disk at test time.
 */
describe('every key the list and line page templates name exists in both locales', () => {
  const LIB = join(__dirname, '..');
  const I18N = join(__dirname, '..', '..', '..', '..', 'ui', 'assets', 'i18n');
  const TEMPLATES = [
    'list-page/list-page.html',
    'line-page/line-page.html',
    'line-history-page/line-history-page.html',
  ];

  /** Every quoted literal shaped like a key, and every literal key input. */
  function keysIn(template: string): string[] {
    const withoutComments = template.replace(/<!--[\s\S]*?-->/g, '');
    const quoted = [...withoutComments.matchAll(/'([a-zA-Z]\w*(?:\.\w+)+)'/g)];
    const inputs = [
      ...withoutComments.matchAll(/\b(?:messageKey|labelKey)="([\w.]+)"/g),
    ];
    return [...quoted, ...inputs].map((match) => match[1]);
  }

  function has(locale: Record<string, unknown>, key: string): boolean {
    const parts = key.split('.');
    const last = parts.pop() as string;
    let node: unknown = locale;
    for (const part of parts) {
      node = (node as Record<string, unknown> | undefined)?.[part];
    }
    const leaf = node as Record<string, unknown> | undefined;
    // A key read with a count resolves to its plural forms.
    return [last, `${last}_one`, `${last}_other`].some(
      (name) => typeof leaf?.[name] === 'string'
    );
  }

  for (const locale of ['en', 'es']) {
    it(`finds every key in ${locale}.json`, () => {
      const json = JSON.parse(
        readFileSync(join(I18N, `${locale}.json`), 'utf8')
      ) as Record<string, unknown>;

      const absent = TEMPLATES.flatMap((template) =>
        keysIn(readFileSync(join(LIB, template), 'utf8'))
          .filter((key) => !has(json, key))
          .map((key) => `${template}: ${key}`)
      );

      expect(absent).toEqual([]);
    });
  }

  it('reads the keys it checks, so an empty walk cannot pass', () => {
    const keys = keysIn(readFileSync(join(LIB, TEMPLATES[0]), 'utf8'));
    expect(keys).toContain('list.header.back');
    expect(keys).toContain('list.readOnly.banner');
  });
});

/**
 * Velista 0182: the history's "250 g at €1.99 / kg" was read out as
 * "&#x2F; kg", because the translator escapes a value and the template escapes
 * again. The "per" words are app copy with a slash in them, so the key takes
 * them unescaped.
 */
describe('the history names a price per kilo with its slash', () => {
  const I18N = join(__dirname, '..', '..', '..', '..', 'ui', 'assets', 'i18n');

  for (const locale of ['en', 'es']) {
    it(`takes the per words unescaped in ${locale}.json`, () => {
      const json = JSON.parse(
        readFileSync(join(I18N, `${locale}.json`), 'utf8')
      ) as { list: { history: { atPer: string } } };

      expect(json.list.history.atPer).toContain('{{- per}}');
    });
  }
});

describe('ListPage: the two views (velista 0191, 0202)', () => {
  const COMPACT = new Map([
    [StorageKeys.listRows, JSON.stringify({ version: 2, layout: 'compact' })],
  ]);
  const ROWS = [
    line('ln-milk', { content: 'Leche', position: 1 }),
    line('ln-bread', { content: 'Pan', position: 2 }),
  ];

  function lineRows(fixture: ComponentFixture<ListPage>): HTMLElement[] {
    return Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll(
        'lib-line-row .row'
      )
    );
  }

  it('draws the default view, the row of 0191, with no choice on the device', async () => {
    const { fixture } = await render({ lines: ROWS });

    expect(lineRows(fixture)).toHaveLength(2);
    expect(
      lineRows(fixture).every((row) => row.classList.contains('facts-row'))
    ).toBe(true);
    expect(
      lineRows(fixture).some((row) => row.classList.contains('compact'))
    ).toBe(false);
  });

  it('reads a record of version 1 as the default view', async () => {
    const { fixture } = await render({
      lines: ROWS,
      storage: new Map([
        [
          StorageKeys.listRows,
          JSON.stringify({ version: 1, layout: 'compact' }),
        ],
      ]),
    });

    expect(
      lineRows(fixture).some((row) => row.classList.contains('compact'))
    ).toBe(false);
  });

  it('sets the view from the header picker, and the rows follow', async () => {
    const { fixture, storage } = await render({ lines: ROWS });
    document.body.append(fixture.nativeElement as HTMLElement);

    viewAction(fixture)?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    document
      .querySelector<HTMLElement>('[role="menuitemradio"][data-view="compact"]')
      ?.click();
    fixture.detectChanges();

    expect(TestBed.inject(ListRowsStore).layout()).toBe('compact');
    expect(JSON.parse(storage.get(StorageKeys.listRows) ?? 'null')).toEqual({
      version: 2,
      layout: 'compact',
    });
    expect(
      lineRows(fixture).every((row) => row.classList.contains('compact'))
    ).toBe(true);
    expect(document.querySelector('[role="menu"]')).toBeNull();
    (fixture.nativeElement as HTMLElement).remove();
  });

  it('draws every row compact when the device chose it', async () => {
    const { fixture } = await render({
      lines: ROWS,
      storage: new Map(COMPACT),
    });

    expect(lineRows(fixture)).toHaveLength(2);
    expect(
      lineRows(fixture).every((row) => row.classList.contains('compact'))
    ).toBe(true);
  });

  it('draws the search results compact too (decision G)', async () => {
    const { fixture } = await render({
      lines: ROWS,
      storage: new Map(COMPACT),
      search: true,
      returned: {
        view: {
          state: DEFAULT_LIST_VIEW_STATE,
          openTrips: new Set<string>(),
        },
        words: 'le',
        dueExpanded: false,
        scrollTop: 0,
      },
    });
    const results = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll(
        '#list-results lib-line-row .row'
      )
    );

    expect(results.length).toBeGreaterThan(0);
    expect(results.every((row) => row.classList.contains('compact'))).toBe(
      true
    );
  });

  it('hands a run to its write in one task, so the row is never neither (2026-11-12)', async () => {
    // The default row hides its price while the line has an open run or a write in
    // flight. The real store over a write that never answers: at the quiet beat the
    // run leaves `pending` and the write is marked in flight before anything draws.
    const { fixture } = await render({
      lineRead: [line('ln-1', { quantity: 2 })],
      lineWrites: { addQuantity: () => new Promise<Line>(() => undefined) },
    });
    await fixture.whenStable();
    fixture.detectChanges();
    jest.useFakeTimers();
    try {
      const page = fixture.componentInstance;

      page.stepQuantity({
        lineId: 'ln-1',
        step: { from: 2, to: 3, repeat: false },
      });
      fixture.detectChanges();
      expect(page.quantityRuns.pending().get('ln-1')).toBe(3);

      jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
      // Same task: no await between the run ending and this render.
      fixture.detectChanges();

      expect(page.quantityRuns.pending().has('ln-1')).toBe(false);
      expect(lineRows(fixture)[0].classList).toContain('in-flight');
    } finally {
      jest.useRealTimers();
    }
  });

  it('redraws the rows when the choice flips, with no reload', async () => {
    const { fixture } = await render({ lines: ROWS });

    TestBed.inject(ListRowsStore).setLayout('compact');
    fixture.detectChanges();
    expect(
      lineRows(fixture).every((row) => row.classList.contains('compact'))
    ).toBe(true);

    TestBed.inject(ListRowsStore).setLayout('default');
    fixture.detectChanges();
    expect(
      lineRows(fixture).some((row) => row.classList.contains('compact'))
    ).toBe(false);
  });

  /**
   * Velista `0203`, the review of PR #1086: a reel left open after a drag sends its
   * step only when it closes, and leaving the page closes it by tearing it down. The
   * step has to reach the page's runs then, or the number the person watched move is
   * never written.
   */
  it('writes the step of a reel still open after a drag when the page is left', async () => {
    const { fixture, lines } = await render({
      lines: [line('ln-milk', { content: 'Leche', quantity: 2 })],
      storage: new Map(COMPACT),
    });
    const writes = (calls: readonly unknown[]) =>
      calls.filter((call) => (call as { kind?: string }).kind === 'quantity');
    jest.useFakeTimers();
    const pointer = (type: string, clientX: number): Event => {
      const event = new MouseEvent(type, { bubbles: true, clientX });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      Object.defineProperty(event, 'isPrimary', { value: true });
      Object.defineProperty(event, 'buttons', {
        value: type === 'pointerup' ? 0 : 1,
      });
      return event;
    };
    const reel = (fixture.nativeElement as HTMLElement).querySelector(
      'lib-line-row lib-quantity-reel'
    ) as HTMLElement;

    reel.dispatchEvent(pointer('pointerdown', 0));
    reel.dispatchEvent(pointer('pointermove', -2 * QUANTITY_REEL_PX_PER_UNIT));
    reel.dispatchEvent(pointer('pointerup', -2 * QUANTITY_REEL_PX_PER_UNIT));
    fixture.detectChanges();
    expect(writes(lines.calls)).toEqual([]);

    fixture.destroy();

    // The reel's close reaches the page before the page's own teardown hook, so
    // the step goes as a row's raise does, with the flag (velista `0208`); its
    // answer finds the page gone and asks nothing.
    expect(writes(lines.calls)).toEqual([
      { kind: 'quantity', lineId: 'ln-milk', delta: 2, reportExtra: true },
    ]);
    jest.useRealTimers();
  });
});

/**
 * Velista `0207` and `0208`: every raise of a zone list row takes the units bought
 * above the ask into the ask (backend `0276`) and rises by the whole amount set; the
 * row reports it, and when the report offers something to count the page asks
 * whether the extra counts, in a popover pointed at the row's amount control. What
 * stands when nobody answers is the amount set, which the raise already wrote; only
 * "Count the extra" writes.
 */
describe('ListPage: a raise asks whether the extra already bought counts (velista 0207, 0208)', () => {
  const MARTA = 'u-marta';
  const EXTRA: AbsorbedExtra = {
    above: 1,
    countable: 1,
    buyers: [{ userId: MARTA }],
  };
  const COMPACT = new Map([
    [StorageKeys.listRows, JSON.stringify({ version: 2, layout: 'compact' })],
  ]);
  const ROWS = [
    line('ln-eggs', { content: 'Huevos', quantity: 1, position: 1 }),
    line('ln-milk', { content: 'Leche', quantity: 2, position: 2 }),
  ];

  const press = (lineId: string, from: number, to: number) => ({
    lineId,
    step: { from, to, repeat: false },
  });

  const turns = async () => {
    for (let turn = 0; turn < 20; turn += 1) {
      await Promise.resolve();
    }
  };

  const settle = async (fixture: ComponentFixture<ListPage>) => {
    await turns();
    fixture.detectChanges();
    await turns();
    fixture.detectChanges();
  };

  const writes = (calls: readonly unknown[]) =>
    calls.filter((call) => (call as { kind?: string }).kind === 'quantity');

  const counts = (calls: readonly unknown[]) =>
    calls.filter((call) => (call as { kind?: string }).kind === 'countExtra');

  const rowOf = (fixture: ComponentFixture<ListPage>, id: string) =>
    (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
      `li.line[data-line-id="${id}"]`
    );

  const popover = (fixture: ComponentFixture<ListPage>) =>
    fixture.debugElement.query(By.directive(AnchoredPopover))
      ?.componentInstance as AnchoredPopover | undefined;

  const stored = (lines: FakeLineStore, id: string) =>
    lines.linesIn(LIST_ID).find((one) => one.id === id)?.quantity;

  const drawn = (fixture: ComponentFixture<ListPage>, id: string) =>
    rowOf(fixture, id)
      ?.querySelector('lib-quantity-stepper')
      ?.getAttribute('data-value');

  /** A press of the row's plus, written after the quiet beat. */
  function raise(
    fixture: ComponentFixture<ListPage>,
    lineId: string,
    from: number,
    to: number
  ): void {
    jest.useFakeTimers();
    try {
      fixture.componentInstance.stepQuantity(press(lineId, from, to));
      jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
    } finally {
      jest.useRealTimers();
    }
  }

  /**
   * The eggs, at 1, raised to `to` with the report staged: the line holds `to`
   * after the raise, Y, unless the answer names another amount.
   */
  async function asked(
    options: {
      readonly extra?: AbsorbedExtra;
      readonly to?: number;
      readonly quantity?: number;
      readonly storage?: Map<string, string>;
    } = {}
  ) {
    const rendered = await render({
      lines: ROWS,
      names: { [MARTA]: 'Marta' },
      storage: options.storage ?? new Map(),
    });
    await settle(rendered.fixture);
    rendered.lines.answerNextRaise({
      extra: options.extra ?? EXTRA,
      ...(options.quantity === undefined ? {} : { quantity: options.quantity }),
    });
    raise(rendered.fixture, 'ln-eggs', 1, options.to ?? 2);
    await settle(rendered.fixture);
    return rendered;
  }

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('the flag (0208 spec 1)', () => {
    it('goes with a run that raises, and not with one that lowers', async () => {
      const { fixture, lines } = await render({ lines: ROWS });
      raise(fixture, 'ln-eggs', 1, 3);
      raise(fixture, 'ln-milk', 2, 1);

      expect(writes(lines.calls)).toEqual([
        { kind: 'quantity', lineId: 'ln-eggs', delta: 2, reportExtra: true },
        { kind: 'quantity', lineId: 'ln-milk', delta: -1 },
      ]);
    });

    it('goes with the reel of the compact view', async () => {
      const { fixture, lines } = await render({
        lines: ROWS,
        storage: COMPACT,
      });
      fixture.componentInstance.reelQuantity(press('ln-eggs', 1, 4));

      expect(writes(lines.calls)).toEqual([
        { kind: 'quantity', lineId: 'ln-eggs', delta: 3, reportExtra: true },
      ]);
    });

    it('never goes with the write of a page that goes away, where nobody is left to ask', async () => {
      const { fixture, lines } = await render({ lines: ROWS });
      jest.useFakeTimers();
      fixture.componentInstance.stepQuantity(press('ln-eggs', 1, 2));
      fixture.destroy();

      expect(writes(lines.calls)).toEqual([
        { kind: 'quantity', lineId: 'ln-eggs', delta: 1 },
      ]);
    });

    it('goes with the write of a page that is hidden', async () => {
      const { fixture, lines } = await render({ lines: ROWS });
      jest.useFakeTimers();
      fixture.componentInstance.stepQuantity(press('ln-milk', 2, 3));
      jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));

      expect(writes(lines.calls)).toEqual([
        { kind: 'quantity', lineId: 'ln-milk', delta: 1, reportExtra: true },
      ]);
    });

    it('never goes with a card change that names no card, which has nothing to point at', async () => {
      const { fixture, lines } = await render({ lines: ROWS });
      jest.useFakeTimers();
      fixture.componentInstance.changeHolding({
        holding: { lineId: 'ln-eggs' },
        from: 1,
        to: 2,
        repeat: false,
      } as unknown as Parameters<ListPage['changeHolding']>[0]);
      jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);

      expect(writes(lines.calls)).toEqual([
        { kind: 'quantity', lineId: 'ln-eggs', delta: 1 },
      ]);
    });
  });

  describe('when it asks (0208 spec 3)', () => {
    it('asks nothing when the report offers nothing to count, also with extra above', async () => {
      for (const extra of [
        { above: 0, countable: 0, buyers: [] },
        { above: 2, countable: 0, buyers: [{ userId: MARTA }] },
      ]) {
        const { fixture } = await asked({ extra });

        expect(fixture.componentInstance.extraAsk()).toBeNull();
        expect(popover(fixture)).toBeUndefined();
        TestBed.resetTestingModule();
      }
    });

    it('asks about Y, the amount the line holds, and Z, Y less what is countable', async () => {
      const { fixture, lines } = await asked({
        extra: { above: 3, countable: 3, buyers: [{ userId: MARTA }] },
        to: 4,
      });

      expect(stored(lines, 'ln-eggs')).toBe(4);
      expect(fixture.componentInstance.extraAsk()?.quantity).toBe(4);
      const words = fixture.componentInstance.extraWords();
      expect(words?.question).toContain('list.extra.boughtBy');
      expect(words?.question).toContain('list.extra.ask');
      expect(words?.question).not.toContain('list.extra.askEnough');
      expect(words?.keep.words).toBe('list.extra.count');
      expect(words?.keep.amount).not.toBeNull();
    });

    it('asks whether that is enough when Z is 0', async () => {
      const { fixture } = await asked({
        extra: { above: 3, countable: 2, buyers: [{ userId: MARTA }] },
        to: 2,
      });

      const words = fixture.componentInstance.extraWords();
      expect(words?.question).toContain('list.extra.askEnough');
      expect(words?.keep).toEqual({ words: 'list.extra.enough', amount: null });
    });

    it('asks nothing for a report it cannot use: more countable than the line holds', async () => {
      const { fixture } = await asked({
        extra: { above: 5, countable: 5, buyers: [] },
        to: 2,
      });

      expect(fixture.componentInstance.extraAsk()).toBeNull();
    });

    it('opens a pointer on the stepper of the default view, keeping the row in sight', async () => {
      const { fixture } = await asked();
      const shown = popover(fixture);
      const row = rowOf(fixture, 'ln-eggs');

      expect(shown?.pointer()).toBe(true);
      expect(shown?.frame()).toBe('choice');
      expect(shown?.align()).toBe('end');
      expect(shown?.keepInSight()).toBe(row?.querySelector('[data-line-row]'));
      // Held against the mark beside the row, laid over the stepper.
      expect(shown?.origin()).toBe(
        row?.querySelector(':scope > [data-ask-anchor]')
      );
      expect(fixture.componentInstance.extraAsk()?.anchor).toBe(
        row?.querySelector('lib-quantity-stepper')
      );
    });

    it('lays the mark over the control and draws the dialog outside the row, which is a button', async () => {
      const rendered = await render({
        lines: ROWS,
        names: { [MARTA]: 'Marta' },
      });
      const { fixture, lines } = rendered;
      await settle(fixture);
      const item = rowOf(fixture, 'ln-eggs') as HTMLElement;
      const control = item.querySelector('lib-quantity-stepper') as HTMLElement;
      jest.spyOn(item, 'getBoundingClientRect').mockReturnValue({
        top: 300,
        left: 0,
        width: 390,
        height: 64,
      } as DOMRect);
      jest.spyOn(control, 'getBoundingClientRect').mockReturnValue({
        top: 312,
        left: 262,
        width: 112,
        height: 40,
      } as DOMRect);
      lines.answerNextRaise({ extra: EXTRA });
      raise(fixture, 'ln-eggs', 1, 2);
      await settle(fixture);

      const mark = item.querySelector<HTMLElement>(
        ':scope > [data-ask-anchor]'
      );
      expect(mark?.style.top).toBe('12px');
      expect(mark?.style.left).toBe('262px');
      expect(mark?.style.width).toBe('112px');
      expect(mark?.style.height).toBe('40px');

      const dialog = document.querySelector('[role="dialog"]');
      expect(dialog?.querySelector('lib-extra-ask')).not.toBeNull();
      expect(dialog?.closest('[role="button"]')).toBeNull();
      expect(item.querySelector('[role="button"] lib-extra-ask')).toBeNull();
    });

    it('points at the reel in the compact view', async () => {
      const { fixture } = await asked({ storage: COMPACT });

      expect(popover(fixture)?.origin()).toBe(
        rowOf(fixture, 'ln-eggs')?.querySelector(':scope > [data-ask-anchor]')
      );
      expect(fixture.componentInstance.extraAsk()?.anchor).toBe(
        rowOf(fixture, 'ln-eggs')?.querySelector('lib-quantity-reel')
      );
    });

    it.each(['line', 'filter'] as const)(
      'asks nothing over the %s sheet opened inside the quiet beat, and the amount set stands',
      async (sheet) => {
        const { fixture, lines, activatedRoute } = await render({
          lines: ROWS,
          names: { [MARTA]: 'Marta' },
        });
        await settle(fixture);
        lines.answerNextRaise({ extra: EXTRA });
        lines.holdRaises();
        jest.useFakeTimers();
        fixture.componentInstance.stepQuantity(press('ln-eggs', 1, 2));
        // The tap on the row, or on the filter, flushes the run and opens the sheet,
        // a child route of the page.
        if (sheet === 'line') {
          fixture.componentInstance.openLine('ln-eggs');
        } else {
          fixture.componentInstance.openFilter();
        }
        jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
        jest.useRealTimers();
        (activatedRoute as { firstChild: unknown }).firstChild = {
          snapshot: {},
        };
        fixture.componentInstance.onSheetOpened();
        lines.releaseRaises();
        await settle(fixture);

        expect(writes(lines.calls)).toEqual([
          { kind: 'quantity', lineId: 'ln-eggs', delta: 1, reportExtra: true },
        ]);
        expect(counts(lines.calls)).toEqual([]);
        expect(fixture.componentInstance.extraAsk()).toBeNull();
        expect(popover(fixture)).toBeUndefined();
        expect(document.querySelector('lib-extra-ask')).toBeNull();
        expect(stored(lines, 'ln-eggs')).toBe(2);
      }
    );

    it('drops an open question when a sheet opens over the page, sending nothing', async () => {
      const { fixture, lines } = await asked();
      const before = writes(lines.calls).length;

      fixture.componentInstance.onSheetOpened();
      await settle(fixture);

      expect(fixture.componentInstance.extraAsk()).toBeNull();
      expect(writes(lines.calls)).toHaveLength(before);
      expect(counts(lines.calls)).toEqual([]);
      expect(stored(lines, 'ln-eggs')).toBe(2);
    });

    it('drops the question of a run that a newer run of the same line followed', async () => {
      const { fixture, lines } = await render({
        lines: ROWS,
        names: { [MARTA]: 'Marta' },
      });
      await settle(fixture);
      lines.answerNextRaise({ extra: EXTRA });
      lines.holdRaises();
      raise(fixture, 'ln-eggs', 1, 2);
      raise(fixture, 'ln-eggs', 2, 3);
      lines.releaseRaises();
      await settle(fixture);

      // The second answer offers nothing to count and asks nothing; the first is stale.
      expect(writes(lines.calls)).toHaveLength(2);
      expect(fixture.componentInstance.extraAsk()).toBeNull();
    });

    it('waits for the reel to close before it asks, and asks then', async () => {
      const { fixture, lines } = await render({
        lines: ROWS,
        names: { [MARTA]: 'Marta' },
        storage: COMPACT,
      });
      await settle(fixture);
      lines.answerNextRaise({ extra: EXTRA });
      lines.holdRaises();
      fixture.componentInstance.reelQuantity(press('ln-eggs', 1, 2));
      const reel = rowOf(fixture, 'ln-eggs')?.querySelector(
        'lib-quantity-reel'
      );
      reel?.classList.add('open');
      lines.releaseRaises();
      await settle(fixture);

      expect(fixture.componentInstance.extraAsk()).toBeNull();

      reel?.classList.remove('open');
      fixture.componentInstance.onReelOpened({
        lineId: 'ln-eggs',
        open: false,
      });
      await settle(fixture);

      expect(fixture.componentInstance.extraAsk()?.lineId).toBe('ln-eggs');
    });

    it('drops the waiting question when the reel closes on a new step', async () => {
      const { fixture, lines } = await render({
        lines: ROWS,
        names: { [MARTA]: 'Marta' },
        storage: COMPACT,
      });
      await settle(fixture);
      lines.answerNextRaise({ extra: EXTRA });
      lines.holdRaises();
      fixture.componentInstance.reelQuantity(press('ln-eggs', 1, 2));
      const reel = rowOf(fixture, 'ln-eggs')?.querySelector(
        'lib-quantity-reel'
      );
      reel?.classList.add('open');
      lines.releaseRaises();
      await settle(fixture);

      fixture.componentInstance.reelQuantity(press('ln-eggs', 2, 3));
      reel?.classList.remove('open');
      fixture.componentInstance.onReelOpened({
        lineId: 'ln-eggs',
        open: false,
      });
      await settle(fixture);

      expect(fixture.componentInstance.extraAsk()).toBeNull();
    });
  });

  describe('the control while it is open (0208 spec 8)', () => {
    it('shows the amount the person stepped to, which the store holds, and no second number', async () => {
      const { fixture, lines } = await asked();

      expect(stored(lines, 'ln-eggs')).toBe(2);
      expect(drawn(fixture, 'ln-eggs')).toBe('2');
      expect(fixture.componentInstance.extraAsk()?.quantity).toBe(2);
    });

    it('never holds a row for the question', async () => {
      const { fixture } = await asked();
      const held = (
        fixture.componentInstance as unknown as {
          _held: () => ReadonlySet<string>;
        }
      )._held();
      expect(held.has('ln-eggs')).toBe(false);
    });
  });

  describe('"Still need" (0208 spec 4)', () => {
    it('sends nothing and leaves Y', async () => {
      const { fixture, lines } = await asked();
      const before = writes(lines.calls).length;

      fixture.componentInstance.answerStillNeed();
      await settle(fixture);

      expect(writes(lines.calls)).toHaveLength(before);
      expect(counts(lines.calls)).toEqual([]);
      expect(fixture.componentInstance.extraAsk()).toBeNull();
      expect(stored(lines, 'ln-eggs')).toBe(2);
      expect(drawn(fixture, 'ln-eggs')).toBe('2');
    });

    it('remembers nothing: the next raise reports again and asks only if the answer offers something', async () => {
      const { fixture, lines } = await asked();
      fixture.componentInstance.answerStillNeed();
      await settle(fixture);

      // The extra is inside the ask now, so the server reports nothing countable.
      raise(fixture, 'ln-eggs', 2, 3);
      await settle(fixture);
      expect(writes(lines.calls).at(-1)).toEqual({
        kind: 'quantity',
        lineId: 'ln-eggs',
        delta: 1,
        reportExtra: true,
      });
      expect(fixture.componentInstance.extraAsk()).toBeNull();

      // Somebody bought above the ask again: the next raise asks.
      lines.answerNextRaise({ extra: EXTRA });
      raise(fixture, 'ln-eggs', 3, 4);
      await settle(fixture);
      expect(fixture.componentInstance.extraAsk()?.lineId).toBe('ln-eggs');
    });
  });

  describe('"Count the extra" (0208 spec 5)', () => {
    it('sends the count of what was countable, expecting Y, and shows Z at once', async () => {
      const { fixture, lines } = await asked();
      lines.holdCounts();

      fixture.componentInstance.answerCount();
      fixture.detectChanges();

      expect(counts(lines.calls)).toEqual([
        { kind: 'countExtra', lineId: 'ln-eggs', amount: 1, expect: 2 },
      ]);
      expect(fixture.componentInstance.extraAsk()).toBeNull();
      expect(drawn(fixture, 'ln-eggs')).toBe('1');

      lines.releaseCounts();
      await settle(fixture);
      expect(stored(lines, 'ln-eggs')).toBe(1);
      expect(fixture.componentInstance.extraNotice()).toBeNull();
      // Never a raise, and no second one.
      expect(writes(lines.calls)).toHaveLength(1);
    });

    it('"That\'s enough" counts too, and a line the count takes to 0 leaves To buy as any line at 0', async () => {
      const { fixture, lines } = await asked({
        extra: { above: 3, countable: 2, buyers: [{ userId: MARTA }] },
      });
      expect(fixture.componentInstance.extraWords()?.keep.amount).toBeNull();
      // Nothing is said while the question is open.
      expect(fixture.componentInstance.announcement()).toBe('');

      fixture.componentInstance.answerCount();
      await settle(fixture);

      expect(counts(lines.calls)).toEqual([
        { kind: 'countExtra', lineId: 'ln-eggs', amount: 2, expect: 2 },
      ]);
      expect(stored(lines, 'ln-eggs')).toBe(0);
      expect(rowOf(fixture, 'ln-eggs')).toBeNull();
      expect(fixture.componentInstance.announcement()).toBe(
        'list.line.hiddenAtZero'
      );
    });

    it('on stale_quantity shows the server amount and the stale notice on the control, which closes on the next touch', async () => {
      const { fixture, lines } = await asked();
      lines.answerNextCount({ state: 'stale', quantity: 3 });

      fixture.componentInstance.answerCount();
      await settle(fixture);
      await settle(fixture);

      expect(stored(lines, 'ln-eggs')).toBe(3);
      expect(drawn(fixture, 'ln-eggs')).toBe('3');
      expect(fixture.componentInstance.announcement()).toBe('list.extra.stale');
      expect(fixture.componentInstance.extraNotice()?.copy.key).toBe(
        'list.extra.stale'
      );
      const shown = popover(fixture);
      expect(shown?.role()).toBeNull();
      expect(shown?.pointer()).toBe(true);
      expect(shown?.origin()).toBe(
        rowOf(fixture, 'ln-eggs')?.querySelector(':scope > [data-ask-anchor]')
      );
      const notice = document.querySelector('lib-extra-ask-notice');
      expect(notice?.textContent).toContain('list.extra.stale');
      expect(notice?.querySelector('button')).toBeNull();

      // A press anywhere outside closes it, as does one on the notice itself.
      shown?.closed.emit('outside');
      await settle(fixture);
      expect(fixture.componentInstance.extraNotice()).toBeNull();
      expect(writes(lines.calls)).toHaveLength(1);
    });

    it('says the same notice a second time, through the polite region that repeats', async () => {
      const { fixture, lines } = await asked();
      lines.answerNextCount({ state: 'stale', quantity: 3 });
      fixture.componentInstance.answerCount();
      await settle(fixture);
      expect(fixture.componentInstance.announcement()).toBe('list.extra.stale');
      fixture.componentInstance.closeExtraNotice();

      // A second raise over new extra, refused the same way.
      lines.answerNextRaise({ extra: EXTRA });
      raise(fixture, 'ln-eggs', 3, 4);
      await settle(fixture);
      lines.answerNextCount({ state: 'stale', quantity: 5 });
      jest.useFakeTimers();
      fixture.componentInstance.answerCount();
      await turns();
      // Emptied first, so the same sentence is a change a screen reader hears.
      expect(fixture.componentInstance.announcement()).toBe('');
      jest.advanceTimersByTime(1000);
      jest.useRealTimers();
      expect(fixture.componentInstance.announcement()).toBe('list.extra.stale');
    });

    it('closes the notice on a press on the notice itself', async () => {
      const { fixture, lines } = await asked();
      lines.answerNextCount({ state: 'stale', quantity: 3 });
      fixture.componentInstance.answerCount();
      await settle(fixture);
      await settle(fixture);

      document
        .querySelector('lib-extra-ask-notice')
        ?.dispatchEvent(new Event('pointerdown'));
      await settle(fixture);
      expect(fixture.componentInstance.extraNotice()).toBeNull();
    });

    it('on any other failure puts Y back and says nothing was counted', async () => {
      const { fixture, lines } = await asked();
      lines.answerNextCount({ state: 'failed' });

      fixture.componentInstance.answerCount();
      await settle(fixture);
      await settle(fixture);

      expect(stored(lines, 'ln-eggs')).toBe(2);
      expect(drawn(fixture, 'ln-eggs')).toBe('2');
      expect(fixture.componentInstance.announcement()).toBe(
        'list.extra.countFailed'
      );
      expect(fixture.componentInstance.extraNotice()?.copy.key).toBe(
        'list.extra.countFailed'
      );
    });

    it('takes the notice down when a sheet opens', async () => {
      const { fixture, lines } = await asked();
      lines.answerNextCount({ state: 'failed' });
      fixture.componentInstance.answerCount();
      await settle(fixture);
      await settle(fixture);

      fixture.componentInstance.onSheetOpened();
      expect(fixture.componentInstance.extraNotice()).toBeNull();
    });
  });

  describe('no answer (0208 spec 6)', () => {
    it.each(['escape', 'outside', 'detach', 'replaced'] as const)(
      'sends nothing on %s, and the row shows Y',
      async (how) => {
        const { fixture, lines } = await asked();
        const before = writes(lines.calls).length;

        fixture.componentInstance.closeExtraAsk(how);
        await settle(fixture);

        expect(writes(lines.calls)).toHaveLength(before);
        expect(counts(lines.calls)).toEqual([]);
        expect(fixture.componentInstance.extraAsk()).toBeNull();
        expect(drawn(fixture, 'ln-eggs')).toBe('2');
      }
    );

    it('sends nothing when the page is left with the question open', async () => {
      const { fixture, lines } = await asked();
      const before = writes(lines.calls).length;

      fixture.destroy();

      expect(writes(lines.calls)).toHaveLength(before);
      expect(counts(lines.calls)).toEqual([]);
      expect(stored(lines, 'ln-eggs')).toBe(2);
    });

    it('a plus while it is open closes it, sends no count, and steps from Y', async () => {
      const { fixture, lines } = await asked();
      const before = writes(lines.calls).length;
      jest.useFakeTimers();

      expect(drawn(fixture, 'ln-eggs')).toBe('2');
      fixture.componentInstance.stepQuantity(press('ln-eggs', 2, 3));
      fixture.detectChanges();

      expect(fixture.componentInstance.extraAsk()).toBeNull();
      expect(drawn(fixture, 'ln-eggs')).toBe('3');

      jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
      jest.useRealTimers();
      await settle(fixture);

      expect(writes(lines.calls).slice(before)).toEqual([
        { kind: 'quantity', lineId: 'ln-eggs', delta: 1, reportExtra: true },
      ]);
      expect(counts(lines.calls)).toEqual([]);
      expect(stored(lines, 'ln-eggs')).toBe(3);
    });

    it('a minus while it is open steps down from Y', async () => {
      const { fixture, lines } = await asked();
      const before = writes(lines.calls).length;
      jest.useFakeTimers();

      fixture.componentInstance.stepQuantity(press('ln-eggs', 2, 1));
      fixture.detectChanges();
      expect(fixture.componentInstance.extraAsk()).toBeNull();
      expect(drawn(fixture, 'ln-eggs')).toBe('1');

      jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
      jest.useRealTimers();
      await settle(fixture);

      expect(writes(lines.calls).slice(before)).toEqual([
        { kind: 'quantity', lineId: 'ln-eggs', delta: -1 },
      ]);
      expect(stored(lines, 'ln-eggs')).toBe(1);
    });

    it('a reel dialled while it is open stands as the absolute amount', async () => {
      const { fixture, lines } = await asked({ storage: COMPACT });
      const before = writes(lines.calls).length;

      // The tape goes up from Y, 2, and comes down on 4.
      fixture.componentInstance.onReelOpened({ lineId: 'ln-eggs', open: true });
      expect(fixture.componentInstance.extraAsk()).toBeNull();
      fixture.componentInstance.reelQuantity(press('ln-eggs', 2, 4));
      fixture.componentInstance.onReelOpened({
        lineId: 'ln-eggs',
        open: false,
      });
      await settle(fixture);

      expect(writes(lines.calls).slice(before)).toEqual([
        { kind: 'quantity', lineId: 'ln-eggs', delta: 2, reportExtra: true },
      ]);
      expect(stored(lines, 'ln-eggs')).toBe(4);
    });

    it('a run that came back to where it started leaves no mark that sends the flag with a card run', async () => {
      const { fixture, lines } = await render({ lines: ROWS });
      jest.useFakeTimers();
      // Plus then minus on the row: nothing is sent.
      fixture.componentInstance.stepQuantity(press('ln-eggs', 1, 2));
      fixture.componentInstance.stepQuantity(press('ln-eggs', 2, 1));
      jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
      expect(writes(lines.calls)).toEqual([]);

      // A later run of a change that names no card leaves nothing to point at.
      fixture.componentInstance.changeHolding({
        holding: { lineId: 'ln-eggs' },
        from: 1,
        to: 2,
        repeat: false,
      } as unknown as Parameters<ListPage['changeHolding']>[0]);
      jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);

      expect(writes(lines.calls)).toEqual([
        { kind: 'quantity', lineId: 'ln-eggs', delta: 1 },
      ]);
    });

    it('a run the row and a card both stepped sends the flag, the row being part of it', async () => {
      const { fixture, lines } = await render({ lines: ROWS });
      jest.useFakeTimers();
      fixture.componentInstance.stepQuantity(press('ln-eggs', 1, 2));
      fixture.componentInstance.changeHolding({
        holding: { lineId: 'ln-eggs' },
        from: 2,
        to: 3,
        repeat: false,
      } as unknown as Parameters<ListPage['changeHolding']>[0]);
      jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);

      expect(writes(lines.calls)).toEqual([
        { kind: 'quantity', lineId: 'ln-eggs', delta: 2, reportExtra: true },
      ]);
    });

    it("a second line's question replaces the first, which keeps Y and sends nothing", async () => {
      const { fixture, lines } = await asked();
      lines.answerNextRaise({ extra: EXTRA });
      raise(fixture, 'ln-milk', 2, 3);
      await settle(fixture);

      expect(fixture.componentInstance.extraAsk()?.lineId).toBe('ln-milk');
      expect(stored(lines, 'ln-eggs')).toBe(2);
      expect(counts(lines.calls)).toEqual([]);
      expect(
        fixture.debugElement.queryAll(By.directive(AnchoredPopover))
      ).toHaveLength(1);
    });
  });

  describe('focus (0208 spec 7)', () => {
    it('starts on "Still need", the answer that changes nothing', async () => {
      const { fixture } = await asked();
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();

      const buttons = Array.from(
        document.querySelectorAll<HTMLButtonElement>('lib-extra-ask .answer')
      );
      expect(buttons).toHaveLength(2);
      expect(document.activeElement).toBe(buttons[0]);
      expect(fixture.componentInstance.announcement()).toBe('');
    });

    it('moves focus from the row and from nowhere, as the owner ruled', async () => {
      const rendered = await render({
        lines: ROWS,
        names: { [MARTA]: 'Marta' },
      });
      const { fixture, lines } = rendered;
      await settle(fixture);
      rowOf(fixture, 'ln-eggs')
        ?.querySelector<HTMLElement>('[data-line-row]')
        ?.focus();
      lines.answerNextRaise({ extra: EXTRA });
      raise(fixture, 'ln-eggs', 1, 2);
      await settle(fixture);
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();

      expect(fixture.componentInstance.extraAsk()?.takeFocus).toBe(true);
      expect(document.activeElement).toBe(
        document.querySelectorAll('lib-extra-ask .answer')[0]
      );
    });

    it('leaves focus in a field being typed in, and says the question politely', async () => {
      const rendered = await render({
        lines: ROWS,
        names: { [MARTA]: 'Marta' },
      });
      const { fixture, lines } = rendered;
      await settle(fixture);
      const field = document.createElement('input');
      field.type = 'search';
      (fixture.nativeElement as HTMLElement).append(field);
      field.focus();
      lines.answerNextRaise({ extra: EXTRA });
      raise(fixture, 'ln-eggs', 1, 2);
      await settle(fixture);
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();

      expect(fixture.componentInstance.extraAsk()?.shown).toBe(true);
      expect(fixture.componentInstance.extraAsk()?.takeFocus).toBe(false);
      expect(document.activeElement).toBe(field);
      expect(document.querySelector('lib-extra-ask')).not.toBeNull();
      expect(fixture.componentInstance.announcement()).toBe(
        'list.extra.announce'
      );

      // Escape from the field closes it and leaves focus in the field.
      fixture.componentInstance.closeExtraAsk('escape');
      await settle(fixture);
      expect(document.activeElement).toBe(field);
      field.remove();
    });
  });

  describe('the scroll and the flash (0207 specs 11 and 12)', () => {
    const box = (top: number, bottom: number) =>
      ({
        top,
        bottom,
        left: 0,
        right: 390,
        width: 390,
        height: bottom - top,
      }) as DOMRect;

    async function outOfView(reduced: boolean) {
      const rendered = await render({
        lines: ROWS,
        names: { [MARTA]: 'Marta' },
      });
      const { fixture, lines } = rendered;
      await settle(fixture);
      const column = (
        fixture.nativeElement as HTMLElement
      ).querySelector<HTMLElement>('main.page') as HTMLElement;
      jest
        .spyOn(column, 'getBoundingClientRect')
        .mockReturnValue(box(200, 700));
      const row = rowOf(fixture, 'ln-eggs')?.querySelector<HTMLElement>(
        '[data-line-row]'
      ) as HTMLElement;
      const rowBox = jest
        .spyOn(row, 'getBoundingClientRect')
        .mockReturnValue(box(40, 104));
      // The scroll brings the row into view.
      const scrollBy = jest.fn(() => rowBox.mockReturnValue(box(216, 280)));
      (column as unknown as { scrollBy: jest.Mock }).scrollBy = scrollBy;
      // The page's ExtraAskHost scrolls it (velista `0208`, target state 10).
      (
        fixture.debugElement.injector.get(ExtraAskHost) as unknown as {
          _reducedMotion: () => boolean;
        }
      )._reducedMotion = () => reduced;
      lines.answerNextRaise({ extra: EXTRA });
      raise(fixture, 'ln-eggs', 1, 2);
      await settle(fixture);
      return { ...rendered, column, scrollBy, rowBox };
    }

    it('brings a row above the view back with room under it, smoothly, and asks once the scroll ends', async () => {
      const { fixture, column, scrollBy } = await outOfView(false);

      expect(scrollBy).toHaveBeenCalledWith({ top: -176, behavior: 'smooth' });
      expect(fixture.componentInstance.extraAsk()?.shown).toBe(false);
      expect(popover(fixture)).toBeUndefined();

      column.dispatchEvent(new Event('scrollend'));
      await settle(fixture);

      expect(fixture.componentInstance.extraAsk()?.shown).toBe(true);
      expect(popover(fixture)).toBeDefined();
    });

    it('waits one more scroll end for a row the person scrolled away, then drops the question and the amount set stands', async () => {
      const { fixture, lines, column, rowBox } = await outOfView(false);
      // The person scrolls by hand while the page brings the row back.
      rowBox.mockReturnValue(box(800, 864));

      column.dispatchEvent(new Event('scrollend'));
      await settle(fixture);
      expect(fixture.componentInstance.extraAsk()?.shown).toBe(false);

      column.dispatchEvent(new Event('scrollend'));
      await settle(fixture);
      expect(fixture.componentInstance.extraAsk()).toBeNull();
      expect(popover(fixture)).toBeUndefined();
      expect(stored(lines, 'ln-eggs')).toBe(2);
      expect(counts(lines.calls)).toEqual([]);
    });

    it('asks after the second scroll end when the person brought the row back', async () => {
      const { fixture, column, rowBox } = await outOfView(false);
      rowBox.mockReturnValue(box(800, 864));
      column.dispatchEvent(new Event('scrollend'));
      await settle(fixture);

      rowBox.mockReturnValue(box(300, 364));
      column.dispatchEvent(new Event('scrollend'));
      await settle(fixture);

      expect(fixture.componentInstance.extraAsk()?.shown).toBe(true);
    });

    it('jumps under reduced motion and asks at once', async () => {
      const { fixture, scrollBy } = await outOfView(true);

      expect(scrollBy).toHaveBeenCalledWith({
        top: -176,
        behavior: 'instant',
      });
      expect(fixture.componentInstance.extraAsk()?.shown).toBe(true);
    });

    it('flashes the row and the popover for 2.2 s, then stops', async () => {
      expect(EXTRA_ASK_FLASH_MS).toBe(2200);
      const { fixture } = await asked();
      const layer = () =>
        rowOf(fixture, 'ln-eggs')?.querySelector('[data-line-row]')?.classList;

      expect(fixture.componentInstance.extraFlashing()).toBe(true);
      expect(popover(fixture)?.accent()).toBe(true);
      expect(layer()).toContain('flash');

      await new Promise((resolve) => setTimeout(resolve, EXTRA_ASK_FLASH_MS));
      fixture.detectChanges();

      expect(fixture.componentInstance.extraFlashing()).toBe(false);
      expect(popover(fixture)?.accent()).toBe(false);
      expect(layer()).toContain('asked');
      expect(layer()).not.toContain('flash');
    });

    it('holds the frame for the same 2.2 s under reduced motion, which the stylesheets draw still', async () => {
      const rendered = await render({
        lines: ROWS,
        names: { [MARTA]: 'Marta' },
      });
      const { fixture, lines } = rendered;
      await settle(fixture);
      (
        fixture.componentInstance as unknown as {
          _reducedMotion: () => boolean;
        }
      )._reducedMotion = () => true;
      lines.answerNextRaise({ extra: EXTRA });
      raise(fixture, 'ln-eggs', 1, 2);
      await settle(fixture);
      const item = rowOf(fixture, 'ln-eggs');

      expect(fixture.componentInstance.extraFlashing()).toBe(true);
      expect(item?.classList).toContain('flash');
      expect(item?.querySelector('[data-line-row]')?.classList).toContain(
        'flash'
      );

      await new Promise((resolve) => setTimeout(resolve, EXTRA_ASK_FLASH_MS));
      fixture.detectChanges();
      expect(fixture.componentInstance.extraFlashing()).toBe(false);

      // The reduced motion frame: no animation on the item's hairline nor the row's
      // wash, each held in the accent.
      const ui = join(__dirname, '../../../../ui/src/lib/list');
      const list = compile(join(ui, 'line-list.scss')).css;
      const row = compile(join(ui, 'line-row.scss')).css;
      expect(list).toMatch(
        /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.line\.asked\.flash\s*\{[^}]*--anchored-popover-accent:\s*var\(--app-action-quiet-fg\);[^}]*animation:\s*none;/
      );
      expect(row).toMatch(
        /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.row\.asked\.flash::before\s*\{[^}]*opacity:\s*1;[^}]*animation:\s*none;/
      );
    });
  });

  describe('a dropped raise sent again (0208 spec 1)', () => {
    const dropped = (replay: Record<string, unknown>) => [
      {
        page: `list:${LIST_ID}`,
        subject: overlayKey('ln-eggs', 'quantity'),
        lineId: 'ln-eggs',
        key: 'list.dropped.quantity',
        args: { name: 'Huevos', delta: '+1', unit: 'UNIT' },
        replay: {
          kind: 'line-quantity' as const,
          lineId: 'ln-eggs',
          delta: 1,
          unit: 'UNIT' as const,
          ...replay,
        },
      },
    ];

    it('carries the flag when the dropped write did, and may ask', async () => {
      const { fixture, lines } = await render({
        lines: ROWS,
        names: { [MARTA]: 'Marta' },
        dropped: dropped({ reportExtra: true }),
      });
      await settle(fixture);
      lines.answerNextRaise({ extra: EXTRA });
      const id = fixture.componentInstance.droppedNotices()[0].id;

      await fixture.componentInstance.resendDropped(id);
      await settle(fixture);

      expect(writes(lines.calls)).toEqual([
        { kind: 'quantity', lineId: 'ln-eggs', delta: 1, reportExtra: true },
      ]);
      expect(fixture.componentInstance.extraAsk()?.lineId).toBe('ln-eggs');
    });

    it('carries no flag when the dropped write had none, nor for the flag of an older build', async () => {
      for (const replay of [{}, { countExtra: true }]) {
        const { fixture, lines } = await render({
          lines: ROWS,
          dropped: dropped(replay),
        });
        await settle(fixture);
        const id = fixture.componentInstance.droppedNotices()[0].id;

        await fixture.componentInstance.resendDropped(id);
        await settle(fixture);

        expect(writes(lines.calls)).toEqual([
          { kind: 'quantity', lineId: 'ln-eggs', delta: 1 },
        ]);
        TestBed.resetTestingModule();
      }
    });
  });

  /**
   * Velista `0208`, stage 3 (target states 15 and 16, specs 14 and 15): the zone
   * list's "Add or find" field. An add that raises a line kept at zero asks on the
   * raised row, and a catalog card's stepper in the results asks on itself. The
   * field keeps its focus throughout.
   */
  describe('"Add or find" (0208 specs 14 and 15)', () => {
    const KEPT = [
      line('ln-eggs', { content: 'Huevos', quantity: 0, position: 1 }),
      line('ln-milk', { content: 'Leche', quantity: 2, position: 2 }),
    ];
    const FOUR: AbsorbedExtra = {
      above: 3,
      countable: 1,
      buyers: [{ userId: MARTA }],
    };

    const field = (fixture: ComponentFixture<ListPage>) =>
      (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
        'lib-line-composer input.field'
      ) as HTMLInputElement;

    const adds = (calls: readonly unknown[]) =>
      calls.filter((call) => (call as { kind?: string }).kind === 'add') as {
        readonly options?: AddLineOptions;
      }[];

    /** Type in the field, which keeps the focus, and press its plus. */
    async function typeAndSend(
      fixture: ComponentFixture<ListPage>,
      text: string
    ): Promise<void> {
      const input = field(fixture);
      input.focus();
      input.value = text;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      (
        (fixture.nativeElement as HTMLElement).querySelector(
          'lib-line-composer .send'
        ) as HTMLButtonElement
      ).click();
      fixture.detectChanges();
    }

    async function raisedByAdd(extra: AbsorbedExtra | null = FOUR) {
      const rendered = await render({
        lines: KEPT,
        names: { [MARTA]: 'Marta' },
      });
      await settle(rendered.fixture);
      // Four asked: the add raises the eggs from 0 to the amount it sets.
      rendered.lines.answerAddWith({
        state: 'raised',
        lineId: 'ln-eggs',
        extra,
      });
      return rendered;
    }

    it('sends the flag with every add of the field and with a chosen line', async () => {
      const { fixture, lines } = await raisedByAdd();
      await typeAndSend(fixture, 'Huevos');
      await settle(fixture);
      fixture.componentInstance.addChoice.set({
        listId: LIST_ID,
        entry: { content: 'Leche', quantity: undefined } as never,
        anchor: field(fixture),
        choice: { lines: [] } as never,
        step: ADD_CHOICE_STEP_FRESH,
      });
      fixture.componentInstance.chooseLine('ln-milk');
      await settle(fixture);

      expect(adds(lines.calls).map((call) => call.options)).toEqual([
        { askIfAmbiguous: true, reportExtra: true },
        { intoLineId: 'ln-milk', reportExtra: true },
      ]);
    });

    it('asks on the raised row with Y the line holds, and leaves the focus in the field', async () => {
      const { fixture } = await raisedByAdd({
        above: 3,
        countable: 1,
        buyers: [{ userId: MARTA }],
      });
      await typeAndSend(fixture, 'Huevos');
      await settle(fixture);
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();

      const ask = fixture.componentInstance.extraAsk();
      expect(ask?.lineId).toBe('ln-eggs');
      expect(ask?.shown).toBe(true);
      // The add raised the eggs to 1; Z would be 0, the "enough" variant.
      expect(ask?.quantity).toBe(1);
      expect(fixture.componentInstance.extraWords()?.keep.words).toBe(
        'list.extra.enough'
      );
      expect(ask?.anchor).toBe(
        rowOf(fixture, 'ln-eggs')?.querySelector('[data-amount-control]')
      );
      // The field keeps the focus, and the question is said, not focused.
      expect(ask?.takeFocus).toBe(false);
      expect(document.activeElement).toBe(field(fixture));
      expect(fixture.componentInstance.extraFlashing()).toBe(true);
    });

    it('counts through the row like any question, and only "Count the extra" writes', async () => {
      const { fixture, lines } = await raisedByAdd();
      await typeAndSend(fixture, 'Huevos');
      await settle(fixture);

      fixture.componentInstance.answerCount();
      await settle(fixture);

      expect(counts(lines.calls)).toEqual([
        { kind: 'countExtra', lineId: 'ln-eggs', amount: 1, expect: 1 },
      ]);
    });

    it('asks nothing for a raised row a filter leaves out, and the amount set stands', async () => {
      const { fixture, lines, view } = await raisedByAdd();
      view.pickCategory('cat-milk');
      fixture.detectChanges();
      await typeAndSend(fixture, 'Huevos');
      await settle(fixture);

      expect(fixture.componentInstance.extraAsk()).toBeNull();
      expect(stored(lines, 'ln-eggs')).toBe(1);
      expect(counts(lines.calls)).toEqual([]);
    });

    it('asks nothing for an add that made a line or met one already asked for', async () => {
      for (const answer of [
        null,
        { state: 'alreadyOnList' as const, lineIds: ['ln-milk'] },
      ]) {
        const { fixture, lines } = await render({
          lines: KEPT,
          names: { [MARTA]: 'Marta' },
        });
        await settle(fixture);
        if (answer !== null) {
          lines.answerAddWith(answer);
        }
        await typeAndSend(fixture, answer === null ? 'Pan' : 'Leche');
        await settle(fixture);

        expect(fixture.componentInstance.extraAsk()).toBeNull();
        expect(popover(fixture)).toBeUndefined();
        TestBed.resetTestingModule();
      }
    });

    it('asks nothing when the page went before the answer, and never throws or undoes the raise', async () => {
      const { fixture, lines } = await raisedByAdd();
      lines.holdAdds();
      const host = fixture.debugElement.injector.get(ExtraAskHost);
      const ask = jest.spyOn(host, 'ask');
      // The add itself, awaited: a render hook on the page that went would reject it.
      const adding = fixture.componentInstance.add({
        content: 'Huevos',
        quantity: undefined,
      } as LineComposerSubmit);

      fixture.destroy();
      lines.releaseAdds();

      await expect(adding).resolves.toBeUndefined();
      await turns();
      expect(ask).not.toHaveBeenCalled();
      expect(stored(lines, 'ln-eggs')).toBe(1);
      expect(counts(lines.calls)).toEqual([]);
    });

    it('asks nothing for a row raise answered while an add into the same line is still out', async () => {
      const { fixture, lines } = await raisedByAdd(null);
      lines.answerNextRaise({ extra: EXTRA });
      lines.holdRaises();
      raise(fixture, 'ln-milk', 2, 3);
      lines.holdAdds();
      fixture.componentInstance.addChoice.set({
        listId: LIST_ID,
        entry: { content: 'Leche', quantity: undefined } as never,
        anchor: field(fixture),
        choice: { lines: [] } as never,
        step: ADD_CHOICE_STEP_FRESH,
      });
      void fixture.componentInstance.chooseLine('ln-milk');
      await turns();

      // The raise answers first, with something to count; the add is newer.
      lines.releaseRaises();
      await settle(fixture);
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();

      expect(fixture.componentInstance.extraAsk()).toBeNull();
      lines.releaseAdds();
      await settle(fixture);
      expect(counts(lines.calls)).toEqual([]);
    });

    it('stops an older raise of the line from asking with an add answer that asks nothing', async () => {
      const rendered = await render({
        lines: KEPT,
        names: { [MARTA]: 'Marta' },
      });
      const { fixture, lines } = rendered;
      await settle(fixture);
      lines.answerNextRaise({ extra: EXTRA });
      lines.holdRaises();
      raise(fixture, 'ln-milk', 2, 3);
      // The add raises the same line and reports nothing to count.
      lines.answerAddWith({ state: 'raised', lineId: 'ln-milk', extra: null });
      await typeAndSend(fixture, 'Leche');
      await settle(fixture);

      lines.releaseRaises();
      await settle(fixture);
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();

      expect(fixture.componentInstance.extraAsk()).toBeNull();
      expect(counts(lines.calls)).toEqual([]);
    });

    describe('the guards of an answered add', () => {
      type Answered = {
        _noteSent: (lineId: string) => number;
        _addAnswered: (
          listId: string,
          line: Line,
          extra: AbsorbedExtra,
          shown: boolean,
          sent: number
        ) => void;
      };

      async function answered() {
        const rendered = await render({
          lines: KEPT,
          names: { [MARTA]: 'Marta' },
        });
        await settle(rendered.fixture);
        const host = rendered.fixture.debugElement.injector.get(ExtraAskHost);
        const page = rendered.fixture.componentInstance as unknown as Answered;
        const milk = rendered.lines
          .linesIn(LIST_ID)
          .find((one) => one.id === 'ln-milk') as Line;
        return { ...rendered, ask: jest.spyOn(host, 'ask'), page, milk };
      }

      it('asks when nothing stands in its way', async () => {
        const { page, milk, ask } = await answered();
        page._addAnswered(LIST_ID, milk, FOUR, true, page._noteSent('ln-milk'));

        expect(ask).toHaveBeenCalledTimes(1);
      });

      it('asks nothing while a run of the line is still open', async () => {
        const { fixture, page, milk, ask } = await answered();
        const sent = page._noteSent('ln-milk');
        jest.useFakeTimers();
        fixture.componentInstance.stepQuantity(press('ln-milk', 2, 3));
        page._addAnswered(LIST_ID, milk, FOUR, true, sent);
        jest.useRealTimers();

        expect(ask).not.toHaveBeenCalled();
      });

      it('asks nothing once the page has moved to another list', async () => {
        const { fixture, activatedRoute, page, milk, ask } = await answered();
        const sent = page._noteSent('ln-milk');
        // Watched before any line lookup, which a list change empties too.
        const answering = jest.spyOn(
          page as unknown as { _extraAnswered: () => void },
          '_extraAnswered'
        );
        activatedRoute.setList('list-2');
        fixture.detectChanges();
        page._addAnswered(LIST_ID, milk, FOUR, true, sent);

        expect(answering).not.toHaveBeenCalled();
        expect(ask).not.toHaveBeenCalled();
      });
    });

    it('asks nothing when a run of the raised row went out after the add', async () => {
      const { fixture, lines } = await raisedByAdd();
      lines.holdAdds();
      await typeAndSend(fixture, 'Huevos');
      // A newer write of the same line, sent while the add was out.
      (
        fixture.componentInstance as unknown as {
          _noteSent: (lineId: string) => number;
        }
      )._noteSent('ln-eggs');
      lines.releaseAdds();
      await settle(fixture);

      expect(fixture.componentInstance.extraAsk()).toBeNull();
    });

    describe("a catalog card's stepper in the results (0208 spec 15)", () => {
      const EGGS: CatalogSuggestion = {
        kind: 'item',
        item: {
          id: 'item-eggs',
          pieceCount: null,
          quantityStep: null,
          name: { es: 'Huevos camperos', en: 'Free range eggs' },
          brand: 'Hacendado',
          size: 12,
          unit: 'UNIT',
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

      async function withCard() {
        const rendered = await render({
          lines: [
            line('ln-eggs', {
              content: 'Huevos',
              quantity: 1,
              position: 1,
              itemIds: ['item-eggs'],
            }),
          ],
          names: { [MARTA]: 'Marta' },
        });
        const { fixture } = rendered;
        await settle(fixture);
        const input = field(fixture);
        input.focus();
        input.value = 'Huevos';
        input.dispatchEvent(new Event('input'));
        fixture.componentInstance.suggestions.set([EGGS]);
        fixture.detectChanges();
        await settle(fixture);
        const card = (
          fixture.nativeElement as HTMLElement
        ).querySelector<HTMLElement>('.catalog [data-card]') as HTMLElement;
        const stepper = card.querySelector<HTMLElement>(
          'li[data-line="ln-eggs"] > lib-quantity-stepper'
        ) as HTMLElement;
        return { ...rendered, card, stepper };
      }

      function stepCard(
        fixture: ComponentFixture<ListPage>,
        card: HTMLElement,
        from: number,
        to: number
      ): void {
        const [holding] = fixture.componentInstance.holdingsOf()(EGGS);
        jest.useFakeTimers();
        try {
          fixture.componentInstance.changeHolding({
            holding: holding as SuggestionHolding,
            from,
            to,
            repeat: false,
            cardKey: card.dataset['card'] as string,
          });
          jest.advanceTimersByTime(QUANTITY_STEP_QUIET_MS);
        } finally {
          jest.useRealTimers();
        }
      }

      it('reports a raise and asks on that card, with the field keeping its focus', async () => {
        const { fixture, lines, card, stepper } = await withCard();
        lines.answerNextRaise({ extra: EXTRA });

        stepCard(fixture, card, 1, 2);
        await settle(fixture);

        expect(writes(lines.calls)).toEqual([
          { kind: 'quantity', lineId: 'ln-eggs', delta: 1, reportExtra: true },
        ]);
        const ask = fixture.componentInstance.extraAsk();
        expect(ask?.shown).toBe(true);
        expect(ask?.anchor).toBe(stepper);
        expect(ask?.keepInSight).toBe(card);
        expect(ask?.side).toBe('below');
        expect(ask?.quantity).toBe(2);
        expect(document.activeElement).toBe(field(fixture));
      });

      it('never reports a lowering', async () => {
        const { fixture, lines, card } = await withCard();
        stepCard(fixture, card, 1, 0);

        expect(writes(lines.calls)).toEqual([
          { kind: 'quantity', lineId: 'ln-eggs', delta: -1 },
        ]);
      });

      it('asks nothing when the results no longer draw the card, and the amount set stands', async () => {
        const { fixture, lines, card } = await withCard();
        lines.answerNextRaise({ extra: EXTRA });
        lines.holdRaises();

        stepCard(fixture, card, 1, 2);
        fixture.componentInstance.suggestions.set([]);
        fixture.detectChanges();
        lines.releaseRaises();
        await settle(fixture);

        expect(fixture.componentInstance.extraAsk()).toBeNull();
        expect(stored(lines, 'ln-eggs')).toBe(2);
        expect(counts(lines.calls)).toEqual([]);
      });

      it('asks nothing when the page went before the answer, and keeps the raise', async () => {
        const { fixture, lines, card } = await withCard();
        lines.answerNextRaise({ extra: EXTRA });
        lines.holdRaises();
        const host = fixture.debugElement.injector.get(ExtraAskHost);
        const ask = jest.spyOn(host, 'ask');

        stepCard(fixture, card, 1, 2);
        fixture.destroy();
        lines.releaseRaises();
        await turns();

        expect(ask).not.toHaveBeenCalled();
        expect(stored(lines, 'ln-eggs')).toBe(2);
      });
    });
  });
});
