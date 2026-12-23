import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  DOCUMENT,
  effect,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { RokuTranslatorPipe } from '@portfolio/localization/rokutranslator-angular';
import {
  ItemNames,
  LineReminderStore,
  LineStore,
  listErrorKey,
  ListStore,
} from '@portfolio/velista/data-access';
import {
  addAmount,
  AUTOMATIC_REMINDER,
  lineStepOf,
  QUANTITY_STEP_QUIET_MS,
  type FailureCopy,
  type LineReminderChange,
  type LineReminderSetting,
  type LineUnit,
} from '@portfolio/velista/models';
import { SheetNavigation, sheetSegments } from '@portfolio/velista/platform';
import {
  AccountSwitch,
  ChevronDownIcon,
  DaysStepper,
  FailureMessage,
  QuantityStepper,
  SheetShell,
} from '@portfolio/velista/ui';
import { LineWriteQueue } from '../line-detail-sheet/line-write-queue';
import { LineGoneNotice, watchLineGone } from '../line-gone/line-gone';
import { watchLineName } from '../line-page/line-name';
import { lineUrls } from '../line-page/line-urls';
import { selectAbilities } from '../select-list-state';
import { watchReminder } from './watch-reminder';

/** What the pane draws of one line. */
export interface ReminderPaneVm {
  readonly enabled: boolean;
  /** The chosen days, else the calculated ones, else null. */
  readonly days: number | null;
  readonly daysChosen: boolean;
  /** The word under the days, as a key. */
  readonly daysNote: string;
  /** Neither a choice nor an answer yet, so there is no number to start from. */
  readonly daysPending: boolean;
  readonly amount: number;
  readonly amountChosen: boolean;
  readonly amountPending: boolean;
  readonly unit: LineUnit;
  readonly step: number | null;
}

type ReminderKey = keyof LineReminderSetting;

const KEYS: readonly ReminderKey[] = ['enabled', 'days', 'amount'];

/**
 * Every how long the list remembers a line, and with how much (velista `0231`).
 *
 * A switch, two steppers with one word under each that says who decided it, and the
 * explanation behind a disclosure. The setting is on the line, so everybody on the list
 * shares it.
 *
 * ## It saves by itself
 *
 * Every change goes into a draft that is drawn at once. A step is sent after the quiet
 * beat, with whatever else changed meanwhile, and the switch and the two links are sent
 * now. A write waits its turn in {@link LineWriteQueue}, as every write of the line
 * sheet does. A draft leaves when its write is answered: by then the store holds the
 * new value, or the old one after a refusal, and the control goes back to it by itself.
 * What is not sent yet is sent when the pane goes away or the page is hidden.
 *
 * ## Two pages under it
 *
 * Over the list it was opened from the line sheet, and goes back to it. Over the line
 * page it goes back to that page.
 *
 * A person who may not write the list sees all of it with every control disabled (F2).
 */
