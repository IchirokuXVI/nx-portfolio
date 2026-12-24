import { NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  DOCUMENT,
  effect,
  ElementRef,
  inject,
  Injector,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorPipe,
  RokuTranslatorService,
} from '@portfolio/localization/rokutranslator-angular';
import {
  BoughtShopMemory,
  GatewayError,
  ItemNames,
  LineStore,
  listErrorKey,
  ListStore,
  MemberNames,
  REALTIME_CLIENT,
  SessionStore,
  type LineUpdateOutcome,
  type RealtimeClientI,
} from '@portfolio/velista/data-access';
import {
  APP_BASE_PATH,
  catalogName,
  defaultQuantity,
  LINE_CONTENT_MAX_LENGTH,
  LINE_QUANTITY_MAX,
  lineName,
  lineNameChange,
  lineNameRefused,
  linesWithSameName,
  NAME_QUIET_MS,
  nameTakenOnList,
  priceWordsText,
  stepAt,
  withRetryWords,
  type AbsorbedExtra,
  type BasketShop,
  type FailureCopy,
  type Line,
  type LineName,
  type LineUnit,
  type QuantityStep,
  type SettlementOutcome,
} from '@portfolio/velista/models';
import {
  appPath,
  formatAmount,
  lineIdOf,
  listIdOf,
  openedByPieceQuestion,
  quantityRuns,
  SheetNavigation,
  sheetSegments,
  zoneIdOf,
  type QuantityRun,
  type QuantityRuns,
} from '@portfolio/velista/platform';
import {
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  CommentIcon,
  ExtraAskHost,
  ExtraAskPopover,
  FailureMessage,
  LineUnitChip,
  PieceField,
  pieceKey,
  ProductRow,
  QuantityStepper,
  SheetShell,
  SpinnerIcon,
  type ExtraCountOutcome,
  type ProductRowView,
} from '@portfolio/velista/ui';
import { countOutcomeOf } from '../count-outcome';
import { LineGoneNotice, watchLineGone } from '../line-gone/line-gone';
import { type MergeQuestion } from '../line-merge-question';
import {
  canSetLineCategory,
  lineCategoryRow,
  watchCategoryLabels,
} from '../line-page/line-category';
import { selectPieceField } from '../line-page/select-line-page';
import { watchReminder } from '../line-reminder/watch-reminder';
import {
  actionsFor,
  canSetPieceEstimate,
  editScopeFor,
  indicatorsFor,
  selectAbilities,
} from '../select-list-state';
import { IgnoresEarlyPresses } from '../trip-buy-sheet/early-presses';
import { BoughtShopPane } from './bought-shop-pane';
import { LineSheetEvents } from './line-sheet-events';
import { LineWriteQueue } from './line-write-queue';
import { selectLineDetail } from './select-line-detail';

/**
 * Which of the sheet's faces is showing. `shop` is the how many step's own picker
 * (velista `0114`), a pane in its place rather than a sheet over it.
 */
type Step = 'summary' | 'howMany' | 'shop';

/** A write of the sheet that failed: thrown, or answered as failed. */
interface FailedWrite {
  readonly state: 'failed';
  readonly error: unknown;
}

function isFailed(outcome: object | string): outcome is FailedWrite {
  return (
    typeof outcome === 'object' &&
    (outcome as { state?: unknown }).state === 'failed'
  );
}

/** How long a write may go unanswered before the sheet says "Saving" (target 11). */
const SAYS_SAVING_AFTER_MS = 1000;

/** Which of the two writes of the fields failed, its words, and what to send again. */
type WriteError =
  | {
      readonly kind: 'amount';
      readonly to: number;
      readonly copy: FailureCopy;
    }
  | { readonly kind: 'name'; readonly copy: FailureCopy }
  | {
      /** What one piece weighs or holds (velista `0227`), 0 for none. */
      readonly kind: 'estimate';
      readonly to: number;
      readonly copy: FailureCopy;
    };

/** One line of the list with the same name, as the offer under the field draws it. */
export interface SameNameOffer {
  readonly id: string;
  readonly name: string;
  readonly amount: string;
  /** The product in small text, or null for "no product" said by key. */
  readonly product: string | null;
}

/** What "Merge" in the offer asked, while its question is open. */
interface MergeAsk {
  readonly question: MergeQuestion;
  readonly otherLineId: string;
}

/**
 * What the app knows about one line, and the only place a purchase is recorded
 * (velista plan 0043, sections 5.1 and 5.2).
 *
 * ## Why recording lives here and nowhere else
 *
 * Section 1.1 takes every marking control off the row. That is not the app forgetting
 * how to record a purchase, and the difference is the whole of section 5.2: without one
 * recorded purchase every history in this plan renders empty forever, and the
 * line page is a promise it cannot keep.
 *
 * So it is here, **two taps behind a deliberate open**, and never a swipe. Saying what
 * you bought is something you do standing still, once, having come back from a shop;
 * it is not something a thumb does in passing down an aisle. That distinction is the
 * plan, and putting the control anywhere quicker would undo it.
 *
 * ## The two faces
 *
 * The summary, and the how many step. One sheet rather than two because they are the
 * same gesture at two depths, and the second is a question the first asked: it arrives
 * prefilled with the whole outstanding quantity, because buying everything you asked
 * for is the ordinary case and typing a number you already know is friction.
 *
 * Buying fewer leaves the rest wanted, which is backend plan 0047 section 4.1 and is
 * what makes a basket workable across two shops in an afternoon.
 *
 * ## It is also where a line is changed (velista plans 0083 and 0221)
 *
 * A reader who may edit gets the name and the amount at the top of this sheet, and
 * everybody gets Comments, and Delete line when they may delete. There is no Save
 * button since velista `0221`: what a person changes here is saved, whichever way the
 * sheet closes. Five rules hold it together:
 *
 * - **The amount saves as the list's does.** The stepper writes through its own
 *   `quantityRuns`, a delta after the quiet beat, and a raise asks about the extra on
 *   the stepper while the sheet is open (velista `0208`).
 * - **The name saves on a pause.** {@link NAME_QUIET_MS} after the last key, on
 *   Enter, on leaving the field and when the sheet closes. The timer never writes an
 *   empty field, nor a name that would send an approved line back to approval.
 * - **One write at a time.** {@link LineWriteQueue} starts each write after the answer
 *   of the one before, and it outlives the sheet, so a close sends what is pending
 *   with nothing asked: the amount first, then the name. Each write also waits for
 *   a write the store has out for the row that opened the sheet.
 * - **A taken name is saved, and nothing merges by itself.** The rename carries
 *   `allowSameName` when the store holds another line of that name, and the sheet
 *   offers "Merge" under the field for as long as such a line exists. Only the button
 *   of the merge question merges; the earlier line keeps its place, so a merge can
 *   leave this line's id behind and the sheet follows the survivor with `leaveTo`.
 * - **A buy, a unit change and a merge wait for the writes that are out**, and hold
 *   the sheet open while their own write is out. A write of the name or the amount
 *   disables nothing.
 *
 * Comments, the category and delete are pushed, with `navigateByUrl`, so that closing them pops back
 * here. `leaveTo` would replace this sheet's entry and closing them would land on the
 * list.
 */
