import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  type ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
  untracked,
  viewChild,
  viewChildren,
} from '@angular/core';
import {
  RokuLocaleStore,
  RokuTranslatorPipe,
} from '@portfolio/localization/rokutranslator-angular';
import type {
  AddChoiceRow,
  AddChoiceStep as AddChoiceStepVm,
} from '@portfolio/velista/models';
import { formatAmount, handleBackWhile } from '@portfolio/velista/platform';
import { ChevronLeftIcon, PlusIcon } from '../icons/icons';
import { AddChoiceStep } from './add-choice-step';
import { ProductPicture } from './product-picture';

/** Where the question is asked, which decides how its title reads. */
export type AddChoiceScope = 'list' | 'basket';

/** Numbers each title, so two on a page never share an id. */
let choiceCount = 0;

/**
 * Which line takes it? The question a typed name already on the list asks (velista
 * `0170`, alternative D; velista `0230`), and a chosen product that two or more lines
 * hold.
 *
 * The content of an `AnchoredPopover` held against the plus that was pressed. One
 * row per line the server named, the one with no category first: the line's thumb,
 * its name, its category or the product's brand and size, and the amount a choice
 * takes it from and to. "A new line" comes last, for typed words only. A row is the
 * answer, so a press sends the add again.
 *
 * ## A new line goes in a category
 *
 * "A new line" swaps the content for {@link AddChoiceStep}, and one press there makes
 * the line. Whether the step is open is this component's own: the page hears only the
 * answer, and hands in what the step draws. With no way to read the categories a new
 * line is not offered, and a sentence under the rows says so (D7).
 *
 * ## The title wraps and the count does not shrink
 *
 * The title is the name as the first line stores it, which can be anything somebody
 * wrote, so it wraps
 * on as many lines as it needs and breaks a word with no spaces anywhere. A row's
 * name and product line are cut with an ellipsis instead, because the count beside
 * them is the part of the row that answers the question.
 *
 * ## Focus
 *
 * Focus moves to the first row when it opens. The container hands it back to the
 * plus when it closes, because only the container knows where it came from. Escape
 * and a press outside are the popover's to report; the back gesture is this
 * component's, through the back stack, since it has no route of its own. While the
 * step is open, Escape and the back gesture are the step's, and focus comes back to
 * "A new line". When the read of the categories fails, "A new line" goes, and focus
 * that was on it moves to the first row.
 *
 * ## While an answer is on its way
 *
 * {@link busy} holds the popover where it is: no row, no way back and no back gesture
 * does anything, so a refusal is always said where the person is looking. The row
 * that was pressed is the one drawn as waiting.
 *
 * Plain values in and three answers out. It knows nothing of lists, stores or the
 * request: the page builds the rows from the refusal and the catalog it holds.
 */
