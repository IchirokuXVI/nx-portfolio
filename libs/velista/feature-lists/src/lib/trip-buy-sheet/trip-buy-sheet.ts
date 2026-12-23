import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import {
  RokuLocaleStore,
  RokuTranslatorService,
} from '@portfolio/localization/rokutranslator-angular';
import {
  ItemNames,
  LineStore,
  ListStore,
  MemberNames,
  SessionStore,
  TRIP_SERVICE,
  TripStore,
  type TripServiceI,
} from '@portfolio/velista/data-access';
import {
  APP_BASE_PATH,
  catalogName,
  lineName,
  lineStepOf,
  stepAt,
  tripKey,
  type Line,
  type TripBuyAddVm,
  type TripBuySheetVm,
  type TripKind,
  type TripRow,
} from '@portfolio/velista/models';
import {
  appPath,
  lineIdOf,
  listIdOf,
  SheetNavigation,
  sheetSegments,
  zoneIdOf,
} from '@portfolio/velista/platform';
import { SheetShell, TripBuy, TripBuyAdd } from '@portfolio/velista/ui';
import { LineGoneNotice, watchLineGone } from '../line-gone/line-gone';
import { selectAbilities } from '../select-list-state';
import { LineSheetArrival } from './early-presses';
import { readTripLine } from './read-trip-line';
import {
  selectTripBuySheet,
  tripBuyStartAmount,
  type TripLineRead,
} from './select-trip-buy';
import { TripBuySheetEvents } from './trip-buy-sheet-events';

/** How long "Añadido" shows before the sheet closes (target 15). */
export const TRIP_BUY_CLOSE_MS = 600;

/**
 * What one trip did to one line, over the list page (velista `0222`).
 *
 * A row of a past or live trip opens it. It answers "who asked for this, who bought
 * it, where, and for how much", and puts the line back on the list with the amount of
 * that trip, which is what a person looking at an old buy usually wants next.
 *
 * ## What draws at once and what waits
 *
 * The day, the name, the stepper and the button come from what the page already
 * holds: the trip's head and row in `TripStore`, the line in `LineStore`. Only the
 * photo, the price and the story wait for the read, behind a placeholder. A failed
 * read leaves the button working (target 11).
 *
 * ## The add
 *
 * One press raises the line with `LineStore.addQuantity`, as a due row does, says
 * "Añadido" and closes 600 ms later. From the press until the sheet is gone nothing on
 * it answers a press, so the second tap of a double tap cannot reach the navigation
 * bar under the button (target 16). The page says how many are on the list, or that
 * the write failed, through {@link TripBuySheetEvents}: it outlives the sheet.
 */
