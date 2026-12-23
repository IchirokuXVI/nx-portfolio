import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import {
  RokuTranslatorPipe,
  RokuTranslatorService,
} from '@portfolio/localization/rokutranslator-angular';
import type { PieceFieldVm, QuantityStep } from '@portfolio/velista/models';
import { pieceKey } from '../catalog/piece-words';
import { QuantityStepper } from './quantity-stepper';

/**
 * Where the shopper of a line says what one piece weighs or holds (velista `0227`,
 * section 4, the owner's Field A of 2026-12-22): a label, what the line then costs
 * under it, and the stepper of the amount above it.
 *
 * One component for the three places that ask it: the line sheet, the line page and
 * the sheet of a shopping list row. It draws what it is given and saves nothing, as
 * the stepper does. **0 means no estimate**, so the minus goes back to none and draws
 * its bar, never the trash.
 */
@Component({
  selector: 'lib-piece-field',
  imports: [RokuTranslatorPipe, QuantityStepper],
  template: `
    <span class="words">
      <span class="label">{{ labelKey() | rokuT }}</span>
      @if (field().price; as price) {
        <span class="price">{{ price }}</span>
      } @else if (field().noPrice) {
        <span class="price none">{{ 'list.row.noPrice' | rokuT }}</span>
      }
    </span>
    <lib-quantity-stepper
      (input)="typing.emit(stepper)"
      (stepped)="stepped.emit($event)"
      [disabled]="disabled()"
      [fieldName]="fieldName()"
      [name]="fieldName()"
      [trashAtZero]="false"
      [unit]="field().unit"
      [value]="field().value"
      [variant]="variant()"
      #stepper
    />
  `,
  styleUrl: './piece-field.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.caps]': 'caps()' },
})
export class PieceField {
  readonly field = input.required<PieceFieldVm>();
  /** The line it is about, for the names of the controls. */
  readonly name = input.required<string>();
  /** The width of the stepper, which is the one of the amount stepper above it. */
  readonly variant = input<'sheet' | 'sheet-narrow'>('sheet');
  /** The label in capitals, as the labels of the line sheet are drawn. */
  readonly caps = input(false);
  readonly disabled = input(false);

  /** One step of the stepper, a press, a repeat or a typed amount. */
  readonly stepped = output<QuantityStep>();
  /** The field was typed into, before the amount is committed. */
  readonly typing = output<QuantityStepper>();

  private readonly _translator = inject(RokuTranslatorService);
  private readonly _host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly _stepper = viewChild.required(QuantityStepper);

  protected readonly labelKey = computed(() => pieceKey('label', this.field()));

  /** "Cada una pesa, Jamón cocido": the label first, as it is read on screen. */
  protected readonly fieldName = computed(() => {
    this._translator.loaded();
    return this._translator.t(
      'line.estimate.of',
      undefined,
      this._translator.locale(),
      {
        words: this._translator.t(
          this.labelKey(),
          undefined,
          this._translator.locale()
        ),
        name: this.name(),
      }
    );
  });

  /** Text typed and not committed yet, or null. */
  draftAmount(): number | null | undefined {
    return this._stepper().draftAmount();
  }

  /** Put the caret in the field, for a person who came to answer the question. */
  focusField(): void {
    this._host.nativeElement
      .querySelector<HTMLInputElement>('input[role="spinbutton"]')
      ?.focus();
  }
}
