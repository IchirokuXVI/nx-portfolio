import { LINE_QUANTITY_MAX } from './limits';
import {
  estimateIn,
  lineAmountProductOf,
  packBridgeOf,
  wholePieces,
} from './line-amount';
import type { LineUnit, LineUnitProduct, PieceEstimate } from './line-unit';

/** A quantity said in another unit, and whether saying it took a guess. */
export interface ConvertedQuantity {
  /** An integer in the target unit, at most `LINE_QUANTITY_MAX`. */
  readonly quantity: number;
  /** False for the same unit, and for whole packs of a stated size. */
  readonly estimated: boolean;
}

/**
 * An amount of a product in one line unit, said in another, or null when
 * nothing converts (velista `0227`; backend `0299`, section 5.1).
 *
 * velista's mirror of `convertLineQuantity` in the contracts, kept by rule D4 as
 * its own copy. `line-convert.spec.ts` beside this file is the same table as
 * `libs/luna-shopper/contracts/src/lib/units/line-convert.spec.ts`. `LineMemory`
 * reads it to answer an add as the server does.
 *
 * Pieces become a weight or a volume by what one piece holds, and a weight or a
 * volume becomes the whole pieces it needs, rounded up. Grams and millilitres
 * never convert into each other.
 */
export function convertLineQuantity(
  quantity: number,
  from: LineUnit,
  to: LineUnit,
  product: LineUnitProduct,
  pieceEstimate: PieceEstimate | null
): ConvertedQuantity | null {
  if (!Number.isFinite(quantity) || quantity < 0) {
    return null;
  }
  if (from === to) {
    return { quantity: capped(quantity), estimated: false };
  }
  if (from === 'UNIT' && to !== 'UNIT') {
    const each = pieceAmountIn(to, product, pieceEstimate);
    return each === null
      ? null
      : {
          quantity: capped(Math.round(quantity * each.amount)),
          estimated: !each.exact,
        };
  }
  if (from !== 'UNIT' && to === 'UNIT') {
    const each = pieceAmountIn(from, product, pieceEstimate);
    return each === null
      ? null
      : {
          quantity: capped(wholePieces(quantity, each.amount)),
          estimated: true,
        };
  }
  return null;
}

/**
 * What one piece of the product weighs or holds in `unit`, or null when nothing
 * says: the catalog's own bridge first (backend `0299` F4), then the line's
 * estimate. `exact` only for a pack with a stated size.
 */
function pieceAmountIn(
  unit: PieceEstimate['unit'],
  product: LineUnitProduct,
  pieceEstimate: PieceEstimate | null
): { readonly amount: number; readonly exact: boolean } | null {
  const sized = lineAmountProductOf(product);
  const bridge = packBridgeOf(sized);
  if (bridge !== null && bridge.unit === unit) {
    return { amount: bridge.amount, exact: product.size !== null };
  }
  if (
    unit === 'GRAM' &&
    sized.kind === 'KILO_PIECE' &&
    product.approxWeight !== null
  ) {
    return { amount: product.approxWeight, exact: false };
  }
  const amount = estimateIn(pieceEstimate, unit);
  return amount === null ? null : { amount, exact: false };
}

function capped(quantity: number): number {
  return Math.min(quantity, LINE_QUANTITY_MAX);
}