@Component({
  selector: 'lib-trip-buy-sheet',
  imports: [LineGoneNotice, SheetShell, TripBuy, TripBuyAdd],
  template: `
    <lib-sheet-shell
      (dismiss)="dismiss()"
      [dismissible]="!locked()"
      [hasFooter]="footer() !== null"
      labelledBy="trip-buy-title"
    >
      @if (goneReason(); as reason) {
        <lib-line-gone-notice
          (closed)="closeGone()"
          [reason]="reason"
          titleId="trip-buy-title"
        />
      } @else {
        <lib-trip-buy
          (lineOpened)="openLine()"
          (retried)="retry()"
          [vm]="vm()"
          titleId="trip-buy-title"
        />
      }
      <!-- A block of its own: a node is projected into the footer only when it is the one root of the block it sits in. -->
      @if (footer(); as add) {
        <lib-trip-buy-add
          (added)="press($event)"
          (amountChange)="typed.set($event)"
          [locked]="locked()"
          [vm]="add"
          sheetFooter
        />
      }
    </lib-sheet-shell>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TripBuySheet {
  private readonly _service = inject<TripServiceI>(TRIP_SERVICE);
  private readonly _trips = inject(TripStore);
  private readonly _lines = inject(LineStore);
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
  private readonly _arrival = inject(LineSheetArrival);
  private readonly _events = inject(TripBuySheetEvents);

  readonly zoneId = zoneIdOf(this._route);
  readonly listId = listIdOf(this._route);
  readonly lineId = lineIdOf(this._route);

  private readonly _params = toSignal(this._route.paramMap, {
    initialValue: this._route.snapshot.paramMap,
  });
  readonly kind = computed<TripKind>(() =>
    this._params().get('kind') === 'basket' ? 'BASKET' : 'SESSION'
  );
  readonly tripId = computed(() => this._params().get('tripId') ?? '');

  /** Where the read of the trip's line stands. */
  readonly read = signal<TripLineRead>({ state: 'loading' });

  /** An amount the reader chose, which no later answer overwrites. */
  readonly typed = signal<number | null>(null);

  /** The press went: "Añadido", and nothing answers until the sheet is gone. */
  readonly added = signal(false);
  /** Leaving for the line sheet, or closing after the add. */
  private readonly _leaving = signal(false);
  readonly locked = computed(() => this.added() || this._leaving());

  private _closeTimer: ReturnType<typeof setTimeout> | null = null;
  private _destroyed = false;
  private _readGeneration = 0;

  /** The line deleted under the sheet, or named by a URL to a line that is gone. */
  readonly gone = watchLineGone({
    listId: this.listId,
    lineId: this.lineId,
    close: () => this.dismiss(),
    paused: this._leaving,
  });

  /** The line gone, or the trip: the line sheet's words either way (target 3). */
  readonly goneReason = computed(
    () =>
      this.gone.reason() ??
      (this.read().state === 'gone' ? ('unavailable' as const) : null)
  );

  private readonly _line = computed<Line | undefined>(() =>
    this._lines.linesIn(this.listId()).find((line) => line.id === this.lineId())
  );

  /** The trip as the page holds it, live or past. */
  private readonly _trip = computed(() => {
    const key = tripKey({ kind: this.kind(), id: this.tripId() });
    return [...this._trips.live(), ...this._trips.past()].find(
      (trip) => tripKey(trip) === key
    );
  });

  /** The row as the page holds it, before the read answers. */
  private readonly _storeRow = computed<TripRow | undefined>(() =>
    this._trips
      .rowsOf(tripKey({ kind: this.kind(), id: this.tripId() }))
      ?.find((row) => row.lineId === this.lineId())
  );

  private readonly _name = computed(() => {
    const line = this._line();
    if (line !== undefined) {
      return lineName(
        line,
        (itemId) => this._itemNames.nameOf(itemId)?.name ?? null,
        this._localeStore.locale(),
        this._itemNames.pricesOf,
        this._itemNames.sizingOf
      ).text;
    }
    // A line the store has not read yet: the product bought that day names it.
    const read = this.read();
    const item =
      read.state === 'loaded'
        ? read.line.buys.find((buy) => buy.item !== null)?.item
        : undefined;
    return item ? catalogName(item.name, this._localeStore.locale()) : '';
  });

  readonly vm = computed<TripBuySheetVm>(() => {
    const locale = this._localeStore.locale();
    // Read so the words redraw once the translations of a cold load arrive.
    this._translator.loaded();
    const zoneId = this.zoneId();
    return selectTripBuySheet({
      name: this._name(),
      startedAt: this._trip()?.startedAt ?? null,
      read: this.read(),
      me: this._session.userId(),
      nameOf: (userId) => this._names.nameOf(zoneId, userId),
      locale,
      now: new Date(),
      t: (key, args) => this._translator.t(key, undefined, locale, args),
    });
  });

  /** The least the stepper reaches: one step of the line's product (target 13). */
  private readonly _floor = computed(() => {
    const line = this._line();
    return line === undefined
      ? 1
      : stepAt(
          0,
          line.unit,
          lineStepOf(line, (itemId) => this._itemNames.nameOf(itemId))
        );
  });

  /**
   * What the stepper shows (target 12). Until the reader touches it, it follows the best
   * start known: the read's row, else the page's. Once touched, nothing moves it.
   */
  readonly amount = computed(() => {
    const typed = this.typed();
    if (typed !== null) {
      return typed;
    }
    const read = this.read();
    const row = read.state === 'loaded' ? read.line.row : this._storeRow();
    return tripBuyStartAmount(row ?? null, this._floor());
  });

  /**
   * A cold arrival: the page holds no row of the trip and the read has not answered,
   * so the amount is not known. The button waits rather than add one step. A failed
   * read ends the wait at one step (target 11).
   */
  readonly waiting = computed(
    () =>
      this.typed() === null &&
      this._storeRow() === undefined &&
      this.read().state === 'loading'
  );

  /**
   * The bottom of the sheet, for a reader who may decide and a line that is not
   * rejected (target 17). Null hides it.
   */
  readonly add = computed<TripBuyAddVm | null>(() => {
    const line = this._line();
    const list = this._lists
      .listsIn(this.zoneId())
      .find((candidate) => candidate.id === this.listId());
    if (
      line === undefined ||
      line.approvalStatus === 'REJECTED' ||
      !selectAbilities(list?.myPermissions ?? []).canDecide
    ) {
      return null;
    }
    return {
      name: this._name(),
      amount: this.amount(),
      unit: line.unit,
      step: lineStepOf(line, (itemId) => this._itemNames.nameOf(itemId)),
      min: this._floor(),
      onList: Math.max(0, line.quantity),
      added: this.added(),
      waiting: this.waiting(),
    };
  });

  /** What the footer draws: the bottom of the sheet, unless the line is gone. */
  readonly footer = computed<TripBuyAddVm | null>(() =>
    this.goneReason() === null ? this.add() : null
  );

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

    effect(() => {
      const zoneId = this.zoneId();
      untracked(() => void this._names.ensure(zoneId));
    });
    effect(() => {
      const itemIds = this._line()?.itemIds ?? [];
      untracked(() => void this._itemNames.ensure(itemIds));
    });
    effect(() => {
      const key = [this.listId(), this.kind(), this.tripId(), this.lineId()];
      untracked(() => void this._load(key[0], this.kind(), key[2], key[3]));
    });

    // Nothing on the sheet answers once it is leaving (target 16). In the capture
    // phase on the host, so no control under the press hears it.
    const refuse = (event: Event): void => {
      if (this.locked()) {
        event.stopPropagation();
        if (event.cancelable && event.type !== 'touchstart') {
          event.preventDefault();
        }
      }
    };
    const types = ['pointerdown', 'mousedown', 'click', 'keydown'] as const;
    for (const type of types) {
      host.addEventListener(type, refuse, { capture: true });
    }
    inject(DestroyRef).onDestroy(() => {
      this._destroyed = true;
      for (const type of types) {
        host.removeEventListener(type, refuse, { capture: true });
      }
      if (this._closeTimer !== null) {
        clearTimeout(this._closeTimer);
      }
    });
  }

  /** "Reintentar" after a failed read. */
  retry(): void {
    void this._load(this.listId(), this.kind(), this.tripId(), this.lineId());
  }

  /**
   * The button: raise the line by the amount, say so, and close 600 ms later. One
   * write for any number of presses (test 7).
   */
  press(amount: number): void {
    if (
      this.locked() ||
      this.waiting() ||
      this._line() === undefined ||
      amount <= 0
    ) {
      return;
    }
    const lineId = this.lineId();
    this.added.set(true);
    this._closeTimer = setTimeout(() => {
      this._closeTimer = null;
      this._leaving.set(true);
      void this._sheet.dismiss(this._listUrl());
    }, TRIP_BUY_CLOSE_MS);

    void this._lines
      .addQuantity(lineId, amount, { reportDropped: true })
      .then((outcome) => {
        if (outcome.state === 'failed') {
          this._events.failed(lineId, outcome.error);
        } else {
          this._events.added(lineId);
        }
      });
  }

  /**
   * "Ver la línea": this sheet gives its place to the line sheet, so closing that one
   * lands on the list (target 18), and the line sheet ignores the second tap of a
   * double tap (target 19).
   */
  async openLine(): Promise<void> {
    if (this.locked()) {
      return;
    }
    this._leaving.set(true);
    this._arrival.mark();
    const tree = this._router.createUrlTree(
      [
        appPath(
          this._localeStore.locale(),
          this._basePath,
          'zones',
          this.zoneId(),
          'lists',
          this.listId(),
          ...sheetSegments('lines', this.lineId(), 'detail')
        ),
      ],
      { queryParams: this._route.snapshot.queryParams }
    );
    try {
      await this._sheet.leaveTo(this._router.serializeUrl(tree));
    } finally {
      // Taken by the line sheet as it was created; a navigation that did not happen
      // leaves nothing for a later one to find.
      this._arrival.clear();
      // A navigation that went destroyed this sheet on the way. One the router
      // cancelled or replaced without throwing left it here: it answers again.
      if (!this._destroyed) {
        this._leaving.set(false);
      }
    }
  }

  /** The notice's button, for a trip or a line that is gone. */
  async closeGone(): Promise<void> {
    if (this.gone.reason() !== null) {
      await this.gone.acknowledge();
      return;
    }
    await this.dismiss();
  }

  async dismiss(): Promise<void> {
    await this._sheet.dismiss(this._listUrl());
  }

  private _listUrl(): string {
    return appPath(
      this._localeStore.locale(),
      this._basePath,
      'zones',
      this.zoneId(),
      'lists',
      this.listId()
    );
  }

  private async _load(
    listId: string,
    kind: TripKind,
    tripId: string,
    lineId: string
  ): Promise<void> {
    const generation = ++this._readGeneration;
    this.read.set({ state: 'loading' });
    const answer = await readTripLine(
      this._service,
      listId,
      kind,
      tripId,
      lineId
    );
    if (generation === this._readGeneration) {
      this.read.set(answer);
    }
  }
}
