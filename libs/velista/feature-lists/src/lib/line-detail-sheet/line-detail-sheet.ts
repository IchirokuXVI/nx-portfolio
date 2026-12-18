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
  ItemNames,
  LineStore,
  ListStore,
  MemberNames,
  REALTIME_CLIENT,
  SessionStore,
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
  priceWordsText,
  stepAt,
  type AbsorbedExtra,
  type BasketShop,
  type Line,
  type LineUnit,
  type SettlementOutcome,
} from '@portfolio/velista/models';
import {
  appPath,
  formatAmount,
  lineIdOf,
  listIdOf,
  SheetNavigation,
  sheetSegments,
  zoneIdOf,
} from '@portfolio/velista/platform';
import {
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  CommentIcon,
  ExtraAskHost,
  ExtraAskPopover,
  LineUnitChip,
  ProductRow,
  QuantityStepper,
  SheetShell,
  SpinnerIcon,
  type ProductRowView,
} from '@portfolio/velista/ui';
import { LineGoneNotice, watchLineGone } from '../line-gone/line-gone';
import {
  mergeProductsMaxOf,
  mergeQuestionOf,
  type MergeQuestion,
} from '../line-merge-question';
import { listErrorKey } from '../list-error-copy';
import {
  actionsFor,
  editScopeFor,
  indicatorsFor,
  selectAbilities,
} from '../select-list-state';
import { IgnoresEarlyPresses } from '../trip-buy-sheet/early-presses';
import { amountOnClose } from './amount-on-close';
import { BoughtShopPane } from './bought-shop-pane';
import { LineSheetEvents } from './line-sheet-events';
import { selectLineDetail } from './select-line-detail';

/**
 * Which of the sheet's faces is showing. `shop` is the how many step's own picker
 * (velista `0114`), a pane in its place rather than a sheet over it.
 */
type Step = 'summary' | 'howMany' | 'shop';

/**
 * What the app knows about one line, and the only place a purchase is recorded
 * (velista plan 0043, sections 5.1 and 5.2).
 *
 * ## Why recording lives here and nowhere else
 *
 * Section 1.1 takes every marking control off the row. That is not the app forgetting
 * how to record a purchase, and the difference is the whole of section 5.2: without one
 * recorded purchase every history and estimate in this plan renders empty forever, and
 * the line page is a promise it cannot keep.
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
 * ## It is also where a line is changed (velista plan 0083)
 *
 * The row's three dots menu and the edit sheet behind it are gone. A reader who may
 * edit gets the name and the amount at the top of this sheet, with a Save button, and
 * everybody gets Comments, and Delete line when they may delete. Four rules hold it
 * together:
 *
 * - **Save is explicit.** Nothing is written while typing or on blur. It sends only
 *   the fields that changed, because a writer may not name the quantity of an approved
 *   line at all, even unchanged (backend plan 0076, section 3).
 * - **Closing writes a changed amount** (velista `0219`), by whichever way the sheet
 *   closes, and only the amount: a pending name is dropped, because a closed sheet
 *   cannot ask the merge question a rename may need. {@link amountOnClose} decides it.
 * - **A rename onto a taken name asks first.** The server refuses it with the other
 *   line's name and amount, the sheet asks in a pane in place of its content, and Merge
 *   repeats the save with `confirmMerge`. The earlier line survives, so a merge can
 *   leave this line's id behind, and the sheet follows the survivor with `leaveTo`.
 * - **While a save is in flight nothing else writes.** Two writes to one line never
 *   race, and the shell refuses to close.
 * - **Comments and delete are pushed**, with `navigateByUrl`, so that closing them
 *   pops back here. `leaveTo` would replace this sheet's entry and closing them would
 *   land on the list.
 */
