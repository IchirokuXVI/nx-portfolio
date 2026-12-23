import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {
  RokuLocaleStore,
  RokuTranslatorPipe,
  RokuTranslatorService,
} from '@portfolio/localization/rokutranslator-angular';
import {
  askAmount,
  basketMatchRange,
  basketRowAsk,
  basketRowProduct,
  estimatedPiecePrice,
  inLocale,
  isCrossedOutRow,
  lineAmountProductOf,
  pieceQuestionOf,
  pricedBy,
  priceWordsText,
  rowPreferredChain,
  rowPrice,
  soldAs,
  STATUS_FLIP_SHIELD_MS,
  type BasketListRef,
  type BasketParticipant,
  type BasketPriceMark,
  type BasketPriceScope,
  type BasketProduct,
  type BasketRowEntry,
  type BasketRow as BasketRowModel,
  type BasketRowState,
  type BasketShelfMark,
  type LineAsk,
  type LineMember,
  type ListRowLayout,
  type PieceQuestion,
  type PriceWords,
} from '@portfolio/velista/models';
import {
  exactAmount,
  formatAmount,
  formatMoney,
} from '@portfolio/velista/platform';
import {
  AmountFigure,
  ChainLogo,
  CheckFilledIcon,
  ChevronDownIcon,
  CircleIcon,
  ClockFilledIcon,
  ClockIcon,
  CommentIcon,
  HalfCircleIcon,
  PencilIcon,
  PieceQuestionLine,
  priceWords,
  ProductPicture,
  SlashCircleIcon,
  SwapIcon,
  unitPriceWords,
  WarningIcon,
  type ChainLogoView,
} from '@portfolio/velista/ui';
import {
  basketRowName,
  buyerLine,
  crossedOutNoteKey,
  drawnAmount,
  listsCaption,
  quantityCaption,
  skipCaption,
  touchedCaption,
  type DrawnRowRef,
  type RowNamesake,
} from '../basket-labels';
import { RowNamesakes } from './row-namesakes';
import { RowPrices, type RowPriceOption } from './row-prices';

/**
 * Which of the five shapes the status control draws.
 *
 * Five and not six, although a row has six states. `REMOVED` still draws as
 * `wanted` with every control off; velista `0093` gives it its own treatment, and
 * a glyph invented for it here would be a shape that plan has to take back.
 *
 * **Three of the five say a row is closed, and they have to be three** (velista
 * `0092`, section 4). A tick claims a purchase; a stroke through says the shop
 * had none, which is a close with nothing bought; a clock says somebody walked
 * past it today, which closes nothing at all. A shopper standing at a shelf reads
 * these at arm's length, so they are told apart by shape and never by colour
 * (velista `0052`, section 6.3), and the words beside each of them say the same
 * thing again.
 */
/** What a press on the status control does (velista `0151`). */
type StatusPress = 'settle' | 'revert';

export type BasketStatusGlyph =
  | 'wanted'
  | 'partly'
  | 'bought'
  | 'unavailable'
  | 'skipped';

/**
 * What pressing the status control does, per shape, for its accessible name.
 *
 * The **act** and not the state, because a control announced only by what it is
 * leaves somebody guessing what pressing it does. Which state it is performing the
 * act from is in the copy too: colour is never the difference between these four
 * (`0044`, section 7), so the shape carries it for a reader who sees the row and the
 * name carries it for one who hears it.
 */
const ACTS_ON_STATUS: Readonly<Record<BasketStatusGlyph, string>> = {
  wanted: 'basket.status.got',
  partly: 'basket.status.rest',
  bought: 'basket.status.undoGot',
  unavailable: 'basket.status.undoNone',
  // The same act as on a wanted row, and that is the point: a person who skipped
  // the bread and then found it presses this, and the server ends the skip with
  // the purchase (velista `0092`, section 3.1). Taking the skip back without
  // buying is a different act with a button of its own, on the sheet.
  skipped: 'basket.status.got',
};

/**
 * What the line **is**, per shape, for a glyph that is not a control.
 *
 * The same pairs without the act, for the two cases where nothing may be pressed: a
 * finished line on a build with no reopen route behind it, and any line at all once
 * the whole trip is finished (velista `0057`). There is nothing to promise about
 * pressing it, so the name says what the row says.
 */
const STATES_ON_STATUS: Readonly<Record<BasketStatusGlyph, string>> = {
  wanted: 'basket.status.isWanted',
  partly: 'basket.status.isPartly',
  bought: 'basket.status.isGot',
  unavailable: 'basket.status.isNone',
  skipped: 'basket.skip.state',
};

/** The largest comment count the bar draws as a number; past it the bar says "99+". */
const MAX_SHOWN_COMMENT_COUNT = 99;

/**
 * One line of the basket, as it is read in an aisle (plan 0044, section 4).
 *
 * ## A status control, and the row beside it
 *
 * `0043` took the checkbox off the list page and this screen never had one: a line is
 * not ticked, it is settled, and settling is a sheet because it asks how many. That
 * held, and plan 0052 section 6 amends it rather than taking it back: settling **a
 * number** is still the sheet, and what the leading control adds is the answer to the
 * one question the sheet does not need to be opened for, "all of it", which is the
 * common case in a shop and used to cost a tap, a sheet, a tap and a dismissal.
 *
 * A button cannot contain a button, so the row is a `div` holding two: the status
 * control, whose accessible name is the act it performs, and the body, which is the
 * control this component always was, with the composed label it always had.
 *
 * ## The amount opens the sheet (velista `0190`)
 *
 * The trailing number is one amount cell, the same size on every row, and a
 * button: a press opens the settle sheet, as a press on the words does. It is
 * not a control for the amount. The amount is changed in the sheet, one
 * stepper per list that holds the row, and a household lowers what a list asks
 * for there or buys all of it with the status control. Buying part of a row has
 * no gesture for now (the owner's answer to question 1 of `0190`).
 *
 * The cell shows what is still to get on a row that is open, and what was asked
 * on a row that is bought or that the shop had none of, because a tick beside
 * "0" says nothing (decision B).
 *
 * The status control is drawn for **everybody**. Every participant may settle and
 * every participant may reopen (luna `0054`, section 3.5), so there is no reader for
 * whom it is drawn and refused, and no `@if` guarding it. That is the same absence
 * rule the "from" caption follows: the data decides, and here the data says everybody.
 *
 * ## Absence, again
 *
 * The "from" caption is drawn **only** for a list this reader was served. A guest
 * is served none, so every entry they hold names none and there is nothing to
 * hide: the data decides, which is one fewer place for the rule to be got wrong.
 * Section 4.1's whole point is that a control or a caption you may not have is not
 * drawn rather than disabled.
 *
 * ## The product is named, and priced when there is a price
 *
 * Backend `0050` picks the first option added rather than the cheapest, so the
 * mock's "best price at your shops" caption is still not drawn: it would be a
 * claim nothing computes. What is drawn since velista `0062` is the pick's own
 * price, as a suffix on the caption line, wherever the run's scopes have one.
 * In staging and production the harvester is off and every offer is null, so
 * the row there is exactly the row it was; no layout depends on a price
 * existing, and there is no placeholder where one is missing (section 2).
 */
@Component({
  selector: 'lib-basket-row',
  imports: [
    AmountFigure,
    ChainLogo,
    CheckFilledIcon,
    ChevronDownIcon,
    CircleIcon,
    ClockFilledIcon,
    ClockIcon,
    CommentIcon,
    HalfCircleIcon,
    NgTemplateOutlet,
    PencilIcon,
    PieceQuestionLine,
    ProductPicture,
    RokuTranslatorPipe,
    RowNamesakes,
    RowPrices,
    SlashCircleIcon,
    SwapIcon,
    WarningIcon,
  ],
  templateUrl: './basket-row.html',
  styleUrl: './basket-row.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.data-layout]': 'layout()',
    '[class.is-tint-done]': "tint() === 'done'",
    '[class.is-tint-held]': "tint() === 'held'",
  },
})
export class BasketRow {
  private readonly _translator = inject(RokuTranslatorService);
  private readonly _locale = inject(RokuLocaleStore).locale;

  readonly row = input.required<BasketRowModel>();

  /** Everybody on the basket, so `touchedBy` can be resolved to a name. */
  readonly people = input.required<ReadonlyMap<string, BasketParticipant>>();

  /** Every product the basket named, so the row's own can be named. */
  readonly products = input.required<ReadonlyMap<string, BasketProduct>>();