@Component({
  selector: 'lib-line-detail-sheet',
  imports: [
    NgTemplateOutlet,
    FailureMessage,
    RokuTranslatorPipe,
    SheetShell,
    QuantityStepper,
    LineUnitChip,
    PieceField,
    SpinnerIcon,
    CheckIcon,
    ChevronRightIcon,
    CloseIcon,
    CommentIcon,
    LineGoneNotice,
    BoughtShopPane,
    ProductRow,
    ExtraAskPopover,
  ],
  templateUrl: './line-detail-sheet.html',
  styleUrl: './line-detail-sheet.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // The question about the extra already bought (velista `0208`, target state 11),
  // one for this sheet, gone with it: a sheet closed before the answer asks nothing.
  providers: [ExtraAskHost],
  hostDirectives: [IgnoresEarlyPresses], // velista 0222, target 19
})
export class LineDetailSheet {
  private readonly _lines = inject(LineStore);
  private readonly _document = inject(DOCUMENT);
  private readonly _lists = inject(ListStore);
  private readonly _names = inject(MemberNames);
  private readonly _itemNames = inject(ItemNames);
  private readonly _session = inject(SessionStore);
  private readonly _sheet = inject(SheetNavigation);
  private readonly _router = inject(Router);
  private readonly _route = inject(ActivatedRoute);
  private readonly _localeStore = inject(RokuLocaleStore);
  private readonly _translator = inject(RokuTranslatorService);
  private readonly _basePath = inject(APP_BASE_PATH);
  private readonly _realtime = inject<RealtimeClientI>(REALTIME_CLIENT);
  private readonly _injector = inject(Injector);
  private readonly _boughtShop = inject(BoughtShopMemory);
  private readonly _events = inject(LineSheetEvents);
  private readonly _extraHost = inject(ExtraAskHost);
  private readonly _host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly _queue = inject(LineWriteQueue);

  readonly zoneId = zoneIdOf(this._route);
  readonly listId = listIdOf(this._route);
  readonly lineId = lineIdOf(this._route);

  /** What the server calculated about when the line is bought (velista `0231`). */
  private readonly _reminder = watchReminder(this.listId, this.lineId);

  readonly step = signal<Step>('summary');
  /** Why the last settle failed, drawn above the settle actions. */
  readonly failure = signal<FailureCopy | null>(null);

  /** Why the last unit change was refused, drawn under the fields. */
  readonly saveFailure = signal<FailureCopy | null>(null);

  /** A settle request is out. */
  private readonly _settling = signal(false);

  /** A unit change is out (velista `0183`): the chip and the stepper wait. */
  readonly unitPending = signal(false);

  /** A merge is out: the question's button spins and nothing else writes. */
  readonly merging = signal(false);

  /**
   * A buy, a unit change or a merge is out, which keeps the sheet from closing under
   * it. A write of the name or the amount is not: it holds nothing (target 10).
   */
  readonly holding = computed(
    () => this._settling() || this.unitPending() || this.merging()
  );

  /**
   * Which of the two settle buttons is waiting for the writes that are out before it
   * goes on (velista `0221`, the owner's rule of 2026-12-18 for D6), or null.
   */
  readonly waitingFor = signal<'bought' | 'notAvailable' | null>(null);

  readonly maxLength = LINE_CONTENT_MAX_LENGTH;

  /** What the name field holds. */
  readonly name = signal('');

  /** Which write of the fields failed, with its sentence and "Try again" (target 12). */
  readonly writeError = signal<WriteError | null>(null);

  /**
   * What the end of the line of the label "Name" says (target 11): nothing, "Saving"
   * after a second with no answer, or "Saved" after an accepted write until the next
   * change.
   */
  readonly saveState = signal<'idle' | 'saving' | 'saved'>('idle');

  /** The merge question, while it is being asked. */
  readonly mergeAsk = signal<MergeAsk | null>(null);
  /** Why the merge was refused, drawn in the question's pane. */
  readonly mergeFailure = signal<FailureCopy | null>(null);

  /** Following the survivor of a merge, which is this sheet leaving on purpose. */
  private readonly _leaving = signal(false);

  /**
   * The line going away under the sheet (velista plan 0083).
   *
   * Quietly for the reader's own delete, which is how back after a delete lands on the
   * list rather than on this sheet. With a sentence when somebody else deleted it, or
   * when the URL named a line that is not on the list. Held while a merge is out,
   * because a merge marks this line gone and follows the survivor itself.
   */
  readonly gone = watchLineGone({
    listId: this.listId,
    lineId: this.lineId,
    close: () => this.dismiss(),
    paused: computed(() => this.merging() || this._leaving()),
  });

  private readonly _question = viewChild<ElementRef<HTMLElement>>('question');
  private readonly _title = viewChild<ElementRef<HTMLElement>>('title');
  private readonly _nameField =
    viewChild<ElementRef<HTMLInputElement>>('nameField');

  /** Whether this client is announcing itself as editing the line. */
  private _announcing = false;

  /**
   * What the name field held when it last agreed with the line, or null before the
   * line was drawn. A realtime update redraws the field only while it still holds
   * this, so an update never overwrites what the reader typed (section 4).
   */
  private _nameBase: string | null = null;

  /** Name writes queued or out. The field is not redrawn from the line meanwhile. */
  private _nameWrites = 0;

  /** The timer of the name's pause (target 5). */
  private _nameTimer: ReturnType<typeof setTimeout> | null = null;

  /** The timer that says "Saving" after a second with no answer. */
  private _savingTimer: ReturnType<typeof setTimeout> | null = null;

  /** Writes of this sheet that failed, counted, so a wait can tell one failed. */
  private _failures = 0;

  /** A write that failed after the sheet closed, for the page under it. */
  private _failedAfterClose: FailedWrite | null = null;

  /** Whether the line was above 0 when the sheet opened (target 4). */
  private _openedAbove: boolean | null = null;

  /** A flush that must not report the extra: a buy, a unit change or a merge. */
  private _quiet = false;

  /**
   * Where focus went when something in the sheet last lost it, until something in the
   * sheet takes focus. Read in the capture phase, so before the stepper's own blur
   * commits its draft: a blur toward a control marked `data-flush-quietly` writes that
   * draft with no report.
   */
  private _blurredTo: Element | null = null;

  /** Whether the name field is in an IME composition (a candidate being chosen). */
  private _composing = false;

  /**
   * The amount of the newest run handed to the queue and not started yet. The run
   * left `pending` and the store is not patched until its write starts, so this is
   * what the stepper draws meanwhile.
   */
  private readonly _queuedAmount = signal<number | null>(null);

  /** The newest amount write of this sheet, numbered, so an older answer asks nothing. */
  private _sentRuns = 0;

  /** How many the how many step is offering to record. */
  readonly howMany = signal(1);

  /** What the line counts in (velista `0182`), a count while it is not read yet. */
  readonly unit = computed<LineUnit>(() => this.detail()?.unit ?? 'UNIT');

  /** The product's step (velista `0186`), or null for the unit's default. */
  readonly productStep = computed(() => this.detail()?.step ?? null);

  /**
   * The least the how many step's minus reaches, and the amount it opens at when
   * nothing is wanted: one step of the line's product. Only the buttons stop here
   * (the owner's ruling 44 of 2026-11-16): a typed amount is kept down to
   * {@link howManyTypedFloor}.
   */
  readonly howManyFloor = computed(() =>
    stepAt(0, this.unit(), this.productStep())
  );

  /**
   * The least a typed amount records: one base unit, 1 g, 1 ml or one piece
   * (ruling 44). Recording nothing is never offered, so it is not 0.
   */
  readonly howManyTypedFloor = 1;

  /** A quantity of this line in words: "3" for a count, "750 g" for a weight. */
  wordsOf(quantity: number, unit: LineUnit = this.unit()): string {
    return formatAmount(quantity, unit, this._localeStore.locale());
  }

  /** Which product it will record, on a line carrying more than one. */
  readonly chosenItemId = signal<string | null>(null);

  readonly max = LINE_QUANTITY_MAX;

  /**
   * Where it was bought, or null for not saying (velista `0114`).
   *
   * Optional in every sense: the step starts on the last shop this device named and
   * on nothing when there is none, it can be cleared, and a purchase with no shop is
   * recorded exactly as it was before the question existed.
   */
  readonly chosenShop = signal<BasketShop | null>(null);

  /** The chosen shop as the step's row prints it: the chain, then its own name. */
  readonly chosenShopName = computed(() => {
    const shop = this.chosenShop();
    if (shop === null) {
      return null;
    }
    const locale = this._localeStore.locale();
    const chain = catalogName(shop.chain, locale);
    const label = shop.label === null ? '' : catalogName(shop.label, locale);
    return label === '' || label === chain ? chain : `${chain} ${label}`;
  });

  /** The chosen shop's street and town, under its name, when the catalog has them. */
  readonly chosenShopWhere = computed(() => {
    const shop = this.chosenShop();
    const where = [shop?.address ?? null, shop?.city ?? null]
      .filter((part): part is string => part !== null && part.trim() !== '')
      .join(', ');
    return where === '' ? null : where;
  });

