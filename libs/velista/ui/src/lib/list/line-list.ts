import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import {
  basketMatchRange,
  type LineRowVm,
  type ListRowLayout,
  type QuantityStep,
} from '@portfolio/velista/models';
import { LineRow, type LineRowAction } from './line-row';

/**
 * The lines, in order.
 *
 * ## No live region here
 *
 * The page that draws these lists owns the one polite region they are spoken about
 * through (velista `0192`). A region per row would mean twelve competing regions on a
 * loaded list, and a region per list was removed together with its list in the render
 * that emptied it, so the sentence about the last row was never heard.
 *
 * ## Rows are tracked by id
 *
 * Including the client key an optimistic add carries until its response returns, which
 * is the whole reason that key exists. Tracking by index would rebuild every row below
 * an insert, losing the composer's focus mid run, and tracking by object identity would
 * rebuild a row on every reconciliation.
 */
@Component({
  selector: 'lib-line-list',
  imports: [LineRow],
  template: `
    <ul class="lines">
      @for (line of lines(); track line.id) {
        <li
          [attr.data-line-id]="line.id"
          [class.asked]="askedId() === line.id"
          [class.flash]="flashing() && askedId() === line.id"
          [class.marked]="markedId() === line.id"
          class="line"
        >
          <lib-line-row
            (act)="act.emit($event)"
            (chooseProduct)="chooseProduct.emit($event)"
            (dismiss)="dismiss.emit($event)"
            (opened)="opened.emit($event)"
            (pieceAsked)="pieceAsked.emit($event)"
            (quantityReeled)="quantityReeled.emit($event)"
            (quantityStepped)="quantityStepped.emit($event)"
            (reelOpened)="reelOpened.emit($event)"
            (retry)="retry.emit($event)"
            [asked]="askedId() === line.id"
            [clearing]="clearingIds().has(line.id)"
            [flashing]="flashing() && askedId() === line.id"
            [layout]="layout()"
            [line]="line"
            [match]="matchOf(line)"
            [pending]="pending().get(line.id) ?? null"
            [took]="tookIds().has(line.id)"
          />
          <!--
            Where the page's question about the extra already bought is held
            (velista 0207): the page lays this mark over the row's amount control,
            and the popover is inserted right after it. Beside the row and not in
            it, because the row is a button, whose content a screen reader does
            not see.
          -->
          <span aria-hidden="true" class="ask-anchor" data-ask-anchor></span>
        </li>
      }
    </ul>
  `,
  styleUrl: './line-list.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LineList {
  readonly lines = input.required<readonly LineRowVm[]>();

  /**
   * How every row is drawn, as the device chose (velista `0202`): the default view or
   * the compact view.
   */
  readonly layout = input<ListRowLayout>('default');

  /**
   * The line a link asked for, marked while somebody finds it (plan 0032, section 8).
   *
   * Presentation only, and briefly: it says "this is the one", not "this one is
   * different". The container decides which and for how long, because it is the thing
   * that read the URL; `data-line-id` on the row is how it then finds the element to
   * scroll to, which is a fact about the DOM that only this template can state.
   */
  readonly markedId = input<string | null>(null);

  /**
   * The lines an add just raised or met, whose quantity takes an amber edge while
   * they are set (velista `0170`, target 4; velista `0185`, decision E). The
   * container clears them, as it clears the mark.
   */
  readonly tookIds = input<ReadonlySet<string>>(new Set());

  /**
   * The amount of each line with an open run of presses (velista `0188`, decision H):
   * the page's `quantityRuns.pending()`. A row not in it draws its stored amount.
   */
  readonly pending = input<ReadonlyMap<string, number>>(new Map());

  /**
   * The lines whose trash was pressed and whose write to 0 has not answered yet
   * (velista `0199`): the page's `clearing()`. Their rows are drawn locked.
   */
  readonly clearingIds = input<ReadonlySet<string>>(new Set());

  /**
   * The line whose question about the extra already bought is open (velista `0207`),
   * and whether it is flashing. Only that row draws the layer the flash lights, and
   * only its item carries the colour the popover's hairline reads.
   */
  readonly askedId = input<string | null>(null);
  readonly flashing = input(false);

  /**
   * The search, folded, or the empty string (velista `0082`, section 6).
   *
   * Each row gets the range of its first match in its own name, worked out here with
   * the basket's `basketMatchRange` so both screens paint the same fragment.
   */
  readonly highlight = input('');

  protected matchOf(line: LineRowVm): { start: number; end: number } | null {
    return basketMatchRange(line.content, this.highlight());
  }

  /** A row was tapped, which opens its detail sheet. */
  readonly opened = output<string>();

  /**
   * Every step of a row's stepper (velista `0188`).
   *
   * Passed straight up. This component owns the **order** of the rows and nothing
   * about what is on one.
   */
  readonly quantityStepped = output<{ lineId: string; step: QuantityStep }>();

  /** The one step of a row's reel, in the compact view (velista `0203`), passed up. */
  readonly quantityReeled = output<{ lineId: string; step: QuantityStep }>();

  /** A row's reel went up or came down (velista `0207`), passed up. */
  readonly reelOpened = output<{ lineId: string; open: boolean }>();
  readonly act = output<{ action: LineRowAction; lineId: string }>();
  readonly retry = output<string>();
  readonly dismiss = output<string>();

  /** A row with no price asks what one piece weighs (velista `0227`), passed up. */
  readonly pieceAsked = output<string>();

  /** A row with no product asked to choose one (velista `0145`, section 5). */
  readonly chooseProduct = output<string>();
}