  /**
   * The covered lists this reader was served, for the "from" caption.
   *
   * Empty for a reader served none, which draws no caption: there is one question
   * here since backend `0136`, and an entry naming a list that is not in this map
   * is one this reader may not name.
   */
  readonly lists = input<ReadonlyMap<string, BasketListRef>>(new Map());

  /**
   * The one entry this row is drawn for, or null for a row about the whole thing
   * (velista `0077`, section 4.1).
   *
   * Set only under the list grouping, where a row two households asked for is drawn
   * twice, once under each heading. It changes **what the numbers and the state on
   * this row mean** and nothing about what the row says: the amount, the glyph and
   * the progress caption all become this household's.
   *
   * The glyph moves with them, which is the change from velista `0077`. There it
   * read the line while the number read the origin, because only the line had a
   * state; backend `0136` gives an entry its own, so a tick beside "6 of 6" under
   * one household no longer needs a caption to explain that the other household's
   * six are still to get. The heading says whose row it is and everything on it
   * agrees.
   */
  readonly entry = input<BasketRowEntry | null>(null);

  /**
   * Whether this row quotes the chosen shop's price, or the cheapest anywhere
   * (velista `0078`, section 5; `0102`).
   *
   * An input rather than a store read, exactly as {@link canReopen} and
   * {@link ownName} are: one basket has a dozen of these components and the answer
   * is the same for every one of them.
   *
   * It changes **which** number the caption carries and nothing else about the row:
   * a row priced at Mercadona and a row priced at the cheapest of five shops are the
   * same shape, which is `0062` section 2's rule and holds here too. At a shop the
   * number is the product's `atShop` price, which the server decided.
   */
  readonly atShop = input(false);

  /**
   * Whether a shop is chosen, also while the read at it has not answered. True
   * keeps the price off the lines' preferred chain (velista `0211`, D4): the shop's
   * price once {@link atShop}, the cheapest until then, which is what a buy
   * records in that window.
   */
  readonly shopChosen = input(false);

  /**
   * The section of the shop the basket is read at that holds this row's product,
   * named, or null (velista `0121`, target 5). The page decides, because it is
   * the page that knows whether the shop has a map.
   */
  readonly section = input<string | null>(null);

  /**
   * What the chosen shop is known not to have on this row, or null (velista
   * `0102`).
   *
   * Composed by the pipeline beside {@link priceMark}. **A mark and never a move**:
   * the row keeps its place, its controls and its number, because the shelf may be
   * restocked and the person is the one looking at it.
   */
  readonly shelf = input<BasketShelfMark | null>(null);

  /**
   * How often this row was bought at the chosen shop's chain, for the message
   * under it, or null (velista `0104`).
   *
   * Composed by the pipeline, which is where the usual filter runs: it is set only
   * while that filter is on, only on a row bought here, and only under five times,
   * so the row draws what it is handed and decides nothing. The numbers are the
   * server's.
   */
  readonly usual = input<{
    readonly bought: number;
    readonly of: number;
  } | null>(null);

  /**
   * What this row says about that shop, beside the number, or null.
   *
   * Composed by the pipeline rather than here, because the **sink** is decided
   * there: the row that says "not listed at Mercadona" is the row that moved to
   * the end of the list, and a component working the first half out for itself would
   * be a second place for the two to disagree.
   *
   * Named `priceMark` beside the row's own change mark, which backend `0130` added
   * and velista `0093` draws. Two marks on one row need two names.
   */
  readonly priceMark = input<BasketPriceMark | null>(null);

  /** The reader's own participant id, so their own edits can be named. */
  readonly meId = input<string | null>(null);

  /**
   * The reader's own account name, for the caption on a line they settled themselves.
   *
   * An input beside {@link meId} rather than a `SessionStore` injected here, and that
   * is deliberate: this component is constructed once per line of the basket, and a
   * store injection in it would be a dozen resolutions of the same signal to answer
   * one question the page already knows the answer to.
   *
   * Null for a guest, who has no account and whose own row the server does name.
   */
  readonly ownName = input<string | null>(null);

  /** Whether a write on this line is in flight, which the row says quietly. */
  readonly busy = input(false);

  /**
   * Whether an add from the basket just raised a line of this row, which marks its
   * quantity (velista `0170`, target 4). The page decides for how long.
   */
  readonly took = input(false);

  /**
   * Whether the trip this line belongs to is over (velista `0057`, section 6).
   *
   * A fact about the **basket** and not about the line, which is why it arrives as an
   * input beside {@link canReopen} rather than being read off `line()`: the page holds
   * the store, and a component constructed once per line has no business asking the
   * same question a dozen times.
   *
   * What it removes is every control that writes: the status glyph stops being a
   * button. The amount cell still opens the sheet, as the body does. What it keeps is
   * everything the row **says** — the words, the product, who settled it, which
   * household it came from — because a finished basket is the receipt for a trip
   * somebody took, and the most likely reason to open one is to see what was bought.
   * The row still opens the sheet, where the settlement history is.
   *
   * Absent rather than disabled, per `0030`. Every one of these writes is refused by
   * the server on a finished basket, so a drawn control is an invitation that cannot
   * be honoured.
   */
  readonly finished = input(false);

  /**
   * A sentence about the **last move of the number on this row**, or null.
   *
   * A key and the count it takes, rather than a rendered string, because the page
   * that owns the failure has no business composing copy and this component already
   * holds the translator. The count is the true number after the store refetched,
   * which is the whole of the stale answer: "somebody else changed this line, it
   * says 3 now" is only worth saying if the 3 is right (plan 0054, section 4.1).
   *
   * Held by the page and not here, because there is one of these at a time across
   * the whole basket and a row is constructed once per line.
   */
  readonly notice = input<{
    readonly key: string;
    /** The server's own sentence, drawn in place of the key (plan 0228). */
    readonly text?: string | null;
    readonly count: number;
  } | null>(null);

  /**
   * What the basket is being searched for, already folded (velista `0074`,
   * section 4.5).
   *
   * Folded by the page and not here, because the answer is the same for every row
   * and this component is constructed once per line, which is the reasoning
   * {@link ownName} and {@link canReopen} already follow.
   *
   * Empty whenever nothing is being searched for, which is the ordinary state of
   * this screen: an empty highlight draws no mark and the row is exactly the row it
   * was.
   */
  readonly highlight = input('');

  /**
   * The row's name, split around the first match, or null for no match.
   *
   * **The drawn name only**: the product on a product row, the line's words on a
   * row with none. A row is also found by the names of its lines (velista `0139`,
   * section 5), which the row does not draw, so a row found that way is drawn
   * unhighlighted, which is why this is null rather than a range into some other
   * string.
   *
   * Nothing else about the row changes, so a highlighted row and an ordinary one
   * are the same height.
   */
  protected readonly highlighted = computed(() => {
    const content = this.name();
    const range = basketMatchRange(content, this.highlight());
    if (range === null) {
      return null;
    }
    return {
      before: content.slice(0, range.start),
      match: content.slice(range.start, range.end),
      after: content.slice(range.end),
    };
  });

  readonly open = output<void>();

  /**
   * "How much does one weigh?" was pressed on a row with no price until somebody says
   * it (velista `0227`). The page opens the row's sheet on that field.
   */
  readonly pieceAsked = output<void>();

  /**
   * Whether the cheaper mark opens the change sheet (velista `0140`, section 1):
   * another product of the group is cheaper, and the reader may change the
   * product of one list of the row or more. The page decides, because it holds
   * the lists and the groups.
   */
  readonly canChange = input(false);

  /**
   * Another product of this product's group is cheaper for what the row asks,
   * at the basket's scopes (velista `0183`, W3: the cost of its amount among the
   * products that can serve its unit). Words beside the price, never colour alone.
   */
  readonly groupCheaper = input(false);

  /** The cheaper mark's control was pressed: change the product for all lists. */
  readonly changeProduct = output<void>();

  /** The control's accessible name, which says why it is there and names the product. */
  protected readonly changeLabel = computed(() =>
    this._translator.t('basket.change.openLabel', undefined, this._locale(), {
      name: this.name(),
    })
  );

  /** The group mark's words, or null. */
  protected readonly groupCaption = computed(() =>
    this.groupCheaper() && this._product() !== null
      ? this._translator.t('basket.change.cheaper', undefined, this._locale())
      : null
  );

