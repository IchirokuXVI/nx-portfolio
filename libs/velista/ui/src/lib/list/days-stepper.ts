import {
  afterEveryRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  DOCUMENT,
  effect,
  inject,
  input,
  output,
  signal,
  viewChildren,
  type ElementRef,
} from '@angular/core';
import { RokuTranslatorPipe } from '@portfolio/localization/rokutranslator-angular';
import {
  QUANTITY_HOLD_DELAY_MS,
  QUANTITY_HOLD_FACTOR,
  QUANTITY_HOLD_FASTEST_MS,
  QUANTITY_HOLD_FIRST_MS,
  QUANTITY_STEP_QUIET_MS,
  REMINDER_DAYS_FIRST,
  REMINDER_DAYS_MAX,
  REMINDER_DAYS_MIN,
} from '@portfolio/velista/models';

/**
 * A number of days, as a minus, the words and a plus (velista `0231`, F3 and F4).
 *
 * A component of its own beside `lib-quantity-stepper`, and in its styles: that one
 * counts what a line counts, with a unit, a step of the product, a typed field and a
 * trash at zero, and none of those means anything for days.
 *
 * It draws what it is given and saves nothing. Every press and every repeat of a hold
 * is emitted, and the caller waits for the presses to stop before it writes. With no
 * value it reads "Choose", and the first press on either button gives a week.
 *
 * A hold has the guards of the line's stepper (velista `0193`): its touch does not
 * scroll the page once it repeats, it selects no text, and a mouse or pen press that is
 * released off the button steps nothing.
 *
 * An end is drawn and stays focusable, as on the line's stepper. {@link disabled} is
 * not an end: both buttons are then really disabled, out of the tab order.
 */
@Component({
  selector: 'lib-days-stepper',
  imports: [RokuTranslatorPipe],
  template: `
    <span [attr.aria-label]="label()" class="stepper" role="group">
      <button
        (click)="press(-1, $event)"
        (contextmenu)="$event.preventDefault()"
        (lostpointercapture)="endHold($event)"
        (pointercancel)="endHold($event)"
        (pointerdown)="startHold(-1, $event)"
        (pointerup)="endHold($event)"
        [attr.aria-disabled]="atMin() ? 'true' : null"
        [attr.aria-label]="
          'amount.less'
            | rokuT
              : {
                  step: ('list.reminder.days' | rokuT: { count: 1 }),
                  name: name(),
                }
        "
        [disabled]="disabled()"
        #step
        class="step minus"
        type="button"
      >
        <span aria-hidden="true" class="glyph"></span>
      </button>

      <span class="cell">
        <span class="days">
          @if (value(); as days) {
            {{ 'list.reminder.days' | rokuT: { count: days } }}
          } @else if (!pending()) {
            {{ 'list.reminder.choose' | rokuT }}
          }
        </span>
      </span>

      <button
        (click)="press(1, $event)"
        (contextmenu)="$event.preventDefault()"
        (lostpointercapture)="endHold($event)"
        (pointercancel)="endHold($event)"
        (pointerdown)="startHold(1, $event)"
        (pointerup)="endHold($event)"
        [attr.aria-disabled]="atMax() ? 'true' : null"
        [attr.aria-label]="
          'amount.more'
            | rokuT
              : {
                  step: ('list.reminder.days' | rokuT: { count: 1 }),
                  name: name(),
                }
        "
        [disabled]="disabled()"
        #step
        class="step plus"
        type="button"
      >
        <span aria-hidden="true" class="glyph"></span>
      </button>

      <span aria-live="polite" class="visually-hidden">
        @if (settled(); as days) {
          @if (days === value()) {
            {{ 'list.reminder.days' | rokuT: { count: days } }}
          }
        }
      </span>
    </span>
  `,
  styleUrls: ['./quantity-stepper.scss', './days-stepper.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'variant-sheet',
    '[class.is-locked]': 'disabled()',
    '[attr.data-value]': 'value()',
  },
})
export class DaysStepper {
  /** The days drawn, or null for none yet. The caller owns it. */
  readonly value = input.required<number | null>();
  /** What the stepper is called, translated: "Remind every". */
  readonly label = input.required<string>();
  /** What the days are of, translated, for the names of the buttons. */
  readonly name = input.required<string>();
  readonly disabled = input(false);
  /** The days are being read: with none to draw, the cell says nothing yet. */
  readonly pending = input(false);

