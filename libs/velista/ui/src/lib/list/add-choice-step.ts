import {
  afterNextRender,
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  output,
  signal,
  viewChild,
  viewChildren,
  type ElementRef,
} from '@angular/core';
import { RokuTranslatorPipe } from '@portfolio/localization/rokutranslator-angular';
import {
  addChoiceStepNoteKey,
  type AddChoiceCategory,
  type AddChoiceStep as AddChoiceStepVm,
} from '@portfolio/velista/models';
import { handleBackWhile } from '@portfolio/velista/platform';
import { ChoiceKeys } from '../choice-keys';
import { FailureMessage } from '../failure/failure-message';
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
 * ## The categories cannot be loaded
 *
 * "No category" is then the one option, and the sentence under it says why (D7). A
 * catalog that goes down while the step is open leaves the roots drawn, and only "No
 * category" can be pressed (target 16). The sentence can be there from the first
 * moment, when a live region says nothing, so it describes the group too.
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
 *
 * ## While an answer is on its way
 *
 * The step stays until the answer: no option, no way back, no Escape and no back
 * gesture does anything, because this is where a refusal is read. The option that was
 * pressed is drawn as waiting.
 */
@Component({
  selector: 'lib-add-choice-step',
  imports: [
    RokuTranslatorPipe,
    ChevronDownIcon,
    ChevronLeftIcon,
    ChoiceKeys,
    FailureMessage,
  ],
  host: {
    '(keydown.escape)': 'escape($event)',
    tabindex: '-1',
  },
  template: `
    <button
      (click)="goBack()"
      [attr.aria-disabled]="busy() ? 'true' : null"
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
    <!-- The options give up the room the sentence takes, so the popover does not grow. -->
    <div class="body">
      <div class="window">
        <div
          (scroll)="measure()"
          [attr.aria-busy]="busy()"
          [attr.aria-describedby]="
            noteKey() === null && step().failure === null ? null : noteId
          "
          [attr.aria-labelledby]="titleId()"
          #options
          class="options"
          libChoiceKeys
          role="radiogroup"
        >
          @for (category of step().categories; track category.categoryId) {
            <label
              [class.is-waiting]="busy()"
              [class.off]="category.taken || category.closed"
              [class.sent]="busy() && sent() === category.categoryId"
              class="option"
            >
              <input
                (click)="press($event, category)"
                [attr.aria-disabled]="
                  category.taken || category.closed || busy() ? 'true' : null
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
      <p [id]="noteId" class="note" role="status">
        @if (step().failure; as copy) {
          <lib-failure-message [copy]="copy" />
        } @else if (noteKey(); as key) {
          {{ key | rokuT: { name: name() } }}
        }
      </p>
    </div>
  `,
  styleUrl: './add-choice-step.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AddChoiceStep {
  /** The name of the line that is made, as the question says it. */
  readonly name = input.required<string>();

  readonly step = input.required<AddChoiceStepVm>();

  /** An answer is on its way to the server, so the step stays as it is. */
  readonly busy = input(false);

  /** The words of the question's title, which the way back repeats. */
  readonly backKey = input.required<string>();

  readonly titleId = input.required<string>();

  /** A category was chosen, by id, or null for "No category". */
  readonly chose = output<string | null>();

  /** Back to the question: its control, Escape, or the back gesture. */
  readonly returned = output<void>();

  protected readonly group = `add-choice-step-${++stepCount}`;

  /** The option that was pressed last, `undefined` for none. */
  protected readonly sent = signal<string | null | undefined>(undefined);

  /** Whether options are hidden under the foot of the list. */
  protected readonly more = signal(false);

  protected readonly noteKey = computed(() =>
    addChoiceStepNoteKey(this.step())
  );

  protected readonly noteId = `${this.group}-note`;

  private readonly _options =
    viewChild.required<ElementRef<HTMLElement>>('options');

  private readonly _controls =
    viewChildren<ElementRef<HTMLInputElement>>('control');

  constructor() {
    afterNextRender(() => {
      const free = this.step().categories.findIndex(
        ({ taken, closed }) => !taken && !closed
      );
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
      () => this.goBack()
    );
  }

  protected goBack(): void {
    if (!this.busy()) {
      this.returned.emit();
    }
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
    if (!category.taken && !category.closed && !this.busy()) {
      this.sent.set(category.categoryId);
      this.chose.emit(category.categoryId);
    }
  }

  protected escape(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    this.goBack();
  }
}
