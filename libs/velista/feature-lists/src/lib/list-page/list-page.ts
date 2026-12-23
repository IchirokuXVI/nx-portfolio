import {
  afterNextRender,
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  type ElementRef,
  inject,
  Injector,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, Router, RouterOutlet } from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorPipe,
  RokuTranslatorService,
} from '@portfolio/localization/rokutranslator-angular';
import {
  ASSISTANT_SERVICE,
  type AssistantServiceI,
  CATALOG_SERVICE,
  type CatalogServiceI,
  CategoryStore,
  correlationIdOf,
  type DroppedWrite,
  DroppedWrites,
  DueLineStore,
  GatewayError,
  ItemNames,
  LineStore,
  type LineWriteResult,
  LIST_SERVICE,
  listErrorEffect,
  listErrorKey,
  type ListOperation,
  ListRowsStore,
  type ListServiceI,
  ListStore,
  type ListViewSnapshot,
  ListViewStore,
  listWritesPage,
  MemberNames,
  OperatorSettingsStore,
  presenceNames,
  presencePeople,
  PresenceStore,
  ProductPickStore,
  REALTIME_CLIENT,
  type RealtimeClientI,
  replayInUnit,
  SessionStore,
  ShoppingProfileStore,
  toAddChoice,
  toAddChoiceProblem,
  toAddUnitRefusal,
  TripStore,
  ZoneStore,
} from '@portfolio/velista/data-access';
import {
  type AbsorbedExtra,
  ADD_CHOICE_STEP_FRESH,
  addChoiceName,
  addChoiceProblemCopy,
  type AddChoice as AddChoiceQuestion,
  type AddChoiceRow,
  addChoiceRows,
  addChoiceStep,
  type AddChoiceStep,
  addChoiceStepLeft,
  addChoiceStepRefused,
  addChoiceStepSent,
  type AddChoiceStepState,
  type AddLineOptions,
  addUnitRefusalKey,
  APP_BASE_PATH,
  type CatalogSuggestion,
  categoryName,
  categoryParents,
  DUE_LINE_ADDS_ON_STEP,
  type DueLineRowVm,
  type FailureCopy,
  failureText,
  type Line,
  LINE_UNITS,
  LINE_VOICE_MAX_SECONDS,
  lineCategoryLabel,
  lineName,
  type LineName,
  type LineRowVm,
  lineStepOf,
  type ListPageState,
  type ListViewerVm,
  NO_CATEGORY,
  type PresenceUser,
  productSuggestions,
  QUANTITY_CLEAR_LOCK_MAX_MS,
  type QuantityStep,
  type RecordedAudio,
  searchRanksOf,
  SUGGEST_DEBOUNCE_MS,
  SUGGEST_MIN_CHARS,
  tripKey,
  tripPathKind,
  type TripRowOpened,
  withRetryWords,
} from '@portfolio/velista/models';
import {
  AppHistory,
  appPath,
  AppResumed,
  AudioRecorder,
  BrowserFacade,
  ColumnScroll,
  formatAmount,
  formatMoney,
  formatQuantityChange,
  lineQueryOf,
  listIdOf,
  ListSearchNavigation,
  NOTIFICATION_TONE,
  PageNavigation,
  PageReturn,
  PIECE_ASKED_STATE,
  productPagePath,
  productPickPath,
  productsPickPath,
  quantityRuns,
  RECORDING_LIMITS,
  type RecordingLimits,
  rowInView,
  searchOpenOf,
  sheetSegments,
  StorageKeys,
  TourAnchor,
  zoneIdOf,
} from '@portfolio/velista/platform';
import {
  AddChoice,
  AnchoredPopover,
  type AnchoredPopoverClose,
  type AnchoredPopoverSide,
  CloseIcon,
  DragReleasesField,
  DueLineRow,
  ErrorState,
  ExtraAskHost,
  ExtraAskPopover,
  type ExtraAskRequest,
  type ExtraCountOutcome,
  FilterIcon,
  GearIcon,
  LineComposer,
  type LineComposerSubmit,
  LineList,
  type LineRowAction,
  ListHeader,
  ListNotice,
  NO_COUNTS,
  PageHeader,
  PageHeaderAction,
  productBrandSizeText,
  productSizeText,
  RowSkeleton,
  SpinnerIcon,
  type SuggestionChoice,
  type SuggestionHolding,
  type SuggestionHoldingChange,
  SuggestionList,
  TOOK_DURATION_MS,
  TripGroup,
  ViewPicker,
} from '@portfolio/velista/ui';
import { countOutcomeOf } from '../count-outcome';
import {
  type CloseWriteOutcome,
  LineSheetEvents,
} from '../line-detail-sheet/line-sheet-events';
import { lineCategoryText } from '../line-page/line-category';
import { selectDueLines } from '../select-due-lines';
import {
  type ListStateCatalog,
  plainNamesakes,
  selectListState,
} from '../select-list-state';
import { selectTripGroups } from '../select-trip-groups';
import { TripBuySheetEvents } from '../trip-buy-sheet/trip-buy-sheet-events';
import { voiceFailureCopy } from '../voice-error-copy';
import {
  cardOf,
  cardStepperOf,
  extraAskParts,
  placeOver,
} from './extra-ask-place';
import {
  focusAfterLeaving,
  focusDropped,
  focusDueRow,
  focusLeavingTarget,
  type LeavingRowFocus,
} from './leaving-row-focus';

/**
 * A flag set as the context it is called in starts going away. Hooks run in the
 * order they were registered, so a caller registers it before any hook that must
 * read it.
 */
function destroyingFlag(): { readonly destroying: boolean } {
  const flag = { destroying: false };
  inject(DestroyRef).onDestroy(() => {
    flag.destroying = true;
  });
  return flag;
}

/** Timers by key, each one cleared as the context it is called in goes away. */
function timersClearedOnDestroy<K>(): Map<K, ReturnType<typeof setTimeout>> {
  const timers = new Map<K, ReturnType<typeof setTimeout>>();
  inject(DestroyRef).onDestroy(() => {
    for (const timer of timers.values()) {
      clearTimeout(timer);
    }
    timers.clear();
  });
  return timers;
}

/**
 * How long the polite region stays empty before a sentence it already holds is said
 * again. Long enough for a screen reader to see the region change, short enough to
 * read as the answer to the press.
 */
const REPEAT_SAY_GAP_MS = 150;

/** What the list page hands the catalog that chooses a product, to know its answer. */
const LIST_ROW_PICK = 'list-row';

/**
 * How long after the app comes back a reconnect counts as the same return
 * (velista `0145`): the resume already read every product, and the socket that
 * died in the background comes back a few seconds after it.
 */
const RECONNECT_AFTER_RESUME_MS = 15_000;

/** A raise's report and the quantity of the line it answered, Y. */
interface ExtraReport {
  readonly extra: AbsorbedExtra;
  readonly quantity: number;
}

/**
 * The control that stepped a line's open run last, which its question is asked on
 * (velista `0208`): the zone list's row, or the stepper of a catalog card in the
 * results of "Add or find", named by the card's key (target state 16).
 */
type RunControl = 'row' | { readonly card: string };

interface ListRowPick {
  readonly from: typeof LIST_ROW_PICK;
}

/**
 * What the page was showing when somebody left it for another page, handed back
 * when they come back to it (`PageReturn`).
 */
interface ListPageReturn {
  readonly view: ListViewSnapshot;
  /** The words in the field, put back only onto an entry whose search is open. */
  readonly words: string;
  readonly dueExpanded: boolean;
  readonly scrollTop: number;
}

/** One list's place, so another list on this same page never takes it. */
function listReturnKey(listId: string): string {
  return `list:${listId}`;
}

/**
 * The list, its lines, and the aisle. The screen the product exists for.
 *
 * Rule D1's container: the only thing in this library that injects a store, it holds
 * the page's state, and it hands plain values to components that know nothing about a
 * backend. The one piece of real logic, deciding what to draw, is a pure function so it
 * can be tested without a fixture.
 *
 * ## Two requests, neither waiting for the other
 *
 * Rule L2. `GET /v1/lists/:id/lines` needs only the list id; finding the list's **name**
 * means paging `GET /v1/zones/:zoneId/lists`, which on a cold arrival is a second round
 * trip and possibly a third. Sequencing them would make somebody standing in an aisle
 * wait for a heading before they see what to buy. So the header degrades and the body
 * does not, and the two effects below are separate for exactly that reason.
 *
 * ## Rule L3 is the server's now
 *
 * This page used to follow an add by a staff member with an approval of the id that came
 * back, because core started every line PENDING and only a zone OWNER or ADMIN could
 * approve one, so the owner of a two person household added milk and watched it wait for
 * their own approval. Backend plan 0037 section 2 creates the line APPROVED when its
 * author holds `DECIDE`, or when the list auto-approves, so the second call is deleted
 * rather than made conditional: it can no longer be needed, and a client that keeps a
 * corrective write around for a case the server has closed is a client that will
 * eventually perform it against a rule it does not know about.
 *
 * What is left of it is one argument to {@link LineStore.addLine}. The optimistic row
 * has to be drawn with the approval the server is about to give it, from the same two
 * facts the server uses, or the person who typed the line watches an approve button
 * appear on it and vanish (plan 0030, section 5).
 */
@Component({
  selector: 'lib-list-page',
  imports: [
    RokuTranslatorPipe,
    RouterOutlet,
    CloseIcon,
    DragReleasesField,
    DueLineRow,
    ErrorState,
    ExtraAskPopover,
    FilterIcon,
    GearIcon,
    LineComposer,
    LineList,
    AddChoice,
    AnchoredPopover,
    ListHeader,
    ListNotice,
    PageHeader,
    PageHeaderAction,
    RowSkeleton,
    SpinnerIcon,
    SuggestionList,
    TourAnchor,
    TripGroup,
    ViewPicker,
  ],
  templateUrl: './list-page.html',
  styleUrl: './list-page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // The composer's microphone, with this page's cap on it (plan 0038, section 4).
  //
  // Here rather than in `root`, so leaving the page releases the microphone: a
  // recording does not survive walking away from the list it was about. Thirty
  // seconds, where a comment runs to a minute and the assistant to five, because
  // this is one sentence about a shopping list.
  //
  // `warnAtSeconds` equals the cap on purpose. The warning strip earns its place
  // in the assistant panel at five minutes; a thirty second cap does not, and
  // there is no clock on this row for the same reason (section 4.1).
  //
  // `DueLineStore` is here too, and not on the route beside `TripStore`: nothing but this
  // page reads it, and a component's injector is destroyed with the page, so the store
  // gives its list back without a teardown call (velista `0089`, section 3).
  providers: [
    DueLineStore,
    // The question about the extra already bought (velista `0208`, target state
    // 10), one for this page, gone with it.
    ExtraAskHost,
    AudioRecorder,
    {
      provide: RECORDING_LIMITS,
      useValue: {
        warnAtSeconds: LINE_VOICE_MAX_SECONDS,
        maxSeconds: LINE_VOICE_MAX_SECONDS,
      } satisfies RecordingLimits,
    },
  ],
})
export class ListPage {
  private readonly _zones = inject(ZoneStore);
  private readonly _lists = inject(ListStore);
  private readonly _lines = inject(LineStore);
  private readonly _presence = inject(PresenceStore);
  private readonly _names = inject(MemberNames);
  private readonly _session = inject(SessionStore);
  private readonly _realtime = inject<RealtimeClientI>(REALTIME_CLIENT);
  private readonly _router = inject(Router);
  private readonly _pages = inject(PageNavigation);
  private readonly _route = inject(ActivatedRoute);
  private readonly _browser = inject(BrowserFacade);
  private readonly _translator = inject(RokuTranslatorService);
  private readonly _locale = inject(RokuLocaleStore).locale;
  private readonly _basePath = inject(APP_BASE_PATH);

  /**
   * What this screen shows of the list: the search, the order and one category
   * (velista `0082`). Route provided, so the filter sheet reaches the same instance.
   */
  private readonly _view = inject(ListViewStore);

  /** The products on the lines, for their categories, names and prices (section 3). */
  private readonly _itemNames = inject(ItemNames);

  /** The catalog's tree, which names the categories of the add question. */
  private readonly _categories = inject(CategoryStore);

  /**
   * How the rows are drawn, the default view or the compact one, as this device chose
   * from the view picker of this page's header or of the basket (velista `0202`).
   * Every line list of the page reads it, the search results included (velista
   * `0191`, decision G).
   */
  protected readonly listRows = inject(ListRowsStore);

  /** Bumped when the app or the socket comes back, which starts a new visit. */
  private readonly _priceVisit = signal(0);

  /** The products this visit has read, so each is read once (velista `0145`). */
  private readonly _pricedThisVisit = new Set<string>();

  private readonly _resumed = inject(AppResumed);

  /** The catalog opened to choose a product from a row (velista `0145`, section 5). */
  private readonly _pick = inject(ProductPickStore);
  private readonly _history = inject(AppHistory);

  /**
   * Whether the products of a line on this list did not load (velista `0145`,
   * section 7). The rows keep their names, and the page says so once.
   */
  readonly productsFailed = computed(() => {
    const lines = this._lines.forList(this.listId())().lines;
    return this._itemNames.anyFailed(lines.flatMap((line) => line.itemIds));
  });

  /** The retry under that sentence: the products that failed are read again. */
  retryProducts(): void {
    const lines = this._lines.forList(this.listId())().lines;
    const itemIds = lines.flatMap((line) => line.itemIds);
    void this._itemNames.refresh(
      itemIds.filter((itemId) => this._itemNames.anyFailed([itemId]))
    );
  }

  /**
   * The plus or "Choose a product" on a row with no product (velista `0145`,
   * section 5): the catalog page that chooses one product (velista `0140`), opened
   * on the name of the line and on its supermarket. The answer is written when this
   * page is back.
   */
  chooseProduct(lineId: string): void {
    const line = this._lines
      .forList(this.listId())()
      .lines.find((candidate) => candidate.id === lineId);
    if (line === undefined) {
      return;
    }
    const locale = this._locale();
    const name = this._lineName(line);
    if (line.itemIds.length > 0) {
      // A product arrived since the row was drawn (velista `0146`, section 2):
      // the catalog that chooses the whole set, so nothing it holds is replaced.
      // It answers back onto this list, as the one it stands in for would.
      this._pick.open({
        kind: 'set',
        lineId,
        forLabel: this._translator.t('list.row.pickFor', undefined, locale, {
          name,
        }),
        forDetail: this.header()?.listName ?? '',
        chosenId: null,
        chosenIds: line.itemIds,
        returnUrl: this._router.url,
        returnDepth: this._history.depth(),
        callerState: null,
      });
      void this._router.navigateByUrl(
        productsPickPath(
          locale,
          this._basePath,
          this.zoneId(),
          this.listId(),
          lineId
        )
      );
      return;
    }
    this._pick.open({
      kind: 'one',
      lineId,
      forLabel: this._translator.t('list.row.pickFor', undefined, locale, {
        name,
      }),
      forDetail: this.header()?.listName ?? '',
      chosenId: null,
      returnUrl: this._router.url,
      returnDepth: this._history.depth(),
      callerState: { from: LIST_ROW_PICK } satisfies ListRowPick,
    });

    const url = this._router.parseUrl(
      productPickPath(
        locale,
        this._basePath,
        this.zoneId(),
        this.listId(),
        lineId
      )
    );
    const query = name.trim();
    url.queryParams = {
      ...(query === '' ? {} : { q: query }),
      ...(line.preferredSupermarketId === null
        ? {}
        : { chain: line.preferredSupermarketId }),
    };
    void this._router.navigateByUrl(url);
  }

  /** Both from the URL, and both signals: the router reuses this component. */
  readonly zoneId = zoneIdOf(this._route);
  readonly listId = listIdOf(this._route);

  private readonly _returns = inject(PageReturn);

  /**
   * What this page showed when it was left, when this arrival is a return to it: the
   * back button from the line page or the product picker. Null on a fresh visit,
   * which starts unsearched and at the top.
   */
  private readonly _back = this._returns.recall<ListPageReturn>(
    listReturnKey(this.listId())
  );

  /** The column's scroll, read as it moves and put back on a return. */
  private readonly _scroll = new ColumnScroll(this._back?.scrollTop ?? null);

  /** The page's own failure, as a key. Distinct from a per row failure. */
  private readonly _errorKey = signal<string | null>(null);
  private readonly _correlationId = signal<string | null>(null);

  /**
   * Whether the reader cannot read this list, or the id names nothing (velista 0156).
   * One state for both, because a reader cannot tell them apart.
   */
  private readonly _gone = signal(false);