  /** The next number of days, on every press and every repeat. */
  readonly valueChange = output<number>();

  protected readonly atMin = computed(() => this.value() === REMINDER_DAYS_MIN);
  protected readonly atMax = computed(
    () => (this.value() ?? 0) >= REMINDER_DAYS_MAX
  );

  /** The days the presses stopped at, which the live region says once. */
  protected readonly settled = signal<number | null>(null);

  /**
   * What the last press gave and the value it was computed from. A press that comes
   * before the caller redrew builds on it, and does not repeat its step.
   */
  private _ahead: { readonly over: number | null; readonly to: number } | null =
    null;
  private _holdTimer: ReturnType<typeof setTimeout> | null = null;
  private _sayTimer: ReturnType<typeof setTimeout> | null = null;
  private _repeats = 0;
  private _swallowClick = false;

  private readonly _document = inject(DOCUMENT);
  private readonly _stepButtons =
    viewChildren<ElementRef<HTMLButtonElement>>('step');
  /** The button a primary pointer holds down, or null, and that pointer. */
  private _holdButton: HTMLElement | null = null;
  private _holdPointer: number | null = null;
  /** The hold repeated, so its touch no longer scrolls the page. */
  private _holdClaimed = false;
  /** No text was selected when the hold went down, so a selection now is the hold's. */
  private _selectionWasEmpty = true;
  private readonly _onTouchMove = (event: Event) => {
    if (this._holdClaimed && event.currentTarget === this._holdButton) {
      event.preventDefault();
    }
  };
  /** Nothing to do; it only makes the button a blocking touch target at the start. */
  private readonly _onTouchStart = () => undefined;
  private readonly _onSelectStart = (event: Event) => event.preventDefault();

  constructor() {
    // Added by hand and non passive, as on the line's stepper, which says why: a
    // template binding would run change detection on every move of every swipe, and a
    // browser decides at `touchstart` whether a move can still be cancelled.
    effect((onCleanup) => {
      const buttons = this._stepButtons().map((ref) => ref.nativeElement);
      for (const button of buttons) {
        button.addEventListener('touchstart', this._onTouchStart, {
          passive: false,
        });
        button.addEventListener('touchmove', this._onTouchMove, {
          passive: false,
        });
      }
      onCleanup(() => {
        for (const button of buttons) {
          button.removeEventListener('touchstart', this._onTouchStart);
          button.removeEventListener('touchmove', this._onTouchMove);
        }
      });
    });
    // After a render the caller had its chance to redraw, so its value is the base.
    afterEveryRender(() => {
      this._ahead = null;
    });
    inject(DestroyRef).onDestroy(() => {
      this.endHold();
      if (this._sayTimer !== null) {
        clearTimeout(this._sayTimer);
      }
    });
  }

  /** A click. Enter and Space land here with a `detail` of 0. */
  protected press(direction: 1 | -1, event: MouseEvent): void {
    if (this._swallowClick && event.detail !== 0) {
      // The release of a hold that already repeated, or off the button, adds no step.
      return;
    }
    this._step(direction);
  }

  protected startHold(direction: 1 | -1, event: PointerEvent): void {
    if (event.isPrimary === false || (event.button ?? 0) !== 0) {
      // A second finger leaves the hold of the first one as it is.
      return;
    }
    this.endHold();
    this._swallowClick = false;
    this._repeats = 0;
    if (this.disabled() || (direction === 1 ? this.atMax() : this.atMin())) {
      return;
    }
    const button = event.currentTarget as HTMLElement | null;
    this._holdButton = button;
    if (typeof event.pointerId === 'number') {
      this._holdPointer = event.pointerId;
      try {
        // The hold goes on while the finger wanders off the button.
        button?.setPointerCapture?.(event.pointerId);
      } catch {
        // The pointer is no longer active, and its end is on its way.
      }
    }
    const selection = this._document.getSelection?.();
    this._selectionWasEmpty =
      !selection || selection.rangeCount === 0 || selection.isCollapsed;
    this._document.addEventListener('selectstart', this._onSelectStart, {
      capture: true,
    });
    this._holdTimer = setTimeout(
      () => this._repeat(direction),
      QUANTITY_HOLD_DELAY_MS
    );
  }

