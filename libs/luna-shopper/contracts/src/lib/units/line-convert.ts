import { LINE_QUANTITY_MAX } from '../messages/list.messages';
import { estimateIn, wholePieces, type PieceEstimate } from './line-amount';
import {
  packBridgeOf,
  productKindOf,
  type LineUnit,
  type ProductSizing,
} from './line-unit';

/** A quantity said in another unit, and whether saying it took a guess. */
export interface ConvertedQuantity {
  /** An integer in the target unit, at most `LINE_QUANTITY_MAX`. */
  quantity: number;
  /** False for the same unit, and for whole packs of a stated size. */
  estimated: boolean;
}

/**
 * What one piece of the product weighs or holds in `unit`, or null when nothing
 * says (plan 0299, section 5.1). The catalog's own bridge first (F4), then the
 * line's estimate. `exact` only for a pack with a stated size.
 */
export function pieceAmountIn(
  unit: PieceEstimate['unit'],
  product: ProductSizing,
  estimate: PieceEstimate | null
): { amount: number; exact: boolean } | null {
  const bridge = packBridgeOf(product);
  if (bridge !== null && bridge.unit === unit) {
    return { amount: bridge.amount, exact: product.unitSize !== null };
  }
  if (
    unit === 'GRAM' &&
    productKindOf(product) === 'KILO_PIECE' &&
    product.approxWeight !== null
  ) {
    return { amount: product.approxWeight, exact: false };
  }
  const amount = estimateIn(estimate, unit);
  return amount === null ? null : { amount, exact: false };
}

/**
 * An amount of a product in one line unit, said in another (plan 0299 E5), or
 * null when nothing converts.
 *
 * Pieces become a weight or a volume by what one piece holds, and a weight or a
 * volume becomes the whole pieces it needs, rounded up. Grams and millilitres
 * never convert into each other. The result is an integer, capped at
 * `LINE_QUANTITY_MAX` as every sum of a line is.
 */
export function convertLineQuantity(
  quantity: number,
  from: LineUnit,
  to: LineUnit,
  product: ProductSizing,
  estimate: PieceEstimate | null
): ConvertedQuantity | null {
  if (!Number.isFinite(quantity) || quantity < 0) {
    return null;
  }
  if (from === to) {
    return { quantity: capped(quantity), estimated: false };
  }
  if (from === 'UNIT' && to !== 'UNIT') {
    const each = pieceAmountIn(to, product, estimate);
    return each === null
      ? null
      : {
          quantity: capped(Math.round(quantity * each.amount)),
          estimated: !each.exact,
        };
  }
  if (from !== 'UNIT' && to === 'UNIT') {
    const each = pieceAmountIn(from, product, estimate);
    return each === null
      ? null
      : {
          quantity: capped(wholePieces(quantity, each.amount)),
          estimated: true,
        };
  }
  return null;
}

function capped(quantity: number): number {
  return Math.min(quantity, LINE_QUANTITY_MAX);
}