  /**
   * Whether this visit has actually read the zone's lists.
   *
   * The absence of this list from that answer is what "your access was withdrawn"
   * looks like, and absence from a cache nobody has refreshed looks identical. So the
   * page will not draw that conclusion until it has asked.
   */
  private readonly _listsChecked = signal(false);

  /**
   * What the page's polite region is currently saying. Written only through
   * `_announce` and the repeat gap of `_say`.
   */
  private readonly _announcement = signal('');
  readonly announcement = this._announcement.asReadonly();

  /**
   * Whether a typed add or a recording is out, which holds the composer (velista
   * `0079`, section 7).
   *
   * Two flags and not one, because the two requests overlap. With one flag a line
   * typed while the assistant was still working out a recording finished first,
   * cleared the flag, and let the next line in beside whatever the assistant was
   * about to add.
   */
  private readonly _typedBusy = signal(false);
  private readonly _voiceBusy = signal(false);

  readonly composerBusy = computed(
    () => this._typedBusy() || this._voiceBusy()
  );

  private readonly _assistant = inject<AssistantServiceI>(ASSISTANT_SERVICE);
  private readonly _catalog = inject<CatalogServiceI>(CATALOG_SERVICE);
  private readonly _profiles = inject(ShoppingProfileStore);
  private readonly _tone = inject(NOTIFICATION_TONE);
  private readonly _operator = inject(OperatorSettingsStore);

  /**
   * Whether the one field offers its microphone (velista `0174`, target 1).
   *
   * Both flags, because a recording made here goes to the list scoped assistant
   * (decision D3): this deployment has to be able to transcribe it and to answer it.
   * Unknown is off (decision D2): while the settings have not answered, or could not
   * be read, the field is a plain field, because a microphone that appears a moment
   * late costs nothing and one that fails costs a recording.
   */
  readonly voiceOffered = computed(() => {
    const features = this._operator.settings()?.features;
    return features?.transcription === true && features.assistant === true;
  });

  /**
   * What was heard and what was done, or null (plan 0038, section 5).
   *
   * One at a time: the next recording replaces this rather than appending to it,
   * because this page is not a chat. Either a sentence the assistant wrote, in
   * `reply`, or one of ours by key, in `messageKey`, never both.
   *
   * `failed` is what the strip is coloured by. The same box carries a confirmation of
   * what was added and the reason nothing was, and those read identically in plain
   * text: somebody who glances at it has to read a sentence to find out which happened.
   * A mishearing counts as a failure, because nothing was added.
   *
   * `working` is the stretch between sending a recording and the answer, drawn with a
   * spinner in front of the sentence (velista `0079`, section 5).
   */
  readonly voiceStrip = signal<{
    heard: string;
    reply: string;
    messageKey: string | null;
    messageArgs?: Record<string, string | number>;
    failed: boolean;
    working?: boolean;
  } | null>(null);

  private readonly _column = viewChild<ElementRef<HTMLElement>>('column');

  /**
   * The line an add of this reader's own just made, until the page has brought its
   * row into view (velista `0189`, decision H), or null.
   *
   * An id and not a counter: the row is found by it. Two adds in a row set two ids,
   * and each one changes the signal, so the effect that reads it runs for each.
   */
  private readonly _addedLine = signal<string | null>(null);

  /**
   * The line a chat reply linked to, if the URL carried one (plan 0032, section 8).
   *
   * Empty on every ordinary arrival, which is almost all of them.
   */
  private readonly _requestedLine = lineQueryOf(this._route);

  /** Whichever `?line=` this visit has already dealt with. Not rendered. */
  private readonly _handledLine = signal<string | null>(null);

  /**
   * The row drawn with a ring on it, or null.
   *
   * Separate from `_handledLine` because the two have different lifetimes: the mark
   * fades after a few seconds and the URL does not change, so one signal would either
   * re-mark forever or never mark twice.
   */
  readonly markedLine = signal<string | null>(null);

  /**
   * The name a line is drawn with, in the reader's language (velista `0144`), for
   * the product the row shows (velista `0145`, section 2).
   */
  private _lineNameOf(line: Line): LineName {
    return lineName(
      line,
      (itemId) => this._itemNames.nameOf(itemId)?.name ?? null,
      this._locale(),
      this._itemNames.pricesOf,
      this._itemNames.sizingOf
    );
  }

  private _lineName(line: Line): string {
    return this._lineNameOf(line).text;
  }

  /** What the rows read of the catalog (velista `0145`). */
  private readonly _catalogFacts = computed<ListStateCatalog>(() => {
    const locale = this._locale();
    // Read so the sizes redraw once the translations of a cold load arrive.
    this._translator.loaded();
    const translate = (key: string, args?: Record<string, unknown>) =>
      this._translator.t(key, undefined, locale, args);
    return {
      itemOf: (itemId) => this._itemNames.nameOf(itemId),
      settled: (itemId) => this._itemNames.settled(itemId),
      failed: (itemId) => this._itemNames.anyFailed([itemId]),
      pricesOf: this._itemNames.pricesOf,
      locale,
      brandSizeOf: (item) => productBrandSizeText(item, locale, translate),
      // The default view's first fact prints the total alone (velista `0209`,
      // O3 A): it is about a hundred pixels wide, and the second line beside
      // it carries the counts.
      sizeOf: (item) =>
        productSizeText(
          item.size,
          item.unit,
          locale,
          translate,
          item.approxWeight,
          NO_COUNTS
        ),
      formatMoney: (amount, currency) => formatMoney(amount, currency, locale),
      translate,
    };
  });

  readonly state = computed<ListPageState>(() => {
    const listId = this.listId();
    const zoneId = this.zoneId();
    const lines = this._lines.forList(listId)();
    const zone = this._zones.zoneById(zoneId);
    const list = this._lists
      .listsIn(zoneId)
      .find((candidate) => candidate.id === listId);

    return selectListState({
      list,
      zoneName: zone?.name ?? null,
      lines: lines.lines,
      linesState: lines.state,
      writes: lines.writes,
      commentCounts: lines.commentCounts,
      // Who is out buying what: read off the lines and moved by `line.claimChanged`
      // on the zone room (backend plan 0052). Both halves matter and the read is the
      // one that was missing: a phone that was asleep while somebody generated a
      // basket draws the same row as one that was watching, where an event only
      // client would be blank until the next thing happened.
      claims: lines.claims,
      // The server's answer, straight through. No zone role, no inference from a refused
      // write, and nothing to reconcile between the two (plan 0030, section 3): staff
      // already arrive holding all four, and a list that has not landed yet answers the
      // empty set, which draws a read-only page for the frame before it does.
      caller: { permissions: list?.myPermissions ?? [] },
      nameOf: (userId) => this._names.nameOf(zoneId, userId),
      // Both from `PresenceStore`, and both answerable at last: this page announces
      // itself with `viewList` now, so the server's viewer set for this list has
      // somebody in it (plan 0022, sections 2.1 and 3.4).
      viewers: this._viewers(),
      editorOf: (lineId) => this._editors().get(lineId) ?? null,
      // The name each row draws: a line made from a product has none of its own and
      // shows the product's (velista `0144`, section 5).
      nameOfLine: (line) => this._lineNameOf(line),
      // Which of two lines of one name a row is (velista `0230`, target 17).
      categoryNameOf: this._categories.loaded()
        ? (categoryId) => this._choiceCategory(categoryId)
        : undefined,
      // The product each row shows, its picture and its price (velista `0145`).
      // `ItemNames` is a signal, so a row gains its product the moment it resolves.
      catalog: this._catalogFacts(),
      // Not live means the zone room was refused. What is on screen is correct and
      // will not update itself, which is worth saying: looking live while being stale
      // is worse than looking broken.
      //
      // A plain disconnect is not this band's to say (plan 0168, D7). The page header
      // draws one mark on every page for that, and a second sentence for the same fact
      // would push the list down. A refused room is about this list only, which the
      // header mark cannot say.
      //
      // Keyed on the **zone**, not the list. Nothing subscribes per list, and it does
      // not need to: list and line events are broadcast to the zone room as well
      // (`jetstream.consumer.ts:181-187`), so the zone subscription is what makes this
      // screen live and a refused zone is what makes it stale. Asking about a list room
      // nobody joins could only ever answer no.
      live: !this._realtime.refusedZones().has(zoneId),
      errorKey: this._errorKey(),
      correlationId: this._correlationId(),
      gone: this._gone(),
    });
  });

  /**
   * Who else has this list open, named and without the reader.
   *
   * The three joins are `presencePeople`, which is `presenceNames` with the user id
   * kept: the two lookups below are made **by id**, and matching people back up by
   * their names would put the wrong role on the second Ana in a group with two.
   *
   * Both lookups answer null freely and neither is waited for. The role is null until
   * the zone's members land, and the arrival time is null for anybody first seen in the
   * snapshot being read, which is every viewer on the first frame after a reconnection.
   * The row draws both cases rather than holding the sentence back, because presence is
   * advisory and a row that waited for a role would say nothing for the first second of
   * every visit (plan 0004, section 6.7).
   */
  private readonly _viewers = computed<readonly ListViewerVm[]>(() => {
    const zoneId = this.zoneId();
    const listId = this.listId();

    return presencePeople(
      this._presence.viewersOf(listId),
      this._session.userId(),
      (userId) => this._names.nameOf(zoneId, userId)
    ).map((person) => ({
      userId: person.userId,
      name: person.name,
      role: this._names.roleOf(zoneId, person.userId),
      since: this._presence.viewerSince(listId, person.userId),
    }));
  });

  /**
   * Who is editing which line, named, by line id.
   *
   * One pass rather than an `editorOfLine` per row, so a list of forty lines resolves
   * the handful of editors the server sent instead of searching that array forty times.
   * The server holds one edited line per **socket**, so several people can hold the same
   * one; the last of them wins here, exactly as `editorOfLine` takes the first, because
   * a row has space to name one person.
   */
  private readonly _editors = computed(() => {
    const named = new Map<string, string>();
    for (const editor of this._presence.editorsOf(this.listId())) {
      const [name] = this._named([editor]);
      if (name !== undefined) {
        named.set(editor.lineId, name);
      }
    }

    return named;
  });

  /** The three joins, against this list's zone. */
  private _named(users: readonly PresenceUser[]): readonly string[] {
    const zoneId = this.zoneId();
    return presenceNames(users, this._session.userId(), (userId) =>
      this._names.nameOf(zoneId, userId)
    );
  }

  /** Pulled out so the template narrows once rather than in every branch. */
  readonly header = computed(() => {
    const current = this.state();
    return current.kind === 'error' || current.kind === 'gone'
      ? null
      : current.header;
  });

  readonly loaded = computed(() => {
    const current = this.state();
    return current.kind === 'loaded' ? current : null;
  });

  // --- Who an empty list is shared with (velista 0152, item 4) -------------------

  private readonly _listService = inject<ListServiceI>(LIST_SERVICE);

  /**
   * Whether anybody but the reader holds a row on this list, and for which list, once
   * read.
   *
   * Read only for a list that is empty, not shared with the group, and managed by the
   * reader, because the access read needs `MANAGE`. A reader without it was given the
   * list by somebody, so the shared wording is true for them without a read.
   *
   * Not cached for the visit. The settings sheet is a child route, so this page outlives
   * it, and a grant or a flip made there changes the answer: the read runs again each
   * time a sheet closes, and the answer is dropped whenever the list stops being one
   * the read is for.
   */
  private readonly _othersHold = signal<{
    readonly listId: string;
    readonly others: boolean;
  } | null>(null);

  /** Counts the sheets that closed over this page, so the read above runs again. */
  private readonly _sheetCloses = signal(0);

  private readonly _sheetOutlet = viewChild(RouterOutlet);

  private readonly _watchSheets = effect((onCleanup) => {
    const outlet = this._sheetOutlet();
    if (outlet === undefined) {
      return;
    }
    const closes = outlet.deactivateEvents.subscribe(() =>
      this._sheetCloses.update((count) => count + 1)
    );
    onCleanup(() => closes.unsubscribe());
  });

  private readonly _privateList = computed(() => {
    const current = this.state();
    const listId = this.listId();
    const list = this._lists
      .listsIn(this.zoneId())
      .find((candidate) => candidate.id === listId);
    return current.kind === 'loaded' &&
      current.empty &&
      list?.sharedWithZone === false &&
      list.myPermissions.includes('MANAGE')
      ? listId
      : null;
  });

  private readonly _readHolders = effect((onCleanup) => {
    const listId = this._privateList();
    this._sheetCloses();
    if (listId === null) {
      this._othersHold.set(null);
      return;
    }
    // A read that a newer one replaced answers nothing.
    let current = true;
    onCleanup(() => (current = false));
    const zoneId = this.zoneId();
    void this._listService.getListAccess(listId).then(
      (entries) => {
        if (!current) {
          return;
        }
        const me = this._names
          .membersOf(zoneId)
          .find((member) => member.userId === this._session.userId())?.id;
        const others = entries.some(
          (entry) => entry.membershipId !== me && entry.permissions.length > 0
        );
        this._othersHold.set({ listId, others });
      },
      // Quiet: the last answer stays, and with none the shared wording, which is the old
      // copy and never a wrong claim that a list is private.
      () => undefined
    );
  });

  /** The empty list's body: the private wording only when nobody else has the list. */
  readonly emptyBodyKey = computed(() => {
    const listId = this._privateList();
    const held = this._othersHold();
    return listId !== null && held?.listId === listId && !held.others
      ? 'list.empty.bodyPrivate'
      : 'list.empty.body';
  });

  // --- The search, the order and one category (velista 0082) ----------------

  /**
   * The trips of this list (velista `0088`). Route provided beside `ListViewStore`, and
   * given back from this page's teardown for the same reason.
   */
  private readonly _trips = inject(TripStore);

  /** The lines the list suggests (velista `0089`). Read after the lines, never before. */
  private readonly _dueLines = inject(DueLineStore);

  /** Whether "Show more suggestions" was pressed on this visit to this list. */
  private readonly _dueExpanded = signal(false);

  /**
   * The due rows taken on this visit, by line id, each the row as it was drawn with its
   * `added` amount. A taken row stays in the section saying what it added until the page
   * leaves the list or is loaded again. Not restored on a return to the list.
   */
  private readonly _dueAdded = signal<ReadonlyMap<string, DueLineRowVm>>(
    new Map()
  );

  /** Whether a change of a due row's amount adds the line by itself. Off for now. */
  readonly dueAddsOnStep = DUE_LINE_ADDS_ON_STEP;

  private readonly _injector = inject(Injector);

  /** The lines as the store holds them, by id, for the facts a group is decided on. */
  private readonly _lineById = computed(
    () =>
      new Map<string, Line>(
        this._lines
          .forList(this.listId())()
          .lines.map((line) => [line.id, line])
      )
  );

  /** Whether this list's lines are drawn, so the snapshot below waits for them. */
  private readonly _linesShown = computed(() => this.loaded() !== null);

  /**
   * The list order as it stood when the words in the field last changed, each line's
   * rank by id, or undefined with no words (velista `0223`, target 6, decision D1).
   *
   * Tracks the folded words, the list and whether its lines are drawn, and reads the
   * lines untracked: a step or an event that moves a line in the list order leaves the
   * results where they were, and new words take the order again. Held here and not in
   * a store, which outlives the page and would order the next search with a stale one.
   * Every line is ranked, not only the results, so a line that stops matching and
   * matches again comes back at its rank.
   */
  readonly searchRanks = computed<ReadonlyMap<string, number> | undefined>(
    () => {
      this.listId();
      if (this._view.folded() === '' || !this._linesShown()) {
        return undefined;
      }
      return untracked(() => searchRanksOf(this.loaded()?.lines ?? []));
    }
  );