  private readonly _shopRow =
    viewChild<ElementRef<HTMLButtonElement>>('shopRow');

  /**
   * The history, fetched once when the sheet opens.
   *
   * Not in a resolver, because the sheet is useful before it arrives: the quantity, the
   * products and both buttons come off the line, which is already in the store. Only
   * the two history rows wait, and they say so by being absent rather than by holding
   * the sheet closed.
   */
  private readonly _load = effect(() => {
    const lineId = this.lineId();
    untracked(() => void this._lines.loadSettlements(lineId));
  });

  /**
   * The product names, from the catalog (velista plan 0047, section 1).
   *
   * Its own effect rather than part of the one above, because it depends on the line's
   * product set and not on the id: a set edited while the sheet is open resolves the
   * new product without the history being read again. The lines offered for a merge
   * are named here too, so their products are asked for with this line's.
   *
   * Nothing waits for it. The chips draw with no names until it lands, and if it never
   * does, the sheet says the names could not be loaded and stays entirely usable: the
   * quantity, both buttons and the history are all off the line.
   */
  private readonly _loadNames = effect(() => {
    const itemIds = [
      ...(this._line()?.itemIds ?? []),
      ...this._sameNameLines().flatMap((other) => other.itemIds),
    ];
    untracked(() => void this._itemNames.ensure([...new Set(itemIds)]));
  });

  private readonly _listLines = computed(() =>
    this._lines.linesIn(this.listId())
  );

  private readonly _line = computed(() =>
    this._listLines().find((line) => line.id === this.lineId())
  );

  private readonly _list = computed(() =>
    this._lists.listsIn(this.zoneId()).find((list) => list.id === this.listId())
  );

  private readonly _abilities = computed(() =>
    selectAbilities(this._list()?.myPermissions ?? [])
  );

  /**
   * `WRITE`, since backend plan 0131: the list page and the basket now ask one
   * rule who may record a purchase, and a `WRITE` holder already settled the same
   * line from the basket. Approving, and moving an approved quantity, keep
   * `DECIDE`, which is why the stepper does not follow this.
   */
  private readonly _canSettle = computed(
    () => this._abilities().canWrite || this._abilities().canManage
  );

  /**
   * Which fields this reader may change on this line, or null for none.
   *
   * `editScopeFor`, the one expression the edit sheet asked before it was deleted, so
   * the fields and the server's refusal cannot disagree.
   */
  readonly scope = computed(() => {
    const line = this._line();
    return line === undefined ? null : editScopeFor(line, this._abilities());
  });

  /** Whether Delete line is drawn. */
  readonly canDelete = computed(() => {
    const line = this._line();
    return (
      line !== undefined &&
      actionsFor(line, this._abilities()).includes('delete')
    );
  });

  /** The line, when this reader may put it in a category (velista `0225`). */
  private readonly _categoryLine = computed(() => {
    const line = this._line();
    return line !== undefined && canSetLineCategory(line, this._abilities())
      ? line
      : undefined;
  });

  private readonly _categoryLabelOf = watchCategoryLabels(this._categoryLine);

  /**
   * The category row under the amount, or null for a line with a product and for a
   * reader who may not write the list. It opens a sheet that saves by itself.
   */
  readonly category = computed(() => {
    const line = this._categoryLine();
    if (line === undefined) {
      return null;
    }
    const locale = this._localeStore.locale();
    this._translator.loaded();
    return lineCategoryRow(line, {
      categoryLabelOf: this._categoryLabelOf,
      canSetCategory: true,
      locale,
      translate: (key) => this._translator.t(key, undefined, locale),
    });
  });

  /** The line's comment count, the same number its row shows. */
  readonly commentCount = computed(() =>
    this._lines.commentCountOf(this.lineId())
  );

  /** The name a line is drawn with (velista `0144`), from the names this sheet asked for. */
  private _nameOf(line: Line): LineName {
    return lineName(
      line,
      (itemId) => this._itemNames.nameOf(itemId)?.name ?? null,
      this._localeStore.locale(),
      this._itemNames.pricesOf,
      this._itemNames.sizingOf
    );
  }

  /**
   * The name the line is drawn with, and what its field starts with (velista
   * `0144`). The names of the products are asked for by this sheet already.
   */
  private readonly _name = computed(() => {
    const line = this._line();
    return line === undefined ? null : this._nameOf(line);
  });

  /** The product's name, as the hint of an empty name field. */
  readonly productName = computed(() => this._name()?.productName ?? null);

  /**
   * The other lines of the list with the saved name of this one (target 13 to 15),
   * never the text being typed: the earliest first, three at most.
   */
  private readonly _sameNameLines = computed((): readonly Line[] => {
    const line = this._line();
    if (line === undefined || this.scope() === null) {
      return [];
    }
    return linesWithSameName(line, this._listLines(), (held) =>
      held === line ? (this._name()?.text ?? '') : this._nameOf(held).text
    );
  });

  /** The offer under the name field, one row for each line of {@link _sameNameLines}. */
  readonly sameName = computed((): readonly SameNameOffer[] =>
    this._sameNameLines().map((other) => {
      const drawn = this._nameOf(other);
      return {
        id: other.id,
        name: drawn.text,
        amount: this.wordsOf(other.quantity, other.unit),
        product: other.itemIds.length === 0 ? null : drawn.productName,
      };
    })
  );

  /**
   * Whether the name the reader types puts the line back to awaiting approval (plan
   * 0066, section 3): `content` scope, which is a writer on an approved line who holds
   * neither `DECIDE` nor `MANAGE`, on a list that does not approve lines by itself. The
   * timer does not write such a name (target 7).
   */
  private readonly _unapproves = computed(
    () =>
      this.scope() === 'content' && !(this._list()?.autoApproveLines ?? false)
  );

  /** The name field was typed into since the sheet opened. */
  private readonly _nameTouched = signal(false);

  /** The sentence about approval, under the field from the first key (target 7). */
  readonly warnsAboutUnapproval = computed(
    () => this._nameTouched() && this._unapproves()
  );

  /**
   * The amount the stepper draws: the open run, then a run handed to the queue that
   * has not started, then the line as the store holds it. A failed write is put back
   * by the store, so the stepper goes back to what the list holds (target 12).
   */
  readonly amount = computed(() => {
    const line = this._line();
    if (line === undefined) {
      return 0;
    }
    return this.runs.shown(line.id, this._queuedAmount() ?? line.quantity);
  });

  /**
   * Seeds the name field from the line, and redraws it when the line changes under a
   * reader who has not touched it. Not while a name write is queued or out, nor after
   * one failed: the field then holds what the reader typed, and the store's rename
   * and its putting back are not updates from somebody else.
   */
  private readonly _seed = effect(() => {
    const line = this._line();
    const drawn = this._name();
    if (line === undefined || drawn === null) {
      return;
    }
    untracked(() => {
      this._openedAbove ??= line.quantity > 0;
      if (this._nameWrites > 0 || this.writeError()?.kind === 'name') {
        return;
      }
      // Empty for a line with no name of its own (velista `0144`, section 5). It
      // can move once the products' names land and show that a name is a
      // product's, and the field follows while nobody has typed in it.
      const field = drawn.field;
      const name = this.name();
      if (this._nameBase === null || name === this._nameBase) {
        this.name.set(field);
        this._nameBase = field;
      } else if (name === field) {
        this._nameBase = field;
      }
    });
  });

  /**
   * Who is out buying this line, as a name.
   *
   * The claim comes off the line, exactly as the row's does (backend plan 0052,
   * section 4), so the header and the row it opened from cannot disagree about it.
   */
  private readonly _claimedByUserId = computed(() =>
    this._lines.claimOf(this.lineId())
  );