  /**
   * Settle this line's whole outstanding amount as bought.
   *
   * The same body the sheet's primary button sends, `{ outcome: 'BOUGHT' }` with no
   * quantity, which is "the whole outstanding amount" (backend `0051`, section 6). It
   * does not open the allocation pane and it asks nothing about zones: it is the one
   * tap gesture, and the system allocates oldest origin first exactly as it does when
   * the sheet sends the same body.
   */
  /**
   * Buy everything this row still asks for.
   *
   * The one tap gesture, which is the common case in a shop and used to cost a tap,
   * a sheet, a tap and a dismissal. The page sends an explicit quantity, because
   * every `BOUGHT` carries one since backend `0136`, and `from` beside it is what
   * makes a double tap safe.
   */
  readonly settle = output<void>();

  /** Take this row's purchases, or its close, back (backend `0136`, section 5.2). */
  readonly revert = output<void>();

  /**
   * The state this row draws, which is **the entry's under a list heading**.
   *
   * Read and never derived (backend `0130`, section 4). `basketLineState` used to
   * work it out of two numbers here, and could not tell a shop that had none from a
   * purchase, because both leave nothing outstanding.
   */
  protected readonly state = computed<BasketRowState>(
    () => this.entry()?.state ?? this.row().state
  );

  /** Whether the row is drawn quietly as finished: bought here, or closed by the shop. */
  protected readonly drawnDone = computed(
    () => this.state() === 'DONE' || this.state() === 'NOT_AVAILABLE'
  );

  /** What the row counts, which the amount cell draws by (velista `0182`). */
  protected readonly unit = computed(() => this.row().unit);

  /**
   * The amount the cell draws ({@link drawnAmount}), which is read and never
   * computed here.
   *
   * **The entry's, on a row drawn under a list heading** (velista `0077`, section
   * 4.1): a household that asked for six and got two has four still to get, whatever
   * the other households on the same row have done. The row's everywhere else.
   */
  protected readonly shownAmount = computed(() => this._shownAsk().quantity);

  /**
   * {@link shownAmount} as the amount rule prices it (velista `0227`, target state
   * 8): the entry's line under a list heading, and every line of the row, each at
   * its own estimate, everywhere else.
   */
  private readonly _shownAsk = computed<LineAsk>(() => {
    const row = this.row();
    const entry = this.entry();
    // The row's own state decides which count each of its lines is read by, so the
    // lines add up to the amount the row draws.
    const { state } = row;
    return entry
      ? {
          quantity: drawnAmount(entry),
          unit: row.unit,
          pieceEstimate: entry.pieceEstimate ?? null,
        }
      : basketRowAsk(row, (counts) => drawnAmount({ ...counts, state }));
  });

  /**
   * The cell's accessible name (velista `0190`, decision D): "Amount of Milk: 2",
   * with the amount in the exact form, because a screen reader is told the
   * 1.275 kg the line holds and not the rounded figure drawn.
   *
   * **Under a list heading the list leads**, so two cells of one product under
   * two headings are told apart by somebody who hears them. A list with no name
   * takes the plain name rather than a leading comma.
   */
  protected readonly amountLabel = computed(() => {
    const locale = this._locale();
    const listId = this.entry()?.listId ?? null;
    const list = listId === null ? '' : (this.lists().get(listId)?.name ?? '');
    return this._translator.t(
      list === '' ? 'basket.amount.label' : 'basket.amount.listLabel',
      undefined,
      locale,
      {
        list,
        name: this.name(),
        amount: exactAmount(this.shownAmount(), this.unit(), locale).spoken,
      }
    );
  });

  /**
   * What a press on the status control does, from the row as it now stands.
   *
   * **A finished row reverts, whoever finished it** (the owner's change of
   * 2026-12-03, which replaced velista `0151`): anyone on the basket, guests
   * included, takes back any buy or close made through it from the row.
   */
  private readonly _press = computed<StatusPress>(() => {
    const state = this.state();
    return state === 'DONE' || state === 'NOT_AVAILABLE' ? 'revert' : 'settle';
  });

  /**
   * What a press on this row would do on an open trip, on every control that
   * sends one: the round status control of the compact row, and the Bought part
   * and the second part of the default row's bar. Read off the same values the
   * handlers act on, so an amount, a caption, a price or a comment count holds
   * nothing.
   *
   * **The key holds the acts of both views, whichever is drawn.** So a switch
   * between the views changes nothing and holds nothing, and the price of that
   * is a hold wider than the drawn view: another person's Not today changes the
   * bar's second part, and so holds the compact round control too, though its
   * own press stays a settle.
   *
   * **A trip that finishes or reopens holds nothing**, whoever did it. The
   * parts read `none` on a finished trip, so the key is built from what they do
   * on an open one: the page writes a Finish or a Reopen with no busy row, and
   * a key that saw it would hold every row after this person's own Reopen.
   */
  private readonly _acts = computed(
    () =>
      `${this._press()} ${this._boughtOpenPress()} ${this._secondOpenPress()}`
  );

  /** The acts the controls were last drawn for, and until when they are deaf. */
  private _drawnActs: string | null = null;
  private _flipDeafUntil = 0;

  /**
   * Whether a press of this person on this row has not yet been seen to start
   * its write. Counted in {@link _presses} so the watch runs after every press.
   * The store marks the row busy as the press is sent, so the watch that runs
   * next either sees the write out, which {@link busy} then carries, or sees no
   * write at all (a buy held for the shop question) and lets the press go.
   */
  private _pressPending = false;
  private readonly _presses = signal(0);

  /** Whether a write of this person on this row was out when the watch last ran. */
  private _wasBusy = false;

  /**
   * A change that turns any control of the row into another act holds the row
   * deaf for a beat (velista `0151`), unless this person caused it: a finger
   * already on its way lands on nothing rather than on the act the change just
   * put under it. On the bar that includes the second part, which another
   * person's Not today turns from a skip into its take back.
   *
   * **Mine is told by the request and never by the act left standing.** A
   * revert leaves no act of its own, so after somebody else takes a row back
   * the standing act can be this person's, and after this person's own undo it
   * can be somebody else's. A flip is this person's when it lands while a write
   * of theirs on this row is out, in the same pass the write came back, or
   * before the watch ran after their press. Any other flip holds. A write from
   * the settle sheet does not hold: the sheet's writes mark the row busy too,
   * so a flip they cause reads as this person's own.
   */
  private readonly _flipWatch = effect(() => {
    const busy = this.busy();
    this._presses();
    this._seeFlip();
    if (!busy) {
      this._pressPending = false;
    }
    this._wasBusy = busy;
  });

  /** Take in the acts the row now stands for, and hold if somebody else moved them. */
  private _seeFlip(): void {
    const acts = this._acts();
    const flipped = this._drawnActs !== null && acts !== this._drawnActs;
    if (flipped && !this._ownWrite()) {
      this._flipDeafUntil = Date.now() + STATUS_FLIP_SHIELD_MS;
    }
    this._drawnActs = acts;
  }

  /** Whether a write of this person on this row is out, or just came back. */
  private _ownWrite(): boolean {
    return this._pressPending || this.busy() || this._wasBusy;
  }

  /** A press of this person that sends a write on this row. */
  private _markPress(): void {
    this._pressPending = true;
    this._presses.update((count) => count + 1);
  }

  /** A press on the words, which opens the sheet. */
  protected onBody(): void {
    this.open.emit();
  }

  /** A press on the amount cell, which opens the same sheet (decision A). */
  protected onAmount(): void {
    this.open.emit();
  }

  /**
   * Whether this row is one whose lines all left the coverage (velista `0093`,
   * section 4).
   *
   * **A whole second shape of row**, and that is why it is asked here rather
   * than folded into the controls one by one. Nothing on it is a control: no
   * amount, no status glyph, no price, no sheet. It is a `li` with text, read in
   * document order by a screen reader and skipped by the Tab key, because there
   * is nothing on it to do and somebody still has to be told it happened.
   *
   * The row's own state and never the entry's: a `REMOVED` row has no entries
   * at all, which is what that state means.
   */
  protected readonly removed = computed(() => this.row().state === 'REMOVED');

  /**
   * Whether the row is drawn crossed out (velista `0142`, section 1): `REMOVED`,
   * or bought outside this shopping list. **The entry's state under a list
   * heading**, as everything else the row draws, so a household whose share
   * somebody else bought is crossed out under its own heading.
   *
   * A row bought elsewhere has no circle and no amount, because nothing on it buys
   * or takes back: this shopping list bought none of it, and the server refuses
   * to let it undo a buy of another. It still opens its sheet, where a list can
   * ask for the product again.
   */
  protected readonly crossed = computed(
    () => isCrossedOutRow(this.row()) || this.state() === 'BOUGHT_ELSEWHERE'
  );