  /**
   * What the page draws: To buy and the trips, or one flat search (velista `0088`).
   *
   * `current.lines` is already in list order with rejected lines last. The rules are
   * `composeListGroups`; nothing here narrows anything by hand.
   */
  readonly groups = computed(() => {
    const page = this.loaded();
    if (page === null) {
      return null;
    }

    const lines = this._lineById();
    return this._view.composeGroups<LineRowVm>({
      lines: page.lines,
      factsOf: (lineId) => {
        const line = lines.get(lineId);
        return line === undefined
          ? null
          : {
              quantity: line.quantity,
              boughtCount: line.boughtCount,
              claimed: line.claimed,
              rejected: line.approvalStatus === 'REJECTED',
            };
      },
      live: this._trips.live(),
      past: this._trips.past(),
      rowsOf: (key) => this._trips.rows().get(key),
      // Only a heads read about this list that succeeded. Until then, and after one
      // failed, a line at zero with purchases stays in To buy (velista `0095`, section 5).
      tripsReady:
        this._trips.listId() === this.listId() &&
        this._trips.state() === 'loaded',
      // Until the first heads read about this list has answered, no line at zero is
      // drawn in To buy: it would flash there and leave once the trips arrive
      // (velista `0192`, owner ruling of 2026-11-16). A failed read keeps the fallback.
      tripsLoading:
        this._trips.listId() !== this.listId() ||
        (this._trips.state() !== 'loaded' && this._trips.state() !== 'failed'),
      // Only an answer about this list: the store may still hold the list somebody
      // came from for the frame before it opens this one.
      dueLineIds:
        this._dueLines.listId() === this.listId()
          ? this._dueLines.lines().map((due) => due.lineId)
          : [],
      // A row whose trash was pressed stays where it was until its write answers
      // (velista `0199`): locked, or usable once the lock reached its ceiling.
      clearingIds: this._held(),
      // A search keeps its rows still until the words change (velista `0223`).
      searchRanks: this.searchRanks(),
    });
  });

  /**
   * The due rows among the lines to buy (velista `0089`, section 2), or null when the
   * section is not drawn: during a search, for a reader, and when nothing is due.
   */
  readonly dueSection = computed(() => {
    const shown = this.groups();
    const page = this.loaded();
    if (
      shown === null ||
      shown.kind !== 'groups' ||
      page === null ||
      !page.abilities.canDecide
    ) {
      return null;
    }

    const byId = new Map(
      this._dueLines.lines().map((due) => [due.lineId, due])
    );
    // Only a taken row whose line is still on the list above zero: lowered to zero
    // again, the line is a plain suggestion once more.
    const lines = this._lineById();
    const added = new Map(
      [...this._dueAdded()].filter(
        ([lineId]) => (lines.get(lineId)?.quantity ?? 0) > 0
      )
    );
    const section = selectDueLines({
      rows: shown.due,
      dueOf: (lineId) => byId.get(lineId),
      locale: this._locale(),
      expanded: this._dueExpanded(),
      added,
      order: this._dueLines.lines().map((due) => due.lineId),
    });
    return section.rows.length === 0 ? null : section;
  });

  /** To buy's wanted lines, drawn above the due rows when there are any. */
  readonly wantedLines = computed<readonly LineRowVm[]>(() => {
    const shown = this.groups();
    return shown?.kind === 'groups'
      ? shown.toBuy.slice(0, shown.wantedCount)
      : [];
  });

  /** To buy's lines at zero and rejected lines, drawn below the due rows. */
  readonly restLines = computed<readonly LineRowVm[]>(() => {
    const shown = this.groups();
    return shown?.kind === 'groups' ? shown.toBuy.slice(shown.wantedCount) : [];
  });

  /** The rows of To buy, or of the search. Empty before the lines land. */
  readonly drawnLines = computed<readonly LineRowVm[]>(() => {
    const shown = this.groups();
    if (shown === null) {
      return [];
    }
    return shown.kind === 'flat' ? shown.lines : shown.toBuy;
  });

  /** The trip folds, as `lib-trip-group` draws them. None while searching. */
  readonly tripGroups = computed(() => {
    const shown = this.groups();
    if (shown === null || shown.kind === 'flat') {
      return [];
    }
    const lines = this._lineById();
    const zoneId = this.zoneId();
    return selectTripGroups({
      groups: shown.trips,
      lineOf: (lineId) => lines.get(lineId) ?? null,
      nameOf: (userId) => this._names.nameOf(zoneId, userId),
      locale: this._locale(),
      now: new Date(),
    });
  });

  /** Whether the first read of the trips failed, which is said under To buy. */
  readonly tripsFailed = computed(() => this._trips.state() === 'failed');

  readonly tripsHasMore = this._trips.hasMore;

  readonly tripsLoadingMore = this._trips.loadingMore;

  /**
   * Whether nothing at all is left to draw under the current search or view, which
   * draws the no match sentence (velista `0082`, section 5).
   */
  readonly nothingShown = computed(() => {
    const shown = this.groups();
    if (shown === null) {
      return false;
    }
    if (shown.kind === 'flat') {
      return shown.lines.length === 0;
    }
    return (
      this.activeCount() > 0 &&
      shown.toBuy.length === 0 &&
      shown.trips.length === 0
    );
  });

  /** The query folded once, for the rows' `<mark>`. */
  readonly highlight = this._view.folded;

  /** How many settings are on, for the filter button's badge (section 2). */
  readonly activeCount = this._view.activeCount;

  /**
   * The heading's words: "No category" as a key, or a category's own name from its
   * data (velista `0118`), or null for no heading.
   */
  readonly heading = computed<ListCategoryHeading | null>(() => {
    const category = this.groups()?.category ?? null;
    if (category === null) {
      return null;
    }
    return category === NO_CATEGORY
      ? { kind: 'key', key: 'list.view.noCategory' }
      : { kind: 'text', text: this._view.categoryName(category) };
  });

  // --- One field finds and adds (velista 0117) -------------------------------

  private readonly _search = inject(ListSearchNavigation);
  private readonly _composer = viewChild(LineComposer);

  /**
   * Whether `?search=1` is on the URL (velista `0109`).
   *
   * Since `0117` it means that the composer's field holds words (rule F2). The first
   * character pushes it, so the phone's back button has an entry to take off, and
   * taking it off empties the field. Only the open state is in the URL, never the
   * words.
   */
  readonly searchOpen = searchOpenOf(this._route);

  /** The words in the field, trimmed, for the headings and the nothing sentence. */
  readonly typed = computed(() => this._query().trim());

  /**
   * Whether the field holds words, which is when the results replace the list: the
   * lines that match, then the catalog's cards (rule F1).
   */
  readonly typing = computed(() => this.typed() !== '');

  /** The catalog is asked from the third character, so its section starts there. */
  readonly catalogShown = computed(
    () => this.typed().length >= SUGGEST_MIN_CHARS
  );

  /**
   * The words a finished catalog search answered with nothing, while they are still
   * the words in the field, or null (velista `0108`, target 1).
   */
  readonly catalogEmptyFor = computed(() => {
    const words = this.suggestedFor();
    return words !== null &&
      !this.suggesting() &&
      this.suggestions().length === 0 &&
      words === this.typed()
      ? words
      : null;
  });

  /** The id of the results region, which the field names in `aria-controls`. */
  readonly resultsId = 'list-results';

  /**
   * The first touch or pen drag of the column takes the focus off the field, so a
   * phone puts its keyboard away (velista `0189`, section 4). The words, the results
   * and `?search=1` stay, and a field without focus is left alone.
   */
  releaseField(): void {
    this._composer()?.releaseFocus();
  }

  /** Whether the results were already on screen at the last render. */
  private _resultsDrawn = false;

  /**
   * When the results first appear, the column goes back up to where the field pins
   * (velista `0189`, decision G), so they start under the field however far down
   * the list somebody was. The viewers row is the column's first row and the field
   * is pinned under it, so the column goes back no further than that row's bottom
   * edge: a scroll to the very top would bring the row back and move the field under
   * the thumb. A column already above that point stays where it is, as on the basket.
   *
   * Not on a return to the page: the results were already on screen when somebody
   * left, and the place they were reading in is what {@link _scroll} puts back.
   */
  private readonly _scrollToResults = afterRenderEffect(() => {
    const shown = this.typing();
    const column = this._column()?.nativeElement;
    if (!shown || column === undefined) {
      if (!this._scroll.returning) {
        this._resultsDrawn = false;
      }
      return;
    }
    if (this._resultsDrawn || this._scroll.returning) {
      this._resultsDrawn = true;
      return;
    }
    this._resultsDrawn = true;
    const viewers = column.querySelector<HTMLElement>('lib-list-header');
    const pinned =
      viewers === null ? 0 : viewers.offsetTop + viewers.offsetHeight;
    if (column.scrollTop > pinned) {
      column.scrollTo?.({ top: pinned, behavior: 'auto' });
    }
  });

  /** Whether an open of the search entry was asked for and has not landed yet. */
  private _opening = false;

  /** Whether a close of the search entry was asked for and has not landed yet. */
  private _closing = false;

  /** Whether the entry was on the URL the last time the effect below ran. */
  private _wasOpen = false;

  /**
   * Keeps the history entry and the field saying the same thing (rule F2).
   *
   * - The first character pushes `search=1`.
   * - An empty field with `search=1` on the URL goes back through
   *   `ListSearchNavigation.close`, which is `PageNavigation.back` with the page as
   *   the fallback. The field is emptied by hand, by Escape and by an add, and a cold
   *   load of `?search=1` arrives empty: all of them take the entry off the same way.
   * - The entry going while the field still holds words is the phone's back button,
   *   so the field is emptied to match.
   *
   * A close still in flight is not mistaken for back: words typed while it lands
   * push a new entry rather than being emptied.
   */
  private readonly _followEntry = effect(() => {
    const open = this.searchOpen();
    const words = this.typing();
    untracked(() => {
      const was = this._wasOpen;
      this._wasOpen = open;

      if (open) {
        this._opening = false;
        if (!words && !this._closing) {
          this._closing = true;
          void this._search.close(this._route);
        }
        return;
      }

      const closing = this._closing;
      this._closing = false;
      if (!words) {
        return;
      }
      if (was && !closing) {
        this._composer()?.clear();
        return;
      }
      if (!this._opening) {
        this._opening = true;
        void this._search.open(this._route);
      }
    });
  });

  /**
   * A card's add button, in the results. It adds exactly as it did from the panel:
   * through the composer, which names the words and the products and then empties
   * the field and keeps focus in it.
   */
  chooseCard(choice: SuggestionChoice): void {
    this._composer()?.choose(choice.suggestion, choice.anchor);
  }

  /**
   * Nothing in the results may take focus from the field, so the keyboard stays up
   * whatever was pressed (rule T2 of velista `0101`). `mousedown` and never
   * `pointerdown` or `touchstart`, which carry the page's own scroll.
   */
  holdFocus(event: MouseEvent): void {
    event.preventDefault();
  }

  openFilter(): void {
    void this._openSheet(['filter']);
  }

  /** The empty view's Reset: the order and the category back to their defaults. */
  resetView(): void {
    this._view.reset();
  }

  // Velista `0159`: the quantity changes an earlier document of this tab lost to the
  // network. The row's own note goes with a document that was closed or updated, so
  // the store wrote each one down, and this page reads its own once and clears them.
  // Taken again when the list in the URL changes, so another list's entries wait.
  private readonly _droppedLedger = inject(DroppedWrites);
  private readonly _dropped = signal<readonly DroppedWrite[]>([]);
  private readonly _takeDropped = effect(() => {
    const page = listWritesPage(this.listId());
    untracked(() => this._dropped.set(this._droppedLedger.take(page)));
  });

  /** One sentence per lost change, named as the row names the line. */
  readonly droppedNotices = computed(() => {
    const locale = this._locale();
    // Read so the sentence redraws once the translations of a cold load arrive.
    this._translator.loaded();
    const lines = this._lineById();
    return this._dropped().map((entry) => {
      // Off the entry, not the replay, so an unsure entry is named as the row names
      // the line too.
      const line = lines.get(entry.lineId);
      // No resend once the line counts in another unit (velista `0182`): the
      // sentence then says the change may not have been saved.
      const replay = replayInUnit(entry.replay, line?.unit);
      const name =
        line === undefined ? entry.args['name'] : this._lineName(line);
      return {
        id: entry.id,
        text: this._translator.t(
          `${entry.key}.${replay === null ? 'unsure' : 'lost'}`,
          undefined,
          locale,
          { ...entry.args, name, delta: droppedDelta(entry.args, locale) }
        ),
        canResend: replay !== null,
      };
    });
  });

  dismissDropped(id: string): void {
    this._dropped.update((entries) =>
      entries.filter((entry) => entry.id !== id)
    );
  }

  /** "Send it again": the same delta, through the same path as a step. */
  async resendDropped(id: string): Promise<void> {
    const entry = this._dropped().find((dropped) => dropped.id === id);
    const replay = replayInUnit(
      entry?.replay ?? null,
      entry === undefined ? undefined : this._lineById().get(entry.lineId)?.unit
    );
    this.dismissDropped(id);
    if (replay !== null && replay !== undefined) {
      // A raise that reported the extra reports it again, and its answer may ask
      // (velista `0208`, target state 2).
      await this.changeQuantity({
        lineId: replay.lineId,
        delta: replay.delta,
        reportExtra: replay.reportExtra === true,
      });
    }
  }