  readonly detail = computed(() => {
    const line = this._line();
    const claimedBy = this._claimedByUserId();
    // Read so the size words of the choices are drawn again once the words
    // arrive: on a cold load onto this sheet's URL they come after the line.
    this._translator.loaded();

    return selectLineDetail({
      line,
      settlements: this._lines.settlementsOf(this.lineId()),
      calculated: this._reminder(),
      // The catalog, through `ItemNames`, and never the fixture in `catalog-memory`
      // this used to read (section 1). Against a real catalog every one of its ids
      // missed, and this sheet told the reader their line had no products.
      itemNameOf: (itemId) => this._itemNames.nameOf(itemId),
      pricesOf: this._itemNames.pricesOf,
      productOf: this._itemNames.sizingOf,
      namesUnavailable: this._itemNames.anyFailed(line?.itemIds ?? []),
      nameOf: (userId) => this._names.nameOf(this.zoneId(), userId),
      callerUserId: this._session.userId(),
      locale: this._localeStore.locale(),
      translate: (key, args) =>
        this._translator.t(key, undefined, this._localeStore.locale(), args),
      canSettle: this._canSettle(),
      // The row's own indicators, from the row's own function, rather than the `[]`
      // this passed since 0043 (section 5). A row showing "bought" that opened a sheet
      // showing nothing was two answers to one question, a tap apart.
      indicators: line === undefined ? [] : indicatorsFor(line, claimedBy),
      claimedBy:
        claimedBy === null
          ? null
          : this._names.nameOf(this.zoneId(), claimedBy),
      busy: this.holding(),
    });
  });

  /**
   * What one piece weighs or holds, as the last run handed to the queue left it, until
   * its write starts and the store draws it. As {@link _queuedAmount} for the amount.
   */
  private readonly _queuedEstimate = signal<number | null>(null);

  /** The newest estimate write of this sheet, numbered. */
  private _sentEstimates = 0;

  /**
   * The field that says what one piece weighs (velista `0227`, section 4), or null for
   * no field. For whoever may change the amount (`canSetPieceEstimate`), which is also
   * a reader with no other field here. Its price follows both steppers as they move.
   */
  readonly pieceField = computed(() => {
    const line = this._line();
    if (line === undefined || !canSetPieceEstimate(line, this._abilities())) {
      return null;
    }
    const locale = this._localeStore.locale();
    this._translator.loaded();
    return selectPieceField(
      line,
      {
        quantity: this.amount(),
        estimate:
          this.estimateRuns.pending().get(line.id) ?? this._queuedEstimate(),
      },
      {
        priceOf: this._itemNames.pricesOf,
        productOf: this._itemNames.sizingOf,
        locale,
        translate: (key, args) =>
          this._translator.t(key, undefined, locale, args),
      }
    );
  });

  private readonly _pieceField = viewChild(PieceField);

  /**
   * Whether the sheet was opened by the question under a row (velista `0227`, Row C),
   * so the field it asks about takes the caret once it is drawn.
   */
  private _asksForPiece = openedByPieceQuestion();

  /** Whether the sheet has closed: nothing it asks after that is drawn. */
  private _closed = false;

  /**
   * The amount stepper, kept from its first keystroke, so the close can read text
   * typed and not committed (velista `0219`, target 5).
   */
  private _amountStepper: QuantityStepper | null = null;

  /** The weight field's stepper, kept from its first keystroke for the same reason. */
  private _weightTyped: QuantityStepper | null = null;

  /**
   * The steps of the stepper, gathered into one write per run (velista `0188`,
   * section 4), keyed by the line, as the list writes its rows (target 1). Made in
   * the constructor, after the close hook, so the close folds a typed amount in and
   * writes the run before the run's own hook would.
   */
  readonly runs: QuantityRuns<string>;

  /** The steps of the weight field, gathered and written as the amount's are. */
  readonly estimateRuns: QuantityRuns<string>;

  constructor() {
    this._extraHost.connect({
      readerId: () => this._session.userId(),
      nameOf: (zoneId, userId) => this._names.nameOf(zoneId, userId),
    });
    // The announcement ends with the component, however the sheet closed, and what
    // is pending is written. The route's services are never destroyed, so this is the
    // one hook every exit reaches, the phone's back button included (velista `0219`).
    const destroyRef = inject(DestroyRef);
    destroyRef.onDestroy(() => this._close());
    this.runs = quantityRuns<string>((lineId, run) =>
      this._sendRun(lineId, run)
    );
    this.estimateRuns = quantityRuns<string>((lineId, run) =>
      this._sendEstimate(lineId, run)
    );
    effect(() => {
      const field = this._pieceField();
      if (field === undefined || !this._asksForPiece) {
        return;
      }
      this._asksForPiece = false;
      // After the sheet put focus on its panel, which it does in the same render.
      afterNextRender(() => field.focusField(), { injector: this._injector });
    });
    // Blur and focus do not bubble, so they are read in the capture phase, ahead of
    // the listeners of the fields. A blur always comes before the focus it gives.
    const host = this._host.nativeElement;
    const onBlur = (event: FocusEvent): void => {
      this._blurredTo =
        event.relatedTarget instanceof Element ? event.relatedTarget : null;
    };
    const onFocus = (): void => {
      this._blurredTo = null;
    };
    host.addEventListener('blur', onBlur, true);
    host.addEventListener('focus', onFocus, true);
    destroyRef.onDestroy(() => {
      host.removeEventListener('blur', onBlur, true);
      host.removeEventListener('focus', onFocus, true);
    });
    // A sheet that follows the survivor of a merge is the same component on another
    // line: what it knew about the old one goes.
    let shownLineId: string | null = null;
    effect(() => {
      const lineId = this.lineId();
      if (shownLineId === null || shownLineId === lineId) {
        shownLineId = lineId;
        return;
      }
      shownLineId = lineId;
      untracked(() => {
        this._nameBase = null;
        this._openedAbove = null;
        this._queuedAmount.set(null);
        this._queuedEstimate.set(null);
        this.writeError.set(null);
        // The approval sentence and "Saved" were about the other line.
        this._nameTouched.set(false);
        this._clearSavingTimer();
        this.saveState.set('idle');
      });
    });
  }

  /**
   * Open the how many step, prefilled.
   *
   * The whole outstanding quantity, floored at one: a line at zero can still be bought
   * (somebody restocked without being asked), and offering zero would be offering to
   * record nothing.
   *
   * An amount the reader changed and that is not saved yet is written first, at once,
   * and the step opens only once the line has no write out, so it opens with the
   * amount that was saved (the owner's rule of 2026-12-18 for D6). The button spins
   * meanwhile. A failure opens nothing and says which change was lost.
   */
  async startBought(): Promise<void> {
    if (this.detail()?.canSettle !== true) {
      return;
    }
    if (!(await this._writeFirst('bought'))) {
      return;
    }
    const detail = this.detail();
    if (detail === null || !detail.canSettle) {
      return;
    }

    // The whole wanted amount, even under one step (ruling 44: 10 g wanted opens
    // at 10 g). A line that wants nothing opens at one step of its product
    // (velista `0182`, `0186`): one piece, 25 g, or 100 g on a step of 100.
    this.howMany.set(
      detail.quantity > 0 ? detail.quantity : this.howManyFloor()
    );
    this.chosenItemId.set(detail.preselectedItemId);
    // The shop this device named last, while it is still the same trip.
    this.chosenShop.set(this._boughtShop.read());
    this._clearError();
    this.step.set('howMany');
  }

  /**
   * The products of "Which one did you get?" as the compact card draws them
   * (velista `0163`, section 2): the photo, the name, `brand · size`, and the best
   * known price with the chain that has it on the line under it.
   */
  readonly choiceCards = computed((): readonly ProductRowView[] => {
    const choices = this.detail()?.choices ?? [];
    const locale = this._localeStore.locale();
    // Read so the cards are drawn again once the words arrive.
    this._translator.loaded();
    const t = (key: string): string =>
      this._translator.t(key, undefined, locale);
    return choices.map((choice) => {
      // A product with no name is drawn as **unnamed**, never as "No products
      // yet" (velista `0047`, section 1.2): it is one of the products this line
      // carries, offered as a choice.
      const name = choice.name ?? t('list.detail.unnamedProduct');
      const price = choice.price === null ? null : priceWordsText(choice.price);
      return {
        id: choice.itemId,
        name,
        detail: choice.detail,
        caption: null,
        imageUrl: choice.imageUrl,
        price: choice.price,
        // The line under the price names the chain that has it, as the mock
        // draws it, rather than a price per litre or kilo.
        unitPrice:
          choice.price === null || choice.chain === null
            ? null
            : { amount: choice.chain, per: null },
        seen: null,
        stale: false,
        chains: null,
        label: [
          name,
          choice.detail,
          price ?? t('catalog.row.noPrice'),
          choice.price === null ? null : choice.chain,
        ]
          .filter((part): part is string => part !== null && part !== '')
          .join(', '),
        summary: null,
      };
    });
  });