  /**
   * The one line under the crossed out name: where it was bought, or that it is
   * no longer on the list. The row's note says where, so an entry crossed out
   * inside a row that still asks for something says "Already bought".
   */
  protected readonly crossedNoteKey = computed(() => {
    const row = this.row();
    return crossedOutNoteKey(
      row.state === 'REMOVED' || row.state === 'BOUGHT_ELSEWHERE'
        ? row
        : { state: 'BOUGHT_ELSEWHERE', note: null }
    );
  });

  /** The crossed out row's name and its line, as one accessible name. */
  protected readonly crossedLabel = computed(() =>
    [
      this.name(),
      this._translator.t(this.crossedNoteKey(), undefined, this._locale()),
    ].join('. ')
  );

  /**
   * The word on the tag at the end of the name line, or null (velista `0093`,
   * section 3).
   *
   * Two of the three marks draw one. `REMOVED` draws none, because that row is
   * the whole of {@link removed} above and says so in a sentence rather than in
   * a tag.
   *
   * Read off the row and **never off the entry**, and never computed: a mark is
   * the server's answer to "what has this viewer not seen", and this side holds
   * no clock and no memory of what it drew last time.
   */
  protected readonly markWord = computed<string | null>(() => {
    switch (this.row().mark) {
      case 'ADDED':
        return 'basket.mark.added';
      case 'CHANGED':
        return 'basket.mark.changed';
      default:
        return null;
    }
  });

  /**
   * Which of the five shapes to draw, from the state the server sent.
   *
   * `REMOVED` falls through to `wanted`, which is what velista `0090` section 9.1
   * says it draws until `0093` gives it its own treatment. A state this build has
   * never heard of does the same, which is the direction the model's own fallback
   * takes and for the same reason: a row this build cannot classify is still a
   * thing to buy.
   */
  protected readonly statusGlyph = computed<BasketStatusGlyph>(() => {
    const state = this.state();
    if (state === 'PARTLY') {
      return 'partly';
    }
    if (state === 'DONE') {
      return 'bought';
    }
    if (state === 'NOT_AVAILABLE') {
      return 'unavailable';
    }
    if (state === 'SKIPPED') {
      return 'skipped';
    }
    return 'wanted';
  });

  /**
   * The quiet line under the name about this row having been put off, or null.
   *
   * **The row's and never the entry's**, unlike the state and the numbers above
   * it: a skip covers the row, so every entry of a skipped row draws the same
   * caption under the same words (velista `0092`, section 3.2).
   */
  protected readonly skipCaption = computed<string | null>(() =>
    skipCaption(
      { ...this.row(), state: this.state() },
      this._translator,
      this._locale()
    )
  );

  /**
   * Whether the glyph is a control, or only a statement of what the row is.
   *
   * One way to be a statement rather than a button: a finished trip, which takes
   * every control off the screen. A crossed out row draws no glyph at all
   * (velista `0142`), so it never asks.
   *
   * The third was a build with no reopen route behind it. There is no such build:
   * `BASKET_REOPEN_AVAILABLE` guarded a route backend `0136` replaced with a revert
   * that is always available, so the constant went with it.
   */
  protected readonly statusIsButton = computed(() => !this.finished());

  /**
   * The status control's accessible name: **the act it performs**, and which state it
   * is performing it from.
   *
   * Both halves matter and neither is decoration. Colour is never the difference
   * between these four (`0044` section 7), so the shape carries it visually and the
   * name carries it for a reader who hears the row rather than seeing it; and a
   * control announced only by its state would leave somebody guessing what pressing
   * it does.
   *
   * The static indicator takes a name too, which is the pair without the act: it is
   * what the line **is**, and there is nothing to promise about pressing it.
   */
  protected readonly statusLabel = computed(() => {
    const glyph = this.statusGlyph();
    // The act it performs, or, where there is no act, the state it is in. The pair
    // is keyed off the same question the template asks, so a glyph that is drawn as
    // a statement can never be announced as a promise (velista `0057`, section 6).
    const key = this.statusIsButton()
      ? ACTS_ON_STATUS[glyph]
      : STATES_ON_STATUS[glyph];

    return this._translator.t(key, undefined, this._locale(), {
      name: this.name(),
    });
  });

  /**
   * One tap, in whichever direction the row is facing.
   *
   * The row reports the act and does not perform it: the store is the page's, and a
   * component rendered once per row has no business holding one. The page also owns
   * what happens **after**, which the row could not draw anyway — a write that could
   * not reach an entry has a sentence to report, and that sentence belongs on the
   * sheet (plan 0052, section 6.4).
   *
   * A finished row reverts and everything else settles. `NOT_AVAILABLE` is finished
   * too, and reverting it takes the close back rather than any units, which is what
   * the page sends: the two directions are one gesture aimed at different things,
   * and which thing is the state's to say.
   *
   * Whoever finished the row, a press reverts it (the owner's change of
   * 2026-12-03). A tap inside the hold after a remote change does nothing.
   */
  protected toggle(): void {
    // The row can have moved before the screen caught up: the finger aimed at
    // what was drawn, so a flip somebody else made holds this tap too.
    const press = this._press();
    this._seeFlip();
    if (Date.now() < this._flipDeafUntil) {
      return;
    }
    this._markPress();
    if (press === 'revert') {
      this.revert.emit();
    } else {
      this.settle.emit();
    }
  }

  /**
   * The name the row is drawn under (velista `0139`, sections 1 and 2).
   *
   * **The product**, on a row of one: its name, its brand and its size, as the
   * catalog cards print them, in one line. The line's own words on a row whose
   * lines hold no product, and on a row whose product the read could not name,
   * because a basket outlives the catalog it was read against and a line with an
   * unnameable product is still a line to buy.
   */
  protected readonly name = computed<string>(() =>
    basketRowName(this.row(), this.products(), this._translator, this._locale())
  );

  /** Whether the row is a product, which cuts its name to one line. */
  protected readonly isProduct = computed(() => this._product() !== null);

  /**
   * The product's photo, drawn after the status control (velista `0164`), or
   * null for the product glyph. Read only on a row where {@link isProduct} holds.
   */
  protected readonly imageUrl = computed(
    () => this._product()?.imageUrl ?? null
  );

  /**
   * The product this row is, or null (backend `0201`): one product or none, the
   * row's own. The **row's** and never the entry's, because a row is one thing to
   * pick off one shelf however many households asked for it.
   */
  private readonly _product = computed<BasketProduct | null>(() =>
    basketRowProduct(this.row(), this.products())
  );

  /** The row's product at the price the row reads, or null while it draws none. */
  private readonly _member = computed<LineMember | null>(() => {
    const product = this._product();
    const offer = this._price().shown;
    return product === null || offer === null || offer.price === null
      ? null
      : { product, offer };
  });

  /**
   * Whether the product has a price and the row's amount cannot be priced with it
   * (velista `0227`, target state 5). The row says "No price": "9,95 € / kg" beside
   * three pieces reads as the price of one.
   */
  protected readonly unpriced = computed(() => {
    const member = this._member();
    return member !== null && pricedBy(this._shownAsk(), member) !== 'amount';
  });

  /** "No price", for a row whose amount cannot be priced, or null. */
  protected readonly noPriceWords = computed(() =>
    this.unpriced()
      ? this._translator.t('list.row.noPrice', undefined, this._locale())
      : null
  );

  /**
   * The question under the row, or null for none (velista `0227`, Row C): a line of
   * the row needs an estimate, and this reader may write that line. The server says
   * so with `canChooseSupermarket`: they write its list, the edit would not send it
   * back for approval, and the basket is open. A row that is done asks nothing, and
   * neither does a row that draws a price: only the lines that price is made of are
   * asked about, so a line with nothing left is not, while another still has some.
   */
  protected readonly question = computed<PieceQuestion | null>(() => {
    const member = this._member();
    if (
      member === null ||
      !this.unpriced() ||
      this.guest() ||
      this.finished() ||
      this.drawnDone()
    ) {
      return null;
    }
    const unit = this.row().unit;
    const under = this.entry();
    const entries = under ? [under] : (this.row().entries ?? []);
    const open = entries.filter((entry) => entry.left > 0);
    for (const entry of open.length > 0 ? open : entries) {
      const asked =
        entry.canChooseSupermarket === true
          ? pieceQuestionOf(
              {
                quantity: entry.asked,
                unit,
                pieceEstimate: entry.pieceEstimate ?? null,
              },
              member
            )
          : null;
      if (asked !== null) {
        return asked;
      }
    }
    return null;
  });