  constructor() {
    // A return to this page comes back to what it showed (`PageReturn`). Applied
    // here, before any effect runs, so the search entry's effect finds the words it
    // expects on `?search=1` rather than taking the entry off for an empty field.
    const back = this._back;
    const words =
      back !== null && this.searchOpen() && back.words.trim() !== ''
        ? back.words
        : null;
    if (back !== null) {
      this._view.open(this.listId());
      this._view.resume(back.view);
      this._dueExpanded.set(back.dueExpanded);
    }
    if (words !== null) {
      this.onComposerQuery(words);
      // The field is drawn once the list has loaded, so the words wait for it.
      const filled = effect(() => {
        const composer = this._composer();
        if (composer !== undefined) {
          composer.fill(words);
          filled.destroy();
        }
      });
    }

    // The scroll it was left at, once the rows are there to scroll over.
    afterRenderEffect(() => {
      this._scroll.attach(this._column()?.nativeElement ?? null);
      this._scroll.settle(this.loaded() !== null);
    });

    // The view store follows the list in the URL. Opening another list restores the
    // remembered order and starts with no search and all lines.
    effect(() => {
      const listId = this.listId();
      untracked(() => this._view.open(listId));
    });

    // The question about a typed name was about the list it was asked on (velista
    // `0170`), so it closes when the page moves to another list.
    effect(() => {
      const listId = this.listId();
      untracked(() => {
        const asked = this.addChoice();
        if (asked !== null && asked.listId !== listId) {
          this.addChoice.set(null);
        }
      });
    });

    // Two lines of one name and no product are told apart by their category, so such a
    // pair asks for the tree again when the view's own read of it failed (velista
    // `0230`, target 18). Once for each visit of a list, or every line that changes
    // during an outage would ask again.
    let askedAgainOn: string | null = null;
    effect(() => {
      const listId = this.listId();
      const tree = this._categories.state();
      if (
        !this._hasNamesakes() ||
        (tree !== 'idle' && tree !== 'failed') ||
        askedAgainOn === listId
      ) {
        return;
      }
      if (tree === 'failed') {
        askedAgainOn = listId;
      }
      untracked(() => void this._categories.ensure());
    });

    // The question about the extra is about one row (velista `0207`). A row or a
    // control that is no longer drawn, after a switch of view, a delete or another
    // list, takes it down with no answer: the host watches for it.
    this._extraHost.connect({
      area: () => this._column()?.nativeElement ?? null,
      readerId: () => this._session.userId(),
      nameOf: (zoneId, userId) => this._names.nameOf(zoneId, userId),
      // The page's own polite region, which says a sentence again when it repeats.
      say: (sentence) => this._say(sentence),
    });

    // The trips, beside the lines and never in front of them (velista 0088, section 8).
    effect(() => {
      const listId = this.listId();
      untracked(() => this._trips.open(listId));
    });

    // Another list starts folded to three suggestions again (velista 0089, section 2).
    // The list this page was returned to keeps the fold it had.
    let foldedFor = back === null ? null : this.listId();
    effect(() => {
      const listId = this.listId();
      untracked(() => {
        if (listId !== foldedFor) {
          foldedFor = listId;
          this._dueExpanded.set(false);
          this._dueAdded.set(new Map());
        }
      });
    });

    // A taken due row whose line went back to zero, or left the list, is forgotten, so
    // raising the line again later does not draw an old "Added" sentence.
    effect(() => {
      const lines = this._lineById();
      const taken = this._dueAdded();
      const kept = [...taken].filter(
        ([lineId]) => (lines.get(lineId)?.quantity ?? 0) > 0
      );
      if (kept.length !== taken.size) {
        untracked(() => this._dueAdded.set(new Map(kept)));
      }
    });

    // The due lines, once the lines have arrived and never in front of them (velista
    // 0089, section 3). `open` asks nothing for a list it already holds, so this can
    // run on every change of the page's state.
    effect(() => {
      const listId = this.listId();
      if (this.state().kind === 'loaded') {
        untracked(() =>
          this._dueLines.open(listId, this._lines.linesIn(listId))
        );
      }
    });

    // The newest live trip is open when the trips first arrive, once per visit.
    effect(() => {
      if (this._trips.state() !== 'loaded') {
        return;
      }
      const newest = this._trips.live()[0];
      untracked(() =>
        this._view.seedOpenTrip(newest === undefined ? null : tripKey(newest))
      );
    });

    // Rows load on first open and stay loaded for the visit. The store asks only for a
    // trip it has not asked for, so this can run on every change to the heads. A picked
    // category asks for every trip's rows, because only the rows can say whether a
    // trip holds a line in it, and a trip that cannot say is not drawn (`0088`, 6).
    effect(() => {
      const open = this._view.openTrips();
      const filtered = this._view.picked() !== null;
      const trips = [...this._trips.live(), ...this._trips.past()];
      untracked(() => {
        for (const trip of trips) {
          if (filtered || open.has(tripKey(trip))) {
            this._trips.ensureRows(trip);
          }
        }
      });
    });

    // The products on every line with their prices, for the rows, the category view
    // and the search (velista `0082`, section 3, and `0145`, section 7). Each product
    // is read once for each visit: when the page opens, and again after the app or
    // the socket comes back. A line that arrives over the socket, or changes its
    // products, asks for the ones this visit has not read. `ItemNames` splits a large
    // set at the lookup limit.
    let visit: string | null = null;
    effect(() => {
      const listId = this.listId();
      const lines = this._lines.forList(listId)().lines;
      const current = `${listId}:${this._priceVisit()}`;
      if (current !== visit) {
        visit = current;
        this._pricedThisVisit.clear();
      }
      const fresh = [...new Set(lines.flatMap((line) => line.itemIds))].filter(
        (itemId) => !this._pricedThisVisit.has(itemId)
      );
      if (fresh.length > 0) {
        for (const itemId of fresh) {
          this._pricedThisVisit.add(itemId);
        }
        untracked(() => void this._itemNames.refresh(fresh));
      }
    });

    // The app or the socket came back: a new visit for the prices. The edges only,
    // so neither first run counts. The socket's first connect is not a return
    // either: on a cold open it starts down, and the page has just read. A
    // reconnect that follows a resume closely is the same return, which the resume
    // has read for already.
    let seenResumes = untracked(() => this._resumed.resumes());
    let wasConnected = untracked(() => this._realtime.connected());
    let hasConnected = wasConnected;
    let resumedAt: number | null = null;
    effect(() => {
      const resumes = this._resumed.resumes();
      const connected = this._realtime.connected();
      untracked(() => {
        const resumed = resumes !== seenResumes;
        const reconnected = connected && !wasConnected && hasConnected;
        seenResumes = resumes;
        wasConnected = connected;
        hasConnected ||= connected;
        const now = Date.now();
        if (resumed) {
          resumedAt = now;
        }
        const afterResume =
          !resumed &&
          resumedAt !== null &&
          now - resumedAt < RECONNECT_AFTER_RESUME_MS;
        if (resumed || (reconnected && !afterResume)) {
          this._priceVisit.update((visit) => visit + 1);
        }
      });
    });

    // The answer of the catalog opened to choose a product from a row (velista
    // `0145`, section 5): that product becomes the line's one product.
    // The page is a route of its own, so this page was gone while it was open: the
    // answer is found by what the request said it was for, not by this instance.
    effect(() => {
      const answer = this._pick.answer();
      const lines = this._lines.forList(this.listId())().lines;
      if (
        answer === null ||
        (answer.callerState as ListRowPick | null)?.from !== LIST_ROW_PICK ||
        !lines.some((line) => line.id === answer.lineId)
      ) {
        return;
      }
      untracked(() => {
        const taken = this._pick.takeAnswer(answer.lineId);
        if (taken?.itemId != null) {
          void this._lines.updateLine(taken.lineId, {
            itemIds: [taken.itemId],
          });
        }
      });
    });

    // The lines, from the list id alone. Keyed on the id and nothing else, so it runs
    // again when the person navigates from one list to another and never because its
    // own answer landed.
    effect(() => {
      const listId = this.listId();
      untracked(() => {
        this._errorKey.set(null);
        this._gone.set(false);
        // Another list under the same unreadable group: the zone effect does not run
        // again, so the group's answer is read here (velista 0156).
        this._afterZoneRead(this.zoneId());
        void this._loadLines(listId);
      });
    });

    // The name, separately and never in front of the lines (rule L2). It also fills
    // `ListStore` for the group page, so coming back is already warm.
    //
    // The zone's lists are asked for on **every** arrival rather than only when the
    // cache is idle, because this page needs them for a second reason the group page
    // does not have: whether this list is still in the answer is the only way to tell
    // that access was withdrawn (section 3.5). A cache loaded earlier in the session
    // cannot answer that.
    effect(() => {
      const zoneId = this.zoneId();
      untracked(() => {
        void this._zones
          .loadZone(zoneId)
          .then(() => this._afterZoneRead(zoneId));
        void this._checkStillShared(zoneId);
        // The zone's members, for the names on comments and the rows in the share
        // sheet. One request per zone, and it is the only source of a username
        // anywhere in the API (section 5.4).
        void this._names.ensure(zoneId);
      });
    });

    // Both rooms. The list's own, and the **zone's**, because `list.deleted` and
    // `list.accessChanged` are zone events and losing the list while looking at it is
    // a state this page has to render (section 5.3). Refcounted, released on destroy.
    //
    // `viewList` and not `subscribeList`, which is the correction plan 0022 opens with.
    // It takes the same room and returns the same release, and it also says somebody is
    // here: the server refuses a presence intent from a socket that is not in
    // `list:{id}`, so the client holds both as one call. Until this line said `viewList`
    // the server's viewer set for every list was empty forever, which made the resume
    // card's "Ana and Marc are shopping now" row unreachable for a real user.
    //
    // The dashboard's own subscription to the resume list stays `subscribeList`, and
    // must: reading a dashboard is not shopping, and a page that announced it would put
    // every user into whichever list they last opened.
    //
    // `enterZone` and not `subscribeZone`, which is plan 0023's half of the same
    // correction: shopping from a list **is** being in that group, and the zone
    // subscription every group already holds for its live counts cannot say so,
    // because it is held for every group at once from the moment the app loads.
    //
    // The list is held in `LineStore` for the same span as its room, so a reconnect
    // reads its lines again at once rather than marking them stale (velista `0169`).
    effect((onCleanup) => {
      const listId = this.listId();
      const leaveList = this._realtime.viewList(listId);
      const leaveZone = this._realtime.enterZone(this.zoneId());
      const release = this._lines.hold(listId);
      onCleanup(() => {
        leaveList();
        leaveZone();
        release();
      });
    });

    // The list was deleted, or the caller's access to it withdrawn, while this page was
    // open. `ListStore` refetches the zone's lists on `list.accessChanged` already, so
    // the question here is only whether this list is still in the answer.
    //
    // **Gated on having actually asked.** Without `_listsChecked` this reads a cache
    // that has not been refreshed yet and declares the page gone on the frame before
    // the answer arrives, which on a cold arrival is every time.
    effect(() => {
      const zoneId = this.zoneId();
      const listId = this.listId();
      const lists = this._lists.forZone(zoneId)();
      const checked = this._listsChecked();

      untracked(() => {
        if (!checked || lists.state !== 'loaded' || this._gone()) {
          return;
        }

        if (!lists.lists.some((list) => list.id === listId)) {
          // Deleted and unshared are indistinguishable from here, so the page says
          // the one sentence that covers both and claims neither (velista 0156).
          this._gone.set(true);
        }
      });
    });

    // A sheet URL over a list this reader cannot read (velista 0156). The outlet is
    // not drawn in that state, so the address would name a sheet nobody sees: it is
    // replaced with the page's own, which is what is on screen. Replaced and not
    // pushed, so back does not reopen the sheet URL.
    effect(() => {
      if (this.state().kind !== 'gone') {
        return;
      }
      untracked(() => {
        if (this._route.firstChild) {
          void this._router.navigate(['.'], {
            relativeTo: this._route,
            replaceUrl: true,
          });
        }
      });
    });

    // The last list opened, for the dashboard's resume card. Stored as
    // `zoneId/listId`, because the list route needs both and an id alone resolves
    // nothing: there is no `GET /v1/lists/:id` (section 4.1).
    effect(() => {
      const zoneId = this.zoneId();
      const listId = this.listId();
      untracked(() =>
        this._browser.writeStorage(StorageKeys.lastList, `${zoneId}/${listId}`)
      );
    });

    // The column brings the line this reader just added into view, when it is not
    // (velista `0189`, decision H). `afterRenderEffect` because the row has to be in the
    // DOM before it can be measured, and because it runs in the browser and never on
    // the server (plan 0001, D2). Nearest, so it moves the column the least, and only
    // the column: the field is pinned outside it. The new row is first in To buy since
    // velista `0223`, right under the field, so on a list scrolled down this is a scroll
    // to the top of the column.
    //
    // Only after an add of the reader's own. Somebody else's line arriving over the
    // socket leaves the scroll alone: moving the page under a thumb that is reaching for
    // a row is how the wrong thing gets ticked off in an aisle.
    afterRenderEffect(() => {
      const lineId = this._addedLine();
      const column = this._column()?.nativeElement;

      if (lineId === null || column === undefined) {
        return;
      }

      untracked(() => {
        const row = Array.from(
          column.querySelectorAll<HTMLElement>('[data-line-id]')
        ).find((candidate) => candidate.dataset['lineId'] === lineId);
        if (row !== undefined && !rowInView(row, column)) {
          // Instant. The row is already drawn, and an animation here is a delay
          // before somebody can type the next item.
          row.scrollIntoView?.({ block: 'nearest', behavior: 'auto' });
        }
        this._addedLine.set(null);
      });
    });

    // A line a chat reply linked to (plan 0032, section 8). It scrolls that row into
    // view and marks it, and **opens nothing**.
    //
    // `afterRenderEffect` because the row has to exist before it can be found, and it
    // re-runs as the lines land: on a cold arrival the query parameter is known several
    // hundred milliseconds before there is anything to scroll to.
    //
    // An id that matches no row is simply not found, and that one branch covers both
    // cases the plan asks for: a line that was deleted, and one on a list this caller
    // can no longer see. A stale link is inert rather than an error, so the page renders
    // normally and nobody is told off for following a link somebody else sent them.
    afterRenderEffect(() => {
      const wanted = this._requestedLine();
      const column = this._column()?.nativeElement;
      // Read so this runs again when the rows arrive; the value itself is not used.
      this.loaded();

      if (wanted === '' || column === undefined) {
        return;
      }

      untracked(() => {
        if (this._handledLine() === wanted) {
          return;
        }

        const row = Array.from(
          column.querySelectorAll<HTMLElement>('[data-line-id]')
        ).find((candidate) => candidate.dataset['lineId'] === wanted);

        if (row === undefined) {
          return;
        }

        this._handledLine.set(wanted);
        // Centred rather than at the top, because a row revealed against an edge of a
        // list this long is a row somebody then has to look for anyway.
        // Optional call: `scrollIntoView` is absent in jsdom and in a server render,
        // and the mark is worth setting either way. Nothing here is load bearing
        // enough to fail a navigation over.
        row.scrollIntoView?.({ block: 'center', behavior: 'auto' });
        this.markedLine.set(wanted);
        this._markTimer = setTimeout(
          () => this.markedLine.set(null),
          MARK_DURATION_MS
        );
      });
    });

    // What the line's sheet over this page did (velista 0192, owner ruling).
    const stopHearingSheet = inject(LineSheetEvents).listen({
      lowered: (lineId) => this._sheetLowered(lineId),
      closing: (lineId) => this._sheetClosing(lineId),
      closed: (lineId) => this._sheetClosed(lineId),
      closeWritten: (lineId, outcome) =>
        this._sheetCloseWritten(lineId, outcome),
    });

    // The sheet of an old buy (velista 0222): its add can answer after it closed.
    const stopHearingTripBuy = inject(TripBuySheetEvents).listen({
      added: (lineId) => this._tripBuyAdded(lineId),
      failed: (_lineId, error) => this._reportPageError(error, 'lines.write'),
    });

    inject(DestroyRef).onDestroy(() => {
      stopHearingSheet();
      stopHearingTripBuy();
      // What a return to this list comes back to, taken before the stores let go.
      this._returns.keep<ListPageReturn>(listReturnKey(this.listId()), {
        view: this._view.snapshot(),
        words: this._query(),
        dueExpanded: this._dueExpanded(),
        scrollTop: this._scroll.top,
      });
      this._scroll.detach();
      // The view store is provided on the route and is never destroyed, so it is
      // given back here, as the basket page gives back `BasketViewStore`.
      this._view.leave();
      this._trips.leave();
      // Also drops a repeated sentence still waiting for its gap.
      this._announce('');
      if (this._markTimer !== null) {
        clearTimeout(this._markTimer);
      }
      if (this._tookTimer !== null) {
        clearTimeout(this._tookTimer);
      }
    });
  }

  private _markTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Back to wherever this list was opened from, which on the dashboard's own rows is
   * the dashboard and not this list's group.
   */
  async back(): Promise<void> {
    await this._pages.back(
      appPath(this._locale(), this._basePath, 'zones', this.zoneId())
    );
  }

  /**
   * A row was tapped, which opens what the app knows about the line.
   *
   * It used to tick the line off, and section 5.1 is the whole of the change: the tap
   * is no longer a decision, so it no longer follows `DECIDE`. Anybody holding `READ`
   * opens the sheet, because knowing is not deciding, and what the sheet offers inside
   * it is decided there from the same abilities.
   *
   * A route rather than a template flag, like every other sheet over this page: rule E1
   * from `0008`, so Android's back button dismisses it (`0012`, section 4.2).
   */
  openLine(lineId: string, askedForPiece = false): void {
    // The line's open run is written first, so the sheet reads the amount the row
    // drew and a Save inside the quiet beat cannot send the old one (velista 0188).
    this.quantityRuns.flush(lineId);
    // Read while the row is still drawn: a save to 0 from the sheet hides it, and
    // focus then goes where it goes for any row that left (velista 0192).
    const column = this._column()?.nativeElement;
    this._sheetLine = {
      lineId,
      inToBuy: this._inToBuy(lineId),
      focus: column === undefined ? null : focusAfterLeaving(column, lineId),
      left: false,
      due: false,
      writing: false,
      closed: false,
    };
    void this._openSheet(
      ['lines', lineId, 'detail'],
      askedForPiece ? PIECE_ASKED_STATE : undefined
    );
  }

  /**
   * "How much does one weigh?" under a row (velista `0227`, target state 5): the line's
   * sheet, which has the field, with the caret in it.
   */
  answerPiece(lineId: string): void {
    this.openLine(lineId, true);
  }

  /**
   * A row of a trip was tapped: the sheet of what that trip did to the line (velista
   * `0222`), over this page. Rows in To buy, the search and the suggestions still
   * open the line sheet through {@link openLine}.
   */
  openTripLine(event: TripRowOpened): void {
    // The line's open run is written first, so the sheet's "Ya hay" reads the amount
    // the row drew.
    this.quantityRuns.flush(event.lineId);
    void this._openSheet([
      'trips',
      tripPathKind(event.kind),
      event.tripId,
      'lines',
      event.lineId,
    ]);
  }

  /** The sheet of an old buy raised its line: "Leche: 3 en la lista" (target 15). */
  private _tripBuyAdded(lineId: string): void {
    const line = this._lineById().get(lineId);
    if (line === undefined) {
      return;
    }
    this._announce(
      this._translator.t('list.tripBuy.announced', undefined, undefined, {
        name: this._lineName(line),
        amount: formatAmount(line.quantity, line.unit, this._locale()),
      })
    );
  }

  /**
   * The line whose sheet this page opened, until that sheet has closed and focus has
   * been decided: whether its row was in To buy, where focus goes if the row leaves,
   * and whether a save from the sheet took the row away (velista `0192`, owner ruling
   * of 2026-11-16).
   */
  private _sheetLine: {
    readonly lineId: string;
    readonly inToBuy: boolean;
    readonly focus: LeavingRowFocus | null;
    left: boolean;
    due: boolean;
    /** The sheet closed with an amount whose answer is not in yet (velista `0219`). */
    writing: boolean;
    /** The sheet is gone, and the focus waits for that answer. */
    closed: boolean;
  } | null = null;