  /** Which of the line's products was bought, when it carries more than one. */
  chooseItem(itemId: string): void {
    this.chosenItemId.set(itemId);
  }

  /** Open the shop picker in place of the step. */
  openShop(): void {
    if (this.holding()) {
      return;
    }
    this.step.set('shop');
  }

  /** A shop was chosen: keep it, remember it for next time, and go back to the step. */
  onShopPicked(shop: BasketShop): void {
    this.chosenShop.set(shop);
    this._boughtShop.remember(shop);
    this._backToStep();
  }

  /** Back from the picker with the choice as it was. */
  closeShop(): void {
    this._backToStep();
  }

  /** Say no shop, and stop offering the last one. */
  clearShop(): void {
    this.chosenShop.set(null);
    this._boughtShop.forget();
    afterNextRender(() => this._shopRow()?.nativeElement.focus(), {
      injector: this._injector,
    });
  }

  private _backToStep(): void {
    this.step.set('howMany');
    // The row that opened the picker, so the next Tab reaches Record it.
    afterNextRender(() => this._shopRow()?.nativeElement.focus(), {
      injector: this._injector,
    });
  }

  /** Record the purchase. */
  async recordBought(): Promise<void> {
    this._commitTyping();
    await this._settle('BOUGHT', this.howMany());
  }

  /**
   * Say the shop did not have it.
   *
   * Straight from the summary with no second step, because there is no number to ask
   * for: it records the trip and moves nothing (backend plan 0047, section 4). It sits
   * beside "I bought this" and carries the same weight for the same reason both are
   * here at all: it is something you say afterwards, not something you flick past.
   *
   * A pending amount is written first and waited for, with this button spinning, as
   * for "I bought this".
   */
  async recordNotAvailable(): Promise<void> {
    if (!(await this._writeFirst('notAvailable'))) {
      return;
    }
    await this._settle('NOT_AVAILABLE', undefined);
  }

  /**
   * Write the open run now and wait until the line has no write out (the owner's rule
   * of 2026-12-18 for D6, target 3). True when the caller may go on: the sheet is
   * still open on this line and no write failed meanwhile.
   *
   * The flush asks nothing and reports nothing, as the write on close does. With
   * nothing pending it answers at once and nothing spins. A press while it spins is
   * ignored.
   */
  private async _writeFirst(
    which: 'bought' | 'notAvailable'
  ): Promise<boolean> {
    if (this.waitingFor() !== null || this.holding()) {
      return false;
    }
    const lineId = this.lineId();
    this._flushQuietly(lineId);
    if (!this._busy(lineId)) {
      return true;
    }
    const failures = this._failures;
    this.waitingFor.set(which);
    await this._written(lineId);
    if (this.waitingFor() === which) {
      this.waitingFor.set(null);
    }
    return (
      !this._closed && this.lineId() === lineId && this._failures === failures
    );
  }

  /**
   * Whether the line has a write out: one of this sheet's, queued or out, or one the
   * store already has out for somebody else on this page, such as the run a row of the
   * list wrote as it opened this sheet.
   */
  private _busy(lineId: string): boolean {
    return this._queue.busy(lineId) || this._lines.isWriting(lineId);
  }

  /**
   * Resolves once the line has no write out and no run of the stepper open, while the
   * sheet is still open on it. The stepper stays live while a button spins, so a run
   * stepped meanwhile is written quietly and waited for too: the step then opens with
   * what the last press left, and nothing is written after it.
   */
  private async _written(lineId: string): Promise<void> {
    while (!this._closed && this.lineId() === lineId) {
      if (
        this.runs.pending().has(lineId) ||
        this.estimateRuns.pending().has(lineId)
      ) {
        this._flushQuietly(lineId);
      }
      if (!this._busy(lineId)) {
        return;
      }
      await this._queue.idle(lineId);
      await this._lines.whenWritten(lineId);
    }
  }

  /**
   * One write of the line through the queue (target 9), started only once the store
   * has no write of the line out either. A row of the list writes its open run as it
   * opens this sheet, with the store and not through this queue, and a write that
   * started meanwhile would read the line from before that answer: a version that
   * reads as somebody else's change, or a snapshot that a failure would put back.
   */
  private _enqueue<T>(lineId: string, write: () => Promise<T>): Promise<T> {
    return this._queue.run(lineId, async () => {
      await this._lines.whenWritten(lineId);
      return write();
    });
  }

  /** Write the open run of a line now, typed text included, with no report. */
  private _flushQuietly(lineId: string): void {
    this._quiet = true;
    try {
      this._commitTyping();
      this.runs.flush(lineId);
      this.estimateRuns.flush(lineId);
    } finally {
      this._quiet = false;
    }
  }

  private async _settle(
    outcome: SettlementOutcome,
    quantity: number | undefined
  ): Promise<void> {
    if (this.holding()) {
      return;
    }

    this._settling.set(true);
    this._clearError();

    const lineId = this.lineId();
    const chosen = this.chosenItemId();
    const shop = outcome === 'BOUGHT' ? this.chosenShop() : null;
    // Through the queue, so it starts after any write still out.
    const result = await this._enqueue(lineId, () =>
      this._lines.settle(lineId, outcome, {
        ...(quantity === undefined ? {} : { quantity }),
        // Only a place (velista `0114`). The server works out the price scope and
        // the price from it, and records no shop when it cannot.
        ...(shop === null ? {} : { supermarketLocationId: shop.id }),
        // Only when the line carries a choice to make. With one product the server
        // copies it itself, and with none there is nothing to name.
        ...(chosen === null || this.detail()?.choices.length === 0
          ? {}
          : { itemId: chosen }),
      })
    );

    this._settling.set(false);

    if (result.state === 'failed') {
      this.failure.set(listErrorKey(result.error, 'lines.write'));
      // Left on the step it failed on, with the number still filled in. Sending
      // somebody back to the summary would make them re-enter what they just typed.
      return;
    }

    await this.dismiss();
  }

  /**
   * The name field was typed into (target 5): the pause starts again, and "Saved"
   * leaves. An empty field is never written by the timer (target 6), nor a name that
   * puts the line back to approval (target 7).
   */
  onNameInput(event: Event): void {
    this.name.set((event.target as HTMLInputElement).value);
    this._nameTouched.set(true);
    this._changed();
    this._clearNameTimer();
    // Text in an IME composition is not a name yet: a pause while a candidate is
    // chosen writes nothing. The pause starts once the composition ends.
    if (this._composing || (event as InputEvent).isComposing === true) {
      return;
    }
    this._armNameTimer();
  }

  /** An IME composition starts in the name field: no pause runs until it ends. */
  onNameCompositionStart(): void {
    this._composing = true;
    this._clearNameTimer();
  }

  /** The composition ended with the text it chose, which starts the pause. */
  onNameCompositionEnd(event: Event): void {
    this._composing = false;
    this.name.set((event.target as HTMLInputElement).value);
    this._clearNameTimer();
    this._armNameTimer();
  }

  private _armNameTimer(): void {
    if (this.name().trim() === '' || this._unapproves()) {
      return;
    }
    this._nameTimer = setTimeout(() => {
      this._nameTimer = null;
      this._writeName('timer');
    }, NAME_QUIET_MS);
  }

  /**
   * Enter in the name field writes it now, except the Enter that confirms an IME
   * composition, which only chooses the text.
   */
  onNameEnter(event: Event): void {
    const key = event as KeyboardEvent;
    if (this._composing || key.isComposing || key.keyCode === 229) {
      return;
    }
    event.preventDefault();
    this._writeName('enter');
  }

