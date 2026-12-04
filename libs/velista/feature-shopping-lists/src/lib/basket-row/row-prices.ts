import { NgTemplateOutlet } from '@angular/common';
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
import type { PriceWords } from '@portfolio/velista/models';
import { handleBackWhile } from '@portfolio/velista/platform';
import {
  AnchoredPopover,
  ChainLogo,
  type AnchoredPopoverClose,
  type ChainLogoView,
} from '@portfolio/velista/ui';

/** One chain in the prices popover of a basket row (velista `0211`, target 7). */
export interface RowPriceOption {
  readonly supermarketId: string;
  /** The chain's name in the reader's language. */
  readonly name: string;
  readonly logo: ChainLogoView;
  /** The price of one pack, or null for a chain that lists it with no price. */
  readonly price: PriceWords | null;
  /** The price per kilo or litre under the name, or null. */
  readonly unitPrice: PriceWords | null;
  /** "€5.90 for 2" under the price, only when the amount is more than one. */
  readonly total: string | null;
  /** The chain every line of the row prefers. */
  readonly selected: boolean;
  /** The lowest price, marked only when the prices differ. */
  readonly cheapest: boolean;
}

/** Numbers each popover, so two on a page never share an id. */
let pricesCount = 0;

/**
 * The prices of a row's product at each chain of the profile (velista `0211`,
 * target state 7): a dialog under the price line, in the choice frame of
 * {@link AnchoredPopover}, without hairlines and without a tick column.
 *
 * **A choice** when every entry of the row may choose its chain: a radio group,
 * where a press on a chain chooses it for every line and a press on the chosen
 * one clears it, with one line under it about who sees the choice. **A plain
 * list** otherwise, read and not pressed, with no line about why (the owner's
 * D1).
 *
 * Plain values in, a choice out (rule D1). Focus goes to the chosen row, or the
 * first, in the choice, and to the dialog itself in the plain list; a choice,
 * Escape and the back gesture give it back to the price line.
 */
@Component({
  selector: 'lib-row-prices',
  imports: [AnchoredPopover, ChainLogo, NgTemplateOutlet, RokuTranslatorPipe],
  templateUrl: './row-prices.html',
  styleUrl: './row-prices.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RowPrices {
  private readonly _host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly _injector = inject(Injector);

  /** Whether it is on screen. */
  readonly open = input(false);

  /** The price line, which it is held under and gives focus back to. */
  readonly origin = input.required<HTMLElement>();

  /** One row per chain that lists the product, cheapest first. */
  readonly options = input.required<readonly RowPriceOption[]>();

  /** Whether a press chooses, or the rows are only read. */
  readonly choosable = input(false);

  /** "Everyone on Weekly shop sees your choice", under the choice. */
  readonly everyone = input('');

  /** A chain was chosen, or null when the chosen one was pressed again. */
  readonly chosen = output<string | null>();

  /** It wants to close with no choice, and why. */
  readonly closed = output<AnchoredPopoverClose>();

  protected readonly id = `row-prices-${++pricesCount}`;
  protected readonly titleId = `${this.id}-title`;

  constructor() {
    // A native back press closes it, as Escape does (velista `0166`).
    handleBackWhile(this.open, () => this.close('escape'));

    effect(() => {
      if (!this.open()) {
        return;
      }
      untracked(() =>
        afterNextRender(() => this._focusFirst(), {
          injector: this._injector,
        })
      );
    });
  }

  protected choose(option: RowPriceOption): void {
    this.origin().focus();
    this.chosen.emit(option.selected ? null : option.supermarketId);
  }

  protected close(reason: AnchoredPopoverClose): void {
    if (!this.open()) {
      return;
    }
    // A press outside lands where it was pressed, so focus stays with it.
    if (reason === 'escape') {
      this.origin().focus();
    }
    this.closed.emit(reason);
  }

  /** The tab stop of a radio: the chosen row, or the first when none is. */
  protected isTabStop(option: RowPriceOption, index: number): boolean {
    const options = this.options();
    return options.some((each) => each.selected)
      ? option.selected
      : index === 0;
  }

  /**
   * Up and Down move between the rows, Home and End go to the ends, and Escape
   * closes it here and goes no further. Enter and Space press the focused row, as
   * a button does.
   */
  protected onKey(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.close('escape');
      return;
    }
    if (!this.choosable()) {
      return;
    }
    const ids = this.options().map((option) => option.supermarketId);
    const focused = (event.target as HTMLElement).dataset['chain'];
    const at = ids.findIndex((id) => id === focused);
    let next: string | undefined;
    if (event.key === 'Home') {
      next = ids[0];
    } else if (event.key === 'End') {
      next = ids[ids.length - 1];
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      next = ids[(at + 1 + ids.length) % ids.length];
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      next = ids[(at - 1 + ids.length) % ids.length];
    }
    if (next !== undefined) {
      event.preventDefault();
      this._find(`[data-chain="${next}"]`)?.focus();
    }
  }

  private _focusFirst(): void {
    if (!this.choosable()) {
      this._find('')?.focus();
      return;
    }
    const options = this.options();
    const target =
      options.find((option) => option.selected) ?? options[0] ?? null;
    if (target !== null) {
      this._find(`[data-chain="${target.supermarketId}"]`)?.focus();
    }
  }

  private _find(inner: string): HTMLElement | null {
    // The overlay is an inline popover in the top layer, found from the document.
    return this._host.nativeElement.ownerDocument.querySelector<HTMLElement>(
      `[data-row-prices="${this.id}"] ${inner}`.trim()
    );
  }
}