  /**
   * A save from the line's sheet was accepted and lowered the line to 0. When that took
   * its row out of To buy it is said once, as for a row's own stepper; a line now drawn
   * as a due row is still on screen and says nothing.
   */
  private _sheetLowered(lineId: string): void {
    const opened = this._sheetLine;
    if (
      this._teardown.destroying ||
      opened === null ||
      opened.lineId !== lineId ||
      !opened.inToBuy ||
      opened.left ||
      this._inToBuy(lineId)
    ) {
      return;
    }
    const line = this._lineById().get(lineId);
    if (line === undefined) {
      return;
    }
    opened.left = true;
    opened.due = this._dueRowDrawn(lineId);
    const say = this._prepareHidden(line, opened.due);
    if (say === null) {
      return;
    }
    afterNextRender(
      () => {
        if (!this._teardown.destroying) {
          say();
        }
      },
      { injector: this._injector }
    );
  }

  /**
   * The line's sheet went away. Focus handed back to a row that is gone falls to the
   * page, so it is moved as for a row that left. Another sheet still open over the
   * list (the comments, pushed over this one) keeps the decision for later.
   */
  private _sheetClosed(lineId: string): void {
    const opened = this._sheetLine;
    if (opened === null || opened.lineId !== lineId) {
      return;
    }
    afterNextRender(
      () => {
        if (this._teardown.destroying || this._route.firstChild) {
          return;
        }
        if (opened.writing) {
          // The amount the sheet wrote as it closed may lower the line, and that
          // answer decides the focus: it is kept until then (velista `0219`).
          opened.closed = true;
          return;
        }
        if (this._sheetLine === opened) {
          this._sheetLine = null;
        }
        const column = this._column()?.nativeElement;
        if (
          !opened.left ||
          opened.focus === null ||
          column === undefined ||
          !focusDropped(column)
        ) {
          return;
        }
        if (opened.due && focusDueRow(column, lineId, opened.focus)) {
          return;
        }
        focusLeavingTarget(column, opened.focus);
      },
      { injector: this._injector }
    );
  }

  /**
   * The line's sheet is closing with an amount it is writing (velista `0219`). Said
   * before the sheet's `closed`, so the line it opened is kept past that close.
   */
  private _sheetClosing(lineId: string): void {
    const opened = this._sheetLine;
    if (opened !== null && opened.lineId === lineId) {
      opened.writing = true;
    }
  }

  /**
   * The amount the line's sheet wrote as it closed has its answer (velista `0219`).
   *
   * A failure is said under the add field, naming the line, because the row's own
   * note is not drawn on a line at 0 (target 8). A lowering to 0 is said once, and
   * focus goes where it goes for a row that left, as for a Save to 0 (target 9).
   */
  private _sheetCloseWritten(lineId: string, outcome: CloseWriteOutcome): void {
    if (this._teardown.destroying) {
      return;
    }
    if (outcome.state === 'failed' && outcome.line.listId === this.listId()) {
      const line = this._lineById().get(lineId) ?? outcome.line;
      this._setNotice(
        this._wordsOf(
          withRetryWords(
            listErrorKey(outcome.error, 'lines.write'),
            'list.detail.notSavedOnClose',
            { name: this._lineName(line) }
          )
        )
      );
    }
    const opened = this._sheetLine;
    if (opened === null || opened.lineId !== lineId || !opened.writing) {
      return;
    }
    opened.writing = false;
    if (outcome.state === 'lowered') {
      this._sheetLowered(lineId);
    }
    if (opened.closed) {
      this._sheetClosed(lineId);
    }
  }

  /**
   * Set as the page starts going away. Registered here, before `quantityRuns`,
   * because hooks run in the order they were registered and that one writes the open
   * runs: the write still goes out, and nothing after it may say, focus or schedule
   * anything on a view Angular has marked destroyed (`NG0911`), which would also
   * skip the rest of the page's own teardown.
   */
  private readonly _teardown = destroyingFlag();

  /**
   * The steps of each line, gathered into one run and written after the quiet beat
   * (velista `0188`, section 4). The rows and the catalog's held lines draw the run's
   * amount while it is open (decision H); the store, the sections and the sort keep
   * the stored amount until the run is written. A page that goes away writes its open
   * runs.
   */
  readonly quantityRuns = quantityRuns<string>((lineId, run) =>
    this._writeRun(lineId, run.to - run.from)
  );

  /**
   * The lines whose trash was pressed and whose write to 0 has not answered yet
   * (velista `0199`, the owner's ruling of 2026-11-22). Their rows stay drawn where
   * they were, at 0, and locked, until the answer; then the line leaves this set and
   * is hidden as any line at 0 is, or drawn again at its stored amount when the write
   * failed.
   */
  private readonly _clearing = signal<ReadonlySet<string>>(new Set());

  readonly clearing = this._clearing.asReadonly();

  /** The line whose run the trash is flushing right now, for `_writeRun` to lock. */
  private _trashed: string | null = null;

  /**
   * The lines whose lock reached its ceiling with the write to 0 still unanswered
   * (velista `0199`, the owner's ruling of 2026-11-23). The lock ends there and the
   * row shows the truth: it stays drawn where it was, at the 0 the store holds,
   * unlocked and usable, so a plus is an ordinary step from 0. It stays drawn until
   * the write answers; then the line leaves this set and is hidden or snapped back as
   * any answered write is.
   */
  private readonly _lingering = signal<ReadonlySet<string>>(new Set());

  /** Every line the grouping keeps in place for its trash: locked or lingering. */
  private readonly _held = computed<ReadonlySet<string>>(() => {
    const lingering = this._lingering();
    const clearing = this._clearing();
    // No hold for the question about the extra (velista `0208`, target state 7): a
    // raise leaves the line at the amount set, which is never 0.
    if (lingering.size === 0) {
      return clearing;
    }
    return new Set([...clearing, ...lingering]);
  });

  /**
   * The ceiling timer of each line's newest trash. The entry stays until that
   * trash's write answers, so the answer or the ceiling of an older trash of the same
   * line never touches the state of a newer one.
   */
  private readonly _locks = timersClearedOnDestroy<string>();

  /**
   * The lock of a trash press: on until the write answers, or until the ceiling,
   * whichever comes first; past the ceiling the line lingers, unlocked, until the
   * answer. Returns what the answer runs.
   */
  private _lock(lineId: string): () => void {
    this._setLingering(lineId, false);
    this._setClearing(lineId, true);
    const timer = setTimeout(() => {
      if (this._locks.get(lineId) !== timer) {
        return;
      }
      this._setClearing(lineId, false);
      this._setLingering(lineId, true);
    }, QUANTITY_CLEAR_LOCK_MAX_MS);
    this._locks.set(lineId, timer);

    return () => {
      clearTimeout(timer);
      if (this._locks.get(lineId) !== timer) {
        // A newer trash of the line owns its state now.
        return;
      }
      this._locks.delete(lineId);
      this._setClearing(lineId, false);
      this._setLingering(lineId, false);
    };
  }

  private _setClearing(lineId: string, on: boolean): void {
    this._clearing.update((ids) => withMember(ids, lineId, on));
  }

  private _setLingering(lineId: string, on: boolean): void {
    this._lingering.update((ids) => withMember(ids, lineId, on));
  }

  /**
   * One run of a row's stepper, written. A run that takes a line To buy draws to 0
   * hides its row (velista `0192`) once its write answers: the trash's run keeps its
   * row drawn and locked until then (velista `0199`), so focus is read while the row
   * is there and moved after it has gone. A run lowered to 0 some other way is hidden
   * as soon as the store patches it, which is before the request goes out. A row the
   * search draws stays at 0 and leaves nothing.
   */
  private _writeRun(lineId: string, delta: number): void {
    // Every raise of a row asks the answer to report the extra it took into the ask
    // (velista `0208`, target state 2), the hidden page's included. The teardown's
    // never does: nobody is left to ask, and the server takes the extra in anyway.
    // A lowering never reports and never asks.
    // A run of a catalog card in the results of "Add or find" reports too (target
    // state 16), and asks on that card's stepper. A run both the row and a card
    // stepped asks on the control that stepped it last.
    const control = this._runControls.get(lineId) ?? null;
    this._runControls.delete(lineId);
    if (this._teardown.destroying) {
      // A number the person watched move is written, and that is all.
      void this.changeQuantity({ lineId, delta });
      return;
    }
    const reportExtra = control !== null && delta > 0;

    const column = this._column()?.nativeElement;
    const drawn = this._inToBuy(lineId);
    const focus =
      drawn && column !== undefined ? focusAfterLeaving(column, lineId) : null;
    const line = this._lineById().get(lineId);

    // Locked before the store patches the 0, so the row is never hidden for a frame.
    const trashed = this._trashed === lineId;
    const answered = trashed ? this._lock(lineId) : null;
    const written = this.changeQuantity({
      lineId,
      delta,
      reportExtra,
      ...(control === null ? {} : { control }),
    });
    // Unlocked as soon as the write answers, whatever it said, and before anything
    // below reads whether the row is still drawn.
    const writing = answered !== null ? written.finally(answered) : written;

    if (!drawn || line === undefined) {
      if (trashed) {
        void writing.catch(() => undefined);
      }
      return;
    }
    if (!this._inToBuy(lineId)) {
      this._afterLeaving(line, focus, column);
      return;
    }
    // A step during the line's unit correction waits for it before the store
    // patches the amount, and the trash's row is held until its answer, so the row
    // is still drawn here. Decided again once the write has settled.
    if (line.quantity + delta <= 0) {
      void writing.then(() => {
        if (!this._teardown.destroying && !this._inToBuy(lineId)) {
          this._afterLeaving(line, focus, column);
        }
      });
    }
  }

  /** Whether the list at rest draws the line in To buy, outside its due rows. */
  private _inToBuy(lineId: string): boolean {
    const shown = this.groups();
    return (
      shown !== null &&
      shown.kind === 'groups' &&
      shown.toBuy.some((row) => row.id === lineId)
    );
  }

  /**
   * The row this reader lowered left To buy. Hidden at 0, it is said in the page's
   * polite region, and focus that was in it moves to the next row. Drawn now as a due
   * row, the line is still on screen, so nothing is said and focus moves to the due
   * row's same control. A due row past the few the section draws is not on screen, so
   * it is said and focus moves to the next row as for a hidden line. The stepper's own
   * settled amount is never drawn, because its row is gone in the same render.
   */
  private _afterLeaving(
    line: Line,
    focus: LeavingRowFocus | null,
    column: HTMLElement | undefined
  ): void {
    const due = this._dueRowDrawn(line.id);
    const say = this._prepareHidden(line, due);
    afterNextRender(
      () => {
        if (this._teardown.destroying) {
          return;
        }
        say?.();
        if (focus === null || column === undefined || !focusDropped(column)) {
          return;
        }
        if (due && focusDueRow(column, line.id, focus)) {
          return;
        }
        focusLeavingTarget(column, focus);
      },
      { injector: this._injector }
    );
  }

  /**
   * The hidden at zero sentence for a line, readied in the render that takes its row
   * away, and the call that says it after that render. Null for a line now drawn as a
   * due row, which says nothing. The same sentence a second time is no change to the
   * polite region, so it is emptied first and filled again a moment later, in its own
   * task.
   */
  private _prepareHidden(line: Line, due: boolean): (() => void) | null {
    if (due) {
      return null;
    }
    const sentence = this._translator.t(
      'list.line.hiddenAtZero',
      undefined,
      undefined,
      { name: this._lineName(line) }
    );
    const repeat = this.announcement() === sentence;
    if (repeat) {
      this._announce('');
    }
    return () => this._say(sentence, repeat);
  }

  /** A repeated sentence waiting for its gap, which any newer message drops. */
  private _sayTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * The one writer of the page's polite region. A repeated sentence still waiting for
   * its gap is dropped first, so it can never replace a newer message.
   */
  private _announce(text: string): void {
    this._cancelSay();
    this._announcement.set(text);
  }

  private _cancelSay(): void {
    if (this._sayTimer !== null) {
      clearTimeout(this._sayTimer);
      this._sayTimer = null;
    }
  }

  /**
   * Say a sentence in the page's polite region, after a gap when it repeats: the region
   * is emptied now and filled again a moment later, because the same text a second
   * time is no change a screen reader hears.
   */
  private _say(
    sentence: string,
    repeat = this.announcement() === sentence
  ): void {
    if (!repeat) {
      this._announce(sentence);
      return;
    }
    this._announce('');
    this._sayTimer = setTimeout(() => {
      this._sayTimer = null;
      this._announcement.set(sentence);
    }, REPEAT_SAY_GAP_MS);
  }

  /**
   * Whether the list at rest draws the line as a due row: one of the few the section
   * shows, and not one behind "Show more suggestions".
   */
  private _dueRowDrawn(lineId: string): boolean {
    return (
      this.dueSection()?.rows.some((row) => row.lineId === lineId) ?? false
    );
  }

  /**
   * Every step of a row's stepper, a press or a repeat of a hold (velista `0188`).
   *
   * The trash's press, the one that takes the line from above 0 to 0, does not wait
   * the quiet beat (velista `0199`): the run is written at once, with every press
   * before it, and the row is locked until the write answers. A hold never reaches 0,
   * so a repeat is never the trash.
   */
  stepQuantity(event: { lineId: string; step: QuantityStep }): void {
    if (!this._step(event.lineId, event.step)) {
      return;
    }
    this._runControls.set(event.lineId, 'row');
    const { step } = event;
    if (step.to === 0 && step.from > 0 && !step.repeat) {
      this._trashed = event.lineId;
      try {
        this.quantityRuns.flush(event.lineId);
      } finally {
        this._trashed = null;
      }
    }
  }

  /**
   * The one step of a row's reel, in the compact view (velista `0203`), written at
   * once. The reel's own idle close already is the quiet beat, so the step joins the
   * line's run and the run is written in the same task: the run and the row's saving
   * behave as for a press. A reel at 0 is not the trash (velista `0199` does not
   * apply to it): the row is not locked, and the line is hidden as soon as the store
   * patches the 0, as any run lowered to 0 is.
   */
  reelQuantity(event: { lineId: string; step: QuantityStep }): void {
    if (this._step(event.lineId, event.step)) {
      this._runControls.set(event.lineId, 'row');
      this.quantityRuns.flush(event.lineId);
    }
  }

  /**
   * One step into the line's run, unless the reader may not decide or the line is
   * being cleared. False when the step was dropped.
   */
  private _step(lineId: string, step: QuantityStep): boolean {
    const page = this.loaded();
    if (page !== null && !page.abilities.canDecide) {
      return false;
    }
    // A locked row hears nothing (velista `0199`); a catalog card of the same line is
    // held to the same lock.
    if (this._clearing().has(lineId)) {
      return false;
    }
    // A new run starts with no mark of the row's (velista `0207`): a run that came
    // back to where it started sent nothing and left its mark behind, which would
    // otherwise send the flag with a later run the row had no part in.
    if (!this.quantityRuns.pending().has(lineId)) {
      this._runControls.delete(lineId);
    }
    this.quantityRuns.step(lineId, step);
    // A press on the control of the line whose question is open closes it with no
    // answer, and steps from what the control shows, Y (velista `0208`, target 4).
    if (this.extraAsk()?.lineId === lineId) {
      this.closeExtraAsk('outside');
    }
    return true;
  }

  /**
   * One settled adjustment of a line's quantity, as a signed delta: one run of a
   * stepper, or a dropped write sent again.
   *
   * The guard is silent and is belt on top of braces: `LineRowVm.adjustable` follows
   * `canDecide`, so a caller who may not change the number has a stepper with no
   * buttons, and the sentence explaining that is on screen from the moment the page
   * draws rather than appearing after a refusal (section 3.2). Nothing is announced
   * here: the stepper says the amount once its presses stop (velista `0188`, decision
   * E), and a second sentence would say it twice.
   */
  async changeQuantity(event: {
    lineId: string;
    delta: number;
    /**
     * A raise of a zone list row, which asks the answer to report the extra it took
     * into the ask (velista `0208`): the store sends `reportExtra`, and an answer
     * with something countable asks.
     */
    reportExtra?: boolean;
    /** The control the question is asked on. Absent is the row. */
    control?: RunControl;
  }): Promise<boolean> {
    const page = this.loaded();
    if (page !== null && !page.abilities.canDecide) {
      return false;
    }

    const sent = this._noteSent(event.lineId);

    // Only this page's writes are written down if the network drops them, because
    // only this page draws the notice (velista `0159`).
    if (event.reportExtra === true && event.delta > 0) {
      const answer = await this._lines.raiseReportingExtra(
        event.lineId,
        event.delta,
        { reportDropped: true }
      );
      this._afterWrite(answer, 'lines.write');
      if (
        answer.state === 'succeeded' &&
        answer.extra !== null &&
        answer.quantity !== null
      ) {
        this._extraAnswered(
          event.lineId,
          sent,
          { extra: answer.extra, quantity: answer.quantity },
          event.control ?? 'row'
        );
      }
      return answer.state === 'succeeded';
    }

    const outcome = await this._lines.addQuantity(event.lineId, event.delta, {
      reportDropped: true,
    });
    this._afterWrite(outcome, 'lines.write');
    return outcome.state === 'succeeded';
  }