  /**
   * Leaving the name field writes it. An empty field on a line with no product is
   * refused, and the last name goes back into it (target 6).
   */
  onNameBlur(): void {
    this._writeName('blur');
  }

  /**
   * One step of the stepper, a press, a repeat of a hold or a typed amount (velista
   * `0188`): into the line's run, which is written after the quiet beat. A typed
   * amount is written at once, as a sheet writes one (velista `0190`). A step is also
   * what announces the edit (section 7).
   */
  stepAmount(step: QuantityStep): void {
    const lineId = this.lineId();
    this.startEditing();
    this._changed();
    if (this.writeError()?.kind === 'amount') {
      this.writeError.set(null);
    }
    this.runs.step(lineId, step);
    // A press on the control the question points at is no answer (velista `0208`).
    if (this._extraHost.asked()?.lineId === lineId) {
      this._extraHost.close('outside');
    }
    if (step.typed === true) {
      // A tap on "I bought this", "They did not have it", a unit or "Merge" moves
      // focus to it before its click on Chrome and Android, and that blur is what
      // committed this draft. The press's own flush asks nothing, so neither does
      // this one (the owner's rule of 2026-12-18 for D6). Safari focuses no button:
      // there the draft is still in the field when the press flushes it quietly.
      const quiet =
        (this._blurredTo?.closest('[data-flush-quietly]') ?? null) !== null;
      this._blurredTo = null;
      const was = this._quiet;
      this._quiet = was || quiet;
      try {
        this.runs.flush(lineId);
      } finally {
        this._quiet = was;
      }
    }
  }

  /**
   * One step of the weight field (velista `0227`, section 4), into the line's run. A
   * typed weight is written at once, as a typed amount is.
   */
  stepEstimate(step: QuantityStep): void {
    const lineId = this.lineId();
    this.startEditing();
    this._changed();
    if (this.writeError()?.kind === 'estimate') {
      this.writeError.set(null);
    }
    this.estimateRuns.step(lineId, step);
    if (step.typed === true) {
      this.estimateRuns.flush(lineId);
    }
  }

  /** The weight field was typed into: an edit, before it is committed. */
  onEstimateTyping(stepper: QuantityStepper): void {
    this._weightTyped = stepper;
    this.startEditing();
    this._changed();
  }

  /**
   * A run of the weight field, through the queue: the estimate alone, never beside the
   * amount, and null for 0. The store draws it at once and puts the old one back when
   * the write fails, and the failure says so with "Try again".
   */
  private _sendEstimate(lineId: string, run: QuantityRun): void {
    const field = this.pieceField();
    if (field === null) {
      return;
    }
    const { unit } = field;
    const words = this._translator.t(
      pieceKey('label', field),
      undefined,
      this._localeStore.locale()
    );
    const sent = ++this._sentEstimates;
    this._queuedEstimate.set(run.to);
    void this._write(lineId, async () => {
      const writing = this._lines.updateLine(lineId, {
        pieceEstimate: run.to > 0 ? { amount: run.to, unit } : null,
      });
      if (this._sentEstimates === sent) {
        this._queuedEstimate.set(null);
      }
      return writing;
    }).then((outcome) => {
      if (isFailed(outcome) && this._sentEstimates === sent) {
        this._queuedEstimate.set(null);
        this.writeError.set({
          kind: 'estimate',
          to: run.to,
          copy: withRetryWords(
            listErrorKey(outcome.error, 'lines.write'),
            'line.estimate.notSaved',
            { words }
          ),
        });
      }
    });
  }

  /** The amount field was typed into: an edit, before it is committed. */
  onAmountTyping(stepper?: QuantityStepper): void {
    this._amountStepper = stepper ?? this._amountStepper;
    this.startEditing();
    this._changed();
  }

  /**
   * Moves focus out of a sheet's typed amount, which commits what was typed (velista
   * `0188`, section 5.3). A press on a button does not always take focus first (Safari
   * does not focus a button), so a buy makes sure it reads the typed amount.
   */
  private _commitTyping(): void {
    const active = this._document.activeElement as HTMLElement | null;
    if (
      active?.tagName === 'INPUT' &&
      active.getAttribute('role') === 'spinbutton'
    ) {
      active.blur();
    }
  }

  /**
   * "Try again" under the fields (target 12): the lost change, sent again. Offered
   * only for a failure the same request can pass later (plan 0228).
   */
  retryWrite(): void {
    const failed = this.writeError();
    const line = this._line();
    if (failed === null || line === undefined) {
      return;
    }
    this.writeError.set(null);
    if (failed.kind === 'name') {
      this._writeName('retry');
      return;
    }
    if (failed.kind === 'estimate') {
      const held = this.pieceField()?.value ?? 0;
      if (failed.to !== held) {
        this.estimateRuns.step(line.id, {
          from: held,
          to: failed.to,
          repeat: false,
        });
        this.estimateRuns.flush(line.id);
      }
      return;
    }
    // The change to that amount, from what the line holds now.
    const from = this.amount();
    if (failed.to !== from) {
      this.runs.step(line.id, { from, to: failed.to, repeat: false });
      this.runs.flush(line.id);
    }
  }

  /**
   * A run of the stepper, written through the queue (target 1): a raise reports the
   * extra and may ask on the stepper while the sheet is open, a lowering never. The
   * write on close and the flush before a buy, a unit change or a merge report
   * nothing. `reportDropped`, so a delta the network dropped is offered again on the
   * list page, as a row's is.
   */
  private _sendRun(lineId: string, run: QuantityRun): void {
    const delta = run.to - run.from;
    const line = this._lines
      .linesIn(this.listId())
      .find((held) => held.id === lineId);
    if (line === undefined) {
      // Deleted under the sheet: there is nothing left to write to.
      return;
    }
    const report = delta > 0 && !this._closed && !this._quiet;
    const sent = ++this._sentRuns;
    this._queuedAmount.set(run.to);
    this._extraHost.dropWaiting(lineId);
    void this._write(lineId, async () => {
      const writing = report
        ? this._lines.raiseReportingExtra(lineId, delta, {
            reportDropped: true,
          })
        : this._lines
            .addQuantity(lineId, delta, { reportDropped: true })
            .then((result) => ({ ...result, extra: null, quantity: null }));
      // The store patched the line as the request left, in this task: the stepper
      // draws the stored amount from here on.
      if (this._sentRuns === sent) {
        this._queuedAmount.set(null);
      }
      const answer = await writing;
      if (answer.state === 'failed') {
        // The store put the line back, and the stepper draws the line.
        this.writeError.set({
          kind: 'amount',
          to: run.to,
          copy: withRetryWords(
            listErrorKey(answer.error, 'lines.write'),
            'list.detail.amountNotSaved',
            { amount: this.wordsOf(run.to) }
          ),
        });
        return { state: 'failed' as const, error: answer.error };
      }
      if (report && answer.extra !== null && answer.quantity !== null) {
        this._askAboutExtra(
          lineId,
          line.unit,
          answer.quantity,
          answer.extra,
          sent
        );
      }
      return 'succeeded' as const;
    });
  }