@Component({
  selector: 'lib-line-detail-sheet',
  imports: [
    RokuTranslatorPipe,
    SheetShell,
    QuantityStepper,
    LineUnitChip,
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

  readonly zoneId = zoneIdOf(this._route);
  readonly listId = listIdOf(this._route);
  readonly lineId = lineIdOf(this._route);

  readonly step = signal<Step>('summary');
  /** Why the last settle failed, drawn above the settle actions. */
  readonly errorKey = signal<string | null>(null);

  /** Why the last save was refused, drawn under Save (section 4). */
  readonly saveErrorKey = signal<string | null>(null);
  /** The arguments `saveErrorKey` interpolates, when it has any. */
  readonly saveErrorArgs = signal<Record<string, number> | undefined>(
    undefined
  );

  /** A settle request is out. */
  private readonly _settling = signal(false);

  /** A save is out. Everything else on the sheet waits for it (section 7). */
  readonly saving = signal(false);

  /** A unit change is out (velista `0183`): the chip and the stepper wait. */
  readonly unitPending = signal(false);

  /** Any write is out, which is what keeps the sheet from closing under it. */
  readonly submitting = computed(
    () => this._settling() || this.saving() || this.unitPending()
  );

  readonly maxLength = LINE_CONTENT_MAX_LENGTH;

  /** What the name field holds. */
  readonly name = signal('');

  /** What the amount holds. Only moves in `full` scope. */
  readonly amount = signal(0);

  /** Whether the last save landed and nothing has changed since (section 4). */
  readonly saved = signal(false);

  /** The merge question, while it is being asked. */
  readonly merge = signal<MergeQuestion | null>(null);

  /** Following the survivor of a merge, which is this sheet leaving on purpose. */
  private readonly _leaving = signal(false);

  /**
   * The line going away under the sheet (velista plan 0083).
   *
   * Quietly for the reader's own delete, which is how back after a delete lands on the
   * list rather than on this sheet. With a sentence when somebody else deleted it, or
   * when the URL named a line that is not on the list. Held while a save or a merge is
   * out, because a merge marks this line gone and follows the survivor itself.
   */
  readonly gone = watchLineGone({
    listId: this.listId,
    lineId: this.lineId,
    close: () => this.dismiss(),
    paused: computed(() => this.saving() || this._leaving()),
  });

  private readonly _saveButton =
    viewChild<ElementRef<HTMLButtonElement>>('saveButton');
  private readonly _question = viewChild<ElementRef<HTMLElement>>('question');
  private readonly _title = viewChild<ElementRef<HTMLElement>>('title');

  /** Whether this client is announcing itself as editing the line. */
  private _announcing = false;

  /**
   * The line as the fields last drew it.
   *
   * A realtime update to the line redraws the fields only while they still hold these
   * values, so an update never overwrites what the reader typed (section 4).
   */
  private _shown: { field: string; quantity: number } | null = null;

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
  wordsOf(quantity: number): string {
    return formatAmount(quantity, this.unit(), this._localeStore.locale());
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
   * new product without the history being read again.
   *
   * Nothing waits for it. The chips draw with no names until it lands, and if it never
   * does, the sheet says the names could not be loaded and stays entirely usable: the
   * quantity, both buttons and the history are all off the line.
   */
  private readonly _loadNames = effect(() => {
    const itemIds = this._line()?.itemIds ?? [];
    untracked(() => void this._itemNames.ensure(itemIds));
  });

  private readonly _line = computed(() =>
    this._lines.linesIn(this.listId()).find((line) => line.id === this.lineId())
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

  /** The line's comment count, the same number its row shows. */
  readonly commentCount = computed(() =>
    this._lines.commentCountOf(this.lineId())
  );

  /**
   * The name the line is drawn with, and what its field starts with (velista
   * `0144`). The names of the products are asked for by this sheet already.
   */
  private readonly _name = computed(() => {
    const line = this._line();
    return line === undefined
      ? null
      : lineName(
          line,
          (itemId) => this._itemNames.nameOf(itemId)?.name ?? null,
          this._localeStore.locale(),
          this._itemNames.pricesOf,
          this._itemNames.sizingOf
        );
  });

  /** The product's name, as the hint of an empty name field. */
  readonly productName = computed(() => this._name()?.productName ?? null);

  /**
   * What the name field would send, or null when it sends nothing (velista `0144`,
   * section 4): text names the line, and an empty field on a named line that holds a
   * product takes the name away.
   */
  private readonly _nameChange = computed(() => {
    const line = this._line();
    const name = this._name();
    return line === undefined || name === null
      ? null
      : lineNameChange(line, name, this.name());
  });

  /** Whether the name or the amount differs from the line as it now stands. */
  readonly changed = computed(() => {
    const line = this._line();
    if (line === undefined || this.scope() === null) {
      return false;
    }
    return (
      this._nameChange() !== null ||
      (this.scope() === 'full' && this.amount() !== line.quantity)
    );
  });

  readonly canSave = computed(() => {
    const line = this._line();
    return (
      line !== undefined &&
      (this.changed() || this.amountTyping()) &&
      // A line with no product needs words: there is no product to be called by.
      !lineNameRefused(line, this.name()) &&
      !this.submitting()
    );
  });

  /**
   * Whether to say that the save will put the line back to awaiting approval (plan
   * 0066, section 3), once there is something to save.
   *
   * `content` scope is exactly a writer on an approved line who holds neither `DECIDE`
   * nor `MANAGE`, which is two thirds of the server's condition. The third is that the
   * list does not approve lines by itself.
   */
  readonly warnsAboutUnapproval = computed(
    () =>
      this.changed() &&
      this.scope() === 'content' &&
      !(this._list()?.autoApproveLines ?? false)
  );

  /**
   * Seeds the fields from the line, and redraws them when the line changes under a
   * reader who has not touched them.
   */
  private readonly _seed = effect(() => {
    const line = this._line();
    const drawn = this._name();
    // Not while a save is out. The store renames the row as the request leaves and
    // puts the old name back on a refusal, and neither is an update from somebody
    // else: redrawing from them would replace what the reader typed with the old name
    // the moment a merge question is asked. The effect runs again when the save ends,
    // against the line as it then stands.
    if (line === undefined || drawn === null || this.saving()) {
      return;
    }

    untracked(() => {
      // Empty for a line with no name of its own (velista `0144`, section 5). It
      // can move once the products' names land and show that a name is a
      // product's, and the field follows while nobody has typed in it.
      const field = drawn.field;
      const shown = this._shown;
      const name = this.name();
      const amount = this.amount();
      const matchesLine = name === field && amount === line.quantity;
      const clean =
        shown === null ||
        matchesLine ||
        (name === shown.field && amount === shown.quantity);

      if (clean) {
        this.name.set(field);
        this.amount.set(line.quantity);
        this._shown = { field, quantity: line.quantity };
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
      busy: this.submitting(),
    });
  });

  /** Whether the sheet has closed: nothing it asks after that is drawn. */
  private _closed = false;

  /**
   * A purchase recorded from this sheet was accepted (velista `0219`, target 4). It
   * moved the line's amount on the server, so a pending amount is not written over it.
   */
  private _bought = false;

  /**
   * The amount stepper, kept from its first keystroke, so the close can read text
   * typed and not committed (velista `0219`, target 5).
   */
  private _amountStepper: QuantityStepper | null = null;

  constructor() {
    this._extraHost.connect({
      readerId: () => this._session.userId(),
      nameOf: (zoneId, userId) => this._names.nameOf(zoneId, userId),
    });
    // The announcement ends with the component, however the sheet closed. The route's
    // services are never destroyed, so this is the one hook every exit reaches.
    inject(DestroyRef).onDestroy(() => {
      // A save that answers after this asks nothing (velista `0208`, target 11).
      this._closed = true;
      this._stopEditing();
      // Every exit lands here, the phone's back button included, which never calls
      // `dismiss` (velista `0219`, target 2).
      this._writeOnClose();
      // The page under it moves focus off a row that left while the sheet was open.
      this._events.closed(this.lineId());
    });
  }

  /**
   * Open the how many step, prefilled.
   *
   * The whole outstanding quantity, floored at one: a line at zero can still be bought
   * (somebody restocked without being asked), and offering zero would be offering to
   * record nothing.
   */
  startBought(): void {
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
    if (this.submitting()) {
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
   */
  async recordNotAvailable(): Promise<void> {
    await this._settle('NOT_AVAILABLE', undefined);
  }

  private async _settle(
    outcome: SettlementOutcome,
    quantity: number | undefined
  ): Promise<void> {
    if (this.submitting()) {
      return;
    }

    this._settling.set(true);
    this._clearError();

    const chosen = this.chosenItemId();
    const shop = outcome === 'BOUGHT' ? this.chosenShop() : null;
    const result = await this._lines.settle(this.lineId(), outcome, {
      ...(quantity === undefined ? {} : { quantity }),
      // Only a place (velista `0114`). The server works out the price scope and
      // the price from it, and records no shop when it cannot.
      ...(shop === null ? {} : { supermarketLocationId: shop.id }),
      // Only when the line carries a choice to make. With one product the server
      // copies it itself, and with none there is nothing to name.
      ...(chosen === null || this.detail()?.choices.length === 0
        ? {}
        : { itemId: chosen }),
    });

    this._settling.set(false);

    if (result.state !== 'failed' && outcome === 'BOUGHT') {
      this._bought = true;
    }

    if (result.state === 'failed') {
      this.errorKey.set(
        listErrorKey(result.error, 'lines.write') ?? 'list.detail.failed'
      );
      // Left on the step it failed on, with the number still filled in. Sending
      // somebody back to the summary would make them re-enter what they just typed.
      return;
    }

    await this.dismiss();
  }

  /**
   * The name field was typed into.
   *
   * Any change takes the saved state back to Save, and a change is also what starts
   * announcing the edit when focus did not (section 7).
   */
  onNameInput(event: Event): void {
    this.name.set((event.target as HTMLInputElement).value);
    this.saved.set(false);
  }

  /**
   * The stepper's next amount: a press, a repeat, a key or a typed commit (velista
   * `0188`, section 5.3). The amount is a form value, so nothing is written until
   * Save. A change is also the other thing that announces the edit (section 7).
   */
  onAmountChanged(to: number): void {
    this.amountTyping.set(false);
    this.startEditing();
    if (to !== this.amount()) {
      this.amount.set(to);
      this.saved.set(false);
    }
  }

  /**
   * Whether the amount field holds typed text it has not committed yet (velista
   * `0188`). Save is offered for it, and the save commits it first; leaving the field
   * commits it or puts the shown amount back, so it ends there.
   */
  readonly amountTyping = signal(false);

  /** The amount field was typed into: an edit, before it is committed. */
  onAmountTyping(stepper?: QuantityStepper): void {
    this._amountStepper = stepper ?? this._amountStepper;
    this.amountTyping.set(true);
    this.startEditing();
    this.saved.set(false);
  }

  /**
   * Moves focus out of a sheet's typed amount, which commits what was typed (velista
   * `0188`, section 5.3). A press on Save does not always take focus first (Safari
   * does not focus a button), so the save itself makes sure it reads the typed amount.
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
   * The amount changed and not saved, written as the sheet goes (velista `0219`).
   *
   * Not awaited: the store shows the amount at once, and the answer reaches the page
   * under the sheet through {@link LineSheetEvents}, never this view, which is gone.
   * The amount only, and no `reportExtra`, because the sheet that would ask about the
   * extra is closed (velista `0208`, target state 11).
   */
  private _writeOnClose(): void {
    const line = this._line();
    const quantity = amountOnClose({
      line,
      scope: this.scope(),
      busy: this.submitting(),
      leaving: this._leaving(),
      bought: this._bought,
      amount: this.amount(),
      shown: this._shown?.quantity ?? null,
      typed: this._amountStepper?.draftAmount(),
    });
    if (line === undefined || quantity === null) {
      return;
    }
    const lineId = line.id;
    const events = this._events;
    events.closing(lineId);
    this._lines.updateLine(lineId, { quantity }).then(
      (outcome) => {
        if (outcome.state === 'failed') {
          events.closeWritten(lineId, { state: 'failed', line });
          return;
        }
        const lowered =
          outcome.line.id === lineId &&
          line.quantity > 0 &&
          outcome.line.quantity <= 0;
        events.closeWritten(lineId, { state: lowered ? 'lowered' : 'kept' });
      },
      () => events.closeWritten(lineId, { state: 'failed', line })
    );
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
   * Focus left the fields. With nothing changed there is nothing being edited, so the
   * announcement stops; with a change it stands until the save.
   */
  onFieldsFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget as Node | null;
    const fields = event.currentTarget as HTMLElement | null;
    if (next !== null && fields?.contains(next)) {
      return;
    }
    if (!this.changed()) {
      this._stopEditing();
    }
  }

  /**
   * A segment of the unit chip (velista `0183`, target state 3): one write of
   * the unit with the amount it starts at (one piece, a kilo, a litre), which
   * backend `0246` requires with every unit change. Written at once, not held for
   * Save: it changes what the stepper counts, and the stepper moves to that amount
   * and steps by the new unit. A refusal puts the line back in the store, which
   * puts the chip back, and the amount follows it with the sheet's error line.
   */
  async chooseUnit(unit: LineUnit): Promise<void> {
    const line = this._line();
    if (
      line === undefined ||
      this.saving() ||
      this.unitPending() ||
      unit === line.unit
    ) {
      return;
    }
    const before = this.amount();
    const quantity = defaultQuantity(unit);
    this.unitPending.set(true);
    this._clearError();
    this.amount.set(quantity);
    this.saved.set(false);

    const outcome = await this._lines.updateLine(this.lineId(), {
      unit,
      quantity,
    });
    this.unitPending.set(false);

    if (outcome.state === 'failed') {
      this.amount.set(before);
      this.saveErrorKey.set(
        listErrorKey(outcome.error, 'lines.write') ?? 'list.detail.failed'
      );
      return;
    }
    this.amount.set(outcome.line.quantity);
    this._shown = {
      field: this._shown?.field ?? this.name(),
      quantity: outcome.line.quantity,
    };
  }

  /** Save the name and the amount (section 4). */
  async save(): Promise<void> {
    this._commitTyping();
    if (!this.canSave()) {
      return;
    }
    await this._save(false);
  }

  /** Merge, from the question (section 5). */
  async confirmMerge(): Promise<void> {
    if (this.submitting()) {
      return;
    }
    await this._save(true);
  }

  /** Back to the fields from the question, with what was typed still in them. */
  keepEditing(): void {
    this.merge.set(null);
    afterNextRender(() => this._saveButton()?.nativeElement.focus(), {
      injector: this._injector,
    });
  }

  private async _save(confirmMerge: boolean): Promise<void> {
    const line = this._line();
    const scope = this.scope();
    if (line === undefined || scope === null) {
      return;
    }

    const quantity = this.amount();
    // A raise of the amount asks the answer what it took into the ask (velista
    // `0208`, target state 11). A merge never reports: the merge question opens only
    // on a refused save, so it and the question about the extra never share one.
    const raising =
      scope === 'full' && quantity > line.quantity && !confirmMerge;
    // Only what changed. In `content` scope the quantity is never sent, because the
    // server refuses a body naming it on an approved line even when it is unchanged.
    // The name is `lineNameChange`: text, or the name taken away (velista `0144`).
    const changes = {
      ...(this._nameChange() ?? {}),
      ...(scope === 'full' && quantity !== line.quantity ? { quantity } : {}),
      ...(confirmMerge ? { confirmMerge: true } : {}),
      ...(raising ? { reportExtra: true } : {}),
    };

    this.saving.set(true);
    this._clearError();

    const outcome = await this._lines.updateLine(this.lineId(), changes);

    if (outcome.state !== 'failed' && outcome.line.id !== this.lineId()) {
      // Before `saving` drops, so the watch never sees this line gone and unheld.
      this._leaving.set(true);
    }
    this.saving.set(false);

    if (outcome.state === 'failed') {
      this._refused(outcome.error, scope === 'full' ? quantity : line.quantity);
      return;
    }

    this.merge.set(null);
    this.saved.set(true);
    this._stopEditing();
    // From the answer, not from what was typed: a merge sums the two amounts and keeps
    // the survivor's own spelling, so the fields must show the line as it now stands.
    const field = this._fieldOf(outcome.line);
    this.name.set(field);
    this.amount.set(outcome.line.quantity);
    this._shown = { field, quantity: outcome.line.quantity };

    // An accepted save that lowered the line to 0 is said by the page under the sheet,
    // which hides the row (velista `0192`, owner ruling of 2026-11-16). A merge keeps a
    // line with the summed amount, so it never lowers one.
    if (
      'quantity' in changes &&
      line.quantity > 0 &&
      outcome.line.quantity <= 0 &&
      outcome.line.id === this.lineId()
    ) {
      this._events.lowered(outcome.line.id);
    }

    if (outcome.line.id !== this.lineId()) {
      // This line was the one absorbed. The survivor is the line that remains, so the
      // reader stays on it rather than on a sheet about a line that is gone. The router
      // reuses this component for the survivor's URL, so the hold ends here.
      await this._sheet.leaveTo(this._lineUrl(outcome.line.id, 'detail'));
      this._leaving.set(false);
    }

    if (confirmMerge) {
      // The pane that held the focused button is gone. Focus goes to the sheet's title,
      // which keeps it inside the dialog, where Escape and Tab still work.
      afterNextRender(() => this._title()?.nativeElement.focus(), {
        injector: this._injector,
      });
    }

    const extra = outcome.extra ?? null;
    if (raising && extra !== null && outcome.line.id === this.lineId()) {
      this._askAboutExtra(outcome.line, extra);
    }
  }

  /**
   * A Save that raised the amount answered with something to count (velista
   * `0208`, target state 11): asked on the amount stepper, above its row (the
   * board's frame 1), once the fields are drawn at the saved amount, while the sheet
   * is open and in front. A sheet closed before the answer has no host left, and
   * the line holds the amount saved.
   */
  private _askAboutExtra(line: Line, extra: AbsorbedExtra): void {
    if (this._closed) {
      return;
    }
    const lineId = line.id;
    const shown = line.quantity;
    const stepper = () =>
      this._host.nativeElement.querySelector<HTMLElement>(
        '.amount lib-quantity-stepper'
      );
    afterNextRender(
      () =>
        this._extraHost.ask({
          lineId,
          zoneId: this.zoneId(),
          unit: line.unit,
          extra,
          shown,
          origin: stepper,
          keepInSight: () =>
            this._host.nativeElement.querySelector<HTMLElement>('.amount'),
          side: 'above',
          count: () => this._countExtra(lineId, extra.countable, shown),
          inFront: () =>
            !this._leaving() &&
            this.merge() === null &&
            this.step() === 'summary' &&
            this.gone.reason() === null &&
            this.lineId() === lineId &&
            !this.submitting() &&
            this._document.visibilityState !== 'hidden',
          // A step of the stepper since the save is a newer amount than Y.
          current: () => this.amount() === shown,
        }),
      { injector: this._injector }
    );
  }

  /**
   * "Count the extra" from the sheet (velista `0208`, target state 4): the store
   * shows Z at once, and the fields take the line as it then stands, the server's
   * amount after a refusal and Y back after a failure.
   */
  private async _countExtra(
    lineId: string,
    amount: number,
    expect: number
  ): Promise<'done' | 'stale' | 'failed'> {
    const counting = this._lines.countExtra(lineId, amount, expect);
    this._followLine();
    const outcome = await counting;
    this._followLine();
    return outcome === 'counted' ? 'done' : outcome;
  }

  /** The amount field follows the line, unless the reader has moved it since. */
  private _followLine(): void {
    const line = this._line();
    const shown = this._shown;
    if (
      line === undefined ||
      shown === null ||
      this.amount() !== shown.quantity
    ) {
      return;
    }
    this.amount.set(line.quantity);
    this._shown = { ...shown, quantity: line.quantity };
  }

  /** What the name field holds for a line as it stands (velista `0144`). */
  private _fieldOf(line: Line): string {
    return lineName(
      line,
      (itemId) => this._itemNames.nameOf(itemId)?.name ?? null,
      this._localeStore.locale(),
      this._itemNames.pricesOf,
      this._itemNames.sizingOf
    ).field;
  }

  /** What a refused save draws (sections 4 and 5). */
  private _refused(error: unknown, amount: number): void {
    const question = mergeQuestionOf(error, amount);
    if (question !== null) {
      this.merge.set(question);
      afterNextRender(() => this._question()?.nativeElement.focus(), {
        injector: this._injector,
      });
      return;
    }

    this.merge.set(null);
    this.saveErrorKey.set(
      listErrorKey(error, 'lines.write') ?? 'list.detail.failed'
    );
    const max = mergeProductsMaxOf(error);
    this.saveErrorArgs.set(max === null ? undefined : { max });
  }

  private _clearError(): void {
    this.errorKey.set(null);
    this.saveErrorKey.set(null);
    this.saveErrorArgs.set(undefined);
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
    if (this.saving()) {
      return;
    }
    await this._router.navigateByUrl(this._lineUrl(this.lineId(), 'comments'));
  }

  /** Open the delete confirmation over this sheet, pushed for the same reason. */
  async openDelete(): Promise<void> {
    if (this.saving()) {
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
    if (this.saving()) {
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
