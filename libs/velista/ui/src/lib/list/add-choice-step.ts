import {
  afterNextRender,
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  type ElementRef,
  inject,
  input,
  output,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import { RokuTranslatorPipe } from '@portfolio/localization/rokutranslator-angular';
import type {
  AddChoiceCategory,
  AddChoiceStep as AddChoiceStepVm,
} from '@portfolio/velista/models';
import { handleBackWhile } from '@portfolio/velista/platform';
import { ChoiceKeys } from '../choice-keys';
import { ChevronDownIcon, ChevronLeftIcon } from '../icons/icons';

/** Numbers each group of radios, so two on a page are never one group. */
let stepCount = 0;

/**
 * Where does a new line of this name go? The second step of `AddChoice` (velista
 * `0230`, targets 7 to 14), in the same popover: "No category", then every root of the
 * catalog. A press is the answer.
 *
 * ## A category the name already has
 *
 * It is drawn, says "On your list", and is reachable by the arrow keys so that a
 * screen reader hears why it is no answer. So it is `aria-disabled` and not
 * `disabled`, which would take it out of reach.
 *
 * ## There is more below
 *
 * The list scrolls inside the popover. While options are hidden under its foot, a
 * fade with an arrow lies there; both are silent and take no press.
 *
 * ## Escape and the back gesture
 *
 * Both go back to the question and not out of the popover. Escape is stopped here,
 * because the overlay around it listens on the body and would close.
 */
@Component({
  selector: 'lib-add-choice-step',
  imports: [RokuTranslatorPipe, ChevronDownIcon, ChevronLeftIcon, ChoiceKeys],
  host: {
    '(keydown.escape)': 'escape($event)',
    '[class.noted]': 'noteKey() !== null',
    tabindex: '-1',
  },
  template: `
    <button
      (click)="returned.emit()"
      [attr.aria-label]="'list.addChoice.step.back' | rokuT: { name: name() }"
      class="back"
      type="button"
    >
      <lib-chevron-left-icon aria-hidden="true" class="back-glyph" />
      <span class="back-name">{{ backKey() | rokuT: { name: name() } }}</span>
    </button>
    <h2 [id]="titleId()" class="title">
      {{ 'list.addChoice.step.title' | rokuT: { name: name() } }}
    </h2>
    <div class="window">
      <div
        (scroll)="measure()"
        [attr.aria-busy]="step().busy"
        [attr.aria-labelledby]="titleId()"
        #options
        class="options"
        libChoiceKeys
        role="radiogroup"
      >
        @for (category of step().categories; track category.categoryId) {
          <label
            [class.is-waiting]="step().busy"
            [class.taken]="category.taken"
            class="option"
          >
            <input
              (click)="press($event, category)"
              [attr.aria-disabled]="
                category.taken || step().busy ? 'true' : null
              "
              [attr.aria-label]="
                category.taken
                  ? ('list.addChoice.step.takenLabel'
                    | rokuT: { category: category.name, name: name() })
                  : null
              "
              [name]="group"
              #control
              class="control"
              type="radio"
            />
            <span class="name">{{ category.name }}</span>
            @if (category.taken) {
              <span aria-hidden="true" class="mark">{{
                'list.addChoice.step.taken' | rokuT
              }}</span>
            }
          </label>
        }
      </div>
      @if (more()) {
        <span aria-hidden="true" class="fade">
          <lib-chevron-down-icon />
        </span>
      }
    </div>
    <!-- In the page before it has words, or a screen reader may miss them. -->
    <p class="note" role="status">
      @if (noteKey(); as key) {
        {{ key | rokuT: { name: name() } }}
      }
    </p>
  `,
  styleUrl: './add-choice-step.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AddChoiceStep {
  /** The name of the line that is made, as the question says it. */
  readonly name = input.required<string>();

  readonly step = input.required<AddChoiceStepVm>();

  /** The words of the question's title, which the way back repeats. */
  readonly backKey = input.required<string>();

  readonly titleId = input.required<string>();

  /** A category was chosen, by id, or null for "No category". */
  readonly chose = output<string | null>();

  /** Back to the question: its control, Escape, or the back gesture. */
  readonly returned = output<void>();

  protected readonly group = `add-choice-step-${++stepCount}`;

  /** Whether options are hidden under the foot of the list. */
  protected readonly more = signal(false);

  protected readonly noteKey = computed(() => {
    switch (this.step().problem) {
      case 'taken':
        return 'list.addChoice.step.categoryTaken';
      case 'noCatalog':
        return 'list.addChoice.noCatalog';
      case null:
        return null;
    }
  });

  private readonly _options =
    viewChild.required<ElementRef<HTMLElement>>('options');

  private readonly _controls =
    viewChildren<ElementRef<HTMLInputElement>>('control');

  constructor() {
    afterNextRender(() => {
      const free = this.step().categories.findIndex(({ taken }) => !taken);
      this._controls()[Math.max(0, free)]?.nativeElement.focus();
    });
    // The options and the sentence under them decide how much of the list is hidden.
    afterRenderEffect(() => {
      this.step();
      this.measure();
    });
    const Observer = globalThis.ResizeObserver;
    if (Observer !== undefined) {
      const observer = new Observer(() => this.measure());
      afterNextRender(() => observer.observe(this._options().nativeElement));
      inject(DestroyRef).onDestroy(() => observer.disconnect());
    }
    handleBackWhile(
      () => true,
      () => this.returned.emit()
    );
  }

  protected measure(): void {
    const { scrollHeight, scrollTop, clientHeight } =
      this._options().nativeElement;
    // A pixel of slack: a scaled screen scrolls by fractions.
    this.more.set(scrollHeight - scrollTop - clientHeight > 1);
  }

  /**
   * A press is an answer and leaves no radio checked, so the same option answers again
   * after a refusal.
   */
  protected press(event: Event, category: AddChoiceCategory): void {
    event.preventDefault();
    if (!category.taken && !this.step().busy) {
      this.chose.emit(category.categoryId);
    }
  }

  protected escape(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    this.returned.emit();
  }
}