@Component({
  selector: 'lib-add-choice',
  imports: [
    AddChoiceStep,
    RokuTranslatorPipe,
    ProductPicture,
    PlusIcon,
    ChevronLeftIcon,
  ],
  template: `
    @if (openStep(); as opened) {
      <lib-add-choice-step
        (chose)="newLine.emit($event)"
        (returned)="closeStep()"
        [backKey]="titleKey()"
        [busy]="busy()"
        [name]="name()"
        [step]="opened"
        [titleId]="titleId()"
      />
    } @else {
      @if (back(); as listName) {
        <!--
        The basket asks which list first (velista 0116), and this is the way back
        to that question, with the list that was picked as its words.
      -->
        <button
          (click)="goBack()"
          [attr.aria-disabled]="busy() ? 'true' : null"
          [attr.aria-label]="
            'basket.addChoice.back' | rokuT: { list: listName }
          "
          class="back"
          type="button"
        >
          <lib-chevron-left-icon aria-hidden="true" class="back-glyph" />
          <span class="back-name">{{ listName }}</span>
        </button>
      }
      <h2 [id]="titleId()" class="title">
        {{ titleKey() | rokuT: { name: name() } }}
      </h2>
      <ul [attr.aria-busy]="busy()" class="rows">
        @for (row of rows(); track row.lineId) {
          <li>
            <button
              (click)="pressRow(row)"
              [attr.aria-disabled]="busy() ? 'true' : null"
              [attr.aria-label]="
                row.outcome === 'alreadyOnList'
                  ? null
                  : (rowLabel(row) | rokuT: rowArgs(row))
              "
              [class.sent]="busy() && sent() === row.lineId"
              #option
              class="row"
              type="button"
            >
              <lib-product-picture [imageUrl]="row.imageUrl" class="thumb" />
              <span class="text">
                <span class="name">{{ row.name }}</span>
                @if (row.product !== null) {
                  <span class="product">{{ row.product }}</span>
                }
              </span>
              @if (row.outcome === 'alreadyOnList') {
                <!--
                A line that can take no more: the amount it holds, which a choice
                leaves as it is and shows. The row's own words name it.
              -->
                <span class="count"
                  ><b class="to">{{ amount(row.from, row) }}</b></span
                >
              } @else {
                <!--
                What a choice of the row does, in the row's own unit, from its
                amount to what the server raises it to: "0 g" to "25 g".
              -->
                <span aria-hidden="true" class="count"
                  >{{ amount(row.from, row) }} &rarr;
                  <b class="to">{{ amount(row.to, row) }}</b></span
                >
              }
            </button>
          </li>
        }
        @if (step(); as offered) {
          @if (offered.state !== 'failed') {
            <li>
              <button
                (click)="pressNewLine()"
                [attr.aria-disabled]="
                  busy() || offered.state === 'waiting' ? 'true' : null
                "
                #newRow
                #option
                class="row new"
                type="button"
              >
                <span aria-hidden="true" class="thumb dashed">
                  <lib-plus-icon class="dashed-glyph" />
                </span>
                <span class="text">
                  <span class="name">{{
                    'list.addChoice.newLine' | rokuT
                  }}</span>
                </span>
              </button>
            </li>
          }
        }
      </ul>
      <!-- In the page before it has words, or a screen reader may miss them. -->
      <p class="note" role="status">
        @if (step()?.state === 'failed') {
          {{ 'list.addChoice.noCatalog' | rokuT }}
        }
      </p>
    }
  `,
  styleUrl: './add-choice.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AddChoice {
  /**
   * The name the title says: the stored words of the first line (`addChoiceName`),
   * which is the rows' own spelling, and not the words as typed.
   */
  readonly name = input.required<string>();

  /** The lines that carry them, in the order the server named them. */
  readonly rows = input.required<readonly AddChoiceRow[]>();

  readonly scope = input<AddChoiceScope>('list');

  /**
   * "A new line" and the categories behind it (velista `0230`), or null where it is no
   * answer. It is one for typed words alone: a chosen product never makes a second
   * line of itself, and the gateway refuses `newLine` beside products.
   */
  readonly step = input<AddChoiceStepVm | null>(null);

  /**
   * The list the basket's picker chose, drawn as the way back to it, or null. An
   * empty name draws nothing either, never a chevron with no words.
   */
  readonly back = input<string | null>(null);

  /**
   * An answer is on its way to the server, so nothing here takes a press and nothing
   * leaves (velista `0230`, target 11).
   */
  readonly busy = input(false);

  /** A line was chosen, by id. The add is sent again with `intoLineId`. */
  readonly chose = output<string>();

  /**
   * A new line was chosen, in this category or null for none. The add is sent again
   * with `newLine` and `categoryId`.
   */
  readonly newLine = output<string | null>();

  /** The step was left for the question, so what it last said is over. */
  readonly stepClosed = output<void>();

  /** Back to the basket's list picker. The container puts focus back in the field. */
  readonly returned = output<void>();

  /** The back gesture, which closes it like Escape does. */
  readonly dismissed = output<void>();

  /** The title's id, for the dialog around it to be labelled by. */
  readonly titleId = input(`add-choice-title-${++choiceCount}`);

  protected readonly titleKey = computed(() =>
    this.scope() === 'basket'
      ? 'basket.addChoice.title'
      : 'list.addChoice.title'
  );

  private readonly _stepping = signal(false);

  /** The step while it is what the popover shows, or null for the question. */
  protected readonly openStep = computed(() => {
    const step = this.step();
    return this._stepping() && step?.state === 'ready' ? step : null;
  });

  /** The row that was pressed last, which is the one that waits while {@link busy}. */
  protected readonly sent = signal<string | null>(null);

  private readonly _injector = inject(Injector);

  private readonly _locale = inject(RokuLocaleStore).locale;

  private readonly _options =
    viewChildren<ElementRef<HTMLButtonElement>>('option');

  private readonly _newRow = viewChild<ElementRef<HTMLButtonElement>>('newRow');

  constructor() {
    afterNextRender(() => this._options()[0]?.nativeElement.focus());
    handleBackWhile(
      () => true,
      () => {
        if (!this.busy()) {
          this.dismissed.emit();
        }
      }
    );
    // Runs before the row is taken out of the page, while it can still say that it has
    // the focus.
    effect(() => {
      if (this.step()?.state !== 'failed') {
        return;
      }
      const row = untracked(this._newRow)?.nativeElement;
      if (row !== undefined && row.ownerDocument.activeElement === row) {
        untracked(this._options)[0]?.nativeElement.focus();
      }
    });
  }

  protected pressRow(row: AddChoiceRow): void {
    if (this.busy()) {
      return;
    }
    this.sent.set(row.lineId);
    this.chose.emit(row.lineId);
  }

  protected goBack(): void {
    if (!this.busy()) {
      this.returned.emit();
    }
  }

  /** "A new line": on to the categories, once they are read. */
  protected pressNewLine(): void {
    if (!this.busy() && this.step()?.state === 'ready') {
      this._stepping.set(true);
    }
  }

  /** Back to the question, on the row that left it. */
  protected closeStep(): void {
    this._stepping.set(false);
    this.stepClosed.emit();
    afterNextRender(() => this._newRow()?.nativeElement.focus(), {
      injector: this._injector,
    });
  }

  /** A row's quantity in its unit: "3", or "750 g" (velista `0182`). */
  protected amount(value: number, row: AddChoiceRow): string {
    return formatAmount(value, row.unit, this._locale());
  }

  protected rowLabel(row: AddChoiceRow): string {
    return (row.product ?? '') === ''
      ? 'list.addChoice.rowNoProduct'
      : 'list.addChoice.row';
  }

  protected rowArgs(row: AddChoiceRow): Record<string, unknown> {
    return {
      // What the choice adds, in the row's own unit: "25 g" or "1".
      added: this.amount(Math.max(0, row.to - row.from), row),
      name: row.name,
      product: row.product ?? '',
      from: this.amount(row.from, row),
      to: this.amount(row.to, row),
    };
  }
}
