import { CdkOverlayOrigin } from '@angular/cdk/overlay';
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
  BasketChangeStore,
  BasketListStore,
  BasketStore,
  BasketViewStore,
  CategoryStore,
  ChangeLandingStore,
  GatewayError,
  GroupMembers,
  ItemNames,
  keepsShopMap,
  ListRowsStore,
  MemberNames,
  SessionStore,
  ShopDetailStore,
  ShopSectionsStore,
  toAddChoice,
  toAddChoiceProblem,
  toAddUnitRefusal,
} from '@portfolio/velista/data-access';
import {
  type AbsorbedExtra,
  ADD_CHOICE_STEP_FRESH,
  type AddChoice,
  addChoiceName,
  addChoiceProblemCopy,
  addChoiceRows,
  addChoiceStep,
  addChoiceStepLeft,
  addChoiceStepRefused,
  addChoiceStepSent,
  type AddChoiceStepState,
  type AddLineOptions,
  addUnitRefusalKey,
  APP_BASE_PATH,
  type BasketParticipant,
  type BasketPriceScope,
  type BasketProduct,
  type BasketProgressSentence,
  basketRowAsk,
  type BasketRow as BasketRowModel,
  basketRowPick,
  basketRowProduct,
  type BasketViewSection,
  type BasketViewState,
  catalogName,
  type CatalogSuggestion,
  categoryName,
  cheaperForLineInGroup,
  countableBasketRows,
  type FailureCopy,
  failureText,
  inLocale,
  isLinkVisitor,
  lineMemberOf,
  type LineUnit,
  LINK_VISIT_HOURS,
  productSuggestions,
  selectBasketSurface,
  SUGGEST_DEBOUNCE_MS,
  SUGGEST_MIN_CHARS,
  VISIT_WARNING_MINUTES,
  withRetryWords,
} from '@portfolio/velista/models';
import {
  AppHistory,
  appPath,
  BrowserFacade,
  ColumnScroll,
  formatAmount,
  ListSearchNavigation,
  PageReturn,
  PIECE_ASKED_STATE,
  productPagePath,
  type QuantityRun,
  quantityRuns,
  rowInView,
  searchOpenOf,
  sheetSegments,
  shopMapPath,
  StorageKeys,
  visitNoticeKey,
} from '@portfolio/velista/platform';
import {
  AnchoredPopover,
  type AnchoredPopoverClose,
  type AnchoredPopoverSide,
  BasketIcon,
  BasketTotalNumber,
  type ChainLogoView,
  ChangesBanner,
  ChipRow,
  type ChipRowItem,
  DragReleasesField,
  EllipsisIcon,
  ExtraAskHost,
  ExtraAskPopover,
  type ExtraCountOutcome,
  FailureMessage,
  InfoIcon,
  LineComposer,
  type LineComposerSubmit,
  ListPicker,
  type ListPickerChoice,
  type ListPickerRow,
  ListTools,
  MapIcon,
  NoPricesNote,
  OfflineIcon,
  PageHeader,
  PageHeaderAction,
  productBrandSizeText,
  ShareIcon,
  type SuggestionChoice,
  type SuggestionHolding,
  type SuggestionHoldingChange,
  SuggestionList,
  TOOK_DURATION_MS,
  ViewPicker,
  VisitNotice,
} from '@portfolio/velista/ui';
import {
  basketCountOutcome,
  basketErrorKey,
  type BasketOperation,
  withCount,
} from '../basket-error-copy';
import {
  basketRowName,
  type DrawnRowRef,
  listPickerRows,
  listsSentence,
  participantInitials,
  rowCategoryText,
  type RowNamesake,
  rowNamesakes,
  visitTime,
} from '../basket-labels';
import { basketLineStep, unreadLineProducts } from '../basket-line-step';
import { basketDoors, basketMenuEntries, hasFinishSheet } from '../basket-menu';
import { basketPath, SHOP_ASK_SEGMENTS } from '../basket-paths';
import { BasketRow } from '../basket-row/basket-row';
import {
  basketGroupScope,
  changeableLineIds,
} from '../change-sheet/change-targets';
import { HeldBuy } from '../held-buy';
import { RowJump } from '../row-jump';
import { ChangeAcknowledger } from './change-acknowledger';
import { ExtraAskHandoff } from './extra-ask-handoff';
import { SeenTarget } from './seen-target';

/**
 * The longest wait `setTimeout` can actually hold.
 *
 * The delay is a signed 32 bit integer, so anything past about twenty five days
 * overflows and the callback runs **immediately** instead of never. That is the
 * failure worth guarding: an expiry further off than this is not a visit at all,
 * and a timer that fired at once would draw "your time is ending" over a basket
 * with weeks left on it.
 */
const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * How long the polite region stays empty before a sentence it already holds is said
 * again, as on the list page. Long enough for a screen reader to see the region
 * change, short enough to read as the answer to the press.
 */
const REPEAT_SAY_GAP_MS = 150;

/**
 * The longest a handed over question waits for the search an add closed to pop its
 * entry (velista `0208`, target state 19).
 */
const SEARCH_SETTLE_MS = 2000;

/**
 * A flag set as the context it is called in starts going away, as on the line page.
 * Hooks run in the order they were registered, so a caller registers it before any
 * hook that must read it.
 */
function destroyingFlag(): { readonly destroying: boolean } {
  const flag = { destroying: false };
  inject(DestroyRef).onDestroy(() => {
    flag.destroying = true;
  });
  return flag;
}

/**
 * What the basket showed when somebody left it for another page, handed back when
 * they come back to it (`PageReturn`).
 */
interface BasketPageReturn {
  readonly view: BasketViewState;
  /** The words in the field, put back only onto an entry whose search is open. */
  readonly words: string;
  readonly scrollTop: number;
}

/** One basket's place. The caller's own is `live`, since its URL holds no id. */
function basketReturnKey(live: boolean, id: string): string {
  return `basket:${live ? 'live' : id}`;
}

/** The namesakes of a row that has none. */
const NO_NAMESAKES: readonly RowNamesake[] = [];

/** The scopes of a basket not read yet. */
const NO_SCOPES: ReadonlyMap<string, BasketPriceScope> = new Map();

/**
 * The basket: a list of lines with quantities, which whoever is holding the
 * phone works through (plan 0044, section 4).
 *
 * ## Three readers, one screen, differing by absence
 *
 * The owner, a registered participant who passes the all or nothing rule, and a
 * guest all get this component. What differs is what is **not drawn**:
 *
 * | | owner | passes the rule | guest |
 * | --- | --- | --- | --- |
 * | lines, quantities, outstanding | yes | yes | yes |
 * | settle, partial submit, swap the product | yes | yes | yes |
 * | the composer, and the catalog behind it | yes | yes | yes |
 * | which list a line came from | yes | yes | no |
 * | the allocation sheet | yes | yes | no |
 * | another participant's device and join time | yes | yes | no |
 * | the share control | yes | no | no |
 *
 * `0030` settled this for the list page and it holds here: **a control you may
 * not use is not drawn**, never disabled. Most of it needs no branch at all,
 * because the server omits the data: a guest's line has no `origins` key, so the
 * row's "from" caption has nothing to render and the rule enforces itself.
 *
 * The two things that do branch are the share control, which is the owner's
 * alone, and the allocation pane, which the settle sheet draws on
 * the lists it was served. Both are also refused server side, so a template
 * mistake is a
 * cosmetic bug rather than a disclosure.
 *
 * **The composer is the one row of that table with no reader-shaped condition on
 * it at all** (plan 0053, section 2), and that is worth stating rather than
 * inferring from a missing `@if`. The list page draws its field from certainty,
 * because `myPermissions` arrives with the list; here a line added has no target
 * list, so it changes nothing shared and there is no permission to read. What it
 * does branch on is the basket: a finished one takes no lines, so it draws no
 * field.
 *
 * ## No back arrow for a guest
 *
 * There is nowhere back to go: they arrived on a link and this is the whole app
 * to them. The owner gets one, to the history, and a registered participant gets
 * one to the dashboard.
 *
 * ## Coming back to it
 *
 * The screen refetches when the app is resumed (`0035`), which is the moment a
 * shopper's phone is most likely to be behind somebody else's. Since `0048` it is
 * also live: `BasketSocket` holds a participant authenticated connection to this
 * one basket, which is the connection a guest can open because it does not need an
 * account. When it will not open the screen still works and **says so**, because a
 * basket that is quietly not updating is indistinguishable from a shop where
 * nobody is doing anything.
 */
@Component({
  selector: 'lib-basket-page',
  imports: [
    FailureMessage,
    AnchoredPopover,
    BasketIcon,
    BasketRow,
    BasketTotalNumber,
    CdkOverlayOrigin,
    ChangesBanner,
    ChipRow,
    DragReleasesField,
    EllipsisIcon,
    ExtraAskPopover,
    SeenTarget,
    InfoIcon,
    LineComposer,
    ListPicker,
    ListTools,
    MapIcon,
    NoPricesNote,
    OfflineIcon,
    PageHeader,
    PageHeaderAction,
    RokuTranslatorPipe,
    RouterOutlet,
    ShareIcon,
    SuggestionList,
    ViewPicker,
    VisitNotice,
  ],
  templateUrl: './basket-page.html',
  styleUrl: './basket-page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // On the **component** and not on the route, which is the whole of velista
  // `0093` section 7's placement rule: a route injector is never destroyed, so
  // an acknowledger provided there would outlive this page with a dwell timer
  // running and a set of rows that are not on screen any more. Provided here it
  // dies with the page, and its `DestroyRef` really fires.
  //
  // `BasketChangeStore` is **not** here. It is on the route beside
  // `BasketStore`, because the changes sheet is a child route that is
  // constructed and destroyed while this page stays.
  // `HeldBuy` here, for `ChangeAcknowledger`'s reason: the sheets that hold and
  // release a buy are drawn in this page's outlet (velista `0141`).
  // The question about the extra already bought (velista `0208`, target states 18
  // and 19) here for the same reason: it goes with the page, and the handoff to
  // the row's "Lists and amounts" reaches that sheet, drawn in this page's outlet.
  providers: [
    ChangeAcknowledger,
    HeldBuy,
    RowJump,
    ExtraAskHost,
    ExtraAskHandoff,
  ],
})
export class BasketPage {
  private readonly _store = inject(BasketStore);
  private readonly _groupMembers = inject(GroupMembers);
  private readonly _names = inject(MemberNames);
  private readonly _extraHost = inject(ExtraAskHost);
  private readonly _handoff = inject(ExtraAskHandoff);
  private readonly _history = inject(AppHistory);
  private readonly _landings = inject(ChangeLandingStore);
  /** The page went: an answer that comes after it asks nothing (velista `0208`). */
  private _gone = false;
  /**
   * The page is being destroyed: a write its card runs flush now is a teardown
   * write, and a teardown write never reports the extra (velista `0208`). Set by
   * a destroy callback registered before the runs, so it is true when they flush.
   */
  private readonly _teardown = destroyingFlag();
  /**
   * What this screen is showing of the basket, as opposed to what is in it.
   *
   * Route provided beside {@link BasketStore}, so the sheets `0075` and `0078` add
   * reach the same instance the page reads. See the class comment there.
   */
  private readonly _view = inject(BasketViewStore);

  /**
   * What changed on the covered lists, for the banner and for the sheet over
   * this page (velista `0093`).
   *
   * Route provided beside {@link BasketStore}, so the sheet reaches the same
   * instance this page reads. Injected here although the page draws none of the
   * entries: the page is what lets it go, because a route provider's own
   * `DestroyRef` never fires.
   */
  private readonly _changes = inject(BasketChangeStore);

  private readonly _router = inject(Router);
  private readonly _route = inject(ActivatedRoute);
  private readonly _translator = inject(RokuTranslatorService);
  private readonly _locale = inject(RokuLocaleStore).locale;
  private readonly _basePath = inject(APP_BASE_PATH);
  /** For the one thing this page remembers per device: a dismissed notice. */
  private readonly _browser = inject(BrowserFacade);

  /**
   * The account, for the one name the basket does not carry: the owner's own.
   *
   * Null for a guest, who has no account and whose own row the server does name.
   */
  private readonly _session = inject(SessionStore);
  /**
   * The owner's own surface, for the one write this screen makes that is not a
   * participant's: finishing the trip, and taking it back (velista `0057`).
   *
   * Injected for every reader, guests included, and that costs nothing: the store is
   * app scoped and already constructed by the dashboard, and nothing here calls it
   * unless the control that reaches it was drawn, which is the owner's alone.
   */
  private readonly _generated = inject(BasketListStore);

  /**
   * Which basket this page was opened for (velista `0091`, section 2.4).
   *
   * `data.basket` is the route saying "the caller's own", which is the only thing
   * the URL cannot: `shopping-lists/live` carries no id, because the id differs
   * for every reader and the server hands it back on the first read. Everything
   * else is a basket named by its id, which is every arrival on a link and every
   * basket somebody else shared.
   */
  private readonly _live = this._route.snapshot.data['basket'] === 'live';

  /**
   * The id in the URL. Not `readonly`, because the router keeps this page when one
   * basket's address is replaced by another's: see {@link _followBasket}.
   */
  private _id = this._route.snapshot.paramMap.get('basketId') ?? '';

  private readonly _returns = inject(PageReturn);

  /**
   * What this basket showed when it was left, when this arrival is a return to it:
   * the back button from the product picker or a product's page. Null on a fresh
   * visit, which starts unsearched and at the top (`0076`, section 4.7).
   */
  private readonly _back = this._returns.recall<BasketPageReturn>(
    basketReturnKey(this._live, this._id)
  );

  /** The column's scroll, read as it moves and put back on a return. */
  private readonly _scroll = new ColumnScroll(this._back?.scrollTop ?? null);

  /**
   * What this reader may reach from here, which the menu sheet over this page asks
   * too (velista `0130`, section 6.1). One answer, built from the store both hold.
   */
  private readonly _doors = basketDoors(this._store);

  /** The shop reads behind the Map button (velista `0121`, target 5). */
  private readonly _shopDetails = inject(ShopDetailStore);
  private readonly _shopSections = inject(ShopSectionsStore);

  /**
   * The shop whose map the head offers, or null (velista `0121`, target 5): the
   * basket is read at one shop and that shop has a map.
   *
   * Only for a reader with an account, because the shop read takes one. A guest on
   * a shared basket keeps the basket as it was.
   *
   * **Also when the shop could not be read but this device keeps its map** (target
   * 6). In a shop with no signal the read fails after a reload, and the kept map is
   * exactly what the button exists to open there. A read that answers decides.
   */
  protected readonly mapShop = computed<{
    readonly id: string;
    readonly name: string;
  } | null>(() => {
    const shop = this._view.shopAt();
    if (shop === null || !this.canOpenHistory()) {
      return null;
    }
    const read = this._shopDetails.read(shop.id);
    const offered =
      read.kind === 'shop'
        ? read.shop.hasMap
        : read.kind === 'failed' &&
          keepsShopMap(
            this._browser.readStorage(StorageKeys.shopMap),
            shop.id,
            Date.now()
          );
    if (!offered) {
      return null;
    }
    const locale = this._locale();
    const label = shop.label === null ? null : catalogName(shop.label, locale);
    return {
      id: shop.id,
      name: label ?? catalogName(shop.chain, locale),
    };
  });

