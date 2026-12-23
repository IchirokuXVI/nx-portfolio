import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { RokuTranslatorPipe } from '@portfolio/localization/rokutranslator-angular';
import type { FailureCopy } from '@portfolio/velista/models';

/**
 * The words of a failed write, and the one control that sends it again (plan 0228).
 *
 * The only component that draws a `FailureCopy`. It draws the translated key, or the
 * server's own sentence as text and never as markup. It draws the control only for a
 * failure the same request can pass later: a surface that offers a retry passes the
 * label every time, and this decides whether there is anything to offer. A surface that
 * never did passes none.
 *
 * It is inline and brings no block of its own, because each surface has a place and a
 * look for its errors already: the caller writes the element that carries
 * `role="alert"` and the id its fields point at.
 */
@Component({
  selector: 'lib-failure-message',
  imports: [RokuTranslatorPipe],
  template: `
    @if (copy().key; as key) {
      {{ key | rokuT: args() }}
    } @else {
      {{ copy().text }}
    }
    @if (offer(); as label) {
      &ngsp;<button (click)="action.emit()" class="action" type="button">
        {{ label }}
      </button>
    }
  `,
  styleUrl: './failure-message.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FailureMessage {
  readonly copy = input.required<FailureCopy>();

  /** The words of the control that sends the request again, already translated. */
  readonly actionLabel = input<string | null>(null);

  /** Send the same request again. */
  readonly action = output<void>();

  protected readonly args = computed(() => ({ ...this.copy().args }));

  protected readonly offer = computed(() =>
    this.copy().kind === 'retry' ? this.actionLabel() : null
  );
}