  /**
   * Write the name, if it changed and this way of writing may (targets 5 to 8).
   *
   * The change is read again when the write starts, against the line as it then
   * stands. `allowSameName` goes with it only when the store holds another line of
   * that name, and a rename the server still calls taken is sent once more with it:
   * a gateway one release older refuses the field on every rename.
   */
  private _writeName(
    how: 'timer' | 'enter' | 'blur' | 'close' | 'retry'
  ): void {
    this._clearNameTimer();
    const line = this._line();
    const drawn = this._name();
    if (line === undefined || drawn === null || this.scope() === null) {
      return;
    }
    const typed = this.name();
    if (lineNameRefused(line, typed)) {
      // No product to be called by: the last name goes back, and nothing is sent.
      if (how === 'blur' && this._nameBase !== null) {
        this.name.set(this._nameBase);
      }
      return;
    }
    if (how === 'timer' && (typed.trim() === '' || this._unapproves())) {
      return;
    }
    if (lineNameChange(line, drawn, typed) === null) {
      return;
    }
    if (this.writeError()?.kind === 'name') {
      this.writeError.set(null);
    }

    const lineId = line.id;
    this._nameWrites++;
    void this._write(lineId, async () => {
      const now = this._lines
        .linesIn(line.listId)
        .find((held) => held.id === lineId);
      const change =
        now === undefined
          ? null
          : lineNameChange(now, this._nameOf(now), typed);
      if (change === null) {
        return 'none' as const;
      }
      const taken =
        change.content !== undefined &&
        nameTakenOnList(
          lineId,
          change.content,
          this._lines.linesIn(line.listId)
        );
      let outcome: LineUpdateOutcome = await this._lines.updateLine(lineId, {
        ...change,
        ...(taken ? { allowSameName: true } : {}),
      });
      if (
        outcome.state === 'failed' &&
        !taken &&
        outcome.error instanceof GatewayError &&
        outcome.error.code === 'line_merge_required'
      ) {
        // The store did not hold the other line yet.
        outcome = await this._lines.updateLine(lineId, {
          ...change,
          allowSameName: true,
        });
      }
      return outcome;
    }).then((outcome) => {
      this._nameWrites--;
      if (isFailed(outcome)) {
        const copy = withRetryWords(
          listErrorKey(outcome.error, 'lines.write'),
          'list.detail.nameNotSaved'
        );
        this.writeError.set({ kind: 'name', copy });
        // A refused name goes back to the line's own, unless more was typed since
        // (plan 0228). One that can be sent again stays, with "Try again" under it.
        const held = this._line();
        if (
          copy.kind === 'refused' &&
          held !== undefined &&
          !this._closed &&
          this.name() === typed
        ) {
          this._nameBase = this._nameOf(held).field;
          this.name.set(this._nameBase);
          this._stopEditing();
        }
        return;
      }
      if (typeof outcome === 'string' || this._closed) {
        return;
      }
      if (outcome.line.id !== this.lineId()) {
        return;
      }
      // An answer changes the field only while it still holds what was sent
      // (target 8): more typed meanwhile is the reader's, and stays.
      const field = this._nameOf(outcome.line).field;
      this._nameBase = field;
      if (this.name() === typed) {
        this.name.set(field);
        this._stopEditing();
      }
    });
  }

  /**
   * One write of this sheet, after the ones before it on the line (target 9), with
   * "Saving" after a second and "Saved" once the line has no write out and none failed
   * (target 11). A write that fails after the sheet closed is told to the page under
   * it as it closes.
   */
  private _write<
    T extends LineUpdateOutcome | FailedWrite | 'succeeded' | 'none',
  >(lineId: string, write: () => Promise<T>): Promise<T | FailedWrite> {
    if (this._savingTimer === null && !this._closed) {
      this._savingTimer = setTimeout(() => {
        this._savingTimer = null;
        if (!this._closed && this._queue.busy(lineId)) {
          this.saveState.set('saving');
        }
      }, SAYS_SAVING_AFTER_MS);
    }
    const failures = this._failures;
    return this._enqueue(lineId, write)
      .catch((error: unknown) => ({ state: 'failed' as const, error }))
      .then((outcome) => {
        const failed = isFailed(outcome);
        if (failed) {
          this._failures++;
          if (this._closed) {
            this._failedAfterClose = outcome;
          }
        }
        if (!this._closed && !this._queue.busy(lineId)) {
          this._clearSavingTimer();
          this.saveState.set(
            failed || this._failures !== failures ? 'idle' : 'saved'
          );
        }
        return outcome;
      });
  }

  /** Something changed in the fields: "Saved" leaves (target 11). */
  private _changed(): void {
    if (this.saveState() === 'saved') {
      this.saveState.set('idle');
    }
  }

  /**
   * The sheet closes (velista `0219` and `0221`): the open run, with text typed and
   * not committed, then a changed name, go to the queue with nothing asked. The page
   * under the sheet hears the outcome: the line left To buy when it was above 0 as
   * the sheet opened and is at 0 once every write answered (target 4), or a write
   * failed. Nothing here may schedule a render or open a question.
   */
  private _close(): void {
    // A write that answers after this asks nothing (velista `0208`, target 11).
    this._closed = true;
    this._stopEditing();
    this._clearSavingTimer();
    const lineId = this.lineId();
    const listId = this.listId();
    const line = this._line();

    if (line !== undefined && this.scope() === 'full' && !this._leaving()) {
      const typed = this._amountStepper?.draftAmount();
      const shown = this.amount();
      if (typeof typed === 'number' && typed !== shown) {
        this.runs.step(lineId, { from: shown, to: typed, repeat: false });
      }
    }
    this.runs.flush(lineId);
    if (line !== undefined && !this._leaving()) {
      const typed = this._weightTyped?.draftAmount();
      const held = this.pieceField()?.value;
      if (typeof typed === 'number' && held !== undefined && typed !== held) {
        this.estimateRuns.step(lineId, {
          from: held,
          to: typed,
          repeat: false,
        });
      }
    }
    this.estimateRuns.flush(lineId);
    if (!this._leaving()) {
      this._writeName('close');
    } else {
      this._clearNameTimer();
    }

    const events = this._events;
    const lowered = (): boolean => {
      const now = this._lines
        .linesIn(listId)
        .find((held) => held.id === lineId);
      return (
        this._openedAbove === true && now !== undefined && now.quantity <= 0
      );
    };
    if (!this._queue.busy(lineId)) {
      if (lowered()) {
        events.lowered(lineId);
      }
      events.closed(lineId);
      return;
    }
    events.closing(lineId);
    // The page under the sheet moves focus off a row that left meanwhile.
    events.closed(lineId);
    void this._queue.idle(lineId).then(() => {
      if (this._failedAfterClose !== null && line !== undefined) {
        events.closeWritten(lineId, {
          state: 'failed',
          line,
          error: this._failedAfterClose.error,
        });
        return;
      }
      events.closeWritten(lineId, { state: lowered() ? 'lowered' : 'kept' });
    });
  }

  private _clearNameTimer(): void {
    if (this._nameTimer !== null) {
      clearTimeout(this._nameTimer);
      this._nameTimer = null;
    }
  }

  private _clearSavingTimer(): void {
    if (this._savingTimer !== null) {
      clearTimeout(this._savingTimer);
      this._savingTimer = null;
    }
  }

  /** Tell the others this line is being edited. Once per stretch of editing. */
  startEditing(): void {
    if (this._announcing) {
      return;
    }
    this._announcing = true;
    this._realtime.setEditingLine(this.listId(), this.lineId());
  }

