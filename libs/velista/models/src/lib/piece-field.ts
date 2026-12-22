import {
  estimateIn,
  estimateUnitFor,
  lineAmount,
  lineAmountProductOf,
  type LineAmount,
} from './line-amount';
import {
  askAmount,
  askingParts,
  type LineAsk,
  type LineMember,
  type LineProductPrice,
} from './line-products';
import {
  isMeasured,
  LINE_UNIT_FALLBACK,
  type LineUnit,
  type LineUnitProductRead,
  type PieceEstimate,
} from './line-unit';
import { pricedBy } from './priced-by';

/**
 * What a line asks its shopper about one piece (velista `0227`, section 4): a
 * weight or a volume, and of what. A line that counts pieces asks about one
 * piece, and a line in weight or volume asks about one pack, because there the
 * product is the one that is counted.
 */
export interface PieceQuestion {
  readonly unit: PieceEstimate['unit'];
  readonly of: 'piece' | 'pack';
}

/** The field where the shopper states what one piece weighs or holds. */
export interface PieceField extends PieceQuestion {
  /** The estimate held, in {@link unit}, or 0 for none. */
  readonly value: number;
  /**
   * What the line costs with the product the field is about: an amount, or null
   * while the line has none.
   */
  readonly amount: LineAmount | null;
  /** The currency of {@link amount}. */
  readonly currency: string | null;
  /** True when the field says "No price": the line needs the estimate. */
  readonly noPrice: boolean;
}

/** {@link PieceField} as a view draws it, with its price in words. */
export interface PieceFieldVm extends PieceQuestion {
  readonly value: number;
  /** "≈ 3,73 €", or null for none. */
  readonly price: string | null;
  readonly noPrice: boolean;
}

/**
 * The question of a line for one product, or null when an estimate would change
 * nothing: the line has its amount, or no weight can help ({@link pricedBy}).
 */
export function pieceQuestionOf(
  line: LineAsk,
  member: LineMember
): PieceQuestion | null {
  if (member.product === null || pricedBy(line, member) !== 'needsEstimate') {
    return null;
  }
  const unit = estimateUnitFor(line.unit, lineAmountProductOf(member.product));
  return unit === null ? null : { unit, of: countedBy(line.unit) };
}

/**
 * The estimate that prices this product for the line, or null: the catalog prices it,
 * nothing does, or the lines of a shopping list row say different things. The
 * catalog's figure always wins ({@link estimateUnitFor}).
 */
export function pricedByEstimate(
  line: LineAsk,
  product: NonNullable<LineMember['product']>
): PieceEstimate | null {
  const unit = estimateUnitFor(line.unit, lineAmountProductOf(product));
  if (unit === null) {
    return null;
  }
  const [first, ...rest] = askingParts(line).map((part) => part.pieceEstimate);
  const amount = estimateIn(first, unit);
  return amount !== null &&
    rest.every((estimate) => estimateIn(estimate, unit) === amount)
    ? { amount, unit }
    : null;
}

/**
 * What one piece costs at the shopper's own estimate, in cents, or null when no
 * estimate prices a count: 125 g of a product at 9,95 € the kilo is 1,24 €.
 *
 * The lines of a shopping list row can say different weights. One piece is then what
 * a piece of the row costs on average, which its "≈" already allows for.
 */
export function estimatedPiecePrice(
  line: LineAsk,
  member: LineMember
): number | null {
  const { product, offer } = member;
  if (line.unit !== 'UNIT' || product === null || offer === null) {
    return null;
  }
  const sized = lineAmountProductOf(product);
  if (estimateUnitFor(line.unit, sized) === null) {
    return null;
  }
  const same = pricedByEstimate(line, product);
  if (same !== null) {
    return lineAmount(1, line.unit, sized, offer, same)?.cents ?? null;
  }
  const amount = askAmount(line, sized, offer);
  return amount === null || line.quantity <= 0
    ? null
    : Math.round(amount.cents / line.quantity);
}

/** One product of a line, with what the line costs with it. */
export interface PieceFieldCard extends Pick<
  LineProductPrice,
  'itemId' | 'amount'
> {
  readonly offer:
    | (NonNullable<LineMember['offer']> & { readonly currency: string | null })
    | null;
}

/**
 * The field of a line over its cards in the order the page draws them, or null
 * for no field (section 4). It is drawn while a product of the line needs an
 * estimate, and while the line holds one, so a person can always clear it.
 *
 * **Grams win** when one product is sold by the kilo and another by the litre:
 * a line has one estimate, and the weight is the figure a scale gives.
 *
 * The price beside it is of the first product the estimate is for, not of the
 * first card, which can be a pack that never needed one.
 */
export function pieceFieldOf(
  line: LineAsk,
  cards: readonly PieceFieldCard[],
  productOf: (itemId: string) => LineUnitProductRead
): PieceField | null {
  const ask: LineAsk = { ...line, unit: line.unit ?? LINE_UNIT_FALLBACK };
  const held = ask.pieceEstimate ?? null;
  const members = cards.map((card) => ({
    card,
    member: {
      product: productOf(card.itemId) ?? null,
      offer: card.offer,
    } satisfies LineMember,
  }));
  if (
    held === null &&
    !members.some(({ member }) => pieceQuestionOf(ask, member) !== null)
  ) {
    return null;
  }
  // Every product an estimate could price, and not only the ones still waiting,
  // so the field keeps its unit once the estimate is in.
  const units = members.map(({ member }) =>
    member.product === null || member.offer === null
      ? null
      : estimateUnitFor(ask.unit, lineAmountProductOf(member.product))
  );
  const unit = units.includes('GRAM')
    ? 'GRAM'
    : (units.find((needed) => needed !== null) ?? held?.unit);
  if (unit === undefined) {
    return null;
  }
  const about = members[Math.max(0, units.indexOf(unit))];
  return {
    unit,
    of: countedBy(ask.unit),
    value: estimateIn(held, unit) ?? 0,
    amount: ask.quantity > 0 ? (about?.card.amount ?? null) : null,
    currency: about?.card.offer?.currency ?? null,
    noPrice: about === undefined || pricedBy(ask, about.member) !== 'amount',
  };
}

/**
 * The field as the stepper draws it, which can be ahead of the stored line while a
 * step waits for its write.
 *
 * **The stored line decides whether there is a field and in which unit**: a value on
 * its way to 0 must not take the field from under a finger, and an estimate no
 * product reads has its field only because the line holds it. The drawn value moves
 * the number and the price alone.
 *
 * @param stored {@link pieceFieldOf} of the line as it is held.
 * @param held The estimate the line holds.
 * @param drawn What the stepper shows, or null for the stored value.
 * @param liveOf {@link pieceFieldOf} of the line with this estimate in place of its own.
 */
export function drawnPieceField(
  stored: PieceField | null,
  held: PieceEstimate | null,
  drawn: number | null,
  liveOf: (estimate: PieceEstimate | null) => PieceField | null
): PieceField | null {
  if (stored === null) {
    return null;
  }
  const value = drawn ?? stored.value;
  const { unit } = stored;
  const live = liveOf(
    value === stored.value ? held : value > 0 ? { amount: value, unit } : null
  );
  return {
    ...(live ?? { ...stored, amount: null, noPrice: false }),
    unit,
    value,
  };
}

function countedBy(unit: LineUnit): PieceQuestion['of'] {
  return isMeasured(unit) ? 'pack' : 'piece';
}