  /**
   * Everything the row's decision buttons emit.
   *
   * Edit, comments and delete are not here since velista plan 0083: the row has no menu,
   * and the detail sheet a tap opens is where each of them starts.
   */
  async act(event: { action: LineRowAction; lineId: string }): Promise<void> {
    switch (event.action) {
      case 'approve':
        this._afterWrite(
          await this._lines.setApproval(event.lineId, 'APPROVED'),
          'lines.decide'
        );
        return;
      case 'reject':
        this._afterWrite(
          await this._lines.setApproval(event.lineId, 'REJECTED'),
          'lines.decide'
        );
        return;
      case 'restore':
        this._afterWrite(
          await this._lines.setApproval(event.lineId, 'APPROVED'),
          'lines.decide'
        );
        return;
    }
  }

  /**
   * Add a line.
   *
   * One call, and no correction after it. The server decides the new line's approval
   * from the adder's `DECIDE` and the list's `autoApproveLines` (backend plan 0037,
   * section 2), and those are the two facts handed down here so the optimistic row is
   * drawn the way the response is about to come back. Getting this wrong is not a stale
   * row, it is an approve button flashing on somebody's own line for one frame, which is
   * the defect plan 0030 section 5 exists to remove.
   */
  async add(entry: LineComposerSubmit): Promise<void> {
    // Every add from the composer can be asked about, typed words and a chosen card
    // alike: two or more lines it meets are a question, never a guess (the owner's
    // ruling of 2026-11-16, backend `0260` rule 4). An add that raises a line answers
    // what the raise took into the ask (velista `0208`, target state 16).
    await this._send(entry, { askIfAmbiguous: true, reportExtra: true });
  }

  /**
   * One add, and what the page does with its answer (velista `0170`).
   *
   * The composer holds the words since `0170` (`holdOnSend`), so this decides when
   * they go. An add that draws its row at once clears the field at once, as it always
   * has, so a run of six adds is never kept waiting. An add whose name the loaded
   * lines already carry draws nothing until the answer, and keeps the words until
   * then: the answer may be a question about them.
   */
  private async _send(
    entry: LineComposerSubmit,
    options: AddLineOptions | undefined,
    listId: string = this.listId()
  ): Promise<void> {
    // A sentence of the last add goes with the next send, whatever this one answers
    // (velista `0185`, section 4): a send that is not drawn calls `sent()` only on its
    // answer, and a failure never does.
    this.composerNotice.set(null);
    // Every write of a line numbered before this add went out, so its answer can
    // tell whether a run of the line it raised went out after it (velista `0208`).
    const writesBefore = this._sentCount;
    // An add into a line it names is a write of that line from the moment it goes:
    // a raise of the line answered while it is out is no longer the newest.
    const sentInto =
      options?.intoLineId === undefined || options.intoLineId === ''
        ? null
        : this._noteSent(options.intoLineId);
    const current = this.loaded();
    const drawn = this._lines.drawsBeforeAnswer(
      listId,
      entry.content,
      entry.itemIds,
      options
    );
    this._typedBusy.set(true);

    if (drawn) {
      this._composer()?.sent();
    }

    const outcome = await this._lines.addLine(
      listId,
      entry.content,
      entry.quantity,
      this._session.userId() ?? '',
      {
        canDecide: current?.abilities.canDecide ?? false,
        autoApproveLines: current?.autoApproveLines ?? false,
      },
      // Whatever the composer attached: a group's whole set, one product, or nothing
      // at all for free text, which stays first class (section 6).
      entry.itemIds,
      // A chosen card is not named (velista `0144`, section 3).
      entry.named,
      options,
      // A product sold by the kilo is asked for by weight (velista `0182`).
      entry.unit
    );

    this._typedBusy.set(false);

    if (this._teardown.destroying) {
      // The page went while the add was out. The store holds what the server
      // answered; nothing is left to mark, scroll or ask on (velista `0208`), and a
      // render hook of a destroyed page would throw.
      return;
    }

    if (outcome.state === 'failed') {
      if (options?.newLine === true && options.categoryId !== undefined) {
        this._newLineRefused(listId, entry, options.categoryId, outcome.error);
        return;
      }
      if (
        options?.intoLineId !== undefined &&
        outcome.error instanceof GatewayError &&
        outcome.error.code === 'forbidden'
      ) {
        // This person can no longer write on the list. A line whose amount is not
        // theirs to change answers `alreadyOnList` instead (backend `0300`, the owner
        // on 2026-12-23). The question is shut and the words stay; the sentence of a
        // refused write is drawn under the field, where a refused add says why.
        if (listId === this.listId()) {
          this._focusAnchor(entry);
          this._setNotice(
            this._wordsOf(listErrorKey(outcome.error, 'lines.write'))
          );
        }
        return;
      }
      if (
        options?.intoLineId !== undefined &&
        outcome.error instanceof GatewayError &&
        outcome.error.code === 'not_found'
      ) {
        // The chosen line went while the question was open, or is no longer one the
        // add meets (backend `0260`, rule 6). The question is already shut; the
        // words stay, and a sentence of its own is drawn under the field where a
        // refused add says why, so a press of the plus asks again with the lines as
        // they are now. That region is a polite live one, so it is said once.
        if (listId !== this.listId()) {
          return;
        }
        // An add that names its line draws no row and leaves the field alone. Typed
        // words cleared meanwhile come back; a card's name never goes into the
        // field, because it is not what was typed.
        if (
          (entry.itemIds ?? []).length === 0 &&
          (this._composer()?.content().trim() ?? '') === ''
        ) {
          this._composer()?.restore(entry.content);
        } else {
          this._focusAnchor(entry);
        }
        this._setNotice(this._translator.t('list.addChoice.lineGone'));
        return;
      }
      const choice = toAddChoice(outcome.error);
      if (choice !== null && entry.anchor !== undefined) {
        if (listId !== this.listId()) {
          // The page went to another list while the add was out, and the
          // question was about the list it left.
          return;
        }
        // Which line takes it? The words stay in the field while it is asked, and
        // after it is waved away. A row was drawn only when the loaded lines did not
        // see this coming, and its words go back, into a field nobody has typed in
        // since: newer words are a newer add and stay.
        if (drawn && (this._composer()?.content().trim() ?? '') === '') {
          this._composer()?.restore(entry.content);
        }
        this._openChoice(listId, entry, entry.anchor, choice);
        return;
      }
      const refusal =
        (entry.itemIds ?? []).length > 0
          ? toAddUnitRefusal(outcome.error, entry.content)
          : null;
      if (refusal !== null) {
        if (listId !== this.listId()) {
          // The page went to another list while the add was out, and the
          // sentence is about the list it left.
          return;
        }
        // The list counts this product in another unit (velista `0185`, section 4):
        // nothing was made, the row drawn for it is gone, and the words and focus
        // come back so the person can go to that line. The sentence says why.
        if (drawn && (this._composer()?.content().trim() ?? '') === '') {
          this._composer()?.restore(entry.content);
        }
        if (options?.intoLineId !== undefined) {
          // The choice shut the question, and the focus went with its row.
          this._focusAnchor(entry);
        }
        this._setNotice(
          this._translator.t(
            addUnitRefusalKey(refusal, 'list'),
            undefined,
            this._locale(),
            { name: refusal.name }
          )
        );
        // The line the sentence names is marked and brought into view, as an add
        // already on the list does (owner ruling 45 of 2026-11-16). A line the page
        // does not draw (a filter, a section shut, a line hidden at 0): the sentence
        // alone.
        if (refusal.lineId !== null) {
          this._markTook([refusal.lineId]);
        }
        return;
      }
      if (drawn) {
        this._query.set('');
      }
      // A held add keeps its words, so a failure costs nothing to try again.
      this._reportPageError(outcome.error, 'lines.write');
      return;
    }

    // The new line that was asked for is made, so its question goes (velista `0230`,
    // target 10). Any other choice shut it before it was sent.
    if (this.addChoice()?.entry === entry) {
      this.addChoice.set(null);
    }

    // The list the suggestions were for has been added. Clearing here rather than in
    // the composer keeps the two from disagreeing about whether a dropdown is open.
    if (!drawn) {
      this._composer()?.sent();
    }
    this._query.set('');

    if (outcome.outcome === 'alreadyOnList') {
      // The list already asks for it, so nothing was added (velista `0185`, A1):
      // every line it met is shown, the first brought into view, and marked. A met
      // line the page does not draw (a filter, a section shut, a page not loaded) is
      // said on the composer instead; the page changes no filter by itself. Either
      // way it is said once: the list's live region speaks for a drawn row, the
      // notice's own region for one that is not.
      const met = outcome.alreadyOnList;
      // Named after a line the list draws: an answer to an add nobody could be asked
      // about can name lines kept at 0 too (backend `0260`, rule 5), which are not
      // drawn and are passed over by the mark.
      const named = met.find((line) => line.quantity > 0) ?? met[0];
      const sentence = this._translator.t(
        'list.add.alreadyOn',
        undefined,
        this._locale(),
        { name: this._lineName(named ?? outcome.line) }
      );
      this._markTook(
        met.map((line) => line.id),
        (shown) => {
          if (listId !== this.listId()) {
            return;
          }
          if (shown) {
            // A second identical add says it again (`_say` leaves a gap).
            this._say(sentence);
          } else {
            this._setNotice(sentence);
          }
        }
      );
      return;
    }

    if (outcome.merged) {
      // The units went to a line already on the list, which stays where it is: the
      // page shows it and marks its quantity (target 4). A raise that took extra
      // into the ask asks about it on the row, once the row is in view (velista
      // `0208`, target state 16).
      const raised = outcome.line;
      const extra = outcome.extra;
      // The answered add is now the newest write of its line, whether it asks or
      // not, so an older raise of the line answered later asks nothing. Unless a
      // write of the line went out after the add: that one is newer still.
      const latest = this._sentRuns.get(raised.id) ?? 0;
      const sent =
        latest > writesBefore && latest !== sentInto
          ? null
          : this._noteSent(raised.id);
      this._markTook(
        [raised.id],
        extra === null || sent === null
          ? undefined
          : (shown) => this._addAnswered(listId, raised, extra, shown, sent)
      );
      this._announce(
        this._translator.t('list.addChoice.merged', undefined, this._locale(), {
          name: this._lineName(outcome.line),
          // In the line's unit: "1,25 kg", not "1250" (velista `0182`).
          quantity: formatAmount(
            outcome.line.quantity,
            outcome.line.unit,
            this._locale()
          ),
        })
      );
      return;
    }

    // A new line, drawn where the list puts it. The page brings its row into view
    // once the answer names it, a round trip after a drawn add showed the row, and
    // that moves only the column (velista `0189`, decision H).
    this._addedLine.set(outcome.line.id);
    // The name the new row draws, which for a card is the product's.
    this._announce(this._lineName(outcome.line));
  }

  /**
   * The question a typed name already on the list asks, while it is open (velista
   * `0170`, target 5): the list it is about, what was sent, the plus it is held
   * against, the lines, what the category step holds, and whether its answer is on its
   * way. The answer goes to that list, and the question closes when the page moves to
   * another one.
   */
  readonly addChoice = signal<{
    readonly listId: string;
    readonly entry: LineComposerSubmit;
    readonly anchor: HTMLElement;
    readonly choice: AddChoiceQuestion;
    readonly step: AddChoiceStepState;
    readonly busy: boolean;
  } | null>(null);

  /** The id of the question's title, for the dialog around it. */
  readonly choiceTitleId = 'list-add-choice-title';

  /**
   * Which side of its anchor the question opens on (velista `0189`). Below the
   * composer's plus, which sits at the top of the page, where above it would cover the
   * head block; above a card's add button in the results, as before.
   */
  readonly choiceSide = computed<AnchoredPopoverSide>(() => {
    const anchor = this.addChoice()?.anchor;
    return anchor?.closest('.composer-dock') ? 'below' : 'above';
  });

  /**
   * "A new line" and the categories behind it (velista `0230`), or null for a chosen
   * product, which never makes a second line of itself, and when the server says a
   * new line is no answer.
   */
  readonly choiceStep = computed<AddChoiceStep | null>(() => {
    const asked = this.addChoice();
    if (asked === null || (asked.entry.itemIds ?? []).length > 0) {
      return null;
    }
    const locale = this._locale();
    return addChoiceStep(asked.choice, asked.step, {
      tree: this._categories.state(),
      roots: this._categories.roots().map(({ root }) => ({
        id: root.id,
        name: categoryName(root, locale),
      })),
      none: this._translator.t('list.page.categoryNone', undefined, locale),
    });
  });

  /** Whether two lines of the list have one name and no product. */
  private readonly _hasNamesakes = computed(
    () => plainNamesakes(this._lines.forList(this.listId())().lines).size > 0
  );

  /** The name the question's title says, as the first line stores it. */
  readonly choiceName = computed(() => {
    const asked = this.addChoice();
    return asked === null
      ? ''
      : addChoiceName(asked.choice, asked.entry.content);
  });

  /**
   * The question's rows, from the refusal and what this page reads of the catalog:
   * a row's name as the list draws it (velista `0144`) and its product's brand and
   * size. They fill in as the lookup of the products this page did not hold answers.
   */
  readonly choiceRows = computed<readonly AddChoiceRow[]>(() => {
    const asked = this.addChoice();
    if (asked === null) {
      return [];
    }
    const facts = this._catalogFacts();
    const lines = this._lines.linesIn(asked.listId);
    return addChoiceRows(asked.choice, {
      itemOf: (itemId) => this._itemNames.nameOf(itemId),
      favoriteOf: (lineId) =>
        lines.find((line) => line.id === lineId)?.favoriteItemId ?? null,
      locale: facts.locale,
      brandSizeOf: facts.brandSizeOf,
      categoryNameOf: (categoryId) => this._choiceCategory(categoryId),
    });
  });

  /**
   * The category of a line with no product, in words (velista `0226`), or null while
   * the tree is not read and the line stores one.
   */
  private _choiceCategory(categoryId: string | null): string | null {
    const locale = this._locale();
    return lineCategoryText(
      lineCategoryLabel(categoryId, {
        parents: this._categories.loaded()
          ? categoryParents(this._categories.tree())
          : null,
        locale,
      }),
      (key) => this._translator.t(key, undefined, locale)
    );
  }

  /** A line of the question was chosen: the same add, into that line. */
  chooseLine(lineId: string): void {
    const asked = this.addChoice();
    if (asked === null || asked.busy) {
      return;
    }
    this.addChoice.set(null);
    void this._send(
      asked.entry,
      { intoLineId: lineId, reportExtra: true },
      asked.listId
    );
  }

  /**
   * A category of "A new line" was chosen: the same add, as a line of its own there.
   * The question stays open until the answer (velista `0230`, D5), because the step
   * is where a refusal can be read and answered.
   */
  chooseNewLine(categoryId: string | null): void {
    const asked = this.addChoice();
    if (
      asked === null ||
      asked.busy ||
      (asked.entry.itemIds ?? []).length > 0
    ) {
      // Offered for typed words alone; the gateway refuses `newLine` beside
      // products.
      return;
    }
    this.addChoice.set({
      ...asked,
      busy: true,
      step: addChoiceStepSent(asked.step),
    });
    // A new line raises nothing, so it asks for no report.
    void this._send(asked.entry, { newLine: true, categoryId }, asked.listId);
  }

  /** Back from the category step to the question: what the step said last is over. */
  leaveChoiceStep(): void {
    this.addChoice.update((asked) =>
      asked === null ? null : { ...asked, step: addChoiceStepLeft(asked.step) }
    );
  }

  /**
   * A new line was refused, whatever the reason. It is said on the category step,
   * which is where it was asked for (velista `0230`, targets 12 and 16), and under the
   * field when the question was waved away before the answer.
   */
  private _newLineRefused(
    listId: string,
    entry: LineComposerSubmit,
    categoryId: string | null,
    error: unknown
  ): void {
    const asked = this.addChoice();
    const problem = toAddChoiceProblem(error, categoryId);
    const copy = addChoiceProblemCopy(
      problem,
      listErrorKey(error, 'lines.write'),
      asked?.entry === entry ? this.choiceName() : entry.content
    );
    if (asked !== null && asked.entry === entry) {
      this.addChoice.set({
        ...asked,
        busy: false,
        step: addChoiceStepRefused(asked.step, problem, categoryId, copy),
      });
    } else if (listId === this.listId()) {
      this._setNotice(this._wordsOf(copy));
    }
  }