@Component({
  selector: 'lib-line-reminder-sheet',
  imports: [
    AccountSwitch,
    ChevronDownIcon,
    DaysStepper,
    FailureMessage,
    LineGoneNotice,
    QuantityStepper,
    RokuTranslatorPipe,
    SheetShell,
  ],
  templateUrl: './line-reminder-sheet.html',
  styleUrl: './line-reminder-sheet.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LineReminderSheet {
  private readonly _lines = inject(LineStore);
  private readonly _lists = inject(ListStore);
  private readonly _items = inject(ItemNames);
  private readonly _reminders = inject(LineReminderStore);
  private readonly _queue = inject(LineWriteQueue);
  private readonly _route = inject(ActivatedRoute);
  private readonly _sheet = inject(SheetNavigation);
  private readonly _urls = lineUrls();

  private readonly _title = viewChild<ElementRef<HTMLElement>>('title');
  private readonly _amountStepper = viewChild(QuantityStepper);

  readonly gone = watchLineGone({
    listId: this._urls.listId,
    lineId: this._urls.lineId,
    close: () => this.dismiss(),
  });

  private readonly _line = computed(() =>
    this._lines
      .linesIn(this._urls.listId())
      .find((line) => line.id === this._urls.lineId())
  );

  private readonly _name = watchLineName(() => this._line());
  readonly lineName = computed(() => this._name()?.text ?? '');

  private readonly _calculated = watchReminder(
    this._urls.listId,
    this._urls.lineId
  );

  /** Whether this reader may change it: whoever may write the list (backend `0301`). */
  readonly canWrite = computed(() => {
    const list = this._lists
      .listsIn(this._urls.zoneId())
      .find((held) => held.id === this._urls.listId());
    if (list === undefined) {
      return false;
    }
    const { canWrite, canManage } = selectAbilities(list.myPermissions);
    return canWrite || canManage;
  });

  /** Whether "How is it calculated?" is open. Closed at first. */
  readonly explaining = signal(false);
  readonly failure = signal<FailureCopy | null>(null);

  /** What was changed here and not answered yet, drawn over what the line says. */
  private readonly _draft = signal<LineReminderChange>({});
  /** The part of the draft that is not sent. */
  private _unsent: LineReminderChange = {};
  private _timer: ReturnType<typeof setTimeout> | null = null;
  private _writes = 0;
  /** The newest write of each key, whose answer is the one that drops the draft. */
  private readonly _newest = new Map<ReminderKey, number>();
  private _leaving = false;

  readonly view = computed<ReminderPaneVm | null>(() => {
    const line = this._line();
    if (line === undefined) {
      return null;
    }
    const setting: LineReminderSetting = {
      ...AUTOMATIC_REMINDER,
      ...line.reminder,
      ...this._draft(),
    };
    const calculated = this._calculated();
    const reading =
      calculated === undefined && !this._reminders.failed(line.id);
    const days = setting.days ?? calculated?.calculatedDays ?? null;
    const step = lineStepOf(line, (itemId) => this._items.nameOf(itemId));

    return {
      enabled: setting.enabled,
      days,
      daysChosen: setting.days !== null,
      daysNote:
        setting.days !== null
          ? 'list.reminder.byHand'
          : days === null && calculated !== undefined
            ? 'list.reminder.few'
            : 'list.reminder.autoTime',
      daysPending: reading && setting.days === null,
      // A line that was never bought has no amount to show, and a stepper needs one
      // to start from: what an add of the line asks for.
      amount:
        setting.amount ??
        calculated?.calculatedAmount ??
        addAmount(line.unit, step),
      amountChosen: setting.amount !== null,
      amountPending: reading && setting.amount === null,
      unit: line.unit,
      step,
    };
  });

  constructor() {
    const doc = inject(DOCUMENT);
    const onVisibility = () => {
      if (doc.visibilityState === 'hidden') {
        this._send();
      }
    };
    doc.addEventListener('visibilitychange', onVisibility);
    inject(DestroyRef).onDestroy(() => {
      doc.removeEventListener('visibilitychange', onVisibility);
      // The browser's own back button takes the pane away without `dismiss`.
      this._leaving = true;
      this._send();
    });

    // The title takes the focus once, after the shell took it for the panel and noted
    // which control opened the pane.
    let focused = false;
    effect(() => {
      const title = this._title()?.nativeElement;
      if (title !== undefined && !focused) {
        focused = true;
        void Promise.resolve().then(() => title.focus());
      }
    });
  }

  setEnabled(enabled: boolean): void {
    this._change({ enabled });
    this._send();
  }

  stepDays(days: number): void {
    this._change({ days });
    this._sendLater();
  }

  stepAmount(amount: number): void {
    this._change({ amount });
    this._sendLater();
  }

  /** Give a value back to the server. The link goes away, so the title takes the focus. */
  toAutomatic(key: 'days' | 'amount'): void {
    this._title()?.nativeElement.focus();
    this._change(key === 'days' ? { days: null } : { amount: null });
    this._send();
  }

  /** The scrim, Escape and "Back" all arrive here. */
  async dismiss(): Promise<void> {
    if (this._leaving) {
      return;
    }
    this._leaving = true;
    // An amount typed and not committed: a field that is destroyed may never blur.
    // The amount already shown is no change, as it is none for the field's own commit.
    const typed = this._amountStepper()?.draftAmount();
    if (typed != null && typed > 0 && typed !== this.view()?.amount) {
      this._change({ amount: typed });
    }
    this._send();
    await this._sheet.dismiss(
      this._route.snapshot.data['overLinePage'] === true
        ? this._urls.line()
        : [
            this._urls.list(),
            ...sheetSegments('lines', this._urls.lineId(), 'detail'),
          ].join('/')
    );
  }

  private _change(change: LineReminderChange): void {
    if (!this.canWrite()) {
      return;
    }
    this.failure.set(null);
    this._unsent = { ...this._unsent, ...change };
    this._draft.update((draft) => ({ ...draft, ...change }));
  }

  private _sendLater(): void {
    this._clearTimer();
    this._timer = setTimeout(() => this._send(), QUANTITY_STEP_QUIET_MS);
  }

  private _send(): void {
    this._clearTimer();
    const reminder = this._unsent;
    const keys = KEYS.filter((key) => key in reminder);
    if (keys.length > 0) {
      this._unsent = {};
      void this._write(reminder, keys);
    }
  }

  private async _write(
    reminder: LineReminderChange,
    keys: readonly ReminderKey[]
  ): Promise<void> {
    const lineId = this._urls.lineId();
    const write = (this._writes += 1);
    for (const key of keys) {
      this._newest.set(key, write);
    }

    const outcome = await this._queue.run(lineId, async () => {
      await this._lines.whenWritten(lineId);
      return this._lines.updateLine(lineId, { reminder });
    });

    // The keys nothing newer was pressed for.
    const current = keys.filter(
      (key) => this._newest.get(key) === write && !(key in this._unsent)
    );
    this._draft.update((draft) => {
      const next = { ...draft };
      for (const key of current) {
        delete next[key];
      }
      return next;
    });
    if (outcome.state !== 'failed') {
      this.failure.set(null);
    } else if (current.length > 0) {
      this.failure.set(listErrorKey(outcome.error, 'lines.write'));
    }
  }

  private _clearTimer(): void {
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }
}
