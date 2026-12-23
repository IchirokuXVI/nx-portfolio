import type {
  PieceField,
  PieceFieldVm,
  PieceQuestion,
} from '@portfolio/velista/models';
import { formatMoney } from '@portfolio/velista/platform';
import type { SizeTranslate } from './product-size';

/**
 * The key of the words about one piece (velista `0227`, section 4): the question a
 * row asks, or the label of the field that answers it. Weight and volume are
 * different verbs, and a pack is named, because "each one weighs" beside a box of
 * twelve eggs reads as one egg.
 */
export function pieceKey(
  form: 'question' | 'label',
  about: PieceQuestion
): string {
  return `line.estimate.${form}.${about.of}.${about.unit}`;
}

/** The field with its price in words: "≈ 3,73 €", or none. */
export function pieceFieldVm(
  field: PieceField,
  locale: string,
  translate: SizeTranslate
): PieceFieldVm {
  const { amount } = field;
  const price =
    amount === null
      ? null
      : formatMoney(amount.cents / 100, field.currency, locale);
  return {
    unit: field.unit,
    of: field.of,
    value: field.value,
    noPrice: field.noPrice,
    price:
      price !== null && amount?.estimated
        ? translate('line.estimate.about', { price })
        : price,
  };
}