  /**
   * A pointer went up or was cancelled, or the stepper goes away. Any end stops the
   * repeat. Only the end of the pointer that holds gives the guards back.
   */
  protected endHold(event?: PointerEvent): void {
    if (this._holdTimer !== null) {
      clearTimeout(this._holdTimer);
      this._holdTimer = null;
    }
    if (event !== undefined && this._isOtherPointer(event)) {
      return;
    }
    if (event?.type === 'pointerup' && this._releasedOff(event)) {
      // The pointer is captured, so its click reaches the button all the same.
      this._swallowClick = true;
    }
    this._document.removeEventListener('selectstart', this._onSelectStart, {
      capture: true,
    });
    if (this._holdButton !== null) {
      this._clearHoldSelection();
    }
    this._holdButton = null;
    this._holdPointer = null;
    this._holdClaimed = false;
  }

  private _isOtherPointer(event: PointerEvent): boolean {
    return (
      this._holdPointer !== null &&
      typeof event.pointerId === 'number' &&
      event.pointerId !== this._holdPointer
    );
  }

  /**
   * Whether a mouse or pen went up outside the held button. A touch never counts: its
   * contact point can land a few pixels past the box of the button it tapped.
   */
  private _releasedOff(event: PointerEvent): boolean {
    const { clientX: x, clientY: y, pointerType } = event;
    if (
      this._holdButton === null ||
      (pointerType !== 'mouse' && pointerType !== 'pen')
    ) {
      return false;
    }
    const box = this._holdButton.getBoundingClientRect();
    return x < box.left || x > box.right || y < box.top || y > box.bottom;
  }

  private _clearHoldSelection(): void {
    const selection = this._document.getSelection?.();
    if (
      this._selectionWasEmpty &&
      selection &&
      selection.rangeCount > 0 &&
      !selection.isCollapsed
    ) {
      selection.removeAllRanges();
    }
  }

  private _repeat(direction: 1 | -1): void {
    this._holdTimer = null;
    this._swallowClick = true;
    if (this.disabled()) {
      // A disabled button may never hear the lift, so the guards go back here.
      this.endHold();
      return;
    }
    if (!this._step(direction)) {
      return;
    }
    this._holdClaimed = this._holdButton !== null;
    this._clearHoldSelection();
    const wait = Math.max(
      QUANTITY_HOLD_FASTEST_MS,
      Math.round(QUANTITY_HOLD_FIRST_MS * QUANTITY_HOLD_FACTOR ** this._repeats)
    );
    this._repeats += 1;
    this._holdTimer = setTimeout(() => this._repeat(direction), wait);
  }

  /** One step from what is drawn, and whether there was one to take. */
  private _step(direction: 1 | -1): boolean {
    if (this.disabled()) {
      return false;
    }
    const drawn = this.value();
    const ahead = this._ahead;
    const from = ahead !== null && ahead.over === drawn ? ahead.to : drawn;
    const to =
      from === null
        ? REMINDER_DAYS_FIRST
        : Math.min(
            REMINDER_DAYS_MAX,
            Math.max(REMINDER_DAYS_MIN, from + direction)
          );
    if (to === from) {
      return false;
    }
    this._ahead = { over: drawn, to };
    this.valueChange.emit(to);
    this._sayLater(to);
    return true;
  }

  private _sayLater(days: number): void {
    this.settled.set(null);
    if (this._sayTimer !== null) {
      clearTimeout(this._sayTimer);
    }
    this._sayTimer = setTimeout(() => {
      this._sayTimer = null;
      this.settled.set(days);
    }, QUANTITY_STEP_QUIET_MS);
  }
}