  /**
   * The name of the section a row is found in, under its product (velista
   * `0121`, target 5), or null. Drawn while the Map button is, so the rows name
   * what the map's sections are called, and not while the basket is grouped by
   * aisle, whose headings already say it.
   */
  protected rowSection(row: BasketRowModel): string | null {
    const shop = this.mapShop();
    if (shop === null || this._view.drawnByAisle()) {
      return null;
    }
    const sections = this._shopSections.sectionsOf(shop.id) ?? [];
    const ids = basketRowPick(row, this.products())?.sectionIds ?? [];
    const section = sections.find((one) => ids.includes(one.id));
    return section === undefined
      ? null
      : catalogName(section.name, this._locale());
  }

  /** The map of the shop the basket is read at, counting from this basket. */
  protected openMap(): void {
    const shop = this.mapShop();
    if (shop === null) {
      return;
    }
    void this._router.navigateByUrl(
      shopMapPath(
        this._locale(),
        this._basePath,
        shop.id,
        this._live ? 'live' : this._id
      )
    );
  }

  protected readonly state = this._store.state;
  protected readonly rows = this._store.rows;

  /**
   * The rows every count on this page is over (velista `0093`, section 4).
   *
   * One selector, so the tools bar's pair and the chip row's pair cannot answer
   * "how many rows are there" differently the day a `REMOVED` row arrives. It
   * never touches the progress sentence, which is the server's numbers and is
   * never recounted here.
   */
  protected readonly countableRows = computed(() =>
    countableBasketRows(this.rows())
  );

  /**
   * How many changes are new to this viewer, straight off the read.
   *
   * Zero draws no banner, and it reaches zero because a basket read said so:
   * this page never decrements it and never hides the banner after a tap
   * (velista `0093`, section 5).
   */
  protected readonly unseenChanges = computed(
    () => this._store.basket()?.unseenChangeCount ?? 0
  );
  protected readonly progress = this._store.progress;

  /**
   * Everything this page draws differently for a `LIVE` basket (velista `0091`,
   * section 3).
   *
   * **One computed, and the template asks it rather than asking `kind`.** There
   * is one basket page: the two kinds differ in a heading, a sentence, four
   * absent controls and two words of an empty state, and a `@if (live)` at each
   * of those places is how the second screen gets built by accident.
   *
   * Null before the first answer, where nothing below the header is drawn
   * anyway; the header's own two controls read it with a fallback that draws
   * neither, because a share control over a basket that has not loaded is a
   * control for a thing nobody can name yet.
   */
  protected readonly surface = computed(() => {
    const basket = this._store.basket();
    // The rows and the counts the store draws, which a choice held on this
    // device can have grouped differently from the read (velista `0140`).
    return basket === null
      ? null
      : selectBasketSurface(
          {
            ...basket,
            rows: this._store.rows(),
            progress: this._store.progress(),
            pending: this._store.pending(),
          },
          basket.me
        );
  });
  protected readonly busyRows = this._store.busyRows;
  protected readonly participantsById = this._store.participantsById;
  /** The covered lists this reader was served, for the "from" caption on a row. */
  protected readonly lists = this._store.lists;

  /** Only the owner is offered the share control, and only they can use it. */
  protected readonly isOwner = computed(
    () => this._store.me()?.kind === 'OWNER'
  );

  /**
   * Whether this reader has a history (velista `0111`): the owner, and a registered
   * member of a shared basket. A guest has none, because it needs an account, and
   * they arrived on a link that makes this screen the whole app.
   *
   * No basket page goes back: the bottom bar is the way out, and the history is the
   * way to another basket. The way to it is a row of the menu since velista `0130`;
   * what still reads this here is the map, which needs an account for the same
   * reason.
   */
  protected readonly canOpenHistory = this._doors.canOpenHistory;

  /**
   * Whether the trip is over, which is what takes every control off this screen
   * (plan 0057, section 6).
   *
   * The screen still reads. It is the receipt for a trip somebody took, and the most
   * likely reason to open one is to see what was bought, so every line, every
   * settlement, the people, the history, the share sheet and the link are all still
   * here. What goes is everything that would change it, absent rather than disabled
   * per `0030`: the settle control on a row, the amount cell, the composer, the product
   * swap, the units sheet and the send sheet.
   */
  protected readonly finished = this._store.finished;

  /**
   * Whether the header draws the menu button (velista `0130`, section 6.1): only
   * when the menu would hold a row. People, the history, composing a new list and
   * finishing live there, each under the condition its own button had, and a menu
   * that opens onto nothing is a control that does nothing.
   */
  protected readonly hasMenu = computed(
    () => basketMenuEntries(this._doors, hasFinishSheet(this._route)).length > 0
  );

  /**
   * How this device draws the rows of a zone list (velista `0202`). The basket draws
   * none, and offers the choice from its tools row and its menu, so a person who
   * shops from here can set it.
   */
  protected readonly listRows = inject(ListRowsStore);

  /**
   * Whether to ask "all done?", which is **all** the last settle does (section 4).
   *
   * Settling the last line is not a status change and finishes nothing. The server
   * does not do it (luna `0059`, section 1.1) and this screen does not pretend it
   * did: it asks, and a prompt is one tap for the person who is done and nothing at
   * all for the person who is not. The most common thing that happens after the last
   * line is settled is remembering milk, and a screen that had closed itself would
   * have to be reopened by somebody standing in a dairy aisle.
   *
   * Only where there were lines to settle, so a basket that arrived empty does not
   * congratulate anybody, and only for the reader who could act on it.
   */
  protected readonly allSettled = computed(
    () => this.surface()?.allDone === true
  );

  /**
   * The sentence above the rows, which is a different sentence per kind
   * (velista `0091`, section 4).
   *
   * A `GENERATED` basket counts a trip that ends. A `LIVE` one says what is left
   * first, because "3 of 40 got" on a basket that is never finished is true and
   * reads as a failure. Which of the four it is belongs to the model, and the
   * fallback below is only ever read before the first answer, where the row that
   * draws it is not on screen.
   */
  protected readonly progressLine = computed<BasketProgressSentence>(
    () =>
      this.surface()?.progress ?? {
        key: 'basket.progress',
        args: { done: 0, total: 0 },
        unavailable: 0,
      }
  );

  /** What an empty basket says, which is about what put lines in it. */
  protected readonly emptyTitle = computed(
    () => this.surface()?.emptyTitleKey ?? 'basket.empty'
  );

  protected readonly emptyBody = computed(
    () => this.surface()?.emptyBodyKey ?? 'basket.emptyHint'
  );

  /**
   * Whether the finished banner is drawn at all.
   *
   * Separate from {@link finished}, which also takes the controls off every row:
   * a `LIVE` basket is never finished, so the two happen to agree today, and
   * they are two questions and are asked separately.
   */
  protected readonly finishedBanner = computed(
    () => this.surface()?.finishedBanner === true
  );

  /** Whether the reader is offered the share sheet. The owner, on both kinds. */
  protected readonly canShare = computed(() => this.surface()?.share === true);

  /** Whether a finish or a reopen is in flight, so the banner's control can wait. */
  private readonly _statusBusy = signal(false);

  protected readonly statusBusy = this._statusBusy.asReadonly();

  /**
   * Why the last reopen did not land, or null, said on the banner it was pressed from.
   *
   * On the banner rather than as a toast, which is `0012` section 3.3's rule: the
   * control is still there, the sentence belongs beside it, and the basket is still
   * the finished one it was.
   */
  private readonly _reopenFailure = signal<FailureCopy | null>(null);

  protected readonly reopenFailure = this._reopenFailure.asReadonly();

  /** The reader's own participant id, so their own edits can be named. */
  protected readonly meId = computed(() => this._store.me()?.id ?? null);

  /**
   * The reader's own account name, handed down to every row.
   *
   * Read once here rather than in {@link BasketRow}, which is constructed once per
   * line: the page already holds the session, and the caption on a line the reader
   * settled themselves is the one thing on the row the basket alone cannot name.
   */
  protected readonly ownName = computed(() => this._session.username());

  protected readonly products = this._store.products;

  /**
   * What to call this basket.
   *
   * Null on the wire is not missing: an unnamed basket is displayed as its
   * generation date, and core does not know the reader's locale so it never
   * stores one. `0045` owns the same-day disambiguation for the history listing;
   * a single basket on its own screen needs no number, so this is the plain date.
   */
  protected readonly title = computed(() => {
    const basket = this._store.basket();
    if (basket === null) {
      return this._translator.t('basket.title', undefined, this._locale());
    }

    // The permanent basket has no name to give and never will, so its heading is
    // words this app owns: "Everything to buy", or whose everything it is
    // (velista `0091`, section 3). The surface decides which, because deciding it
    // here would be the second place that reads `kind`.
    const title = this.surface()?.title;
    if (title !== undefined && title.kind === 'key') {
      return this._translator.t(
        title.key,
        undefined,
        this._locale(),
        title.args
      );
    }

    if (basket.name !== null && basket.name !== '') {
      return basket.name;
    }
    const at = basket.createdAt;
    if (at === null) {
      return this._translator.t('basket.unnamed', undefined, this._locale());
    }
    try {
      // `Intl` rather than `DatePipe`, which is this library's convention: the
      // pipe needs `registerLocaleData` per locale and a `LOCALE_ID` this app
      // does not set, because the language is runtime state rather than the
      // shell's build time locale.
      return new Intl.DateTimeFormat(this._locale(), {
        dateStyle: 'medium',
      }).format(at);
    } catch {
      // An unrecognised tag, which `Intl` throws a `RangeError` for. A basket
      // titled by its ISO date is ugly; one with no title at all is worse.
      return at.toISOString().slice(0, 10);
    }
  });

  /**
   * Whether the basket is live, so the screen can say when it is not (`0048`).
   *
   * A live basket and a refetching one look identical while nobody else is
   * shopping, and completely different the moment somebody is.
   */
  protected readonly live = this._store.live;

  /** Whether this participant has been removed while the phone was in their hand. */
  protected readonly revoked = this._store.revoked;

  // --- The visit, while it runs and after it ends (velista `0094`) -----------

  /**
   * Whether this reader is on the basket with the link, and until when.
   *
   * Null for the owner and for anybody the owner added by name, which is most
   * readers on most screens: nothing below is drawn for them at all.
   */
  private readonly _visit = computed<Date | null>(() => {
    const me = this._store.me();
    return me !== null && isLinkVisitor(me) ? me.expiresAt : null;
  });

  /**
   * Whether the arrival notice has been dismissed on this device, for this
   * basket.
   *
   * A signal mirroring `sessionStorage` rather than reading it in the computed,
   * because a read there would not re-run when the value is written. It is a
   * **convenience and never a rule**: storage that is blocked, cleared or
   * simply empty means the notice is drawn again, which costs a sentence
   * somebody has already read.
   */
  private readonly _visitDismissed = signal(false);

  /**
   * Whether the end is near enough to insist on (section 5).
   *
   * A signal rather than a computed over the clock, because there is no signal
   * for "time passed": a computed reading `Date.now()` is recomputed only when
   * something else it reads moves, so a basket nobody touches would cross the
   * threshold silently. {@link _armWarning} is what moves it.
   */
  private readonly _visitEnding = signal(false);

  /**
   * The timer that moves {@link _visitEnding}, held so it can be cleared.
   *
   * **Owned by this component**, which is the whole reason it lives here rather
   * than in the store: a route provider's `DestroyRef` never fires in this app,
   * and a timer set in one would outlive the screen it belongs to. A component
   * is destroyed for certain.
   */
  private _warningAt: ReturnType<typeof setTimeout> | null = null;

  /**
   * The owner's name, for the half of the sentence that says whom to ask.
   *
   * Null when the basket carries no name for them, which is a basket generated
   * before luna `0054` backfilled usernames. The nameless form of each sentence
   * exists for exactly that, rather than printing "Ask Owner".
   */
  private readonly _ownerName = computed<string | null>(() => {
    const owner = this._store
      .participants()
      .find((person: BasketParticipant) => person.kind === 'OWNER');
    const name = owner?.username?.trim() || owner?.displayName?.trim();
    return name === undefined || name === '' ? null : name;
  });

  /**
   * The notice under the header while a visit is running, or null.
   *
   * Four sentences and one component. An account holder is told whom to ask,
   * because being added by name is what would keep them; a guest is told the
   * time and nothing else, because keeping it takes an account and **rule C2 is
   * that a guest is never shown register**. The warning is the same sentence
   * one shape on, and it carries no dismiss label, which is what makes it
   * insistent.
   */
  protected readonly visitNotice = computed<{
    readonly text: string;
    readonly dismissLabel: string | null;
  } | null>(() => {
    // F6.7: "you are on this list until" says nothing true over a state block or
    // a finished trip, and sat above "no longer on this list" (velista `0154`).
    // The socket's latch says that while the state is still `ready`.
    if (this.state() !== 'ready' || this.finished() || this.revoked()) {
      return null;
    }

    const endsAt = this._visit();
    if (endsAt === null) {
      return null;
    }

    const ending = this._visitEnding();
    if (!ending && this._visitDismissed()) {
      return null;
    }

    const locale = this._locale();
    const time = visitTime(endsAt, this._translator, locale);
    const name = this._ownerName();
    const guest = this._store.me()?.kind === 'GUEST';

    const key = ending
      ? 'basket.visit.ending'
      : guest
        ? 'basket.visit.guest'
        : name === null
          ? 'basket.visit.accountNameless'
          : 'basket.visit.account';

    return {
      text: this._translator.t(key, undefined, locale, {
        time,
        ...(name === null ? {} : { name }),
      }),
      // The warning cannot be dismissed. It is the last thing said before
      // somebody loses the basket they are shopping from.
      dismissLabel: ending
        ? null
        : this._translator.t('basket.visit.dismiss', undefined, locale),
    };
  });

  /**
   * Which sentence the ended state says (section 5).
   *
   * `REMOVED` and `UNKNOWN` share one, which is the reason `UNKNOWN` exists: a
   * refusal that named no cause draws the ordinary one rather than claiming a
   * visit ran out. `EXPIRED` splits again on whether the reader has an account,
   * because only an account can be added by name, and offering that to a guest
   * would be rule C2's invitation by another route.
   */
  protected readonly endedNotice = computed<{
    readonly titleKey: string;
    readonly bodyKey: string;
    readonly args: Readonly<Record<string, string | undefined>>;
  }>(() => {
    const removed = {
      titleKey: 'basket.revoked.title',
      bodyKey: 'basket.revoked.body',
      args: {},
    };

    if (this._store.accessEnded() !== 'EXPIRED') {
      return removed;
    }

    if (this._store.me()?.kind === 'GUEST') {
      return {
        titleKey: 'basket.ended.title',
        bodyKey: 'basket.ended.bodyGuest',
        args: {},
      };
    }

    const name = this._ownerName();
    return {
      titleKey: 'basket.ended.title',
      bodyKey:
        name === null
          ? 'basket.ended.bodyAccountNameless'
          : 'basket.ended.bodyAccount',
      args: name === null ? {} : { name },
    };
  });