  /**
   * Focus left the fields. With no name waiting to be written there is nothing being
   * edited, so the announcement stops.
   */
  onFieldsFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget as Node | null;
    const fields = event.currentTarget as HTMLElement | null;
    if (next !== null && fields?.contains(next)) {
      return;
    }
    if (this._nameTimer === null && this._nameWrites === 0) {
      this._stopEditing();
    }
  }

  /**
   * A segment of the unit chip (velista `0183`, target state 3): one write of
   * the unit with the amount it starts at (one piece, a kilo, a litre), which
   * backend `0246` requires with every unit change. The open run is written first
   * and every write out is waited for (velista `0221`, target 3), so the delta in
   * the old unit reaches the server before the change. A refusal puts the line back
   * in the store, which puts the chip and the stepper back, with the error line.
   */
  async chooseUnit(unit: LineUnit): Promise<void> {
    const line = this._line();
    if (
      line === undefined ||
      this.holding() ||
      this.waitingFor() !== null ||
      unit === line.unit
    ) {
      return;
    }
    const lineId = line.id;
    this.unitPending.set(true);
    this._clearError();
    this._changed();
    this._flushQuietly(lineId);
    const outcome = await this._write(lineId, () =>
      this._lines.updateLine(lineId, { unit, quantity: defaultQuantity(unit) })
    );
    this.unitPending.set(false);

    if (isFailed(outcome)) {
      this.saveFailure.set(listErrorKey(outcome.error, 'lines.write'));
    }
  }

  /**
   * "Merge" in the offer under the name field (target 16): today's question, in place
   * of the sheet's content, with the total the merge would ask for.
   */
  offerMerge(otherLineId: string): void {
    if (this.holding() || this.waitingFor() !== null) {
      return;
    }
    const other = this._listLines().find((held) => held.id === otherLineId);
    if (other === undefined) {
      return;
    }
    this.mergeFailure.set(null);
    this.mergeAsk.set({
      otherLineId,
      question: {
        other: this._nameOf(other).text,
        otherQuantity: other.quantity,
        total: Math.min(LINE_QUANTITY_MAX, this.amount() + other.quantity),
      },
    });
    afterNextRender(() => this._question()?.nativeElement.focus(), {
      injector: this._injector,
    });
  }

  /**
   * Merge, from the question (target 16). The open run is written and every write out
   * is waited for first (target 3), then the two lines merge by id. The line above on
   * the list survives, so the sheet follows it with `leaveTo` when it is the other.
   * Nothing merges without this button (target 17).
   */
  async confirmMerge(): Promise<void> {
    const asked = this.mergeAsk();
    if (asked === null || this.holding()) {
      return;
    }
    const lineId = this.lineId();
    this.merging.set(true);
    this.mergeFailure.set(null);
    this._flushQuietly(lineId);

    const outcome = await this._write(lineId, () =>
      this._lines.mergeLines(lineId, asked.otherLineId)
    );
    if (outcome.state !== 'failed') {
      if (outcome.line.id !== lineId) {
        // Before `merging` drops, so the watch never sees this line gone and unheld.
        this._leaving.set(true);
      }
    }
    this.merging.set(false);

    if (outcome.state === 'failed') {
      this.mergeFailure.set(listErrorKey(outcome.error, 'lines.merge'));
      return;
    }

    this.mergeAsk.set(null);
    if (outcome.line.id !== lineId) {
      // This line was the one absorbed. The survivor is the line that remains, so the
      // reader stays on it rather than on a sheet about a line that is gone. The router
      // reuses this component for the survivor's URL, so the hold ends here.
      await this._sheet.leaveTo(this._lineUrl(outcome.line.id, 'detail'));
      this._leaving.set(false);
    }
    // The pane that held the focused button is gone. Focus goes to the sheet's title,
    // which keeps it inside the dialog, where Escape and Tab still work.
    afterNextRender(() => this._title()?.nativeElement.focus(), {
      injector: this._injector,
    });
  }

  /** Back to the fields from the question, with what was typed still in them. */
  keepEditing(): void {
    if (this.merging()) {
      return;
    }
    this.mergeAsk.set(null);
    afterNextRender(() => this._nameField()?.nativeElement.focus(), {
      injector: this._injector,
    });
  }

  /**
   * A raise of the stepper answered with something to count (velista `0208`,
   * target state 11): asked on the amount stepper, above its row (the board's
   * frame 1), while the sheet is open and in front and no newer run of the line was
   * sent or is open. A sheet closed before the answer has no host left, and the line
   * holds the amount saved.
   */
  private _askAboutExtra(
    lineId: string,
    unit: LineUnit,
    shown: number,
    extra: AbsorbedExtra,
    sent: number
  ): void {
    if (this._closed) {
      return;
    }
    const stepper = () =>
      this._host.nativeElement.querySelector<HTMLElement>(
        '.amount lib-quantity-stepper'
      );
    afterNextRender(
      () =>
        this._extraHost.ask({
          lineId,
          zoneId: this.zoneId(),
          unit,
          extra,
          shown,
          origin: stepper,
          keepInSight: () =>
            this._host.nativeElement.querySelector<HTMLElement>('.amount'),
          side: 'above',
          count: () => this._countExtra(lineId, extra.countable, shown),
          inFront: () =>
            !this._leaving() &&
            this.mergeAsk() === null &&
            this.step() === 'summary' &&
            this.gone.reason() === null &&
            this.lineId() === lineId &&
            !this.holding() &&
            this._document.visibilityState !== 'hidden',
          current: () =>
            this._sentRuns === sent &&
            !this.runs.pending().has(lineId) &&
            this.amount() === shown,
        }),
      { injector: this._injector }
    );
  }

  /**
   * "Count the extra" from the sheet (velista `0208`, target state 4): the store
   * shows Z at once, and the stepper draws the line, so it follows. Through the
   * queue, after any write of the line still out.
   */
  private async _countExtra(
    lineId: string,
    amount: number,
    expect: number
  ): Promise<ExtraCountOutcome> {
    const outcome = await this._enqueue(lineId, () =>
      this._lines.countExtra(lineId, amount, expect)
    );
    return countOutcomeOf(outcome);
  }

  private _clearError(): void {
    this.failure.set(null);
    this.saveFailure.set(null);
  }

  private _stopEditing(): void {
    if (!this._announcing) {
      return;
    }
    this._announcing = false;
    this._realtime.setEditingLine(this.listId(), null);
  }

  /**
   * Open the line's comments over this sheet.
   *
   * `navigateByUrl`, which pushes, and **not** `leaveTo`, which would replace this
   * sheet's entry: the comments sheet dismisses by popping, and popping has to land
   * back here (section 6).
   */
  async openComments(): Promise<void> {
    if (this.merging()) {
      return;
    }
    await this._router.navigateByUrl(this._lineUrl(this.lineId(), 'comments'));
  }

  /**
   * Open the category sheet over this sheet, pushed for the same reason. What this
   * sheet has pending is written as it goes, and the category after it. Not while a
   * buy, a unit change or a merge is out, which closes or moves this sheet itself.
   */
  async openCategory(): Promise<void> {
    if (this.holding()) {
      return;
    }
    await this._router.navigateByUrl(this._lineUrl(this.lineId(), 'category'));
  }

  /**
   * Open the pane that says every how long the line is remembered (velista `0231`),
   * pushed for the same reason and held back by the same three writes.
   */
  async openReminder(): Promise<void> {
    if (this.holding()) {
      return;
    }
    await this._router.navigateByUrl(this._lineUrl(this.lineId(), 'reminder'));
  }

  /** Open the delete confirmation over this sheet, pushed for the same reason. */
  async openDelete(): Promise<void> {
    if (this.merging()) {
      return;
    }
    await this._router.navigateByUrl(
      this._lineUrl(this.lineId(), 'confirm', 'delete')
    );
  }

  private _lineUrl(lineId: string, ...leaf: string[]): string {
    return appPath(
      this._localeStore.locale(),
      this._basePath,
      'zones',
      this.zoneId(),
      'lists',
      this.listId(),
      ...sheetSegments('lines', lineId, ...leaf)
    );
  }

  /** Back from the how many step to the summary, without leaving the sheet. */
  cancelStep(): void {
    this.step.set('summary');
    this._clearError();
  }

  /**
   * Through to everything else, which is a page rather than a deeper sheet.
   *
   * `leaveTo` and **not** `dismiss`, which is the whole of a defect worth naming.
   * `dismiss` pops the history when the sheet was opened over a page, and it is right
   * to: cancelling has to give back the screen underneath, whatever it was, rather
   * than a URL this sheet guessed at. It ignores the URL it is handed to do that, so
   * asking it to go somewhere new sent every reader who tapped through from the list
   * straight back to the list, which is the one place they had just said they did not
   * want to be. This is not a dismissal. It is a destination, so it replaces the
   * sheet's entry with the page: back from there gives the list, and the spent sheet
   * is not sitting between the two.
   */
  async openPage(): Promise<void> {
    if (this.merging()) {
      return;
    }
    await this._sheet.leaveTo(
      appPath(
        this._localeStore.locale(),
        this._basePath,
        'zones',
        this.zoneId(),
        'lists',
        this.listId(),
        'lines',
        this.lineId()
      )
    );
  }

  /** Cancel, Escape, the scrim, and the back button all arrive here. */
  async dismiss(): Promise<void> {
    await this._sheet.dismiss(
      appPath(
        this._localeStore.locale(),
        this._basePath,
        'zones',
        this.zoneId(),
        'lists',
        this.listId()
      )
    );
  }
}
