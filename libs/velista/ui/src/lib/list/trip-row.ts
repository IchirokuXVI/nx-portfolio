import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import {
  RokuLocaleStore,
  RokuTranslatorPipe,
} from '@portfolio/localization/rokutranslator-angular';
import type { TripRowVm } from '@portfolio/velista/models';
import { formatAmount } from '@portfolio/velista/platform';
import { CheckIcon, XCircleIcon } from '../icons/icons';

/**
 * One line as one trip left it (velista `0088`, section 5). **Read only.**
 *
 * A trip row is a fact about a trip, so its numbers never follow the line: the one
 * place the live quantity changes is To buy. Where a line row carries its stepper, this
 * carries what the trip bought and what it asked for on one line, "3 / 6", with the
 * amount bought in bold (velista `0220`). Both numbers are always there: an amount
 * nobody recorded draws 0, and a 0 draws with no unit. A live trip follows the same
 * rule (`0220` D2), so a row never changes its meaning on the day its trip ends.
 *
 * The row is a button, because a tap opens the line detail sheet exactly as a line row
 * does. Its name is the line, then the outcome, then the numbers in words (section 10).
 */
@Component({
  selector: 'lib-trip-row',
  imports: [RokuTranslatorPipe, CheckIcon, XCircleIcon],
  template: `
    @let vm = row();
    <button
      (click)="opened.emit(vm.lineId)"
      [attr.aria-label]="
        vm.content +
        ', ' +
        (markKey() | rokuT: markArgs()) +
        ', ' +
        ('list.trips.row.amounts' | rokuT: numbersArgs())
      "
      [attr.data-line-id]="vm.lineId"
      [class.quiet]="vm.quiet"
      class="row"
      type="button"
    >
      <span class="body">
        <span class="content">{{ vm.content }}</span>
        <span aria-hidden="true" class="marks">
          <span [class]="'mark mark-' + vm.mark">
            @switch (vm.mark) {
              @case ('bought') {
                <lib-check-icon class="glyph" />
              }
              @case ('partly') {
                <lib-check-icon class="glyph" />
              }
              @case ('notAvailable') {
                <lib-x-circle-icon class="glyph" />
              }
              @case ('claimed') {
                <span class="dot"></span>
              }
            }
            {{ markKey() | rokuT: markArgs() }}
          </span>
        </span>
      </span>

      @let numbers = numbersArgs();
      <span aria-hidden="true" class="tally">
        <span class="bought">{{ numbers.bought }}</span>
        <span class="asked"
          ><span class="slash">/</span> {{ numbers.asked }}</span
        >
      </span>
    </button>
  `,
  styleUrl: './trip-row.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TripRow {
  readonly row = input.required<TripRowVm>();

  /** A tap, which opens the line detail sheet. */
  readonly opened = output<string>();

  /** The outcome's words. A session purchase names its buyer when one is known. */
  protected readonly markKey = computed(() => {
    const row = this.row();
    switch (row.mark) {
      case 'bought':
        return row.buyer === null
          ? 'line.indicator.bought'
          : 'list.trips.row.boughtBy';
      case 'partly':
        // A session row bought in part names its buyer too, since backend `0295`
        // serves the amount a session asked for (velista `0222`).
        return row.buyer === null
          ? 'list.trips.row.partly'
          : 'list.trips.row.partlyBy';
      case 'notAvailable':
        return 'list.trips.row.notAvailable';
      case 'claimed':
        return row.claimedBy === null
          ? 'line.indicator.claimed'
          : 'line.indicator.claimedBy';
      case 'notBought':
        return 'list.trips.row.notBought';
    }
  });

  protected readonly markArgs = computed(() => {
    const row = this.row();
    return { name: (row.mark === 'claimed' ? row.claimedBy : row.buyer) ?? '' };
  });

  /**
   * What the trip bought and what it asked for, in the line's unit: "850 g" and
   * "1 kg" (velista `0182`). A session row's `asked` is null, no amount recorded,
   * and draws 0 like an ask of 0. What the trip left is not drawn (`0220`).
   */
  protected readonly numbersArgs = computed(() => {
    const row = this.row();
    return {
      bought: this._words(row.bought),
      asked: this._words(row.asked ?? 0),
    };
  });

  private readonly _localeStore = inject(RokuLocaleStore, { optional: true });

  /** An amount in the line's unit, and a 0 with no unit: "0", never "0 g". */
  private _words(quantity: number): string {
    const locale = this._localeStore?.locale() ?? 'en';
    return formatAmount(
      quantity,
      quantity === 0 ? 'UNIT' : (this.row().unit ?? 'UNIT'),
      locale
    );
  }
}
