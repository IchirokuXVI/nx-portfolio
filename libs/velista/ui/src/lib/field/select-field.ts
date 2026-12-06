import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { RokuTranslatorPipe } from '@portfolio/localization/rokutranslator-angular';
import { ChevronDownIcon } from '../icons/icons';

/** One choice of a select: the value it stands for, and its words as a key. */
export interface SelectChoice {
  readonly value: string;
  readonly key: string;
  readonly args?: Readonly<Record<string, string | number>>;
}

/**
 * A labelled native `select`, and nothing more (velista `0215`).
 *
 * Native on purpose: the phone draws the list, at any width and any text size, and a
 * select is one line where five chips were two. This component only draws the label,
 * the box and the chevron in the app's tokens.
 *
 * **Controlled.** The value on screen is `value`, and a choice is reported through
 * `chosen` rather than kept: a parent that refuses it hands back the old value, and
 * the box follows. While `busy`, a choice is put back at once and not reported, so a
 * second change cannot race the first.
 */
@Component({
  selector: 'lib-select-field',
  imports: [RokuTranslatorPipe, ChevronDownIcon],
  template: `
    <label [for]="fieldId()" class="label">{{ label() }}</label>
    <span class="control">
      <select
        (change)="onChange($event)"
        [attr.aria-busy]="busy() ? 'true' : null"
        [id]="fieldId()"
        class="select"
      >
        @for (choice of choices(); track choice.value) {
          <option [selected]="choice.value === value()" [value]="choice.value">
            {{ choice.key | rokuT: choice.args }}
          </option>
        }
      </select>
      <lib-chevron-down-icon class="chevron" />
    </span>
  `,
  styleUrl: './select-field.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SelectField {
  /** The id of the `select`, which the label names. Unique on the page. */
  readonly fieldId = input.required<string>();
  readonly label = input.required<string>();
  readonly choices = input.required<readonly SelectChoice[]>();
  /** The value drawn as chosen. */
  readonly value = input.required<string>();
  readonly busy = input(false);

  readonly chosen = output<string>();

  onChange(event: Event): void {
    const select = event.target as HTMLSelectElement;
    if (this.busy()) {
      select.value = this.value();
      return;
    }
    this.chosen.emit(select.value);
  }
}