  /**
   * The price first on the caption line, or null where there is none.
   *
   * **The chosen shop's**, when one is in use (velista `0078`, section 5), or
   * none when that shop has no price for it (velista `0153`), and the cheapest at
   * the run's scopes otherwise. A row with no product has no price and
   * adds nothing to the total (velista `0139`, section 2).
   *
   * Priced by the product's kind (velista `0179`, section 2): a kilo piece draws
   * the server's piece price and nothing without one, a product sold by the
   * kilo draws its price with "/ kg", and every other product its price.
   */
  protected readonly productPrice = computed<PriceWords | null>(() => {
    // The same lookup a settle reads its scope from (velista `0095`, section 6).
    const product = this._product();
    const offer = this._price().shown;
    if (product === null || offer === null || this.unpriced()) {
      return null;
    }
    const locale = this._locale();
    // The shopper's own estimate prices one: "≈ 1,24 € / u" (velista `0227`).
    const one = estimatedPiecePrice(this._shownAsk(), { product, offer });
    if (one !== null) {
      return {
        amount: this._translator.t('line.estimate.about', undefined, locale, {
          price: formatMoney(one / 100, offer.currency, locale),
        }),
        per: this._translator.t('list.row.perUnit', undefined, locale),
      };
    }
    return priceWords(offer, product, locale, (key) =>
      this._translator.t(key, undefined, locale)
    );
  });

  /**
   * The price per kilo of a kilo piece, after its piece price on the caption
   * line (velista `0179`, section 2), or null for every other product and for a
   * kilo piece the row draws no piece price for.
   */
  protected readonly unitPriceCaption = computed<PriceWords | null>(() => {
    const product = this._product();
    const offer = this._price().shown;
    if (
      product === null ||
      offer === null ||
      this.unpriced() ||
      offer.piecePrice === null ||
      soldAs(product.unit, product.size, product.approxWeight) !== 'KILO_PIECE'
    ) {
      return null;
    }
    return {
      amount: formatMoney(offer.price, offer.currency, this._locale()),
      per: this._perKilo(),
    };
  });

  private _perKilo(): string {
    return this._translator.t(
      'catalog.per.KILOGRAM',
      undefined,
      this._locale()
    );
  }

  /**
   * A price the cheaper mark names, as the words of its sentence. The mark
   * compares `price`, which is a price per kilo for both kinds sold by the kilo
   * (velista `0179`, section 2), so for those it says "/ kg" after the number.
   */
  private _markPrice(amount: number, currency: string | null): string {
    const product = this._product();
    const money = formatMoney(amount, currency, this._locale());
    const kind =
      product === null
        ? 'PACK'
        : soldAs(product.unit, product.size, product.approxWeight);
    return kind === 'BY_THE_KILO' || kind === 'KILO_PIECE'
      ? priceWordsText({ amount: money, per: this._perKilo() })
      : money;
  }

  /**
   * The mark the row draws. "Cheaper at" compares prices of one, so a row with no
   * price of its own draws none (velista `0227`, target state 5).
   */
  private readonly _shownMark = computed(() => {
    const mark = this.priceMark();
    return mark?.kind === 'cheaper' && this.unpriced() ? null : mark;
  });

  /**
   * The price mark's own sentence, composed, or null when the row carries none.
   *
   * "Not sold here" for a product the shop of the read has no price for (velista
   * `0139`, section 1), and "No price here" at a shop that prices nothing on this
   * basket (velista `0153`), each with the cheapest price elsewhere after it when
   * there is one. That amount is the mark's and never the row's price. One
   * string, so a line break never falls between a price and its shop.
   */
  protected readonly markCaption = computed<string | null>(() => {
    const mark = this._shownMark();
    if (mark === null) {
      return null;
    }

    const locale = this._locale();
    if (mark.kind === 'cheaper') {
      return this._translator.t('basket.price.cheaperAt', undefined, locale, {
        price: this._markPrice(mark.price, mark.currency),
        chain: mark.chain,
      });
    }

    const missing = this._translator.t(
      mark.kind === 'noPriceHere'
        ? 'basket.row.noPriceHere'
        : 'basket.row.notSoldHere',
      undefined,
      locale
    );
    const elsewhere = mark.elsewhere;
    if (elsewhere === null) {
      return missing;
    }

    const at = this._translator.t('basket.price.cheaperAt', undefined, locale, {
      price: this._markPrice(elsewhere.price, elsewhere.currency),
      chain: elsewhere.chain,
    });
    return `${missing} · ${at}`;
  });

  /**
   * What the shop's shelf says about this row, as a key, or null (velista `0102`):
   * "Not available at this shop" when its product is known missing there.
   */
  protected readonly shelfCaption = computed<string | null>(() =>
    this.shelf() === null ? null : 'basket.shelf.unavailable'
  );

  /**
   * "Bought here 2 of the last 6 times", or null (velista `0104`).
   *
   * Pluralised on the number of purchases counted, and never naming the shop:
   * "here" is the chain, so a purchase at any shop of it counted.
   */
  protected readonly usualCaption = computed(() => {
    const usual = this.usual();
    return usual === null
      ? null
      : this._translator.t(
          'basket.view.usual.here',
          undefined,
          this._locale(),
          {
            count: usual.of,
            bought: usual.bought,
          }
        );
  });

  /**
   * What was got of what was asked: the row's, or this household's share of it.
   * Said in the body's accessible name, and no longer drawn under the amount
   * (velista `0190`, decision C).
   *
   * One slot and not two, because they answer the same question about the same
   * number and a row that drew both would say it twice. Under a list heading the
   * entry answers for itself, and it can: backend `0136` gives an entry its own
   * state and its own numbers, so "2 of 6" under a household is that household's
   * and needs no sentence explaining which number it is.
   */
  protected readonly progressCaption = computed(() =>
    quantityCaption(
      this.entry() ?? this.row(),
      this._translator,
      this._locale()
    )
  );

  /**
   * Who got the row on the default row's second line, named only from a `BOUGHT`
   * act (velista `0211`, target state 4); see {@link buyerLine}. Under a list
   * heading the entry answers for itself, as {@link progressCaption} does.
   */
  private readonly _buyerLine = computed(() =>
    buyerLine(
      this.row(),
      this.people(),
      this._translator,
      this._locale(),
      this.meId(),
      this.ownName(),
      this.entry()
    )
  );

  protected readonly buyer = computed(() => this._buyerLine()?.text ?? null);

  protected readonly touched = computed(() =>
    touchedCaption(
      this.row(),
      this.people(),
      this._translator,
      this._locale(),
      this.meId(),
      this.ownName()
    )
  );

  /**
   * The lists that ask for this row, after its price (velista `0139`, section 1),
   * or null.
   *
   * Null under a list heading, which is velista `0077` section 4.1: the heading
   * already names the list, and the row there is that list's share. A list the
   * reader was not served is counted in words, "and 1 more list", and never named.
   */
  protected readonly listsText = computed(() =>
    this.entry() !== null
      ? null
      : listsCaption(this.row(), this.lists(), this._translator, this._locale())
  );

  /**
   * The accessible name of the row's button.
   *
   * Everything the row shows, in one string, because the visual layout puts the
   * quantity and the attribution on separate lines and a reader moving by button
   * would otherwise hear only the content.
   *
   * **The state, in words, and never by colour alone** (velista `0052`,
   * section 6.3). It is the same pair the glyph's own name draws from, so a reader
   * who hears the row and one who sees it are told the same thing.
   */
  protected readonly label = computed(() => {
    const isDefault = this.layout() === 'default';
    const parts = [
      this.name(),
      this._translator.t(
        STATES_ON_STATUS[this.statusGlyph()],
        undefined,
        this._locale(),
        { name: this.name() }
      ),
      // Said once: in the default layout a buyer sentence that carries "1 of 3"
      // already says it, further on.
      isDefault && this._buyerLine()?.saysProgress === true
        ? ''
        : this.progressCaption(),
      // The price, the lists and what the row says about the shop, each a
      // sentence of its own, in the order the caption draws them: a mark is words
      // beside a number and a reader who hears the row hears it (velista `0078`,
      // section 7).
      this.noPriceWords() ?? priceText(this.productPrice()),
      priceText(this.unitPriceCaption()),
      this.listsText() ?? '',
      // Which one of the rows of this name it is (velista `0226`), as it is drawn.
      (this.namesakes().length > 0 ? this.category() : null) ?? '',
      this.markCaption() ?? '',
      // A cheaper product of the same group, said as it is drawn.
      this.groupCaption() ?? '',
      // What the shop is known not to have, said as it is drawn (velista `0102`).
      this._shelfLabel(),
      (isDefault ? this.buyer() : this.touched()) ?? '',
      // How often it was bought here, said as it is drawn (velista `0104`).
      this.usualCaption() ?? '',
      // Said with the rest of the row, because a reader moving by button hears
      // this string and nothing else about it. On a skipped row it repeats what
      // the glyph's own name already says, which is deliberate: the two are read
      // in different ways and neither should be the only carrier.
      this.skipCaption() ?? '',
      // Announced with the rest of the row rather than only drawn, because a reader
      // moving by button hears this string and nothing else about the row.
      this.row().awaitingApproval
        ? this._translator.t('basket.units.pending', undefined, this._locale())
        : '',
      // "Milk, new on the list" (velista `0093`, section 3). Inside the row's
      // one name rather than a second focus stop: the tag is four letters, and
      // a control beside every changed row would be a dozen extra Tab presses
      // down a basket for a thing nobody can press.
      this._markLabel(),
    ];
    return parts.filter((part) => part !== '').join('. ');
  });

