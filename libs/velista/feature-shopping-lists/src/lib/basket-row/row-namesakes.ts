import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  untracked,
} from '@angular/core';
import { RokuTranslatorPipe } from '@portfolio/localization/rokutranslator-angular';
import { handleBackWhile } from '@portfolio/velista/platform';
import {
  AnchoredPopover,
  type AnchoredPopoverClose,
} from '@portfolio/velista/ui';
import type { DrawnRowRef, RowNamesake } from '../basket-labels';

/** Numbers each popover, so two on a page never share an id. */
let namesakesCount = 0;

/**
 * The rows with the name of a row and another category (velista `0226`, targets 14
 * to 18): a dialog that points at the row's category button. A press on one asks the
 * page to go to it.
 *
 * Plain values in, a choice out (rule D1). Focus goes to the first row when it
 * opens. Escape and the back gesture give it back to the button; a choice leaves it
 * to the page, which moves it to the row it reaches.
 */
@Component({
  selector: 'lib-row-namesakes',
  imports: [AnchoredPopover, RokuTranslatorPipe],
  templateUrl: './row-namesakes.html',
  styleUrl: './row-namesakes.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RowNamesakes {
  private readonly _host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly _injector = inject(Injector);

  readonly open = input(false);

  /** The category button, which it is held under and gives focus back to. */
  readonly origin = input.required<HTMLElement>();

  /** The mark inside the button, which the pointer aims at. */
  readonly mark = input<Element | null>(null);

  readonly namesakes = input.required<readonly RowNamesake[]>();

  /** The drawn row that was pressed. */
  readonly chosen = output<DrawnRowRef>();

  /** It wants to close with no choice, and why. */
  readonly closed = output<AnchoredPopoverClose>();

  protected readonly id = `row-namesakes-${++namesakesCount}`;
  protected readonly titleId = `${this.id}-title`;

  constructor() {
    // A native back press closes it, as Escape does (velista `0166`).
    handleBackWhile(this.open, () => this.close('escape'));

    effect(() => {
      if (!this.open()) {
        return;
      }
      untracked(() =>
        afterNextRender(() => this._first()?.focus({ preventScroll: true }), {
          injector: this._injector,
        })
      );
    });
  }

  protected close(reason: AnchoredPopoverClose): void {
    if (!this.open()) {
      return;
    }
    // A press outside lands where it was pressed, so focus goes back only when
    // nothing took it.
    const focused = this._host.nativeElement.ownerDocument.activeElement;
    if (
      reason === 'escape' ||
      focused?.closest(`[data-row-namesakes="${this.id}"]`)
    ) {
      this.origin().focus({ preventScroll: true });
    }
    this.closed.emit(reason);
  }

  protected onKey(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.close('escape');
    }
  }

  private _first(): HTMLElement | null {
    // The overlay is an inline popover in the top layer, found from the document.
    return this._host.nativeElement.ownerDocument.querySelector<HTMLElement>(
      `[data-row-namesakes="${this.id}"] button`
    );
  }
}
