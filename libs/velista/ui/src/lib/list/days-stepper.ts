import {
  afterEveryRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  output,
  signal,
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
        (lostpointercapture)="endHold()"
        (pointercancel)="endHold()"
        (pointerdown)="startHold(-1, $event)"
        (pointerup)="endHold()"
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
        (lostpointercapture)="endHold()"
        (pointercancel)="endHold()"
        (pointerdown)="startHold(1, $event)"
        (pointerup)="endHold()"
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

  constructor() {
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
      // The release of a hold that already repeated adds no step.
      this._swallowClick = false;
      return;
    }
    this._step(direction);
  }

  protected startHold(direction: 1 | -1, event: PointerEvent): void {
    this.endHold();
    this._swallowClick = false;
    this._repeats = 0;
    if (event.isPrimary === false || (event.button ?? 0) !== 0) {
      return;
    }
    const button = event.currentTarget;
    if (button instanceof HTMLElement && event.pointerId !== undefined) {
      try {
        // The hold goes on while the finger wanders off the button.
        button.setPointerCapture?.(event.pointerId);
      } catch {
        // The pointer is no longer active, and its end is on its way.
      }
    }
    this._holdTimer = setTimeout(
      () => this._repeat(direction),
      QUANTITY_HOLD_DELAY_MS
    );
  }

  protected endHold(): void {
    if (this._holdTimer !== null) {
      clearTimeout(this._holdTimer);
      this._holdTimer = null;
    }
  }

  private _repeat(direction: 1 | -1): void {
    this._holdTimer = null;
    this._swallowClick = true;
    if (!this._step(direction)) {
      return;
    }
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
