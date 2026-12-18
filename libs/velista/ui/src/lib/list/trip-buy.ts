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
import type { TripBuyAddVm, TripBuySheetVm } from '@portfolio/velista/models';
import { formatAmount } from '@portfolio/velista/platform';
import { CheckIcon, MinusIcon, PersonIcon } from '../icons/icons';
import { ChainLogo } from '../shops/chain-logo';
import { ProductPicture } from './product-picture';
import { QuantityStepper } from './quantity-stepper';

/**
 * What one trip did to one line (velista `0222`): the day, the photo and the price of
 * what was bought, and the story of how much was asked for and who bought it.
 *
 * Presentational: every word arrives translated in {@link vm}, and the two presses
 * leave as outputs. "Ver la línea" sits alone at the end of the top line, with
 * nothing pressable within 100 px of it but the photo (target 18), so a thumb that
 * misses it lands on nothing.
 *
 * The avatar, the logo and the photo are hidden from a screen reader: the words say
 * who and where (target 10). The mark of a step is never the only sign either: the
 * words say bought or not found (target 9).
 */
@Component({
  selector: 'lib-trip-buy',
  imports: [
    CheckIcon,
    ChainLogo,
    MinusIcon,
    PersonIcon,
    ProductPicture,
    RokuTranslatorPipe,
  ],
  template: `
    <div class="top">
      <p class="date">{{ vm().date }}</p>
      <button (click)="lineOpened.emit()" class="see" type="button">
        {{ 'list.tripBuy.seeLine' | rokuT }}
      </button>
    </div>

    <div class="head">
      @if (vm().state === 'loading') {
        <span aria-hidden="true" class="picture-placeholder"></span>
      } @else {
        <lib-product-picture
          [imageUrl]="vm().head?.imageUrl ?? null"
          [zoom]="vm().head?.imageUrl ? vm().name : null"
          class="picture"
          loading="eager"
        />
      }
      <div class="title">
        <h2 [id]="titleId()" class="name">{{ vm().name }}</h2>
        @if (vm().head?.product; as product) {
          <p class="product">{{ product }}</p>
        }
        @if (vm().head?.price; as price) {
          <p class="price">
            @if (price.total; as total) {
              <span class="total">{{ total }}</span>
            }
            @if (price.note; as note) {
              <span
                [attr.aria-hidden]="price.spokenNote ? 'true' : null"
                class="note"
                >{{ note }}</span
              >
            }
            @if (price.spokenNote; as spoken) {
              <span class="visually-hidden">{{ spoken }}</span>
            }
          </p>
        }
      </div>
    </div>

    @switch (vm().state) {
      @case ('loading') {
        <div aria-hidden="true" class="story-placeholder">
          @for (step of placeholderSteps; track step) {
            <span class="placeholder-step">
              <span class="placeholder-avatar"></span>
              <span class="placeholder-words"></span>
            </span>
          }
        </div>
      }
      @case ('failed') {
        <div class="failed">
          <p class="failed-words">{{ 'list.tripBuy.failed' | rokuT }}</p>
          <button (click)="retried.emit()" class="retry" type="button">
            {{ 'list.tripBuy.retry' | rokuT }}
          </button>
        </div>
      }
      @default {
        @if (vm().story; as story) {
          @if (story.more; as more) {
            <p class="more">{{ more }}</p>
          }
          <ol class="story">
            @for (step of story.steps; track step.id) {
              <li [class.is-closing]="step.person === null" class="step">
                @if (step.person; as person) {
                  <span aria-hidden="true" class="avatar">
                    @if (person.initial; as initial) {
                      {{ initial }}
                    } @else {
                      <lib-person-icon class="avatar-glyph" />
                    }
                    @if (step.mark === 'bought') {
                      <span class="mark is-bought"><lib-check-icon /></span>
                    } @else if (step.mark === 'none') {
                      <span class="mark is-none"><lib-minus-icon /></span>
                    }
                  </span>
                }
                <div class="body">
                  <p class="words">{{ step.words }}</p>
                  @if (step.under; as under) {
                    <p class="under">{{ under }}</p>
                  }
                  @if (step.shop; as shop) {
                    <p class="shop">
                      <lib-chain-logo
                        [logo]="{
                          logoUrl: shop.logoUrl,
                          name: shop.chain,
                          store: false,
                        }"
                        size="2xs"
                      />
                      <span>{{ shop.text }}</span>
                    </p>
                  }
                </div>
                @if (step.when; as when) {
                  <time [attr.datetime]="step.at" class="when">{{ when }}</time>
                }
              </li>
            }
          </ol>
        }
      }
    }
  `,
  styleUrl: './trip-buy.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TripBuy {
  readonly vm = input.required<TripBuySheetVm>();
  /** The id of the name, which labels the sheet. */
  readonly titleId = input('trip-buy-title');

  /** "Ver la línea" was pressed. */
  readonly lineOpened = output<void>();
  /** "Reintentar" was pressed after a failed read. */
  readonly retried = output<void>();

  /** Two steps in the shape of the story while it loads (target 11). */
  protected readonly placeholderSteps = [0, 1];
}

/**
 * The bottom of the sheet of an old buy (velista `0222`, targets 12 to 15): how many
 * the list asks for now, the stepper and one solid button that puts the amount back.
 *
 * The stepper floors at one step and draws no bin: nothing here is removed. It writes
 * nothing; the amount leaves only with the press. After the press the button says
 * "Añadido" with a check until the sheet is gone.
 */
@Component({
  selector: 'lib-trip-buy-add',
  imports: [CheckIcon, QuantityStepper, RokuTranslatorPipe],
  template: `
    @if (vm().onList > 0) {
      <p class="on-list">
        {{ 'list.tripBuy.onList' | rokuT: { amount: onListWords() } }}
      </p>
    }
    <div class="row">
      <lib-quantity-stepper
        (valueChange)="amountChange.emit($event)"
        [disabled]="locked()"
        [min]="vm().min"
        [name]="vm().name"
        [step]="vm().step"
        [trashAtZero]="false"
        [typedMin]="vm().min"
        [unit]="vm().unit"
        [value]="vm().amount"
        class="stepper"
        variant="sheet"
      />
      <button
        (click)="pressed()"
        [attr.aria-busy]="vm().waiting ? 'true' : null"
        [attr.aria-disabled]="locked() || vm().waiting ? 'true' : null"
        [attr.aria-label]="
          vm().added ? null : (labelKey() | rokuT: { amount: amountWords() })
        "
        [class.is-added]="vm().added"
        class="add"
        type="button"
      >
        @if (vm().added) {
          <lib-check-icon class="add-glyph" />
          {{ 'list.tripBuy.added' | rokuT }}
        } @else if (vm().onList > 0) {
          {{ 'list.tripBuy.addMore' | rokuT: { amount: amountWords() } }}
        } @else {
          {{ 'list.tripBuy.add' | rokuT }}
        }
      </button>
    </div>
  `,
  styleUrl: './trip-buy-add.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TripBuyAdd {
  readonly vm = input.required<TripBuyAddVm>();
  /** From the first press until the sheet is gone, nothing answers (target 16). */
  readonly locked = input(false);

  readonly amountChange = output<number>();
  /** The button was pressed with the amount the stepper shows. */
  readonly added = output<number>();

  private readonly _localeStore = inject(RokuLocaleStore, { optional: true });
  private readonly _locale = computed(
    () => this._localeStore?.locale() ?? 'en'
  );

  protected readonly amountWords = computed(() =>
    formatAmount(this.vm().amount, this.vm().unit, this._locale())
  );

  /** "Añadir 3 a la lista", or "Añadir 3 más" when the line asks for some now. */
  protected readonly labelKey = computed(() =>
    this.vm().onList > 0 ? 'list.tripBuy.addMore' : 'list.tripBuy.addLabel'
  );

  protected readonly onListWords = computed(() =>
    formatAmount(this.vm().onList, this.vm().unit, this._locale())
  );

  protected pressed(): void {
    if (this.locked() || this.vm().added || this.vm().waiting) {
      return;
    }
    this.added.emit(this.vm().amount);
  }
}