  /**
   * A choice shut the question before it was sent, and the row that was pressed went
   * with the focus. A refusal gives it back to the button the question was held
   * against, as Escape does, unless the person has moved on meanwhile.
   */
  private _focusAnchor(entry: LineComposerSubmit): void {
    const { anchor } = entry;
    if (anchor === undefined) {
      return;
    }
    // After the render, because the plus is disabled while an add is out.
    afterNextRender(
      () => {
        const { activeElement, body } = anchor.ownerDocument;
        if (activeElement === null || activeElement === body) {
          anchor.focus();
        }
      },
      { injector: this._injector }
    );
  }

  /**
   * The question was waved away: Escape, a press outside it, or the back gesture.
   * The words stay in the field, and focus goes back to the plus it came from. Escape
   * does nothing while an answer is on its way, because the answer is read here. A
   * press outside still lets go of it.
   */
  closeChoice(reason: AnchoredPopoverClose): void {
    const asked = this.addChoice();
    if (asked === null || (asked.busy && reason === 'escape')) {
      return;
    }
    this.addChoice.set(null);
    if (reason !== 'outside') {
      asked.anchor.focus();
    }
  }

  private _openChoice(
    listId: string,
    entry: LineComposerSubmit,
    anchor: HTMLElement,
    choice: AddChoiceQuestion
  ): void {
    // One lookup of the products this page does not hold, for the rows' brand and
    // size. Lines that are loaded already have theirs.
    void this._itemNames.ensure(choice.lines.flatMap((line) => line.itemIds));
    // Names the category of each row, and a new line goes in one (velista `0230`,
    // target 15). A tree that could not be read before is asked for again.
    void this._categories.ensure();
    this.addChoice.set({
      listId,
      entry,
      anchor,
      choice,
      step: ADD_CHOICE_STEP_FRESH,
      busy: false,
    });
  }

  /**
   * The question a raise of a zone list row asks when the raise took units bought
   * above the ask into the ask (velista `0207`, `0208`), held by the page's
   * `ExtraAskHost`, which every control that raises a line shares (velista `0208`,
   * target state 10). The page hands it each answer and keeps what is its own: the
   * rows, the mark beside a row, the reel's rest and the newest run of a line.
   */
  private readonly _extraHost = inject(ExtraAskHost);

  /**
   * The open question: the line, Y, the row and its amount control the popover is
   * held against, and whether the page has brought the row into view and drawn the
   * popover yet. No row is held for it: the raise left the line at the amount set,
   * which the row shows.
   */
  readonly extraAsk = this._extraHost.asked;

  /**
   * What a "Count the extra" that wrote nothing says in the question's place
   * (velista `0208`, target state 4), until the next touch anywhere, Escape or
   * leaving.
   */
  readonly extraNotice = this._extraHost.notice;

  /** Whether the open question and its row are flashing (target 12). */
  readonly extraFlashing = this._extraHost.flashing;

  /** The line whose row draws the flash's layer: the question's, once it is drawn. */
  readonly extraAskedId = this._extraHost.askedId;

  /** What the open question says, in the page's language. */
  readonly extraWords = this._extraHost.words;

  /**
   * The lines whose open run a row's stepper or reel, or a catalog card's stepper in
   * the results of "Add or find", stepped (target states 1 and 16), and which of them
   * stepped it last. The mark is cleared by the run's write, and by the start of the
   * line's next run, so a run that sent nothing leaves nothing behind.
   */
  private readonly _runControls = new Map<string, RunControl>();

  /**
   * The newest write sent for each line, numbered, so an answer can tell whether a
   * newer run of the same line went out after it (target 3).
   */
  private readonly _sentRuns = new Map<string, number>();
  private _sentCount = 0;

  /** Number a write of a line, and drop a waiting question it replaces. */
  private _noteSent(lineId: string): number {
    const sent = ++this._sentCount;
    this._sentRuns.set(lineId, sent);
    this._extraHost.dropWaiting(lineId);
    return sent;
  }

  /**
   * Whether the list page itself is what the person is looking at: no sheet over it
   * (a sheet is a child route, so the page is not the route's leaf), no dialog, no
   * other popover of the page, and the document not hidden. A question that comes
   * while any of these is in front is dropped, and the line keeps the amount set,
   * as when the person leaves the page.
   */
  private _inFront(column: HTMLElement): boolean {
    const doc = column.ownerDocument;
    return (
      !this._route.firstChild &&
      this.addChoice() === null &&
      doc.visibilityState !== 'hidden' &&
      doc.querySelector('dialog[open]') === null
    );
  }

  /**
   * A raise of a row answered with its report (velista `0207`, target 3; velista
   * `0208`, target 3). It asks when the raise took in something "Count the extra"
   * could take off (`countable > 0`; a report with only `above` offers nothing to
   * count), the page is not going away and is in front, no newer run of the line is
   * open or was sent after this one, and the line's control is at rest: a reel
   * whose tape is up asks once it closes, unless that close sends a run.
   */
  private _extraAnswered(
    lineId: string,
    sent: number,
    report: ExtraReport,
    control: RunControl = 'row'
  ): void {
    if (this._teardown.destroying) {
      return;
    }
    const line = this._lineById().get(lineId);
    const column = this._column()?.nativeElement;
    if (line === undefined || column === undefined) {
      return;
    }
    const where =
      control === 'row'
        ? this._rowAskParts(column, lineId)
        : this._cardAskParts(column, control.card, lineId);
    // No row or card of this page draws the line: nothing to point at, nothing
    // asked, and the amount set stands.
    if (where.origin() === null) {
      return;
    }
    this._extraHost.ask({
      lineId,
      zoneId: this.zoneId(),
      unit: line.unit,
      extra: report.extra,
      shown: report.quantity,
      ...where,
      count: () => this._countExtra(lineId, report),
      inFront: () => !this._teardown.destroying && this._inFront(column),
      atRest: () =>
        !(where.origin()?.matches('lib-quantity-reel.open') ?? false),
      current: () =>
        this._sentRuns.get(lineId) === sent &&
        !this.quantityRuns.pending().has(lineId),
    });
  }

  /**
   * Where a row's question goes: its amount control, the row kept in sight, and
   * the mark laid over the control each time it opens, so the popover is held
   * beside the row and never inside it, which is a button.
   */
  private _rowAskParts(
    column: HTMLElement,
    lineId: string
  ): Pick<ExtraAskRequest, 'origin' | 'keepInSight' | 'holdAgainst'> {
    const parts = () => extraAskParts(column, lineId);
    return {
      origin: () => parts()?.anchor ?? null,
      keepInSight: () => parts()?.row ?? null,
      holdAgainst: () => {
        const found = parts();
        if (found === null) {
          return null;
        }
        placeOver(found.origin, found.anchor);
        return found.origin;
      },
    };
  }

  /**
   * Where a catalog card's question goes (velista `0208`, target state 16): the
   * stepper of the line under the card in the results of "Add or find", with the
   * card kept in sight, below it as the catalog's cards ask (the board's frame 3).
   * A card the results no longer draw (new words, the field emptied) takes the
   * question with it.
   */
  private _cardAskParts(
    column: HTMLElement,
    cardKey: string,
    lineId: string
  ): Pick<ExtraAskRequest, 'origin' | 'keepInSight' | 'side'> {
    const card = () => cardOf(column, cardKey);
    return {
      origin: () => cardStepperOf(card(), lineId),
      keepInSight: () => card(),
      side: 'below',
    };
  }

  /**
   * An add through "Add or find" answered (velista `0208`, target state 16). A
   * raise that took extra into the ask asks on the raised line's row, once the page
   * has brought it into view, with the flash; the field keeps its focus, so the
   * question is said, not focused. A row the search or a filter leaves out is a
   * control that is gone: nothing is asked and the amount set stands. So is a page
   * that moved to another list, or a write of the line that went out after the add.
   */
  private _addAnswered(
    listId: string,
    line: Line,
    extra: AbsorbedExtra,
    shown: boolean,
    sent: number
  ): void {
    if (
      !shown ||
      this._teardown.destroying ||
      listId !== this.listId() ||
      this._sentRuns.get(line.id) !== sent ||
      this.quantityRuns.pending().has(line.id)
    ) {
      return;
    }
    this._extraAnswered(line.id, sent, { extra, quantity: line.quantity });
  }

  /**
   * "Count the extra" on a row (velista `0208`, target state 4), the host's one
   * write: the line is lowered by what the report made countable, expecting it to
   * still hold Y. A count that takes the line to 0 leaves To buy as any line at 0
   * does (velista `0192`): said in the page's polite region, and focus that was in
   * its row moves to the next one.
   */
  private _countExtra(
    lineId: string,
    report: ExtraReport
  ): Promise<ExtraCountOutcome> {
    const column = this._column()?.nativeElement;
    const drawn = this._inToBuy(lineId);
    const leaving =
      drawn && column !== undefined ? focusAfterLeaving(column, lineId) : null;
    const counting = this._lines.countExtra(
      lineId,
      report.extra.countable,
      report.quantity
    );
    const line = this._lineById().get(lineId);
    if (drawn && line !== undefined && !this._inToBuy(lineId)) {
      this._afterLeaving(line, leaving, column);
    }
    return counting.then(countOutcomeOf);
  }

  /** A row's reel went up or came down; a waiting question asks once it is down. */
  onReelOpened(event: { lineId: string; open: boolean }): void {
    if (event.open) {
      // A press on the reel of the asked row is a press on its control: no answer.
      if (this.extraAsk()?.lineId === event.lineId) {
        this.closeExtraAsk('outside');
      }
      return;
    }
    this._extraHost.rested();
  }

  /**
   * A sheet opened over the page (velista `0207`): a question waiting for its row to
   * scroll back, or one already open, is dropped with no answer, and its line keeps
   * the amount set. A notice goes too.
   */
  onSheetOpened(): void {
    this._extraHost.drop();
  }

  /**
   * "Still need" (velista `0208`, target state 4): the popover closes and nothing is
   * sent, because the raise already wrote this outcome. The line keeps Y.
   */
  answerStillNeed(): void {
    this._extraHost.answerStillNeed();
  }

  /**
   * "Count the extra" or "That's enough" (velista `0208`, target state 4), the one
   * answer that writes. A line that moved in between is refused (`stale_quantity`):
   * nothing is counted, the row shows the server's amount, and the notice says so
   * where the question was. Any other failure puts Y back and says that nothing was
   * counted.
   */
  answerCount(): void {
    this._extraHost.answerCount();
  }

  /**
   * The question closed with no answer: Escape, a press outside it, the back
   * gesture, a press on its row's control, the row going away, or another line's
   * question. Nothing is sent and the line keeps Y.
   */
  closeExtraAsk(reason: AnchoredPopoverClose | 'replaced'): void {
    this._extraHost.close(reason);
  }

  /** Take the notice down: the next touch, Escape, leaving, or its row going away. */
  closeExtraNotice(): void {
    this._extraHost.closeNotice();
  }

  /**
   * The lines an add just raised or met, whose quantity carries the amber edge for
   * {@link TOOK_DURATION_MS} (velista `0170`, target 4; velista `0185`, decision E).
   */
  readonly tookLines = signal<ReadonlySet<string>>(new Set());

  private _tookTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * One sentence under the composer's row, or null (velista `0185`): a line an add
   * met that the page does not draw, or why a product could not be added. It goes
   * on the next words, the next send and its cross. The voice strip sits in the
   * same place, so the two are never drawn together: whichever came last stays.
   */
  readonly composerNotice = signal<string | null>(null);

  /** The cross of the composer's sentence. */
  dismissNotice(): void {
    this.composerNotice.set(null);
  }

  private _setNotice(text: string): void {
    this.voiceStrip.set(null);
    this.composerNotice.set(text);
  }

  /**
   * Mark the rows an add raised or met, after the list has scrolled the first of
   * them into view if it was not. `found` runs after the next render, with whether
   * any of them is drawn.
   */
  private _markTook(
    lineIds: readonly string[],
    found?: (shown: boolean) => void
  ): void {
    if (this._tookTimer !== null) {
      clearTimeout(this._tookTimer);
    }
    this.tookLines.set(new Set(lineIds));
    this._tookTimer = setTimeout(() => {
      this._tookTimer = null;
      this.tookLines.set(new Set());
    }, TOOK_DURATION_MS);

    afterNextRender(
      () => {
        const column = this._column()?.nativeElement;
        const rows = Array.from(
          column?.querySelectorAll<HTMLElement>('[data-line-id]') ?? []
        );
        const row = lineIds
          .map((lineId) =>
            rows.find((candidate) => candidate.dataset['lineId'] === lineId)
          )
          .find((found) => found !== undefined);
        if (column === undefined || row === undefined) {
          found?.(false);
          return;
        }
        if (!rowInView(row, column)) {
          // Centred, for the reason a linked row is. Instant, because the edge is the
          // news, not the trip.
          row.scrollIntoView?.({ block: 'center', behavior: 'auto' });
        }
        found?.(true);
      },
      { injector: this._injector }
    );
  }

  /**
   * Somebody said what they needed (plan 0038).
   *
   * The recording goes to the **list scoped** assistant route with this page's
   * zone and list on it, so the turn never has to work out which list anybody
   * meant and cannot touch anything else (backend `0044`).
   *
   * **The lines themselves arrive on their own.** The assistant writes through
   * the gateway with the caller's token, core emits the ordinary line events, and
   * this page is in the room, so new rows appear through exactly the path a line
   * added from another phone already takes. Nothing here merges the response into
   * the list, and nothing here may: two paths writing the same row is how a
   * duplicate appears and then disappears.
   */
  async addAloud(recording: RecordedAudio): Promise<void> {
    const zoneId = this.zoneId();
    const listId = this.listId();
    if (zoneId === null || listId === null) {
      return;
    }

    // A sound, because the eyes are the sense that is busy. The microphone stays open
    // through a pause now, so the moment a sentence is taken is no longer marked by the
    // row changing back: somebody holding a fridge door open and looking into it has
    // nothing on screen telling them the last thing they said was heard. The tone is
    // played here rather than in the composer because this is the line that sends, and
    // announcing a delivery that has not been attempted would be a lie somebody acts
    // on by staying quiet.
    this._tone.play();

    this._voiceBusy.set(true);
    // The strip takes the place under the field (velista `0185`).
    this.composerNotice.set(null);
    // Said at once, and replaced by the reply or the failure exactly as nothing used
    // to be (velista `0079`, section 5). A turn takes seconds, and a strip that is
    // empty for all of them reads as a recording that went nowhere.
    this.voiceStrip.set({
      heard: '',
      reply: '',
      messageKey: 'list.add.working',
      failed: false,
      working: true,
    });

    try {
      const reply = await this._assistant.askAboutList(
        zoneId,
        listId,
        recording.blob
      );

      this.voiceStrip.set(
        reply.heard === ''
          ? {
              heard: '',
              reply: '',
              messageKey: 'list.add.notHeard',
              failed: true,
            }
          : {
              heard: reply.heard ?? '',
              reply: reply.text,
              messageKey: null,
              failed: false,
            }
      );
    } catch (error) {
      // Everything is said in the strip, in words. Nothing here is a banner or a
      // dialog (plan 0038, section 6). Which sentence is `voiceFailureCopy`, which is
      // where the reasoning lives; the short version is that the strip is the only
      // thing telling somebody whether the list changed, so it says "nothing was
      // added" only where that is a fact.
      this.voiceStrip.set({
        heard: '',
        reply: '',
        ...voiceFailureCopy(error, this._locale()),
        failed: true,
      });
    } finally {
      this._voiceBusy.set(false);
    }
  }

  /** The microphone did not start. Two sentences, because they read differently. */
  onRecordingFailed(): void {
    this.composerNotice.set(null);
    this.voiceStrip.set({
      heard: '',
      reply: '',
      messageKey: 'list.add.micRefused',
      failed: true,
    });
  }

  dismissVoice(): void {
    this.voiceStrip.set(null);
  }

  /**
   * What the composer offers, after three characters and a beat (section 6).
   *
   * The debounce is **here** rather than in the composer, because how often a request
   * may be made is not a question a text field can answer, and a timer per component
   * would become two the moment anything else wanted suggestions.
   *
   * Three characters, because one or two match most of a supermarket and the list that
   * comes back is noise under a field somebody is still typing into.
   */
  readonly suggestions = signal<readonly CatalogSuggestion[]>([]);

  /**
   * The catalog is being asked, from the moment the debounce fires until the answer
   * that is still wanted lands. The composer draws skeleton cards for it while it has
   * no cards to show (velista `0101`).
   */
  readonly suggesting = signal(false);

