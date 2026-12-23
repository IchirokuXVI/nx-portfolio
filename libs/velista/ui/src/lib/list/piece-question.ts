import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import {
  RokuTranslatorPipe,
  RokuTranslatorService,
} from '@portfolio/localization/rokutranslator-angular';
import type { PieceQuestion as Question } from '@portfolio/velista/models';
import { pieceKey } from '../catalog/piece-words';
import { ChevronRightIcon } from '../icons/icons';

/**
 * "How much does one weigh?", on its own line under a row that has no price until
 * somebody says it (velista `0227`, target state 5, the owner's Row C of
 * 2026-12-22). A row of a zone list and a row of a shopping list draw the same one.
 *
 * A press opens the sheet that holds the field. It stops at this button, because the
 * row around it opens something of its own.
 */
@Component({
  selector: 'lib-piece-question',
  imports: [RokuTranslatorPipe, ChevronRightIcon],
  template: `
    <button
      (click)="press($event)"
      (keydown)="$event.stopPropagation()"
      (pointerdown)="$event.stopPropagation()"
      [attr.aria-label]="label()"
      class="question"
      type="button"
    >
      <span>{{ key() | rokuT }}</span>
      <lib-chevron-right-icon class="chevron" />
    </button>
  `,
  styleUrl: './piece-question.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PieceQuestionLine {
  readonly question = input.required<Question>();
  /** What the row is about, so two of these on one page have different names. */
  readonly name = input.required<string>();
  readonly pressed = output<void>();

  private readonly _translator = inject(RokuTranslatorService);

  protected readonly key = computed(() =>
    pieceKey('question', this.question())
  );

  /** The words on screen first, then the line: "How much does one weigh? Ham". */
  protected readonly label = computed(() => {
    this._translator.loaded();
    const locale = this._translator.locale();
    const words = this._translator.t(this.key(), undefined, locale);
    return `${words} ${this.name()}`;
  });

  protected press(event: Event): void {
    event.stopPropagation();
    this.pressed.emit();
  }
}