  /** The shelf caption, said in full, or the empty string on a row with none. */
  private _shelfLabel(): string {
    const key = this.shelfCaption();
    return key === null
      ? ''
      : this._translator.t(key, undefined, this._locale());
  }

  /** The tag, said in full, or the empty string on a row with no mark. */
  private _markLabel(): string {
    const mark = this.row().mark;
    if (mark !== 'ADDED' && mark !== 'CHANGED') {
      return '';
    }
    return this._translator.t(
      mark === 'ADDED' ? 'basket.mark.addedLabel' : 'basket.mark.changedLabel',
      undefined,
      this._locale(),
      { name: this.name() }
    );
  }

  // --- The category of a row that shares its name (velista `0226`) -----------

  /**
   * The rows of this name in other categories, in words. The category line is drawn
   * only when there is one: anywhere else the name says what the row is.
   */
  readonly namesakes = input<readonly RowNamesake[]>([]);

  /**
   * This row's own category in words, "No category" when it has none. Null while
   * nobody can say it, and the button is then its mark alone.
   */
  readonly category = input<string | null>(null);

  /** The shopper asked for the row of a namesake. */
  readonly goTo = output<DrawnRowRef>();

  private readonly _categoryButton = viewChild<string, ElementRef<HTMLElement>>(
    'categoryButton',
    { read: ElementRef }
  );

  private readonly _categoryMark = viewChild<string, ElementRef<Element>>(
    'categoryMark',
    { read: ElementRef }
  );

  protected readonly categoryOrigin = computed(
    () => this._categoryButton()?.nativeElement ?? null
  );

  protected readonly namesakesMark = computed(
    () => this._categoryMark()?.nativeElement ?? null
  );

  /** Closed again when its button goes, for the reason on {@link pricesOpen}. */
  protected readonly namesakesOpen = linkedSignal({
    source: this.categoryOrigin,
    computation: () => false,
  });

  protected readonly categoryLabel = computed(() => {
    const category = this.category();
    const name = this.name();
    return category === null
      ? this._translator.t(
          'basket.category.labelUnnamed',
          undefined,
          this._locale(),
          { name }
        )
      : this._translator.t('basket.category.label', undefined, this._locale(), {
          category,
          name,
        });
  });

  protected toggleNamesakes(): void {
    this.namesakesOpen.update((open) => !open);
  }

  protected chooseNamesake(row: DrawnRowRef): void {
    this.namesakesOpen.set(false);
    this.goTo.emit(row);
  }

  // --- The two views (velista `0211`) ----------------------------------------

  /**
   * Which row is drawn (velista `0211`, target state 1): `'compact'` is the row
   * this component always drew, `'default'` the three line block with its bar.
   * A crossed row is the same in both.
   */
  readonly layout = input<ListRowLayout>('default');

  /**
   * The read's scopes by id, which name the chain of each price (velista
   * `0211`, target state 2). Empty draws no chain and finds no preferred one.
   */
  readonly scopes = input<ReadonlyMap<string, BasketPriceScope>>(new Map());

  /**
   * The chain of the shop the basket is read at, for the logo beside "Not sold
   * here" and "No price here", or null.
   */
  readonly shopChain = input<ChainLogoView | null>(null);

  /** Whether the reader is a guest, whose comments part is off. */
  readonly guest = input(false);

  /**
   * What the last supermarket choice on this row came to (velista `0211`, target
   * state 7), or null: the sentence's key, the chain and the list names it names,
   * and the value Undo writes back, or null for no Undo.
   */
  readonly supermarketNotice = input<{
    readonly key: string;
    readonly text?: string | null;
    readonly chain: string | null;
    readonly lists: string;
    readonly undo: {
      readonly supermarketId: string | null;
      readonly lineIds: readonly string[];
    } | null;
  } | null>(null);

  /** Not today, from the bar. */
  readonly skip = output<void>();

  /** Not today taken back, from the bar. */
  readonly unskip = output<void>();

  /**
   * Not today over a buy, whoever made it (backend `0282`), with the units the bar
   * saw bought, which the page sends as `bought`.
   */
  readonly skipOverBuy = output<number>();

  /** A chain chosen in the prices popover, or null to clear it. */
  readonly chooseSupermarket = output<string | null>();

  /** The notice's Undo: the value the lines had, and the lines. */
  readonly undoSupermarket = output<{
    readonly supermarketId: string | null;
    readonly lineIds: readonly string[];
  }>();

  /** The comments part was pressed (velista `0212`). */
  readonly openComments = output<void>();

  /**
   * The ground of the row by state, in both views (velista `0211`, target state
   * 10): the bought tint on a bought row, the held tint on a skipped, not
   * available or partly bought one, none on a wanted or crossed row.
   */
  protected readonly tint = computed<'done' | 'held' | null>(() => {
    if (this.crossed()) {
      return null;
    }
    switch (this.state()) {
      case 'DONE':
        return 'done';
      case 'SKIPPED':
      case 'NOT_AVAILABLE':
      case 'PARTLY':
        return 'held';
      default:
        return null;
    }
  });

  /** The row's price by the one rule (velista `0211`, target state 2). */
  private readonly _price = computed(() =>
    rowPrice(
      this._product(),
      this.row().entries ?? [],
      this.scopes(),
      this.atShop(),
      this.shopChosen()
    )
  );

  /** A chain's name and logo from the scopes, or null for a chain none names. */
  private _chain(supermarketId: string | null): ChainLogoView | null {
    if (supermarketId === null) {
      return null;
    }
    for (const scope of this.scopes().values()) {
      if (scope.supermarketId === supermarketId) {
        return {
          logoUrl: scope.logoUrl,
          name: inLocale(scope.supermarketName, this._locale()),
          store: false,
        };
      }
    }
    return null;
  }

  /**
   * The words of the price line, split around the chain so its logo sits before
   * its name (velista `0211`, target state 6), or null for a row with no product,
   * which keeps the line empty at its height.
   *
   * `before` holds the price and the words before the chain, `chain` the chain's
   * logo and name, `after` anything a language puts after it. A line with no
   * chain is all `before`.
   */
  protected readonly priceLine = computed<{
    readonly before: string;
    readonly chain: ChainLogoView | null;
    readonly after: string;
    /** Whether the chain's name is drawn beside its logo; false draws the logo alone. */
    readonly named: boolean;
    /** What the line says, for its accessible name. */
    readonly said: string;
    readonly marks: string;
    readonly choosable: boolean;
    readonly opens: boolean;
  } | null>(() => {
    const product = this._product();
    if (product === null) {
      return null;
    }
    const locale = this._locale();
    const price = this._price();
    const mark = this.priceMark();
    const marks = [this._marksAfterPrice(), this.groupCaption() ?? '']
      .filter((part) => part !== '')
      .join(' · ');
    const opens = this.priceOptions().length > 0;
    const choosable = this.canChoose();

    if (
      price.source === 'shop' &&
      (mark?.kind === 'unlisted' || mark?.kind === 'noPriceHere')
    ) {
      // The shop's chain logo and the words, with no chain name drawn (target
      // state 6); the accessible name says the chain in a sentence.
      const chain = this.shopChain();
      const words = this._translator.t(
        mark.kind === 'noPriceHere'
          ? 'basket.row.noPriceHere'
          : 'basket.row.notSoldHere',
        undefined,
        locale
      );
      return {
        before: '',
        chain,
        after: words,
        named: false,
        said:
          chain === null
            ? words
            : this._translator.t(
                mark.kind === 'noPriceHere'
                  ? 'basket.defaultRow.noPriceAtShop'
                  : 'basket.defaultRow.notSoldAt',
                undefined,
                locale,
                { chain: chain.name }
              ),
        marks,
        choosable,
        opens,
      };
    }

    const chain =
      this._chain(price.supermarketId) ??
      (price.source === 'shop' ? this.shopChain() : null);
    const words = this.productPrice();
    const none = this.noPriceWords();
    if (none !== null && chain !== null) {
      // The chain has a price and the row has none, so it does not read "No price at
      // El Jamón", which is about the chain.
      return {
        ...this._around('basket.defaultRow.noPriceLine', {}, chain),
        named: true,
        marks,
        choosable,
        opens,
      };
    }
    if (words === null) {
      if (price.source === 'preferred' && chain !== null) {
        return {
          ...this._around('basket.defaultRow.noPriceAt', {}, chain),
          named: true,
          marks,
          choosable,
          opens,
        };
      }
      const none = this._translator.t('list.row.noPrice', undefined, locale);
      return {
        before: none,
        chain: null,
        after: '',
        named: true,
        said: none,
        marks,
        choosable,
        opens,
      };
    }

    const amount = priceWordsText(words);
    const unit = this.unitPriceCaption();
    const shown =
      unit === null ? amount : `${amount} · ${priceWordsText(unit)}`;
    if (chain === null) {
      return {
        before: shown,
        chain: null,
        after: '',
        named: true,
        said: shown,
        marks,
        choosable,
        opens,
      };
    }
    return {
      ...this._around('catalog.row.priceAt', { price: shown }, chain),
      named: true,
      marks,
      choosable,
      opens,
    };
  });