  /**
   * The words {@link suggestions} answer, or null when nothing has been asked, so the
   * composer can say that a finished search for what is in its field found nothing
   * (velista `0108`, target 1) and a group card can name the synonym it matched.
   */
  readonly suggestedFor = signal<string | null>(null);

  /**
   * The lines on this list already holding what a card offers (velista `0101`,
   * section 4), a join over lines this page already holds rather than a field to
   * ask for.
   *
   * A product is held by a line whose products name it. A group is held by a line
   * that follows it, because choosing a group again would make a second line for
   * the same kind of thing. The stepper moves only for somebody who may decide
   * quantities here, the rule the rows' own stepper follows.
   */
  readonly holdingsOf = computed(() => {
    const lines = this._lines.linesIn(this.listId());
    const editable = this.loaded()?.abilities.canDecide ?? false;
    const names = this._itemNames;
    return (suggestion: CatalogSuggestion): readonly SuggestionHolding[] => {
      // The page's records, and the card's own product (velista `0186`, decision
      // E), so a held line steps as its row on the list steps it.
      const shown = suggestion.kind === 'item' ? suggestion.item : null;
      const productOf = (itemId: string) =>
        names.nameOf(itemId) ?? (shown?.id === itemId ? shown : null);
      return lines
        .filter((line) =>
          suggestion.kind === 'group'
            ? line.productGroupId === suggestion.group.id
            : line.itemIds.includes(suggestion.item.id)
        )
        .map((line) => {
          const step = lineStepOf(line, productOf);
          return {
            key: line.id,
            lineId: line.id,
            text: line.content,
            listName: null,
            // The open run's amount, so a card and the row agree (velista `0188`).
            quantity: this.quantityRuns.shown(line.id, line.quantity),
            unit: line.unit,
            ...(step === null ? {} : { step }),
            editable,
          };
        });
    };
  });

  /**
   * Where a card's "Details" opens a product: the product's own page (velista
   * `0134`, section 8). Its back control pops, so it lands back on this list.
   */
  readonly productLink = computed(() => {
    const locale = this._locale();
    return (itemId: string): string =>
      productPagePath(locale, this._basePath, itemId);
  });

  /**
   * A card's stepper moved a line that already holds the product. The same run as
   * the row's own stepper, so one write per run, the same guard and the same failure
   * copy (velista `0188`, section 5.1).
   */
  changeHolding(change: SuggestionHoldingChange): void {
    // Through the run and its guard, but not the trash's write at once: a card does
    // not hide a line at 0, so it waits the quiet beat (velista `0199`, scope).
    const lineId = change.holding.lineId;
    const stepped = this._step(lineId, {
      from: change.from,
      to: change.to,
      repeat: change.repeat,
    });
    // A raise asks on this card's stepper (velista `0208`, target state 16). A
    // change that names no card has nothing to point at, and reports nothing.
    if (stepped && change.cardKey !== undefined) {
      this._runControls.set(lineId, { card: change.cardKey });
    }
  }

  /**
   * The last thing typed, which the catalog's effect, the list's search and the
   * results all watch (velista `0117`).
   */
  private readonly _query = signal('');

  onComposerQuery(query: string): void {
    this._query.set(query);
    // The sentence about the last add goes with the next words (velista `0185`).
    this.composerNotice.set(null);
    // New words are a new add: the open question was about the old ones.
    const asked = this.addChoice();
    if (asked !== null && query.trim() !== asked.entry.content) {
      this.addChoice.set(null);
    }
    // The lines are searched from the first character, the catalog from the third.
    this._view.search(query);

    // The profiles, read once and only when somebody actually starts typing a product.
    // Not in the constructor: this page is opened far more often than the catalog is
    // searched, and the profile is wanted only when it is. The store is app scoped, so
    // a person who has opened the profiles page or the generation sheet pays nothing.
    if (!this._profilesAsked && query.trim().length >= SUGGEST_MIN_CHARS) {
      this._profilesAsked = true;
      void this._profiles.load();
    }
  }

  /** Whether this page has already asked for the profiles. See {@link onComposerQuery}. */
  private _profilesAsked = false;

  /**
   * Ask the catalog, at most once per {@link SUGGEST_DEBOUNCE_MS} of quiet.
   *
   * The **sequence number** is what makes this correct rather than merely debounced:
   * two requests can be in flight when somebody types through the beat, and they can
   * answer out of order, so an older answer must not be allowed to replace a newer
   * one. Comparing against the query the effect was started for is not enough, since
   * the same text can be typed twice.
   */
  private _suggestSeq = 0;

  private readonly _suggestEffect = effect((onCleanup) => {
    const query = this._query().trim();

    if (query.length < SUGGEST_MIN_CHARS) {
      // Cleared synchronously rather than after the debounce: a dropdown that lingered
      // over a field somebody has just emptied is offering matches for nothing.
      untracked(() => {
        this.suggestions.set([]);
        this.suggesting.set(false);
        this.suggestedFor.set(null);
      });
      return;
    }

    const timer = setTimeout(() => {
      const seq = (this._suggestSeq += 1);
      this.suggesting.set(true);
      // **Scoped to where you shop** (velista plan 0047, section 3). The rule was
      // documented on `CatalogServiceI.suggest` and in plan 0043 section 6, implemented
      // in `CatalogApi`, and passed by nobody, which is the worst of the three states
      // to be in: a reader of either document concluded it worked.
      //
      // The active profile, from the same store the profiles page writes. Nothing when
      // none resolves, which is the documented honest behaviour for somebody who has
      // set no profile up and is what the server already expects.
      const profileId = this._profiles.selected()?.id;
      void this._catalog
        .suggest(query, profileId === undefined ? undefined : { profileId })
        .then((found) => {
          if (seq === this._suggestSeq) {
            this.suggestions.set(productSuggestions(found));
            this.suggestedFor.set(query);
            this.suggesting.set(false);
          }
        });
    }, SUGGEST_DEBOUNCE_MS);

    onCleanup(() => clearTimeout(timer));
  });

  /**
   * The inline failure notice was tapped.
   *
   * It **opens the line** rather than repeating the write, and that is a change of
   * meaning rather than a change of target. The failed write used to be a tick, which
   * is one gesture with one obvious repeat; it is now a quantity adjustment whose
   * delta this page no longer holds, and re-sending a guessed one would move the number
   * by an amount nobody asked for a second time.
   *
   * So the notice clears and the sheet opens, where the number is on screen and can be
   * set deliberately. Tapping a failure to see what happened is the honest reading of
   * the gesture anyway.
   */
  retry(lineId: string): void {
    this._lines.dismissNote(lineId);
    this.openLine(lineId);
  }

  dismissNote(lineId: string): void {
    this._lines.dismissNote(lineId);
  }

  openSettings(): void {
    void this._openSheet(['settings']);
  }

  /** "Show more suggestions": every due line, and focus to the first one it drew. */
  showMoreDue(): void {
    const before = this.dueSection()?.rows.length ?? 0;
    this._dueExpanded.set(true);

    const next = this.dueSection()?.rows[before];
    if (next !== undefined) {
      this._focusAfterRender(`[data-due-line-id="${next.lineId}"] .add`);
    }
  }

  /**
   * A due line taken (velista `0089`, sections 2 and 6).
   *
   * The stepper's own write, from zero to the chosen amount, so the line is raised
   * exactly as a step would raise it. The write is optimistic, so the line is above
   * zero before this awaits anything. The row stays where it was and says what it
   * added, with no stepper and no button, so the page does not move under somebody who
   * is adding more. A failed write puts the quantity back and the row back as it was,
   * and says why through the polite region: the line's own row, where a stepper write
   * reports, is not drawn while it is at zero.
   *
   * Focus stays on the row, on the tap that goes to the line, and the polite region
   * says the line was added. Nothing scrolls.
   */
  async addDueLine(event: { lineId: string; quantity: number }): Promise<void> {
    const page = this.loaded();
    const line = this._lineById().get(event.lineId);
    if (page === null || !page.abilities.canDecide || line === undefined) {
      return;
    }
    const delta = event.quantity - line.quantity;
    if (delta <= 0) {
      return;
    }

    const row = this.dueSection()?.rows.find(
      (candidate) => candidate.lineId === event.lineId
    );
    const pending = this._lines.addQuantity(event.lineId, delta, {
      reportDropped: true,
    });
    if (row !== undefined) {
      this._dueAdded.update((taken) =>
        new Map(taken).set(event.lineId, { ...row, added: delta })
      );
    }

    this._focusAfterRender(`[data-due-line-id="${event.lineId}"] .body`, {
      preventScroll: true,
    });

    const outcome = await pending;
    if (outcome.state === 'failed') {
      this._dueAdded.update((taken) => {
        const next = new Map(taken);
        next.delete(event.lineId);
        return next;
      });
      this._reportPageError(outcome.error, 'lines.write');
      return;
    }

    this._announce(
      this._translator.t('list.due.added', undefined, undefined, {
        name: this._lineName(line),
      })
    );
  }

  /**
   * A taken due row was tapped: its line's row is brought to the middle of the page,
   * drawn with the ring a linked row gets, and focused.
   */
  goToDueLine(lineId: string): void {
    const column = this._column()?.nativeElement;
    const row = Array.from(
      column?.querySelectorAll<HTMLElement>('[data-line-id]') ?? []
    ).find((candidate) => candidate.dataset['lineId'] === lineId);
    if (row === undefined) {
      return;
    }

    // Optional call: `scrollIntoView` is absent in jsdom and in a server render.
    row.scrollIntoView?.({ block: 'center', behavior: 'auto' });
    row.querySelector<HTMLElement>('.row')?.focus({ preventScroll: true });
    if (this._markTimer !== null) {
      clearTimeout(this._markTimer);
    }
    this.markedLine.set(lineId);
    this._markTimer = setTimeout(() => {
      this._markTimer = null;
      this.markedLine.set(null);
    }, MARK_DURATION_MS);
  }

  /** Focus the first element matching `selector` in the column, once it is drawn. */
  private _focusAfterRender(selector: string, options?: FocusOptions): void {
    afterNextRender(
      () => {
        this._column()
          ?.nativeElement.querySelector<HTMLElement>(selector)
          ?.focus(options);
      },
      { injector: this._injector }
    );
  }

  /** A trip's head was pressed. What is open is remembered for the visit. */
  toggleTrip(key: string): void {
    this._view.toggleTrip(key);
  }

  /**
   * "Show older trips" (velista 0088, section 10). Focus stays on the button, and how
   * many trips arrived is said through the page's polite region.
   */
  async loadOlderTrips(): Promise<void> {
    const outcome = await this._trips.loadMore();
    this._announce(
      outcome.state === 'failed'
        ? this._translator.t('list.trips.olderFailed')
        : this._translator.t('list.trips.arrived', undefined, undefined, {
            count: outcome.added,
          })
    );
  }

  /** The failed first read of the trips, asked again. The lines were never blocked. */
  retryTrips(): void {
    this._trips.retry();
  }

  retryLoad(): void {
    this._errorKey.set(null);
    void this._loadLines(this.listId());
  }

  /** Where a gone page sends its reader: back to the group, with the copy for it. */
  async leave(): Promise<void> {
    await this._router.navigateByUrl(
      appPath(this._locale(), this._basePath, 'zones', this.zoneId())
    );
  }

  /**
   * Read the zone's lists, and only then let the page conclude anything from them.
   *
   * `load` on a cold cache and `refresh` on a warm one: `refresh` keeps what is on
   * screen rather than dropping the group page's rows back to a skeleton behind this
   * page, which is `ListStore`'s own distinction and the right one here too.
   */
  private async _checkStillShared(zoneId: string): Promise<void> {
    this._listsChecked.set(false);

    if (this._lists.stateOf(zoneId) === 'idle') {
      await this._lists.load(zoneId);
    } else {
      await this._lists.refresh(zoneId);
    }

    this._listsChecked.set(true);
  }

  /**
   * A group this reader cannot read, or one that does not exist, makes the list under
   * it unreadable too (velista 0156). Without this a real list under a mistyped group
   * id drew its lines read only, because the lines answered and the group did not.
   *
   * Only an uncached group counts: a refetch that fails over a cached one leaves its
   * state loaded, which is `ZoneStore`'s rule for a background reconcile.
   */
  private _afterZoneRead(zoneId: string): void {
    if (
      zoneId !== this.zoneId() ||
      this._zones.zoneState().get(zoneId) !== 'failed'
    ) {
      return;
    }
    if (listErrorEffect(this._zones.error(), 'lines.read') === 'gone') {
      this._gone.set(true);
    }
  }

  private async _loadLines(listId: string): Promise<void> {
    await this._lines.load(listId);

    const error = this._lines.errorOf(listId);
    if (error === null) {
      return;
    }

    this._reportPageError(error, 'lines.read');
  }

  /**
   * What a per row write outcome does to the page.
   *
   * `overwritten` and `failed` are drawn on the row itself and need nothing here: the
   * store holds the note and `selectListState` puts it on the view model. What this is
   * for is the case where the failure means the page is **wrong about the caller**, and
   * has to change shape rather than show a sentence.
   */
  private _afterWrite(
    outcome: LineWriteResult,
    operation: ListOperation
  ): void {
    if (outcome.state === 'failed') {
      this._applyEffect(outcome.error, operation);
    }
  }

  private _reportPageError(error: unknown, operation: ListOperation): void {
    if (this._applyEffect(error, operation)) {
      return;
    }

    const copy = listErrorKey(error, operation);

    if (operation === 'lines.read') {
      // A read keeps its key: the panel it draws has a "Try again" of its own, which
      // plan 0228 leaves alone.
      this._errorKey.set(copy.key ?? 'list.error.failed');
      this._correlationId.set(correlationIdOf(error));
      return;
    }

    this._announce(this._wordsOf(copy));
  }

  /** The words of a failure as a string, for the notice and the polite region. */
  private _wordsOf(copy: FailureCopy): string {
    return failureText(copy, (key, args) =>
      this._translator.t(key, undefined, this._locale(), args)
    );
  }

  /** Applies the structural half of a failure. True when it handled the failure. */
  private _applyEffect(error: unknown, operation: ListOperation): boolean {
    switch (listErrorEffect(error, operation)) {
      case 'gone':
        this._gone.set(true);
        return true;
      default:
        return false;
    }
  }

  /**
   * Open one of this page's sheets, named by what it is about.
   *
   * The `sheet` marker is added here rather than by the five callers, which is the
   * same argument the route table makes for adding it in `sheet()`: a rule that has to
   * be remembered five times is a rule that will be missed once.
   */
  private _openSheet(
    path: readonly string[],
    state?: Readonly<Record<string, unknown>>
  ): Promise<boolean> {
    return this._router.navigate(sheetSegments(...path), {
      relativeTo: this._route,
      // An open search stays open under the sheet, so closing the sheet comes back
      // to it (velista `0109`).
      queryParams: this._search.kept(this._route),
      ...(state === undefined ? {} : { state }),
    });
  }
}

/**
 * How long the row a chat link pointed at stays marked.
 *
 * Long enough to be found by somebody who looks up slowly, and short enough that it
 * does not read as a state of the line: the mark says "this is the one you asked
 * about", and a ring that stayed would start saying something about the item itself.
 */
const MARK_DURATION_MS = 4000;

/**
 * The words above a list shown one category at a time: this app's own for "No
 * category", and the catalog's name for every other (velista `0118`). A union rather
 * than a string, for the reason the basket's section heading gives: nothing may have
 * to guess whether a category somebody named is a translation key.
 */
type ListCategoryHeading =
  | { readonly kind: 'key'; readonly key: string }
  | { readonly kind: 'text'; readonly text: string };

/** The set with the id in it or out of it, the same set when nothing changes. */
function withMember(
  ids: ReadonlySet<string>,
  id: string,
  on: boolean
): ReadonlySet<string> {
  if (ids.has(id) === on) {
    return ids;
  }
  const next = new Set(ids);
  if (on) {
    next.add(id);
  } else {
    next.delete(id);
  }
  return next;
}

/**
 * The change a dropped note names, in the line's unit: "+250 g", not "+250"
 * (velista `0182`). An entry written before the unit rode along, or with one this
 * build cannot read, keeps the bare number it was written with.
 */
function droppedDelta(
  args: Readonly<Record<string, string>>,
  locale: string
): string {
  const written = args['delta'] ?? '';
  const unit = LINE_UNITS.find((one) => one === args['unit']);
  const delta = Number(written);
  return unit === undefined || !Number.isInteger(delta) || delta === 0
    ? written
    : formatQuantityChange(delta, unit, locale);
}