  /** How long a link lasts, for the sentences that name the number. */
  protected readonly visitHours = LINK_VISIT_HOURS;

  /** Forget the arrival notice for this basket, on this device only. */
  protected dismissVisit(): void {
    this._visitDismissed.set(true);
    const key = this._visitNoticeKey();
    if (key !== null) {
      this._browser.writeSessionStorage(key, '1');
    }
  }

  /**
   * Where this basket's dismissal is remembered, or null before the id is
   * known.
   *
   * Per basket rather than one key for the app: somebody shopping two shared
   * baskets in a week has two visits, and dismissing one says nothing about the
   * other.
   */
  private _visitNoticeKey(): string | null {
    const id = this._store.basket()?.id ?? null;
    return id === null ? null : visitNoticeKey(id);
  }

  /**
   * Set the one timer that turns the warning on, and clear any earlier one.
   *
   * Recomputed on every basket read, because an expiry moves: keeping somebody
   * clears it entirely, and rejoining pushes it out. A moment already past arms
   * nothing and sets the flag, and a moment further off than a timer can hold
   * is left alone rather than firing immediately, which is what a naive
   * `setTimeout` of more than about twenty five days does.
   */
  private _armWarning(endsAt: Date | null): void {
    this._clearWarning();

    if (endsAt === null) {
      this._visitEnding.set(false);
      return;
    }

    const warnAt = endsAt.getTime() - VISIT_WARNING_MINUTES * 60 * 1000;
    const wait = warnAt - Date.now();
    if (wait <= 0) {
      this._visitEnding.set(true);
      return;
    }

    this._visitEnding.set(false);
    if (wait > MAX_TIMEOUT_MS) {
      return;
    }
    this._warningAt = setTimeout(() => {
      this._warningAt = null;
      this._visitEnding.set(true);
    }, wait);
  }

  private _clearWarning(): void {
    if (this._warningAt !== null) {
      clearTimeout(this._warningAt);
      this._warningAt = null;
    }
  }

  /**
   * What the last move of a row's number came to, for the live region.
   *
   * **One region for the whole basket**, which is the same choice the composer's
   * announcement makes and for the same reason: a polite region reads whatever the
   * node last held, so four people working one list collapse into one sentence
   * instead of talking over each other for the length of a trip.
   */
  protected readonly outstandingSaid = signal('');

  /**
   * The one refusal a row is still showing, and which row it belongs to.
   *
   * One at a time across the whole screen. A sentence about a race is worth reading
   * for as long as the number it corrects is on screen and no longer: it is cleared
   * the moment any row starts another move.
   */
  private readonly _notice = signal<{
    readonly rowKey: string;
    readonly key: string;
    /** The server's own sentence, drawn in place of the key (plan 0228). */
    readonly text?: string | null;
    readonly count: number;
  } | null>(null);

  /** The notice for this row, or null. Identity is stable, so the row is not redrawn. */
  protected noticeFor(row: BasketRowModel): {
    readonly key: string;
    readonly text?: string | null;
    readonly count: number;
  } | null {
    const notice = this._notice();
    return notice !== null && notice.rowKey === row.rowKey ? notice : null;
  }

  /**
   * The faces along the top: **who has this basket open right now**.
   *
   * `0048` section 4 is the change. This used to be built from the participant
   * list, which answers a different question — who has ever joined — and the two
   * diverge exactly when it matters, which is after a trip, when everybody has
   * gone home and the basket still claims a crowd. The mock says "4 here now";
   * the participant list said something closer to "4 have a link".
   *
   * **No sentence.** "Three anonymous users are shopping with you" was considered
   * and dropped for being a paragraph where a row does the job, and the word
   * anonymous appears nowhere in this product: they are guests (section 5.1).
   *
   * The initials come from {@link participantInitials} rather than from two sliced
   * characters of the label, which is what drew the same bubble for everybody: an
   * unnamed owner and every unnamed guest all resolved to a word beginning "Gu".
   * The reader's own account name is handed in because core keeps none for an
   * owner, so their own face is the one the basket alone cannot name.
   *
   * **Named from the participant row where there is one.** A presence entry carries no
   * username, so a face built from the entry alone fell through to the role word and
   * drew `O` or `M`, while the people sheet, built from participants, drew the
   * username's letter for the same person.
   */
  protected readonly faces = computed(() => {
    const meId = this.meId();
    const ownName = this._session.username();
    const participants = new Map(
      this._store.participants().map((person) => [person.id, person])
    );

    // Nothing at all on a basket with no presence room (backend `0130`, section
    // 7). The signal is empty for one anyway, and this says so on purpose: an
    // empty row and a row that must not be drawn are two different facts, and
    // the day a `LIVE` basket gains presence this is the line to delete.
    if (this.surface()?.presence !== true) {
      return [];
    }

    return this._store
      .present()
      .slice(0, 3)
      .map((entry) => {
        const person = participants.get(entry.participantId) ?? entry;
        return {
          id: entry.participantId,
          initials: participantInitials(
            person,
            this._translator,
            this._locale(),
            { ownName: entry.participantId === meId ? ownName : null }
          ),
          isGuest: person.kind === 'GUEST',
        };
      });
  });

  /** The overflow count, collapsing into a stacked chip like the price display. */
  protected readonly overflow = computed(() =>
    Math.max(0, this._store.present().length - 3)
  );

  constructor() {
    // A held buy outlives the sheet that pressed it, so a refusal is said here, on
    // the row (velista `0141`).
    this._held.reportTo((rowKey) => this._reportSettle(rowKey));

    // Whether the shop the basket is read at has a map, read once per shop per
    // session, so the Map button can appear (velista `0121`, target 5).
    effect(() => {
      const shop = this._view.shopAt();
      if (shop !== null && this.canOpenHistory()) {
        untracked(() => void this._shopDetails.ensure(shop.id));
      }
    });

    /**
     * The basket, and then what this device remembers about how to draw it
     * (`0076`, section 3).
     *
     * After the load and not beside it, because the two things the remembered
     * record is checked against — the basket's price scopes and the lists it drew
     * from — arrive with the basket. Once, here, rather than watched: a value whose
     * date passes while the shopper is standing in an aisle must not move the rows
     * in front of them.
     */
    const back = this._back;
    void (
      this._live ? this._store.openLive() : this._store.open(this._id)
    ).then(() => {
      this._view.restore();
      // A return to this basket comes back to what it showed (`PageReturn`).
      if (back !== null) {
        this._view.resume(back.view);
      }
    });

    // The words go back at once, before any effect runs, so the search entry's
    // effect finds them on `?search=1` rather than taking the entry off for an
    // empty field. The field itself is drawn once the basket is ready.
    if (back !== null && this.searchOpen() && back.words.trim() !== '') {
      const words = back.words;
      this.onComposerQuery(words);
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
      this._scroll.settle(this.state() === 'ready');
    });

    /**
     * Another basket at this same route (velista `0130`, section 6.1).
     *
     * Create your shopping list is offered over a basket now, and what it makes is
     * a basket: the sheet at `shopping-lists/<a>/sheet/get` leaves for
     * `shopping-lists/<b>`. Those are one route, so the router keeps this
     * component and changes the parameter under it, and a page that read the id
     * once would go on showing the basket the reader has just left.
     *
     * Subscribed by hand, because nothing created per app may use
     * `rxjs-interop`.
     */
    const followed = this._route.paramMap.subscribe((params) => {
      const id = params.get('basketId') ?? '';
      if (!this._live && id !== this._id) {
        this._followBasket(id);
      }
    });

    /**
     * The socket is closed from **here**, and it has to be.
     *
     * `BasketStore` and `BasketSocket` are provided by this route, and a route's
     * environment injector is cached on the route config: Angular destroys it only
     * under `withExperimentalAutoCleanupInjectors()`, which this app does not enable.
     * So a `DestroyRef` reached from either of those services never fires, and the
     * participant connection outlived the screen by the whole session. This component
     * is destroyed on leaving for certain, which makes it the only honest place to say
     * the shopper has gone.
     */
    /**
     * The visit, re-read on every basket read (velista `0094`, section 5).
     *
     * An expiry **moves**: the owner keeping somebody clears it, and opening
     * the link again pushes it out, so the one timer is set from whatever the
     * last read said rather than once on arrival. The dismissal is read here
     * too, because the basket's id is what the key is built from and under
     * `live` that id arrives with the answer.
     */
    effect(() => {
      const endsAt = this._visit();
      const id = this._store.basket()?.id ?? null;
      untracked(() => {
        this._armWarning(endsAt);
        const key = id === null ? null : visitNoticeKey(id);
        this._visitDismissed.set(
          key !== null && this._browser.readSessionStorage(key) !== null
        );
      });
    });

    const me = () => this._store.me();
    this._extraHost.connect({
      area: () => this._column()?.nativeElement ?? null,
      // A guest is never "You": the server names a guest's own buy as the
      // basket's owner (backend `0275`), and a guest has no account to be.
      readerId: () => (me()?.kind === 'GUEST' ? null : (me()?.userId ?? null)),
      // A guest is not served the members of a group: every buyer is "Someone"
      // (velista `0208`, target state 20).
      nameOf: (zoneId, userId) =>
        me()?.kind === 'GUEST' || zoneId === ''
          ? null
          : this._names.nameOf(zoneId, userId),
      say: (sentence) => this._say(sentence),
    });