  /** A sentence with a chain in it, split around the chain's name. */
  private _around(
    key: string,
    args: Record<string, unknown>,
    chain: ChainLogoView
  ): { before: string; chain: ChainLogoView; after: string; said: string } {
    const marker = '\u0000';
    const locale = this._locale();
    const said = this._translator.t(key, undefined, locale, {
      ...args,
      chain: marker,
    });
    const whole = this._translator.t(key, undefined, locale, {
      ...args,
      chain: chain.name,
    });
    const at = said.indexOf(marker);
    return at < 0
      ? { before: said, chain, after: '', said: whole }
      : {
          before: said.slice(0, at),
          chain,
          after: said.slice(at + marker.length),
          said: whole,
        };
  }

  /**
   * The cheaper mark after the price, whole: "cheaper at Mercadona €0.45", and
   * at a shop that has none, the cheapest elsewhere.
   */
  private _marksAfterPrice(): string {
    const mark = this._shownMark();
    if (mark === null) {
      return '';
    }
    const locale = this._locale();
    if (mark.kind === 'cheaper') {
      return this._translator.t('basket.price.cheaperAt', undefined, locale, {
        price: this._markPrice(mark.price, mark.currency),
        chain: mark.chain,
      });
    }
    const elsewhere = mark.elsewhere;
    return elsewhere === null
      ? ''
      : this._translator.t('basket.price.cheaperAt', undefined, locale, {
          price: this._markPrice(elsewhere.price, elsewhere.currency),
          chain: elsewhere.chain,
        });
  }

  /**
   * The price line's accessible name: "Price: €3.99 at El Jamón. Price at your
   * supermarkets", with its marks whole.
   */
  protected readonly priceLineLabel = computed(() => {
    const said = this.priceTextLabel();
    return said === ''
      ? ''
      : `${said}. ${this._translator.t(
          'catalog.product.pricesTitle',
          undefined,
          this._locale()
        )}`;
  });

  /**
   * What the price line says when it is plain text, with no popover behind it:
   * the button's sentence without the popover's name, so the chain the logo
   * stands for is heard on both paths.
   */
  protected readonly priceTextLabel = computed(() => {
    const line = this.priceLine();
    if (line === null) {
      return '';
    }
    return [
      this._translator.t(
        'basket.defaultRow.priceLabel',
        undefined,
        this._locale(),
        { price: line.said }
      ),
      line.marks,
    ]
      .filter((part) => part !== '')
      .join('. ');
  });

  /**
   * Whether the popover is a choice: every entry of the row may choose its
   * chain (backend `0283`). A guest, a reader and a writer whose choice would
   * reopen approval get the plain list.
   */
  protected readonly canChoose = computed(() => {
    const entries = this.row().entries ?? [];
    return (
      !this.guest() &&
      !this.finished() &&
      entries.length > 0 &&
      entries.every((entry) => entry.canChooseSupermarket === true)
    );
  });

  /**
   * One row per chain that lists the product, cheapest first (velista `0211`,
   * target state 7): the lowest price among the chain's scopes, "Cheapest" on the
   * lowest only when the prices differ, and "Selected" on the chain every line
   * prefers.
   */
  protected readonly priceOptions = computed<readonly RowPriceOption[]>(() => {
    const product = this._product();
    if (product === null) {
      return [];
    }
    const locale = this._locale();
    const translate = (key: string) =>
      this._translator.t(key, undefined, locale);
    const scopes = this.scopes();
    const byChain = new Map<string, (typeof product.offers)[number]>();
    for (const offer of product.offers) {
      const chain = scopes.get(offer.priceScopeId)?.supermarketId ?? null;
      if (chain === null) {
        continue;
      }
      const held = byChain.get(chain);
      if (
        held === undefined ||
        (offer.price !== null &&
          (held.price === null || offer.price < held.price))
      ) {
        byChain.set(chain, offer);
      }
    }
    const prices = [...byChain.values()]
      .map((offer) => offer.price)
      .filter((price): price is number => price !== null);
    const lowest = prices.length === 0 ? null : Math.min(...prices);
    const differ = new Set(prices).size > 1;
    const selected = rowPreferredChain(this.row().entries ?? []);
    const ask = this._shownAsk();
    const count = ask.quantity;
    const sized = lineAmountProductOf(product);

    return [...byChain.entries()]
      .map(([supermarketId, offer]): RowPriceOption => {
        const logo = this._chain(supermarketId) ?? {
          logoUrl: null,
          name: supermarketId,
          store: false,
        };
        const member: LineMember = { product, offer };
        // The price of a kilo stays, as on a card of the line page: it is the
        // product's. What the row cannot have is a cost with it (velista `0227`).
        const unpriced =
          offer.price !== null && pricedBy(ask, member) !== 'amount';
        // One piece at the shopper's own estimate is said too: the price above it is
        // of a kilo.
        const estimated = estimatedPiecePrice(ask, member) !== null;
        const total =
          offer.price === null ||
          ask.unit !== 'UNIT' ||
          (count <= 1 && !(estimated && count === 1))
            ? null
            : askAmount(ask, sized, {
                price: offer.price,
                piecePrice: offer.piecePrice,
              });
        const cost =
          total === null
            ? null
            : formatMoney(total.cents / 100, offer.currency, locale);
        return {
          supermarketId,
          name: logo.name,
          logo,
          price: priceWords(offer, product, locale, translate),
          unitPrice: unitPriceWords(
            offer,
            { ...product, unitBasis: offer.unitBasis ?? null },
            locale,
            translate
          ),
          total: unpriced
            ? translate('line.unit.noPrice')
            : cost === null
              ? null
              : this._translator.t(
                  'basket.defaultRow.forCount',
                  undefined,
                  locale,
                  {
                    // An estimate says so here too, as on every other surface.
                    total: estimated
                      ? this._translator.t(
                          'line.estimate.about',
                          undefined,
                          locale,
                          { price: cost }
                        )
                      : cost,
                    count,
                  }
                ),
          selected: supermarketId === selected,
          cheapest: differ && offer.price !== null && offer.price === lowest,
        };
      })
      .sort(
        (a, b) =>
          (byChain.get(a.supermarketId)?.price ?? Number.POSITIVE_INFINITY) -
          (byChain.get(b.supermarketId)?.price ?? Number.POSITIVE_INFINITY)
      );
  });

  /** "Everyone on Weekly shop sees your choice", with the row's list names. */
  protected readonly everyone = computed(() =>
    this._translator.t(
      'basket.defaultRow.everyone',
      undefined,
      this._locale(),
      {
        lists:
          listsCaption(
            this.row(),
            this.lists(),
            this._translator,
            this._locale()
          ) ?? '',
      }
    )
  );

  private readonly _priceButton = viewChild<string, ElementRef<HTMLElement>>(
    'priceButton',
    { read: ElementRef }
  );

  protected readonly priceOrigin = computed(
    () => this._priceButton()?.nativeElement ?? null
  );