    inject(DestroyRef).onDestroy(() => {
      this._gone = true;
      // The notes of the sheets this page pushed are kept: the page drawn again
      // under one of them, back from the catalog, still stands where it did.
      followed.unsubscribe();
      // What a return to this basket comes back to, taken before the stores let go.
      this._returns.keep<BasketPageReturn>(
        basketReturnKey(this._live, this._id),
        {
          view: this._view.snapshot(),
          words: this._query(),
          scrollTop: this._scroll.top,
        }
      );
      this._scroll.detach();
      this._letGo();
      if (this._tookTimer !== null) {
        clearTimeout(this._tookTimer);
      }
      this._cancelSay();
    });
  }

  /** Let the basket on screen go: on the way out, and before another is opened. */
  private _letGo(): void {
    // The one timer this page owns. A route provider's `DestroyRef` never
    // fires in this app, so a timer set in the store would outlive the screen
    // and flip a signal for a basket nobody is looking at.
    this._clearWarning();
    this._store.leave();
    // The view store is provided on the same route and has the same problem, so
    // it is let go in the same place. Without this a basket opened later starts
    // on whatever the last one was searched for, and the search is the one thing
    // on this screen that is never remembered (section 4.7).
    this._view.leave();
    // The third one on this route, for the same reason: without this a
    // basket opened later starts holding the previous basket's changes.
    this._changes.reset();
  }

  /**
   * Open the basket the URL now names, in this same page.
   *
   * Exactly what leaving and arriving again does, in that order: the stores are the
   * route's and are handed back on every visit, so letting one basket go and
   * opening the next is the sequence they already serve.
   */
  private _followBasket(id: string): void {
    this._id = id;
    this._forget();
    this._letGo();
    void this._store.open(id).then(() => {
      this._view.restore();
    });
  }

  /**
   * What this page itself remembers about the basket it is leaving.
   *
   * {@link _letGo} empties the stores, and a page that is destroyed takes the rest
   * with it. A page that is **kept** takes nothing, so everything below would be
   * drawn over the next basket: a refusal under a row it does not hold, a reopen
   * that failed on another trip, and the live region still holding the last
   * sentence said about the old one.
   */
  private _forget(): void {
    this._reopenFailure.set(null);
    this._statusBusy.set(false);
    this._notice.set(null);
    this._say('');
    this.uncoveredInfoOpen.set(false);

    // The words in the field were a search of the old basket's rows and a question
    // about a line for one of its lists. The composer empties itself and says so,
    // which also closes the picker; a finished basket draws none, so the rest is
    // cleared here too. The sequence moves on so an answer still on its way for the
    // old words cannot land.
    this._composer()?.clear();
    this._closePicker();
    this._suggestSeq += 1;
    this._query.set('');
    this.suggestions.set([]);
    this.suggesting.set(false);
    this.suggestedFor.set(null);
  }

  protected isBusy(row: BasketRowModel): boolean {
    return this.busyRows().has(row.rowKey);
  }

  /**
   * Where this basket prices a group's members: its own scopes, so a row's price
   * and its siblings' prices are read at the same shops.
   */
  private readonly _groupScope = computed(
    () => basketGroupScope(this._store.basket()?.scopes),
    {
      equal: (a, b) =>
        (a.priceScopeIds ?? []).join(',') === (b.priceScopeIds ?? []).join(','),
    }
  );

  /** The product a row draws: its one product, or none. */
  private _rowProduct(row: BasketRowModel): BasketProduct | null {
    return basketRowProduct(row, this.products());
  }

  /** Every product group a row's product belongs to, once each. */
  private readonly _rowGroupIds = computed<readonly string[]>(
    () => [
      ...new Set(
        this._store
          .rows()
          .map((row) => this._rowProduct(row)?.productGroupId ?? null)
          .filter((groupId): groupId is string => groupId !== null)
      ),
    ],
    {
      equal: (a, b) =>
        a.length === b.length && a.every((groupId, i) => groupId === b[i]),
    }
  );

  /**
   * The members of those groups, for the change button's sheet and the best
   * price mark. Not for a guest: every catalog read needs an account.
   */
  private readonly _loadGroupMembers = effect(() => {
    const groupIds = this._rowGroupIds();
    const scope = this._groupScope();
    if (groupIds.length > 0 && this._store.me()?.kind !== 'GUEST') {
      untracked(() => void this._groupMembers.ensure(groupIds, scope));
    }
  });

  /**
   * The products of the basket's lines that the read did not name, read once each
   * into `ItemNames`, so a line of several products steps here by its own step
   * (velista `0186`, decision A; the owner, 2026-11-12). Its settle sheet sits
   * over this page and reads the same records. Not for a guest, for the reason
   * above.
   */
  private readonly _lineProductIds = computed(
    () => unreadLineProducts(this._store.rows(), this._store.products()),
    {
      equal: (a, b) =>
        a.length === b.length && a.every((itemId, i) => itemId === b[i]),
    }
  );

  private readonly _loadLineProducts = effect(() => {
    const itemIds = this._lineProductIds();
    if (itemIds.length > 0 && this._store.me()?.kind !== 'GUEST') {
      untracked(() => void this._itemNames.ensure(itemIds));
    }
  });

  /**
   * Whether the cheaper mark of a row opens the change sheet for all lists
   * (velista `0140`, section 1): it is drawn, and the reader may change the
   * product of one list of the row or more. The sheet then says for how many.
   */
  protected canChange(row: BasketRowModel): boolean {
    return (
      this.groupCheaper(row) &&
      changeableLineIds(row, {
        guest: this._store.me()?.kind === 'GUEST',
        finished: this.finished(),
        lists: this.lists(),
      }).length > 0
    );
  }

  /**
   * Whether another product of the row's group is cheaper at this basket's
   * scopes, for what the row asks (velista `0183`, section 3): the cost of its
   * amount among the members that can serve its unit, the price of one at 0.
   */
  protected groupCheaper(row: BasketRowModel): boolean {
    const product = this._rowProduct(row);
    const groupId = product?.productGroupId ?? null;
    if (product === null || groupId === null) {
      return false;
    }
    const members = this._groupMembers.membersOf(groupId, this._groupScope());
    return (
      members !== null &&
      cheaperForLineInGroup(
        basketRowAsk(row, (one) => one.asked),
        product.id,
        lineMemberOf(product),
        members.map((member) => ({ id: member.id, ...lineMemberOf(member) }))
      )
    );
  }

  /** The change sheet for all lists, over this basket, as a row opens the settle sheet. */
  protected openChange(row: BasketRowModel): void {
    void this._router.navigate(sheetSegments('rows', row.rowKey, 'change'), {
      relativeTo: this._route,
      queryParams: this._search.kept(this._route),
    });
  }

  /**
   * The row's sheet. `askedForPiece` is "How much does one weigh?" under a row
   * (velista `0227`): the same sheet, with the caret in the field that answers it.
   */
  protected openRow(row: BasketRowModel, askedForPiece = false): void {
    // Where a change of product from the row's "Lists and amounts" lands: this
    // page, under the settle sheet this pushes (`ChangeLandingStore.pageBelow`).
    this._landings.notePage(this._store.address(), row, this._history.depth());
    void this._router.navigate(sheetSegments('rows', row.rowKey, 'settle'), {
      relativeTo: this._route,
      queryParams: this._search.kept(this._route),
      ...(askedForPiece ? { state: PIECE_ASKED_STATE } : {}),
    });
  }

  /**
   * The row's status control, settling direction: everything it still asks for.
   *
   * The same body the sheet's primary button sends, so the two gestures cannot
   * allocate differently. **With an explicit quantity**, which backend `0136`
   * requires, and with `from` beside it, which is what makes a double tap safe: the
   * second tap names a number the first one moved, and the server refuses it.
   *
   * It asks nothing about lists: the server divides the units oldest entry first,
   * exactly as it does when the sheet sends the same body.
   */
  protected settleRow(row: BasketRowModel): void {
    const send = () =>
      this._store.settle(row.rowKey, {
        outcome: 'BOUGHT',
        quantity: row.left,
        from: row.left,
        ...this._settleAt(row),
      });
    this._buy(
      () => this._toggle(row, send),
      // Held, the press's numbers can go stale under the question, and the row
      // would stay unbought with nothing said (velista `0141`).
      () => this._toggle(row, send, () => this._held.refused(row.rowKey))
    );
  }

  // --- The first buy asks where you are (velista `0141`) ---------------------

  private readonly _held = inject(HeldBuy);

  /**
   * Write a buy, or hold it and ask where the person is first.
   *
   * The question comes at the first buy of a trip with no shop chosen
   * (`BasketViewStore.asksForShop`). The write is held, not its body: the body
   * names the shop, so it is worked out when the answer releases it, and a shop
   * chosen there is the shop this buy records.
   */
  private _buy(
    write: () => Promise<void>,
    heldWrite: () => Promise<void> = write
  ): void {
    if (!this._view.asksForShop()) {
      void write();
      return;
    }
    this._held.hold(heldWrite);
    void this._router.navigate(sheetSegments(...SHOP_ASK_SEGMENTS), {
      relativeTo: this._route,
      queryParams: this._search.kept(this._route),
    });
  }

  /**
   * Where a settle from the row happened and what it bought, as a body fragment to
   * spread (velista `0095`, section 6; `0102`; `0139`, section 4).
   *
   * The scope of the price the row draws and the shop the person is buying at,
   * both from `BasketViewStore.settleShop`, which the settle sheet asks too. And
   * the row's product as `itemId`, which a row of no product leaves out: what is
   * sent is what the row drew.
   */
  private _settleAt(row: BasketRowModel): {
    itemId?: string;
    priceScopeId?: string;
    supermarketLocationId?: string;
  } {
    return {
      ...(row.productId === null ? {} : { itemId: row.productId }),
      ...this._view.settleShop(this._rowProduct(row), row.entries),
    };
  }

  /**
   * The other direction: take this row's purchases, or its close, back.
   *
   * Which of the two is the **state's** to say and never this page's. A row the shop
   * had none of holds no units to give back, so reverting it takes the close; a row
   * somebody bought gives the units back. Sending the wrong one would be refused,
   * and deciding it here from two numbers is the arithmetic velista `0090` removed.
   *
   * **The whole buy, whoever made it** (the owner's change of 2026-12-03, which
   * replaced velista `0151`): anyone on the basket, guests included, takes back
   * any buy made through it from the row. The request names the row and no list,
   * so a row of several lists gives back the units of every entry, and `bought`
   * is their sum.
   */
  protected revertRow(row: BasketRowModel): void {
    void this._toggle(
      row,
      () =>
        this._store.revert(
          row.rowKey,
          row.state === 'NOT_AVAILABLE'
            ? { target: 'CLOSE' }
            : { target: 'UNITS', units: row.bought, from: row.bought }
        ),
      () => this._reportSettle(row.rowKey, 'basket.reopen')
    );
  }

  // --- The default row's bar and price line (velista `0211`) -----------------

  /** The read's scopes by id, which name each price's chain on a row. */
  protected readonly scopes = computed<ReadonlyMap<string, BasketPriceScope>>(
    () => this._store.basket()?.scopes ?? NO_SCOPES
  );

  /** The chain of the shop the rows are read at, for its logo on a row, or null. */
  protected readonly shopChain = computed<ChainLogoView | null>(() => {
    const chain = this._view.chosenShop()?.chain ?? null;
    if (chain === null) {
      return null;
    }
    const locale = this._locale();
    const scope = [...this.scopes().values()].find(
      (each) => inLocale(each.supermarketName, locale) === chain
    );
    return { logoUrl: scope?.logoUrl ?? null, name: chain, store: false };
  });

  /** Not today, from the bar. */
  protected skipRow(row: BasketRowModel): void {
    void this._toggle(row, () => this._store.skip(row.rowKey));
  }

  /** Not today taken back, from the bar. */
  protected unskipRow(row: BasketRowModel): void {
    void this._toggle(row, () => this._store.unskip(row.rowKey));
  }

  /**
   * Not today over a buy (backend `0282`), whoever made it: the units the bar
   * saw bought go as `bought`. A notice says the buy was taken back; a stale
   * answer says the stale sentence and the row reads again.
   */
  protected async skipOverBuy(
    row: BasketRowModel,
    bought: number
  ): Promise<void> {
    this._clearNotices();
    const result = await this._store.skip(row.rowKey, bought);
    if (result !== null) {
      const key = 'basket.defaultRow.skippedOverBuy';
      const found = this._store.rowFor(row.rowKey) ?? row;
      this._notice.set({ rowKey: found.rowKey, key, count: 0 });
      this._say(this._translator.t(key, undefined, this._locale()));
      return;
    }
    this._reportSettle(row.rowKey);
  }

  /** The comments sheet of the row (velista `0212`). */
  protected openComments(row: BasketRowModel): void {
    void this._router.navigate(sheetSegments('rows', row.rowKey, 'comments'), {
      relativeTo: this._route,
      queryParams: this._search.kept(this._route),
    });
  }

  /**
   * The last supermarket choice and which row it was on (velista `0211`, target
   * state 7). One at a time, as the row notice is.
   */
  private readonly _supermarketNotice = signal<{
    readonly rowKey: string;
    readonly key: string;
    /** The server's own sentence, drawn in place of the key. */
    readonly text?: string | null;
    readonly chain: string | null;
    readonly lists: string;
    readonly undo: {
      readonly supermarketId: string | null;
      readonly lineIds: readonly string[];
    } | null;
  } | null>(null);

  protected supermarketNoticeFor(row: BasketRowModel) {
    const notice = this._supermarketNotice();
    return notice !== null && notice.rowKey === row.rowKey ? notice : null;
  }

  /**
   * A chain chosen in the prices popover, for every line of the row (backend
   * `0283`), or null to clear it. Undo is offered only when the lines had one
   * value before the choice, null included: lines that disagreed have no one
   * value to put back.
   */
  protected async chooseSupermarket(
    row: BasketRowModel,
    supermarketId: string | null
  ): Promise<void> {
    const before = new Set(
      row.entries.map((entry) => entry.preferredSupermarketId ?? null)
    );
    const undo =
      before.size === 1
        ? {
            supermarketId: [...before][0] ?? null,
            lineIds: row.entries.map((entry) => entry.lineId),
          }
        : null;
    await this._writeSupermarket(row, supermarketId, undefined, undo);
  }

  /** The notice's Undo: the value the lines had, on those lines. */
  protected async undoSupermarket(
    row: BasketRowModel,
    undo: {
      readonly supermarketId: string | null;
      readonly lineIds: readonly string[];
    }
  ): Promise<void> {
    await this._writeSupermarket(row, undo.supermarketId, undo.lineIds, null);
  }

  private async _writeSupermarket(
    row: BasketRowModel,
    supermarketId: string | null,
    lineIds: readonly string[] | undefined,
    undo: {
      readonly supermarketId: string | null;
      readonly lineIds: readonly string[];
    } | null
  ): Promise<void> {
    this._clearNotices();
    const locale = this._locale();
    const lists =
      listsSentence(row, this.lists(), this._translator, locale) ?? '';
    const result = await this._store.chooseRowSupermarket(
      row.rowKey,
      supermarketId,
      lineIds
    );
    const found = this._store.rowFor(row.rowKey) ?? row;
    if (result === null) {
      const error = this._store.error();
      const code = error instanceof GatewayError ? error.code : null;
      const own =
        code === 'basket_row_supermarket_locked'
          ? 'basket.defaultRow.locked'
          : code === 'validation_failed'
            ? 'basket.defaultRow.invalid'
            : null;
      const copy: FailureCopy =
        own === null
          ? withCount(basketErrorKey(error, 'basket.settle'), 0)
          : { key: own, text: null, kind: 'refused' };
      this._supermarketNotice.set({
        rowKey: found.rowKey,
        key: copy.key ?? '',
        text: copy.text,
        chain: null,
        lists,
        undo: null,
      });
      this._say(this._wordsOf(copy));
      return;
    }
    // An Undo that landed leaves nothing to say.
    if (lineIds !== undefined) {
      return;
    }
    const chain =
      supermarketId === null ? null : this._chainName(supermarketId);
    const key =
      supermarketId === null
        ? 'basket.defaultRow.cleared'
        : 'basket.defaultRow.chosen';
    this._supermarketNotice.set({
      rowKey: found.rowKey,
      key,
      chain,
      lists,
      undo,
    });
    this._say(
      this._translator.t(key, undefined, locale, { chain: chain ?? '', lists })
    );
  }

  /** A chain's name in the reader's language, from the read's scopes. */
  private _chainName(supermarketId: string): string {
    const scope = [...this.scopes().values()].find(
      (each) => each.supermarketId === supermarketId
    );
    return scope === undefined
      ? supermarketId
      : inLocale(scope.supermarketName, this._locale());
  }

  private _clearNotices(): void {
    this._notice.set(null);
    this._supermarketNotice.set(null);
  }

  /**
   * Run a row write, and open the sheet on it if it has something to report.
   *
   * **The row cannot draw what a write could not reach**, because it is a sentence
   * and a row is three short lines. So a write that comes back with
   * `skippedCount > 0` opens the settle sheet on that row, where the sentence
   * already lives and where the person can read it beside what they were doing.
   *
   * A failure needs no branch here. It has already moved `BasketStore.state` or is a
   * transient the next refresh resolves, and the row is drawn from the store either
   * way; the sheet is where a failure gets a sentence, and the person opens it.
   * `refused` says the refusal on the row, for every tap (velista `0151`): a tick
   * the server refused because the trip finished, or because somebody else moved
   * first, said nothing before. A held buy passes its own (velista `0141`), which
   * reports through the same sentence.
   */
  private async _toggle(
    row: BasketRowModel,
    write: () => Promise<{ skippedCount: number } | null>,
    refused: () => void = () => this._reportSettle(row.rowKey)
  ): Promise<void> {
    this._clearNotices();
    const result = await write();
    if (result === null) {
      refused();
      return;
    }
    if (result.skippedCount > 0) {
      this.openRow(row);
    }
  }

  /**
   * A section's count as the heading draws it, or empty where it has none.
   *
   * "1 of 3 got", in the same words and from the same function as the sentence in
   * the tools row above it, plus "· 1 not available" where a shop had none of
   * something. The unavailable half is a separate key for the reason the page's own
   * sentence keeps it separate: it is a different claim from a purchase, and a
   * heading that folded the two would report a shop that had none as shopping done.
   *
   * Empty for the unheaded section of an ungrouped view, whose count would only
   * repeat the sentence above it. `composeBasketView` decides that, not this.
   */
  protected sectionCount(section: BasketViewSection): string {
    const progress = section.progress;
    if (progress === null) {
      return '';
    }

    const locale = this._locale();
    const got = this._translator.t('basket.group.progress', undefined, locale, {
      done: progress.done,
      total: progress.total,
    });

    if (progress.unavailable === 0) {
      return got;
    }
    return `${got} · ${this._translator.t(
      'basket.group.unavailable',
      undefined,
      locale,
      { count: progress.unavailable }
    )}`;
  }

  /**
   * The whole heading as one accessible name, "Dairy, 1 of 3 got" (section 6).
   *
   * One string rather than a heading whose count is a separate node, because a
   * reader moving by heading hears the `h2` and nothing else in it: a count drawn
   * beside the name would be visible to everybody and announced to nobody.
   *
   * A list's own name goes in as it is. It is the only half of this sentence this
   * app did not write, which is the distinction {@link BasketViewHeading} exists to
   * keep, and a name run through the translator would be looked up as a key.
   */
  protected headingLabel(section: BasketViewSection): string {
    const heading = section.heading;
    if (heading === null) {
      return '';
    }

    const name =
      heading.kind === 'key'
        ? this._translator.t(
            heading.key,
            undefined,
            this._locale(),
            // What the sentence interpolates, which is `0078`'s sink alone: "Not
            // listed at Mercadona" names a chain inside words this app owns.
            heading.args
          )
        : heading.text;
    const count = this.sectionCount(section);
    return count === '' ? name : `${name}, ${count}`;
  }

  /**
   * Say that a held buy was refused, on its row (velista `0141`).
   *
   * The settle sheet drew this sentence before the hold. A held buy outlives the
   * sheet, which the question replaced, so the row says it instead, as it does for
   * a refused circle. The row is found again by the key of the press, because a
   * patch can have re-keyed it while the question was open.
   */
  private _reportSettle(
    rowKey: string,
    operation: BasketOperation = 'basket.settle'
  ): void {
    const copy = basketErrorKey(this._store.error(), operation);
    const found = this._store.rowFor(rowKey);
    const count = found?.left ?? 0;

    if (found !== null) {
      this._notice.set({
        rowKey: found.rowKey,
        key: copy.key ?? '',
        text: copy.text,
        count,
      });
    }
    this._say(this._wordsOf(withCount(copy, count)));
  }

  /** The words of a failure as a string, for the polite region. */
  private _wordsOf(copy: FailureCopy): string {
    return failureText(copy, (key, args) =>
      this._translator.t(key, undefined, this._locale(), args)
    );
  }

  /** A repeated sentence waiting for its gap, which any newer message drops. */
  private _sayTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * The one writer of the basket's polite region. The same sentence a second time is
   * no change a screen reader hears, so the region is emptied now and filled again
   * after a short gap, as on the list page (velista `0192`). A newer message, the page
   * going away or another basket opening drops a sentence still waiting.
   */
  private _say(sentence: string): void {
    this._cancelSay();
    const repeat = sentence !== '' && this.outstandingSaid() === sentence;
    if (!repeat) {
      this.outstandingSaid.set(sentence);
      return;
    }
    this.outstandingSaid.set('');
    this._sayTimer = setTimeout(() => {
      this._sayTimer = null;
      this.outstandingSaid.set(sentence);
    }, REPEAT_SAY_GAP_MS);
  }

  private _cancelSay(): void {
    if (this._sayTimer !== null) {
      clearTimeout(this._sayTimer);
      this._sayTimer = null;
    }
  }

  /**
   * Say what a sheet handed over on its way out (velista `0092`, section 6.2).
   *
   * A demand taken to zero takes the row out of the basket, the sheet over it
   * dismisses itself, and this page is what is left with a live region. The
   * sheet composed the sentence, because it held the name of the row it was
   * about; this only says it, in the **same** region every other sentence on
   * this screen goes through, so two of them cannot talk over each other while
   * somebody is standing in an aisle.
   *
   * An effect rather than a computed, because saying something is an act: the
   * region already holds whatever was said last, and a computed folded into it
   * would re-say the old sentence every time anything else on the page moved.
   */
  private readonly _handOver = effect(() => {
    const said = this._store.handedOver();
    if (said !== null) {
      untracked(() => {
        // A sentence about one row is also its notice, under the row, as the
        // bar's Not today over a buy says it (velista `0211`, target state 9).
        const notice = said.notice;
        if (notice !== undefined) {
          this._clearNotices();
          const found = this._store.rowFor(notice.rowKey);
          this._notice.set({
            rowKey: found?.rowKey ?? notice.rowKey,
            key: notice.key,
            count: 0,
          });
        }
        this._say(said.text);
      });
    }
  });

  protected openPeople(): void {
    void this._router.navigate(sheetSegments('people'), {
      relativeTo: this._route,
      queryParams: this._search.kept(this._route),
    });
  }

  /**
   * The menu (velista `0130`, section 6.1): a sheet over this page, like the ones
   * its rows lead to.
   */
  protected openMore(): void {
    void this._router.navigate(sheetSegments('more'), {
      relativeTo: this._route,
      queryParams: this._search.kept(this._route),
    });
  }

  protected openShare(): void {
    void this._router.navigate(sheetSegments('share'), {
      relativeTo: this._route,
      queryParams: this._search.kept(this._route),
    });
  }

  /**
   * Ask before ending the trip (plan 0057, section 5).
   *
   * Both ways in reach the same sheet: the row in the menu, pressed at any point in
   * a trip, and the prompt that appears once every line is settled. Two
   * gestures asking one question, so there is one place the question is written.
   */
  protected openFinish(): void {
    void this._router.navigate(sheetSegments('finish'), {
      relativeTo: this._route,
      queryParams: this._search.kept(this._route),
    });
  }

  /**
   * Take the trip back, from the banner, with **no confirmation** (section 8).
   *
   * The same write as finishing, in the other direction, and the server re-announces
   * the claims (luna `0059`, section 2.2). Nothing is destroyed and the act is
   * trivially repeatable, which is the test `0031` applies before it asks a question,
   * and it is what makes the finish sheet honest: the owner is confirming something
   * reversible, which is why that sheet warns about the people rather than about
   * finality.
   *
   * The basket is refetched rather than waited for over the socket. `basket.updated`
   * does arrive, coalesced by a second and a half, and a screen whose controls came
   * back that long after the tap reads as a button that did not work.
   */
  protected async reopenBasket(): Promise<void> {
    this._statusBusy.set(true);
    this._reopenFailure.set(null);

    // The id off the basket rather than off the URL: this control is the owner's
    // on a generated basket, where the two agree, and one source cannot drift.
    const asked = this._id;
    const outcome = await this._generated.setStatus(
      this._store.basket()?.id ?? this._id,
      'OPEN'
    );
    // The page moved to another basket while this was out: the answer is about a
    // banner that is no longer drawn.
    if (this._id !== asked) {
      return;
    }
    if (outcome.state === 'succeeded') {
      await this._store.refresh();
    }
    if (this._id !== asked) {
      return;
    }

    this._reopenFailure.set(
      outcome.state === 'succeeded'
        ? null
        : withRetryWords(
            basketErrorKey(outcome.error, 'basket.status'),
            'basket.finish.failed'
          )
    );
    this._statusBusy.set(false);
  }

  protected retry(): void {
    void this._store.refresh();
  }

  /**
   * Sign in, and come back to this basket (velista `0154`, target 6). The sign
   * in page reads `returnUrl`; the literal is written here because that page is in
   * a library this one may not import.
   */
  protected signInHere(): void {
    void this._router.navigate(
      [appPath(this._locale(), this._basePath, 'auth', 'login')],
      {
        queryParams: {
          returnUrl: basketPath(
            this._locale(),
            this._basePath,
            this._store.address()
          ),
        },
      }
    );
  }

  /**
   * The one action of a basket the reader cannot use: home for an account, the
   * front door for anybody else (velista `0154`).
   */
  protected goHome(): void {
    void this._router.navigateByUrl(
      this._session.isAuthenticated()
        ? appPath(this._locale(), this._basePath, 'home')
        : appPath(this._locale(), this._basePath)
    );
  }

  // --- The tools row and the search (plan 0074) -----------------------------

  /**
   * The lines actually drawn, which is the whole basket until somebody searches.
   *
   * Read from {@link BasketViewStore} and never filtered here, because `0075` to
   * `0078` grow the same signal into an order, a filter and a grouping, and a page
   * that did its own narrowing would be a second answer to the same question.
   *
   * {@link progress} is deliberately **not** derived from this. "4 of 12 got" is
   * about the trip and stays about the trip: a search hides rows and changes nothing
   * about how much shopping is left.
   */
  protected readonly visibleLines = this._view.visibleRows;

  /** The query folded once, handed to every row to draw its `<mark>` from. */
  protected readonly highlight = this._view.folded;

  // --- One field finds and adds (velista 0117) -------------------------------

  private readonly _search = inject(ListSearchNavigation);

  /**
   * Whether `?search=1` is on the URL (velista `0109`).
   *
   * Since `0117` it means that the composer's field holds words (rule F2). The first
   * character pushes it, so the phone's back button has an entry to take off, and
   * taking it off empties the field. Only the open state is in the URL, never the
   * words.
   */
  protected readonly searchOpen = searchOpenOf(this._route);

  /** The words in the field, trimmed, for the headings and the nothing sentence. */
  protected readonly typed = computed(() => this._query().trim());

  /**
   * Whether the field holds words, which is when the results replace the basket's
   * body: the rows that match, then the catalog's cards (rule F1).
   */
  protected readonly typing = computed(() => this.typed() !== '');

  /** The catalog is asked from the third character, so its section starts there. */
  protected readonly catalogShown = computed(
    () => this.typed().length >= SUGGEST_MIN_CHARS
  );

  /**
   * The words a finished catalog search answered with nothing, while they are still
   * the words in the field, or null (velista `0108`, target 1).
   */
  protected readonly catalogEmptyFor = computed(() => {
    const words = this.suggestedFor();
    return words !== null &&
      !this.suggesting() &&
      this.suggestions().length === 0 &&
      words === this.typed()
      ? words
      : null;
  });

  /**
   * The rows that match, once each and in the order the basket draws them, for the
   * results. The same rows the sections hold, so a row a search finds is the row
   * the basket draws, with its controls.
   */
  protected readonly resultRows = computed(() =>
    this.sections().flatMap((section) => section.rows)
  );

  /** The id of the results region, which the field names in `aria-controls`. */
  protected readonly resultsId = 'basket-results';

  /**
   * The first touch or pen drag of the column takes the focus off the field, so a
   * phone puts its keyboard away (velista `0189`, section 4). The words, the results
   * and `?search=1` stay, and a field without focus is left alone.
   */
  protected releaseField(): void {
    this._composer()?.releaseFocus();
  }

  private readonly _column = viewChild<ElementRef<HTMLElement>>('column');

  /** Whether the results were already on screen at the last render. */
  private _resultsDrawn = false;

  /**
   * When the results first appear, the column goes back up to where the field pins,
   * so they start under the field however far down the basket somebody was. The
   * tools row is the column's first row and the field is pinned under it (velista
   * `0189`), so the column goes back no further than the tools row's bottom edge: a
   * scroll to the very top would bring the tools row back and move the field under
   * the thumb. A column already above that point stays where it is.
   *
   * Not on a return to the basket: the results were already on screen when
   * somebody left, and the place they were reading in is what {@link _scroll} puts
   * back.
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
    const tools = column.querySelector<HTMLElement>('lib-list-tools');
    const pinned = tools === null ? 0 : tools.offsetTop + tools.offsetHeight;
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
   * Keeps the history entry and the field saying the same thing (rule F2), as the
   * zone list page does.
   *
   * - The first character pushes `search=1`.
   * - An empty field with `search=1` on the URL goes back through
   *   `ListSearchNavigation.close`, which is `PageNavigation.back` with the basket as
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
   * A card's add button, in the results. It goes through the composer, which names
   * the words and the products and, holding the send, hands them back with the
   * button for the list picker (velista `0116`).
   */
  protected chooseCard(choice: SuggestionChoice): void {
    this._composer()?.choose(choice.suggestion, choice.anchor);
  }

  /**
   * Nothing in the results may take focus from the field, so the keyboard stays up
   * whatever was pressed (rule T2 of velista `0101`). `mousedown` and never
   * `pointerdown` or `touchstart`, which carry the page's own scroll.
   */
  protected holdFocus(event: MouseEvent): void {
    event.preventDefault();
  }

  // --- The filter sheet and its chips (plan 0075) ----------------------------

  /**
   * The lines, cut into the sections the page draws (section 3).
   *
   * One section with no heading for an ungrouped, unfiltered basket, which is the
   * ordinary case, so the template's loop over sections is the same list it always
   * drew with one more level around it.
   */
  protected readonly sections = this._view.sections;

  /**
   * Whether the explanation under the band's info control is open (velista `0120`,
   * rule A4 of the mock). A popover and not a sheet: two sentences and nothing to
   * do, so no route, no scrim, and the rows they are about stay in view.
   */
  protected readonly uncoveredInfoOpen = signal(false);

  protected toggleUncoveredInfo(): void {
    this.uncoveredInfoOpen.update((open) => !open);
  }

  /** Closed by Escape, a press outside it or the overlay going; Escape hands focus back. */
  protected closeUncoveredInfo(
    reason: AnchoredPopoverClose,
    control: HTMLElement
  ): void {
    this.uncoveredInfoOpen.set(false);
    if (reason === 'escape') {
      control.focus();
    }
  }

  /** How many lines are on the screen, for the chip row's count. */
  protected readonly visibleCount = this._view.visibleCount;

  /**
   * Whether the usual filter is what left nothing on the screen, which draws its
   * own empty state rather than the filter's (velista `0104`).
   */
  protected readonly usualHidesAll = this._view.usualHidesAll;

  /** The usual empty state's one button: the switch, off (velista `0104`). */
  protected showEveryLine(): void {
    this._view.setUsual(false);
  }

  /**
   * How many rows the tools bar says are shown.
   *
   * {@link visibleCount} with the `REMOVED` rows taken out, which is the same
   * rule the total follows: a search or a filter treats such a row like any
   * other and may well leave it standing, and a bar reading "13 of 12" is what
   * counting it on one side alone produces.
   *
   * {@link visibleCount} itself stays as it is, because it answers a different
   * question: whether there is anything on screen at all, which decides between
   * the rows and the "nothing matched" block.
   */
  protected readonly shownCount = computed(
    () => countableBasketRows(this.visibleLines()).length
  );

  /**
   * Whether the chosen shop prices any row of this basket (`0078`; `0102`), which
   * is what lets the total's popover name the shop.
   *
   * Asked once for the whole basket, which is what this page already does with
   * `canReopen` and its own name: a component built once per line has no business
   * asking the same question a dozen times. {@link readAtShop} is asked the same
   * way.
   */
  protected readonly pricedAtShop = this._view.pricedAtShop;

  /**
   * Whether the rows are read at the chosen shop, priced there or not, which
   * decides the price each row draws (velista `0153`): the shop's own or none,
   * and never the cheapest at another chain under the shop's chip.
   */
  protected readonly readAtShop = this._view.readAtShop;

  /**
   * Whether a shop is chosen, read or not, which keeps a row off its preferred
   * chain until the read at the shop answers (velista `0211`, D4).
   */
  protected readonly shopChosen = computed(() => this._view.shop() !== null);

  /** How many of the five properties are on, for the filter button's badge. */
  protected readonly activeCount = this._view.activeCount;

  // --- What the lines cost (velista `0132`) ---------------------------------

  /**
   * What the lines on screen come to, read from the store and handed down.
   *
   * The page only decides which of the three parts is drawn. With a priced line
   * it is the number and the bar; with lines and none priced it is the small
   * row; with no countable line it is nothing.
   */
  protected readonly total = this._view.total;

  /** The reader's language tag, for the money in the number and the bar. */
  protected readonly locale = this._locale;

  /**
   * The chain the popover names in "have a price at Mercadona", or null.
   *
   * Only while {@link pricedAtShop} is true, and not whenever a shop is chosen.
   * A read at a new shop still out leaves every row on the cheapest price
   * anywhere, and the sum reads those same prices, so naming the shop then would
   * be a claim about prices the number does not hold. A shop that prices nothing
   * on this basket adds no price at all (velista `0153`), so no number is drawn.
   */
  protected readonly totalChain = computed(() =>
    this.pricedAtShop() ? (this._view.chosenShop()?.chain ?? null) : null
  );

  /**
   * Whether the reader is a guest, who cannot open a line, so the small row
   * does not offer the steps that start there (section 6).
   */
  protected readonly isGuest = computed(
    () => this._store.me()?.kind === 'GUEST'
  );

  /**
   * The chips, with their words resolved.
   *
   * Resolved here rather than in `ChipRow`, because each label's arguments come from
   * this screen's state and `ChipRow` knows nothing about baskets; and resolved
   * through the translator service rather than the pipe because this is a list the
   * component computes. The spec asserts the **key and its arguments** through
   * `basketViewChips`, which is pure, so nothing here tests the translator.
   */
  protected readonly chipItems = computed<readonly ChipRowItem[]>(() => {
    const locale = this._locale();
    return this._view.chips().map((chip) => {
      const label = this._translator.t(
        chip.key,
        undefined,
        locale,
        chip.args ?? undefined
      );
      return {
        id: chip.property,
        label,
        // "Remove: A to Z". The chip's own words go inside the name, so a screen
        // reader hears what pressing the x gets rid of rather than "button, x".
        // A locked chip removes nothing, so it names what it is and why instead
        // (velista `0102`).
        removeLabel: this._translator.t(
          chip.locked === true
            ? 'basket.view.chip.lockedLabel'
            : 'basket.view.chip.remove',
          undefined,
          locale,
          { name: label }
        ),
        ...(chip.locked === true ? { locked: true } : {}),
      };
    });
  });

  /**
   * The count at the chip row's trailing edge, or null.
   *
   * **Drawn only while fewer rows are shown than the basket holds.** A row saying
   * "12 of 12" next to a chip that reorders is noise: the chips say what is on, and
   * this says what it cost.
   */
  protected readonly chipCount = computed(() => {
    const shown = this.shownCount();
    // The rows a shopper is working through, which is every row that is not
    // `REMOVED`: one somebody took off the basket is information about it rather
    // than a thing the filter is hiding, and counting it would make an unfiltered
    // basket report fewer rows than it holds. One selector for every count on
    // this page, so the two pairs cannot disagree (velista `0093`, section 4).
    const total = this.countableRows().length;
    if (shown >= total) {
      return null;
    }
    return this._translator.t('basket.view.count', undefined, this._locale(), {
      shown,
      total,
    });
  });

  /**
   * A chip's x: put that one property back to its default.
   *
   * Looked up rather than cast. The id is a property name this page put on the chip,
   * so a cast would be correct today and silent the day a chip carries something
   * else.
   */
  protected removeChip(id: string): void {
    const chip = this._view.chips().find((item) => item.property === id);
    if (chip !== undefined) {
      this._view.resetProperty(chip.property);
    }
  }

  /** Read what changed, in words (velista `0093`, section 6). */
  protected openChanges(): void {
    void this._router.navigate(sheetSegments('changes'), {
      relativeTo: this._route,
      queryParams: this._search.kept(this._route),
    });
  }

  protected openFilter(): void {
    void this._router.navigate(sheetSegments('filter'), {
      relativeTo: this._route,
      queryParams: this._search.kept(this._route),
    });
  }

  // --- The composer (plan 0053, velista `0092` section 7) --------------------

  /**
   * Whether the field at the bottom is drawn, and **who no longer gets one**.
   *
   * Three conditions, and the middle one is velista `0092` reversing velista
   * `0053` section 2:
   *
   * - the basket is open, because a finished one refuses the add and a field
   *   that cannot submit is the invitation `0038` section 2.1 will not draw;
   * - the reader holds an **account**, which is `OWNER` or `REGISTERED`;
   * - `Basket.lists` is not empty, which is the covered lists this reader may
   *   write.
   *
   * A guest was given the composer because "an added line has no target, so it
   * changes nothing shared". Every line has a target now, so that safety argument
   * is gone and the control goes with it. **No dock, no field and no sentence
   * about it**: `0038` section 2.1 refuses to draw an invitation that cannot be
   * accepted, and the product rule that a guest is never pushed to register
   * forbids explaining why.
   *
   * The third condition is not a second way of saying the second. A registered
   * co shopper on somebody else's basket may hold `WRITE` on none of its lists,
   * and then there is nowhere for their line to go.
   */
  protected readonly canAdd = computed(() => {
    const kind = this._store.me()?.kind;
    return (
      !this.finished() &&
      (kind === 'OWNER' || kind === 'REGISTERED') &&
      this._store.lists().size > 0
    );
  });

  /** Whether an add is in flight. The field stays usable; only the button waits. */
  protected readonly adding = this._store.adding;

  /**
   * The lists a line added here can go to, for the picker (velista `0116`).
   *
   * Every list in `Basket.lists`, grouped by household in the order the server
   * names them, each with how many of its lines are still to buy. The rows are the
   * ones this page already holds, so this is a join in the client and not a request.
   */
  protected readonly pickerRows = computed<readonly ListPickerRow[]>(() =>
    listPickerRows(this._store.basket()?.lists ?? [], this._store.rows())
  );

  /**
   * The button the picker is held against, or null while it is shut.
   *
   * The plus beside the field, or the add button on a card: whichever was pressed.
   */
  protected readonly pickerAnchor = signal<HTMLElement | null>(null);

  /**
   * Which side of its anchor the picker opens on (velista `0189`). Below the
   * composer's plus, which sits at the top of the page, where above it would cover the
   * tools row; above a card's add button in the results, as before.
   */
  protected readonly pickerSide = computed<AnchoredPopoverSide>(() =>
    this.pickerAnchor()?.closest('.composer-dock') ? 'below' : 'above'
  );

  /** The line the open picker is asking about, as the composer sent it. */
  private _waiting: LineComposerSubmit | null = null;

  private readonly _itemNames = inject(ItemNames);

  private readonly _categories = inject(CategoryStore);

  /**
   * The second question, once a list was picked and its answer was that the typed
   * name is on that list already (velista `0170`, target 6). Null while the
   * picker asks for a list, and while it is shut.
   */
  private readonly _choice = signal<{
    readonly listId: string;
    readonly listName: string | null;
    readonly entry: LineComposerSubmit;
    /**
     * The words in the field when the list was picked. For a card they are the
     * search that found it, not the card's name, which is `entry.content`: the
     * field goes back to them, and the typeahead stays open on them.
     */
    readonly words: string;
    readonly choice: AddChoice;
    /** What the category step holds (velista `0230`). The add in flight is `adding`. */
    readonly step: AddChoiceStepState;
  } | null>(null);

  /** The second question as the picker draws it, rows and all. */
  protected readonly pickerChoice = computed<ListPickerChoice | null>(() => {
    const asked = this._choice();
    if (asked === null) {
      return null;
    }
    const locale = this._locale();
    // Read so the sizes redraw once the translations of a cold load arrive.
    this._translator.loaded();
    const translate = (key: string, args?: Record<string, unknown>) =>
      this._translator.t(key, undefined, locale, args);
    return {
      name: addChoiceName(asked.choice, asked.entry.content),
      listName: asked.listName,
      busy: this.adding(),
      // For typed words alone, and not when the server says a new line cannot be the
      // answer (backend `0298`).
      step:
        (asked.entry.itemIds ?? []).length > 0
          ? null
          : addChoiceStep(asked.choice, asked.step, {
              tree: this._categories.state(),
              roots: this._categories.roots().map(({ root }) => ({
                id: root.id,
                name: categoryName(root, locale),
              })),
              none: translate('list.page.categoryNone'),
            }),
      rows: addChoiceRows(asked.choice, {
        itemOf: (itemId) => this._itemNames.nameOf(itemId),
        // The basket holds no favourite, so a row shows the line's first product.
        favoriteOf: () => null,
        locale,
        brandSizeOf: (item) => productBrandSizeText(item, locale, translate),
        // The question also names lines kept at 0, which the basket does not hold, so
        // the read may not name their category and the tree does.
        categoryNameOf: (categoryId) =>
          rowCategoryText(categoryId, this._namesakeFacts()),
      }),
    };
  });

  // --- The rows of one name (velista `0226`) ---------------------------------

  private readonly _namesakeFacts = computed(() => {
    // Read so the words redraw once the translations of a cold load arrive.
    this._translator.loaded();
    return {
      lists: this._store.lists(),
      categoryLabelOf: this._view.categoryLabelOf(),
      byList: this._view.grouping() === 'list',
      translator: this._translator,
      locale: this._locale(),
    };
  });

  /** The namesakes of each row that has some, in words, by row key. */
  private readonly _namesakes = computed(() => {
    const facts = this._namesakeFacts();
    return new Map(
      [...this._store.namesakes()].map(([rowKey, rows]) => [
        rowKey,
        rowNamesakes(rows, facts),
      ])
    );
  });

  protected namesakesOf(row: BasketRowModel): readonly RowNamesake[] {
    return this._namesakes().get(row.rowKey) ?? NO_NAMESAKES;
  }

  /** The row's own category in words, which the row draws only beside a namesake. */
  protected categoryOf(row: BasketRowModel): string | null {
    return rowCategoryText(row.categoryId, this._namesakeFacts());
  }

  private readonly _jump = inject(RowJump);

  /** The sheet went: go to the row it was asked for, if it was asked for one. */
  protected onSheetClosed(): void {
    const asked = this._jump.take();
    if (asked !== null) {
      this.goToRow(asked);
    }
  }

  /**
   * Bring a row into view and mark it, from the popover of a row or from its sheet
   * (velista `0226`, target 16). Focus moves with it, to its own category button, so
   * a keyboard goes on from the row that was reached.
   *
   * A list filter or the usual filter can hide the row that was asked for. They are
   * put back first, because a press that goes nowhere reads as broken.
   *
   * Grouped by list, the row is drawn once for each of its lines, and only the one
   * that was pressed is reached and marked.
   */
  protected goToRow({ rowKey, lineId }: DrawnRowRef): void {
    const row = this._store.rows().find((each) => each.rowKey === rowKey);
    if (row === undefined) {
      return;
    }
    if (!this._view.visibleRows().some((each) => each.rowKey === rowKey)) {
      this._view.resetProperty('lists');
      this._view.resetProperty('usual');
    }
    this._markTook(
      lineId === null ? row.entries.map((entry) => entry.lineId) : [lineId],
      (reached) =>
        reached
          ?.querySelector<HTMLElement>('[data-category-button]')
          ?.focus({ preventScroll: true }),
      'nearest'
    );
  }

  /**
   * The lines a basket add just raised or met, whose rows' quantity carries the
   * amber edge for {@link TOOK_DURATION_MS} (velista `0170`, target 4; velista
   * `0185`, decision E).
   */
  protected readonly tookLines = signal<ReadonlySet<string>>(new Set());

  private _tookTimer: ReturnType<typeof setTimeout> | null = null;

  /** Whether a drawn row stands for a line an add just raised or met. */
  protected tookIn(drawn: {
    readonly row: BasketRowModel;
    readonly entry: { readonly lineId: string } | null;
  }): boolean {
    const took = this.tookLines();
    if (took.size === 0) {
      return false;
    }
    return drawn.entry === null
      ? drawn.row.entries.some((held) => took.has(held.lineId))
      : took.has(drawn.entry.lineId);
  }

  /**
   * The lines a drawn row stands for, space separated, so a page that names a line
   * finds its row (velista `0185`, section 3.2): the entry of a row under a list
   * heading, every entry of a row everywhere else.
   */
  protected lineIdsOf(drawn: {
    readonly row: BasketRowModel;
    readonly entry: { readonly lineId: string } | null;
  }): string {
    return drawn.entry === null
      ? drawn.row.entries.map((held) => held.lineId).join(' ')
      : drawn.entry.lineId;
  }

  /**
   * One sentence under the composer's row, or null (velista `0185`): a line an add
   * met that no drawn row shows, or why a product could not go on in its unit. It
   * goes on the next words, the next send and its cross.
   */
  protected readonly composerNotice = signal<string | null>(null);

  /** The cross of the composer's sentence. */
  protected dismissNotice(): void {
    this.composerNotice.set(null);
  }

  private readonly _injector = inject(Injector);

  /**
   * The plus or a card's add button was pressed, and the answer is a question:
   * which list is it for? (velista `0116`.)
   *
   * Asked every time, also when there is one list. Adding from the basket is rare,
   * and a pick the reader sees beats a list remembered from last week that they do
   * not. The composer holds the words until a list is picked, so waving the picker
   * away leaves them in the field.
   */
  protected askWhere(entry: LineComposerSubmit): void {
    // A new send: the sentence about the last one goes (velista `0185`).
    this.composerNotice.set(null);
    if (entry.anchor === undefined) {
      // The composer here always names the button, because `holdOnSend` is on.
      // This is the belt: a picker with nothing to stand on cannot be drawn.
      return;
    }
    this._waiting = entry;
    this.pickerAnchor.set(entry.anchor);
  }

  /** A list was picked, which is the add. */
  protected async pickList(listId: string): Promise<void> {
    const entry = this._waiting;
    if (entry === null || this.adding()) {
      return;
    }
    // An add can come back as a question about it (velista `0170`), a card's too
    // since the owner's ruling of 2026-11-16, asked in this same popover. So it stays
    // open until the answer, and the words stay in the field: clearing them would
    // close it, because new words are a new line. The plus waits meanwhile, because
    // the add is in flight.
    await this._addTo(listId, entry, { askIfAmbiguous: true });
  }

  /** A line of the second question was chosen: the same add, into that line. */
  protected async chooseLine(lineId: string): Promise<void> {
    const asked = this._choice();
    if (asked === null || this.adding()) {
      return;
    }
    await this._addTo(
      asked.listId,
      asked.entry,
      { intoLineId: lineId },
      asked.words
    );
  }

  /**
   * A category of "A new line" was chosen: the same add, as a line of its own there
   * (velista `0230`, target 11). The picker stays open until the answer, as it does
   * for every add it sends.
   */
  protected async chooseNewLine(categoryId: string | null): Promise<void> {
    const asked = this._choice();
    if (
      asked === null ||
      this.adding() ||
      (asked.entry.itemIds ?? []).length > 0
    ) {
      // Offered for typed words alone; the gateway refuses `newLine` beside
      // products.
      return;
    }
    // What the last press said is over, and a second refusal of the same kind is said
    // again.
    this._choice.set({ ...asked, step: addChoiceStepSent(asked.step) });
    await this._addTo(
      asked.listId,
      asked.entry,
      { newLine: true, categoryId },
      asked.words
    );
  }

  /** Back from the category step to the question: what the step said last is over. */
  protected leaveChoiceStep(): void {
    this._choice.update((asked) =>
      asked === null ? null : { ...asked, step: addChoiceStepLeft(asked.step) }
    );
  }

  /**
   * Back from the second question to the lists, unchanged. Focus goes back into the
   * field, where it was while the lists were asked, with the words that were typed
   * there: for a card, the search that found it and never the card's name, which a
   * plus would then add as typed words with no product. The query is left on those
   * words, so the typeahead stays open on them as it was before the pick.
   */
  protected backToLists(): void {
    const asked = this._choice();
    this._choice.set(null);
    if (asked !== null) {
      this._composer()?.restore(asked.words);
    }
  }

  /**
   * The picker was waved away: a press outside it, or Escape, which has already
   * handed focus back to the button. The words stay in the field.
   */
  protected dismissPicker(): void {
    this._closePicker();
  }

  private _closePicker(): void {
    this._waiting = null;
    this._choice.set(null);
    this.pickerAnchor.set(null);
  }

  /** The name of a covered list, as the picker draws it, or nothing. */
  private _listNameOf(listId: string): string {
    return (
      this._store.lists().get(listId)?.name ??
      this.pickerRows().find((row) => row.listId === listId)?.name ??
      ''
    );
  }

  /** Whether the composer's field is empty, as a cleared or a sent field is. */
  private _fieldIsEmpty(): boolean {
    return (this._composer()?.content().trim() ?? '') === '';
  }

  /** Whether the composer's field still holds these words, which an add sent. */
  private _fieldHolds(content: string): boolean {
    return this._composer()?.content().trim() === content;
  }

  /**
   * The name and number the row holding a line is drawn with (velista `0139` and
   * `0077`): the row's own name, and the entry's count under a list heading or the
   * row's everywhere else. The rows the basket draws first, then the store's for a
   * row a filter hides. Null when no row holds the line.
   */
  private _shownRow(lineId: string): {
    readonly name: string;
    readonly quantity: number;
    readonly unit: LineUnit;
  } | null {
    const drawn = this.resultRows().find((each) =>
      each.entry === null
        ? each.row.entries.some((held) => held.lineId === lineId)
        : each.entry.lineId === lineId
    );
    const row =
      drawn?.row ??
      this._store
        .rows()
        .find((each) => each.entries.some((held) => held.lineId === lineId));
    if (row === undefined) {
      return null;
    }
    return {
      name: basketRowName(
        row,
        this._store.products(),
        this._translator,
        this._locale()
      ),
      quantity: drawn?.entry?.left ?? row.left,
      unit: drawn?.entry?.unit ?? row.unit,
    };
  }

  /**
   * Mark the rows of the lines an add raised or met (velista `0170`, target 4), and
   * bring the first marked row to the centre when it is out of view, as the zone
   * list does (velista `0185`). `found` runs after the next render, with the drawn
   * row that holds any of them, or null. `block` is where a row out of view lands.
   */
  private _markTook(
    lineIds: readonly string[],
    found?: (row: HTMLElement | null) => void,
    block: ScrollLogicalPosition = 'center'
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
          column?.querySelectorAll<HTMLElement>('[data-line-ids]') ?? []
        );
        const row = rows.find((candidate) =>
          (candidate.dataset['lineIds'] ?? '')
            .split(' ')
            .some((lineId) => lineIds.includes(lineId))
        );
        if (column === undefined || row === undefined) {
          found?.(null);
          return;
        }
        // The field is pinned over the top of the column, so a row behind it is out
        // of view, and one scrolled to stops below it (velista `0226`).
        const covered =
          column.querySelector('.composer-dock')?.getBoundingClientRect()
            .height ?? 0;
        column.style.setProperty('--basket-dock-size', `${covered}px`);
        if (!rowInView(row, column, covered)) {
          // Instant: the edge is the news, not the trip.
          row.scrollIntoView?.({ block, behavior: 'auto' });
        }
        found?.(row);
      },
      { injector: this._injector }
    );
  }

  /**
   * What the composer offers under the field, in the **server's** order.
   *
   * Never re-sorted here, for the reason written on `CatalogApi.suggest`: the
   * client holds none of the prices, scopes or synonyms that decided it.
   */
  protected readonly suggestions = signal<readonly CatalogSuggestion[]>([]);

  /**
   * The catalog is being asked, for the composer's skeleton cards (velista `0101`).
   * The list page's rule, for the reason the search itself is the list page's.
   */
  protected readonly suggesting = signal(false);

  /**
   * The words {@link suggestions} answer, or null when nothing has been asked. The
   * list page's rule (velista `0108`): the composer's no results row and a group
   * card's synonym both read it.
   */
  protected readonly suggestedFor = signal<string | null>(null);

  /**
   * The lines in this basket already holding what a card offers (velista `0101`,
   * section 4): one per entry of the row of that product (velista `0139`, section
   * 5), because the same product reaches the basket from several lists.
   *
   * The words are the line's own, and the list above them is named only where
   * this reader was served that list. How many is the entry's whole ask,
   * `asked` (velista `0200`), and the stepper moves only where the server says that entry's
   * demand may change. While a write to its row is in flight the stepper is
   * disabled, as the row's own is, because the demand write is not optimistic and
   * a second press would resend the same step. A group is held by nothing here: a basket row names products,
   * not the group a line followed.
   */
  protected readonly holdingsOf = computed(() => {
    const rows = this._store.rows();
    const lists = this._store.lists();
    const products = this._store.products();
    const busy = this.busyRows();
    const names = this._itemNames;
    return (suggestion: CatalogSuggestion): readonly SuggestionHolding[] => {
      if (suggestion.kind !== 'item') {
        return [];
      }
      return rows
        .filter((row) => row.productId === suggestion.item.id)
        .flatMap((row) =>
          row.entries.map((entry) => ({
            key: `${row.rowKey}:${entry.lineId}`,
            lineId: entry.lineId,
            text: entry.content === '' ? row.content : entry.content,
            listName:
              entry.listId === null
                ? null
                : (lists.get(entry.listId)?.name ?? null),
            // The open run's amount while presses gather, then the amount of
            // its write until that answers (velista `0188`).
            quantity: this._holdingRuns.shown(
              entry.lineId,
              this._sending().get(entry.lineId)?.to ?? entry.asked
            ),
            unit: entry.unit,
            // The line's step over every product it holds, as its list steps
            // it (velista `0186`, decision A; the owner, 2026-11-12). The
            // card's own product stands in for a record not read yet.
            step: basketLineStep(
              entry,
              products,
              (itemId) =>
                names.nameOf(itemId) ??
                (itemId === suggestion.item.id ? suggestion.item : null)
            ),
            editable: entry.demandEditable,
            busy: busy.has(row.rowKey),
          }))
        );
    };
  });

  /**
   * Where a card's "Details" opens a product: the product's own page (velista
   * `0134`, section 8). Its back control pops, so it lands back on this basket.
   * Null for a guest, because every catalog read needs an account and a
   * link that ends on a sign in wall is not a way through to the product.
   */
  protected readonly productLink = computed(() => {
    if (this._store.me()?.kind === 'GUEST') {
      return null;
    }
    const locale = this._locale();
    return (itemId: string): string =>
      productPagePath(locale, this._basePath, itemId);
  });

  /** The amount of each run whose demand write has not answered, by line. */
  private readonly _sending = signal<
    ReadonlyMap<string, { readonly to: number }>
  >(new Map());

  /** The holding each open run belongs to, for the sentence after its write. */
  private readonly _runHoldings = new Map<string, SuggestionHolding>();

  /** The card each open run was stepped on, for the question after its write. */
  private readonly _runCards = new Map<string, string>();

  /**
   * The newest demand write sent from a card for each line, numbered, so an
   * answer can tell whether a newer run of the line went out after it (velista
   * `0208`).
   */
  private readonly _holdingSent = new Map<string, number>();
  private _holdingCount = 0;

  /**
   * A card's steps on one line, gathered into one demand write per run (velista
   * `0188`, section 5.6): a hold repeats ten times a second, which would otherwise be
   * ten writes a second. The card draws the run's amount while it is open.
   */
  private readonly _holdingRuns = quantityRuns<string>((lineId, run) => {
    const holding = this._runHoldings.get(lineId);
    const card = this._runCards.get(lineId) ?? null;
    this._runHoldings.delete(lineId);
    this._runCards.delete(lineId);
    if (holding !== undefined) {
      void this._sendHolding(holding, run, card);
    }
  });

  /** A card's stepper stepped one list's demand. */
  protected changeHolding(change: SuggestionHoldingChange): void {
    this._runHoldings.set(change.holding.lineId, change.holding);
    if (change.cardKey !== undefined) {
      this._runCards.set(change.holding.lineId, change.cardKey);
    }
    this._holdingRuns.step(change.holding.lineId, {
      from: change.from,
      to: change.to,
      repeat: change.repeat,
    });
  }

  /**
   * One run of a card's stepper, as one list's demand (velista `0101`, section 2):
   * `POST rows/{lineId}/demand` with the run's last `to` as the list's new whole
   * ask, and the entry's `left` the run started from as `from` (backend `0274`,
   * velista `0200`), and the same sentences after it. It is sent under the line
   * itself (backend `0201`), because a row's key can change under the panel while
   * somebody else adds or settles.
   */
  private async _sendHolding(
    holding: SuggestionHolding,
    run: QuantityRun,
    card: string | null = null
  ): Promise<void> {
    const change = { holding, from: run.from, to: run.to };
    // A rising ask asks the answer what it took into the ask (velista `0208`,
    // target state 18), when there is a card to ask on. A lowering never does,
    // and neither does a write the page's teardown flushes.
    const raising =
      run.to > run.from && card !== null && !this._teardown.destroying;
    const sent = ++this._holdingCount;
    this._holdingSent.set(holding.lineId, sent);
    this._extraHost.dropWaiting(holding.lineId);
    // The demand write is not optimistic, so the run's amount stays drawn until
    // it answers: the card does not jump back to the old amount and then forward.
    const sending = { to: run.to };
    const lineId = holding.lineId;
    this._sending.update((all) => new Map(all).set(lineId, sending));
    // The run started from an ask; the route checks the line's `left`, which is
    // that ask less what this basket's buys met of it.
    const entry = this._store
      .rowFor(lineId)
      ?.entries.find((held) => held.lineId === lineId);
    const met = entry === undefined ? 0 : entry.asked - entry.left;
    const from = Math.max(0, run.from - met);
    const result = await this._store
      .setDemand({
        lineId,
        quantity: run.to,
        from,
        ...(raising ? { reportExtra: true as const } : {}),
      })
      .finally(() =>
        this._sending.update((all) => {
          if (all.get(lineId) !== sending) {
            return all;
          }
          const next = new Map(all);
          next.delete(lineId);
          return next;
        })
      );

    if (result === null) {
      this._say(
        this._wordsOf(
          withCount(
            basketErrorKey(this._store.error(), 'basket.demand'),
            change.from
          )
        )
      );
      return;
    }

    if (this._store.lineLeft(result, change.holding.lineId)) {
      this._say(
        this._translator.t(
          'basket.demand.nothingLeft',
          undefined,
          this._locale(),
          { name: change.holding.text }
        )
      );
    }

    if (raising && card !== null && result.extra !== undefined && !this._gone) {
      this._askOnCard(lineId, card, result.extra, sent);
    }
  }

  /**
   * A sheet opened over the page, as on the list page (velista `0208`): the page's
   * own question, open or waiting for its card to come back in sight, is dropped
   * with no answer, and its line keeps the amount set. A sheet asks its own.
   */
  onSheetOpened(): void {
    this._extraHost.drop();
  }

  /**
   * A card's rising ask answered with what it took into the ask (velista `0208`,
   * target state 18): asked on the card's stepper of that line, below it as the
   * composer's cards ask, with the card kept in sight. Y is the answered entry's
   * `asked`, which the card shows from this answer on, and Z what "Count the
   * extra" leaves. A card the results no longer draw, a sheet over the page or a
   * newer run of the line asks nothing, and the ask set stands.
   */
  private _askOnCard(
    lineId: string,
    cardKey: string,
    extra: AbsorbedExtra,
    sent: number
  ): void {
    const column = this._column()?.nativeElement;
    const row = this._store.rowFor(lineId);
    const entry = row?.entries.find((held) => held.lineId === lineId);
    if (column === undefined || row === null || entry === undefined) {
      return;
    }
    const card = () =>
      Array.from(column.querySelectorAll<HTMLElement>('[data-card]')).find(
        (held) => held.dataset['card'] === cardKey
      ) ?? null;
    const shown = entry.asked;
    const expect = entry.left;
    const rowKey = row.rowKey;
    this._extraHost.ask({
      lineId,
      zoneId: this._zoneOf(entry.listId),
      unit: entry.unit,
      extra,
      shown,
      origin: () =>
        Array.from(
          card()?.querySelectorAll<HTMLElement>(
            'li[data-line] > lib-quantity-stepper'
          ) ?? []
        ).find((held) => held.parentElement?.dataset['line'] === lineId) ??
        null,
      keepInSight: card,
      side: 'below',
      count: () => this._countExtra(rowKey, lineId, extra.countable, expect),
      inFront: () => !this._gone && this._inFront(column),
      current: () =>
        this._holdingSent.get(lineId) === sent &&
        !this._holdingRuns.pending().has(lineId),
    });
  }

  /**
   * An add of "Add or find" raised a line over extra already bought (velista
   * `0208`, target state 19): the question is asked on the row's "Lists and
   * amounts". A line at 0 is new to this client, and only the read the add asks
   * for names its row, so it is waited for. A page gone or covered meanwhile asks
   * nothing.
   */
  private async _askInLists(
    lineId: string,
    extra: AbsorbedExtra
  ): Promise<void> {
    if (this._store.rowFor(lineId) === null) {
      await this._store.refresh();
    }
    // The add emptied the field, which closes the search by popping its entry: a
    // sheet pushed before that pop would be the entry it pops.
    await this._searchSettled();
    const row = this._store.rowFor(lineId);
    const column = this._column()?.nativeElement;
    if (
      this._gone ||
      row === null ||
      column === undefined ||
      // The person is typing the next item, in the field the add left focused: a
      // sheet pushed now would take the field from them and race the search's
      // push. Nothing is asked, and the ask set stands.
      this.typing() ||
      this.searchOpen() ||
      !this._inFront(column)
    ) {
      return;
    }
    // Where a change of product from the sheet lands: this page, one entry below
    // the sheet this pushes (`ChangeLandingStore.pageBelow`).
    this._landings.notePage(this._store.address(), row, this._history.depth());
    // Velista `0208`, target state 19 (the removable handoff): the question is
    // asked on the row's "Lists and amounts", which this opens.
    await this._handoff.send({ rowKey: row.rowKey, lineId, extra }, () =>
      this._router.navigate(sheetSegments('rows', row.rowKey, 'lists'), {
        relativeTo: this._route,
        queryParams: this._search.kept(this._route),
      })
    );
  }

  /**
   * Until a search the emptied field is closing has popped its entry, at most
   * {@link SEARCH_SETTLE_MS}: the close runs from an effect, and lands a turn
   * after the router hears the pop.
   */
  private async _searchSettled(): Promise<void> {
    const until = Date.now() + SEARCH_SETTLE_MS;
    while (
      !this._gone &&
      Date.now() < until &&
      (this._closing || (this.searchOpen() && !this.typing()))
    ) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /**
   * Whether the basket page itself is what the person is looking at: no sheet over
   * it (a sheet is a child route), no picker or dialog, and the document not
   * hidden (velista `0208`).
   */
  private _inFront(column: HTMLElement): boolean {
    const doc = column.ownerDocument;
    return (
      !this._route.firstChild &&
      this.pickerAnchor() === null &&
      doc.visibilityState !== 'hidden' &&
      doc.querySelector('dialog[open]') === null
    );
  }

  /** The group of a covered list, whose members name the buyers, or none. */
  private _zoneOf(listId: string | null): string {
    if (listId === null) {
      return '';
    }
    const zoneId = this._store.lists().get(listId)?.zoneId ?? '';
    if (zoneId !== '' && this._store.me()?.kind !== 'GUEST') {
      void this._names.ensure(zoneId);
    }
    return zoneId;
  }

  /**
   * "Count the extra" (velista `0208`, target states 4 and 18): the store lowers
   * the entry by what the report made countable at once, expecting it to still
   * hold the `left` the answer gave.
   */
  private async _countExtra(
    rowKey: string,
    lineId: string,
    amount: number,
    expect: number
  ): Promise<ExtraCountOutcome> {
    const outcome = await this._store.countExtra(
      rowKey,
      lineId,
      amount,
      expect
    );
    return basketCountOutcome(outcome);
  }

  /**
   * What arrived, said once, in the **same** region every other sentence on this
   * screen goes through.
   *
   * One region rather than one per line, which is what makes it bearable when
   * four people add at the same time: a polite region reads whatever the node
   * last held, so simultaneous adds collapse into one sentence.
   *
   * The split's sentence is gone from it along with the split (velista `0069`,
   * removed by `0090`), which is why there is no second branch here any more.
   */
  private readonly _composer = viewChild(LineComposer);

  /** The last thing typed, which the effect below watches. */
  private readonly _query = signal('');

  protected onComposerQuery(query: string): void {
    this._query.set(query);
    // The sentence about the last add goes with the next words (velista `0185`).
    this.composerNotice.set(null);
    // The rows are searched from the first character, the catalog from the third
    // (velista `0117`).
    this._view.search(query);
    // New words are a new line: the open picker was asking about the old ones.
    if (this._waiting !== null && query.trim() !== this._waiting.content) {
      this._closePicker();
    }
  }

  /**
   * Ask the catalog, at most once per {@link SUGGEST_DEBOUNCE_MS} of quiet.
   *
   * **Identical in behaviour to the list page's, deliberately**: somebody who has
   * used velista's list screen must not have to learn a second search. The
   * container owns the debounce, the three character floor and the sequence
   * number, and the composer emits raw keystrokes and knows nothing about
   * requests (rule D1).
   *
   * The sequence number is what makes this correct rather than merely debounced:
   * two requests can be in flight when somebody types through the beat and they
   * can answer out of order, so an older answer must not replace a newer one.
   * Comparing against the query the effect was started for is not enough, since
   * the same text can be typed twice.
   *
   * The request goes to the **participant surface**, because the reader may hold
   * no account token, and it is scoped to the basket's own shopping profile
   * rather than to the reader's. Both of those are the store's business.
   */
  private _suggestSeq = 0;

  private readonly _suggestEffect = effect((onCleanup) => {
    const query = this._query().trim();

    // With or without a list chosen: the list is asked for at the moment of adding
    // (velista `0116`), so the field searches from the first word.
    if (query.length < SUGGEST_MIN_CHARS) {
      // Cleared synchronously rather than after the debounce: a dropdown that
      // lingered over a field somebody has just emptied is offering matches for
      // nothing.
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
      void this._store.suggest(query).then((found) => {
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
   * Add a line to the list picked for it, from the field or from a suggestion
   * (velista `0092`, section 7.4, and `0116`).
   *
   * **It names a list, and the add goes through that list's own rules.** So it
   * can land on a line the list already held (backend `0091`), and it can land
   * unapproved on a list that does not auto approve — in which case the row is
   * drawn with its caption, is buyable, and differs in nothing else. The person
   * who typed "batteries" sees batteries.
   *
   * **Not optimistic**, which is the opposite of the list page and is velista
   * `0053` section 7 unchanged: four people are working this basket at once, and
   * a row that appeared locally and then moved when the server answered is a row
   * somebody might tap in between. The store folds the answered row.
   *
   * A failed add puts the text back in the field. Losing six characters is
   * nothing; losing the item somebody just remembered in an aisle is the failure
   * this screen cannot afford.
   */
  private async _addTo(
    listId: string,
    entry: LineComposerSubmit,
    options?: AddLineOptions,
    askedWords?: string
  ): Promise<void> {
    const itemIds = entry.itemIds ?? [];
    // The words in the field as the add goes, or as the question was asked: a
    // card's name is not what the field holds, so a landed card clears the field
    // only while it still holds these, and a failed one puts these back.
    const words = askedWords ?? this._composer()?.content().trim() ?? '';
    // The basket the add was sent from. A sentence about it is not said on another
    // one the page has followed to since (velista `0185`).
    const basketId = this._store.basket()?.id ?? null;
    const stillHere = () => (this._store.basket()?.id ?? null) === basketId;
    // The lines this basket already shows, so an answer naming one of them is a
    // raise: the basket route answers the lines and not whether they were new.
    const held = new Set(
      this._store.rows().flatMap((row) => row.entries.map((e) => e.lineId))
    );
    const result = await this._store.addLine({
      targetListId: listId,
      content: entry.content,
      // A card's one step and its unit, grams for a product sold by the kilo
      // (velista `0182`); a typed name states neither (velista `0185`).
      ...(entry.quantity === undefined ? {} : { quantity: entry.quantity }),
      ...(entry.unit === undefined ? {} : { unit: entry.unit }),
      ...(itemIds.length > 0 ? { itemIds } : {}),
      // A chosen card is not named (velista `0144`, section 3).
      ...(itemIds.length > 0 && entry.named === false ? { named: false } : {}),
      // What the add says about lines the list holds (backend `0228`), for a
      // product too since the owner's ruling of 2026-11-16, and never `newLine`
      // beside products (backend `0260`, rule 7).
      ...(options?.askIfAmbiguous === true ? { askIfAmbiguous: true } : {}),
      ...(options?.intoLineId === undefined
        ? {}
        : { intoLineId: options.intoLineId }),
      ...(options?.newLine === true && itemIds.length === 0
        ? {
            newLine: true,
            // Null is an answer of its own: "No category" (backend `0300`).
            ...(options.categoryId === undefined
              ? {}
              : { categoryId: options.categoryId }),
          }
        : {}),
      // An add that raises a line answers what the raise took into the ask
      // (velista `0208`, target state 19).
      reportExtra: true,
    });

    if (this._gone) {
      // The page went while the add was out. The store holds what the server
      // answered; nothing is left to mark, say or ask on, and a render hook of a
      // destroyed page would throw.
      return;
    }

    // The words were held in the field while the add was out, a card's too. Whether
    // the popover that sent them is still open for them is read off the add itself,
    // never off the anchor alone: a press outside closes it while the add is in
    // flight, and the answer still belongs to these words.
    const typed = itemIds.length === 0;
    const asking = this._waiting === entry && this.pickerAnchor() !== null;

    if (result === null) {
      const choice = toAddChoice(this._store.error());
      if (choice !== null && asking) {
        // Which line takes it? The popover's content becomes the question, in
        // place, with the picked list above its title (target 6).
        void this._itemNames.ensure(
          choice.lines.flatMap((line) => line.itemIds)
        );
        // Names the category of each row, and a new line goes in one (velista `0230`,
        // target 15). A tree that could not be read before is asked for again.
        void this._categories.ensure();
        const listName = this._listNameOf(listId);
        this._choice.set({
          listId,
          listName: listName === '' ? null : listName,
          entry,
          words: typed ? entry.content : words,
          choice,
          step: ADD_CHOICE_STEP_FRESH,
        });
        return;
      }
      if (choice !== null) {
        // The question came back after the popover was waved away. Nothing failed
        // and nothing is said: the words are still in the field, and the plus asks
        // again.
        return;
      }
      const failure = this._store.error();
      if (
        options?.newLine === true &&
        options.categoryId !== undefined &&
        !(failure instanceof GatewayError && failure.code === 'basket_finished')
      ) {
        // Said where it was asked for, whatever the reason: on the category step
        // (velista `0230`, targets 12 and 16), and under the field when the picker
        // was waved away before the answer. A trip that is over takes the field and
        // the picker with it, and is said below.
        const problem = toAddChoiceProblem(failure, options.categoryId);
        const asked = this._choice();
        const copy = addChoiceProblemCopy(
          problem,
          basketErrorKey(failure, 'basket.addLine'),
          asking && asked !== null
            ? addChoiceName(asked.choice, asked.entry.content)
            : entry.content
        );
        if (asking && asked !== null) {
          this._choice.set({
            ...asked,
            step: addChoiceStepRefused(
              asked.step,
              problem,
              options.categoryId,
              copy
            ),
          });
        } else if (stillHere()) {
          this.composerNotice.set(this._wordsOf(copy));
        }
        return;
      }
      if (asking) {
        this._closePicker();
      }
      const lineGone =
        options?.intoLineId !== undefined &&
        failure instanceof GatewayError &&
        failure.code === 'not_found';
      if (asking || this._fieldIsEmpty()) {
        // The words go back, and focus with them, into a field nobody has typed
        // in since: newer words are a newer add and stay, with their suggestions.
        // A card's are the search that found it, never the card's name, and the
        // typeahead stays on them as before the pick.
        if (typed) {
          this._query.set('');
          this.suggestions.set([]);
          this._composer()?.restore(entry.content);
        } else {
          this._query.set(words);
          this._composer()?.restore(words);
        }
      }
      if (
        options?.intoLineId !== undefined &&
        failure instanceof GatewayError &&
        failure.code === 'forbidden'
      ) {
        // This person can no longer write on that list: the sentence every refused add
        // gets, under the field. A line whose amount is not theirs to change answers
        // `alreadyOnList` instead (backend `0300`, the owner on 2026-12-23).
        if (stillHere()) {
          this.composerNotice.set(
            this._wordsOf(basketErrorKey(failure, 'basket.addLine'))
          );
        }
        return;
      }
      if (lineGone) {
        // The chosen line went while the question was open, or is no longer one the
        // add meets (backend `0260`, rule 6): a sentence of its own under the field,
        // not the basket being gone. The plus asks again with the lines as they are.
        if (stillHere()) {
          this.composerNotice.set(
            this._translator.t(
              'list.addChoice.lineGone',
              undefined,
              this._locale()
            )
          );
        }
        return;
      }
      const refusal = typed
        ? null
        : toAddUnitRefusal(this._store.error(), entry.content);
      if (refusal !== null) {
        if (!stillHere()) {
          return;
        }
        // The list counts this product in another unit (velista `0185`, section 4):
        // nothing was made, and the sentence under the field says which list and why.
        this.composerNotice.set(
          this._translator.t(
            addUnitRefusalKey(refusal, 'basket'),
            undefined,
            this._locale(),
            { name: refusal.name, list: this._listNameOf(listId) }
          )
        );
        // The line the sentence names is marked and brought into view, as an add
        // already on the list does (velista `0185`, owner ruling 45 of 2026-11-16).
        // No drawn row holds it (a filter, a line at 0): the sentence alone.
        if (refusal.lineId !== null) {
          this._markTook([refusal.lineId]);
        }
        return;
      }
      this._say(
        this._wordsOf(basketErrorKey(this._store.error(), 'basket.addLine'))
      );
      return;
    }

    // The add landed: the popover goes if it is still open for it, and the words go
    // whatever the popover's state, unless somebody typed others meanwhile.
    if (asking) {
      this._closePicker();
    }
    if (this._fieldHolds(typed ? entry.content : words)) {
      this._composer()?.sent();
    }
    // The dropdown goes with the words that produced it. Clearing it here rather
    // than in the composer keeps the two from disagreeing about whether a list is
    // open. Words typed meanwhile keep theirs.
    if (this._fieldIsEmpty()) {
      this._query.set('');
      this.suggestions.set([]);
    }

    const line = result.entries[0];
    if (result.addOutcome === 'alreadyOnList' && line !== undefined) {
      // The list already asks for it, so nothing was added (velista `0185`, A1):
      // every row of a line it met is marked, the first brought into view, and the
      // sentence names the row as it is drawn. A met line no drawn row shows (a
      // filter, a hidden list) is said under the field instead. Either way it is
      // said once: the page's live region speaks for a drawn row, the notice's own
      // region for one that is not.
      const shown = this._shownRow(line.lineId);
      const sentence = this._translator.t(
        'basket.add.alreadyOn',
        undefined,
        this._locale(),
        {
          name:
            shown?.name ?? (line.content === '' ? entry.content : line.content),
          list: this._listNameOf(listId),
        }
      );
      this._markTook(
        result.entries.map((met) => met.lineId),
        (drawn) => {
          if (!stillHere()) {
            return;
          }
          if (drawn) {
            this._say(sentence);
          } else {
            this.composerNotice.set(sentence);
          }
        }
      );
      return;
    }
    if (
      line !== undefined &&
      result.addOutcome !== 'created' &&
      (result.addOutcome === 'raised' ||
        options?.intoLineId !== undefined ||
        held.has(line.lineId))
    ) {
      // A line the basket already showed, raised: its row is marked (target 4),
      // and said as that row draws it, its name and its number. With no
      // `addOutcome` (a gateway of before backend `0260`) a raise is told by a line
      // this basket already showed.
      this._markTook([line.lineId]);
      const extra = result.extra;
      if (
        result.addOutcome === 'raised' &&
        extra !== undefined &&
        extra.countable > 0
      ) {
        void this._askInLists(line.lineId, extra);
      }
      const shown = this._shownRow(line.lineId);
      this._say(
        this._translator.t('list.addChoice.merged', undefined, this._locale(), {
          name:
            shown?.name ?? (line.content === '' ? entry.content : line.content),
          // In the row's unit: "750 g", not "750" (velista `0182`).
          quantity: formatAmount(
            shown?.quantity ?? line.left,
            shown?.unit ?? line.unit,
            this._locale()
          ),
        })
      );
      return;
    }

    this._say(
      this._translator.t('basket.added.announced', undefined, this._locale(), {
        content: line?.content ?? entry.content,
      })
    );
  }
}