  /**
   * Whether the prices popover is open. **Closed again whenever its button goes or
   * comes back**: a row that is crossed out, or loses its price options, destroys
   * the button, and a popover left open would return open with it and take focus.
   */
  protected readonly pricesOpen = linkedSignal({
    source: this.priceOrigin,
    computation: () => false,
  });

  protected togglePrices(): void {
    this.pricesOpen.update((open) => !open);
  }

  protected choosePrice(supermarketId: string | null): void {
    this.pricesOpen.set(false);
    this.chooseSupermarket.emit(supermarketId);
  }

  /** The notice's Undo. */
  protected undoChoice(): void {
    const undo = this.supermarketNotice()?.undo ?? null;
    if (undo !== null) {
      this.undoSupermarket.emit(undo);
    }
  }

  /** The notice about the last choice, said. */
  protected readonly supermarketSaid = computed(() => {
    const notice = this.supermarketNotice();
    return notice === null
      ? null
      : (notice.text ??
          this._translator.t(notice.key, undefined, this._locale(), {
            chain: notice.chain ?? '',
            lists: notice.lists,
          }));
  });

  // --- The default block's second line ---------------------------------------

  /**
   * What happened, after the list names on the second line (velista `0211`,
   * target state 4): who got it or said they had none, skipped for now, waiting
   * for approval, then the section, the shelf and the usual note. The first to
   * give way when the line is short.
   */
  protected readonly statusParts = computed(() => {
    const locale = this._locale();
    return [
      this.buyer(),
      this.skipCaption(),
      this.row().awaitingApproval
        ? this._translator.t('basket.units.pending', undefined, locale)
        : null,
      this.section(),
      this.shelfCaption() === null
        ? null
        : this._translator.t('basket.shelf.unavailable', undefined, locale),
      this.usualCaption(),
    ].filter((part): part is string => part !== null && part !== '');
  });

  // --- The bar (velista `0211`, target state 8) -------------------------------

  /** What the Bought part does on an open trip, read by the part and the hold. */
  private readonly _boughtOpenPress = computed(() =>
    this.state() === 'DONE' ? ('revert' as const) : ('settle' as const)
  );

  /** What the second part does on an open trip, read by the part and the hold. */
  private readonly _secondOpenPress = computed(() => {
    const state = this.state();
    if (state === 'NOT_AVAILABLE') {
      return 'revert' as const;
    }
    if (state === 'SKIPPED') {
      return 'unskip' as const;
    }
    // Over the buy only when the whole row has nothing left: under a list
    // heading the entry can be done while another list still asks, and backend
    // `0282` refuses `bought` on such a row. There an ordinary skip skips only
    // what is left (question O2).
    return state === 'DONE' && this.row().left === 0
      ? ('skipOverBuy' as const)
      : ('skip' as const);
  });

  /**
   * The Bought part: its glyph, whether it is pressed, what a press does and its
   * name. A static part on a finished trip carries no `aria-pressed`.
   *
   * **On a bought row it takes the buy back, whoever made it** (the owner's
   * change of 2026-12-03, which replaced velista `0151`): anyone on the basket,
   * guests included, undoes any buy made through it from the row.
   */
  protected readonly boughtPart = computed(() => {
    const state = this.state();
    const name = this.name();
    const locale = this._locale();
    const t = (key: string, args: Record<string, unknown> = {}) =>
      this._translator.t(key, undefined, locale, { name, ...args });
    const fixed = this.finished();
    const press = fixed ? ('none' as const) : this._boughtOpenPress();

    if (state === 'DONE') {
      return {
        glyph: 'bought' as const,
        pressed: fixed ? null : ('true' as const),
        filled: !fixed,
        press,
        label: fixed
          ? t(STATES_ON_STATUS.bought)
          : t('basket.defaultRow.boughtTakeBack'),
      };
    }
    if (state === 'PARTLY') {
      const entry = this.entry() ?? this.row();
      return {
        glyph: 'partly' as const,
        pressed: fixed ? null : ('mixed' as const),
        filled: false,
        press,
        label: fixed
          ? t(STATES_ON_STATUS.partly)
          : t('basket.defaultRow.boughtPart', {
              // "Bought 500 g of 1 kg" for a weight, "Bought 1 of 3" for packs.
              bought: formatAmount(entry.bought, entry.unit, locale),
              asked: formatAmount(entry.asked, entry.unit, locale),
            }),
      };
    }
    return {
      glyph: 'wanted' as const,
      pressed: fixed ? null : ('false' as const),
      filled: false,
      press,
      label: fixed ? t(STATES_ON_STATUS.wanted) : t('basket.defaultRow.bought'),
    };
  });

  /**
   * The second part: Not today, or They had none on a row the shop had none of.
   * Whoever bought the row or said they had none, the part acts the same (the
   * owner's change of 2026-12-03).
   */
  protected readonly secondPart = computed(() => {
    const state = this.state();
    const name = this.name();
    const locale = this._locale();
    const t = (key: string) =>
      this._translator.t(key, undefined, locale, { name });
    const fixed = this.finished();
    const press = fixed ? ('none' as const) : this._secondOpenPress();

    if (state === 'NOT_AVAILABLE') {
      return {
        kind: 'none' as const,
        pressed: fixed ? null : ('true' as const),
        filled: !fixed,
        press,
        label: fixed
          ? t(STATES_ON_STATUS.unavailable)
          : t('basket.defaultRow.none'),
      };
    }
    if (state === 'SKIPPED') {
      return {
        kind: 'skipped' as const,
        pressed: fixed ? null : ('true' as const),
        filled: !fixed,
        press,
        label: fixed
          ? t('basket.defaultRow.skippedState')
          : t('basket.defaultRow.notTodayOn'),
      };
    }
    return {
      kind: 'skip' as const,
      pressed: fixed ? null : ('false' as const),
      filled: false,
      press,
      // On a finished trip the part is a statement, named by state as the
      // compact row's static glyph is, and never as an act it cannot do.
      label: fixed
        ? t('basket.defaultRow.notSkippedState')
        : t('basket.defaultRow.notToday'),
    };
  });

  /** The row's comments, the sum of the counts that are not null (backend `0281`). */
  protected readonly commentCount = computed(() =>
    (this.row().entries ?? []).reduce(
      (sum, entry) => sum + (entry.commentCount ?? 0),
      0
    )
  );

  /**
   * The count as the bar draws it: at most two digits, so a count over 99 reads
   * "99+", the widest text the comments part's fixed width is made for. The
   * part's name keeps the true count.
   */
  protected readonly commentCountShown = computed(() => {
    const count = this.commentCount();
    return count > MAX_SHOWN_COMMENT_COUNT
      ? `${MAX_SHOWN_COMMENT_COUNT}+`
      : String(count);
  });

  protected readonly commentsLabel = computed(() => {
    const locale = this._locale();
    if (this.guest()) {
      return this._translator.t(
        'basket.defaultRow.commentsGuest',
        undefined,
        locale
      );
    }
    const count = this.commentCount();
    return count === 0
      ? this._translator.t(
          'basket.defaultRow.commentsNone',
          undefined,
          locale,
          {
            name: this.name(),
          }
        )
      : this._translator.t('basket.defaultRow.comments', undefined, locale, {
          name: this.name(),
          count,
        });
  });

  /** The pencil's name: "Edit Strawberry yogurt". */
  protected readonly editLabel = computed(() =>
    this._translator.t('basket.defaultRow.edit', undefined, this._locale(), {
      name: this.name(),
    })
  );

  /** Whether a press on the bar is heard: not while busy, nor inside the hold. */
  private _heard(): boolean {
    if (this.busy()) {
      return false;
    }
    this._seeFlip();
    return Date.now() >= this._flipDeafUntil;
  }

  protected onBought(): void {
    const part = this.boughtPart();
    if (part.press === 'none' || !this._heard()) {
      return;
    }
    this._markPress();
    if (part.press === 'revert') {
      this.revert.emit();
    } else {
      this.settle.emit();
    }
  }

  protected onSecond(): void {
    const part = this.secondPart();
    if (part.press === 'none' || !this._heard()) {
      return;
    }
    this._markPress();
    switch (part.press) {
      case 'revert':
        this.revert.emit();
        return;
      case 'unskip':
        this.unskip.emit();
        return;
      case 'skipOverBuy':
        this.skipOverBuy.emit(this.row().bought);
        return;
      default:
        this.skip.emit();
    }
  }

  protected onComments(): void {
    if (this.guest() || this.busy()) {
      return;
    }
    this.openComments.emit();
  }
}

/** A price as a sentence, or nothing for none. */
function priceText(words: PriceWords | null): string {
  return words === null ? '' : priceWordsText(words);
}
