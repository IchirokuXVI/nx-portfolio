import {
  estimateIn,
  lineAmountOf,
  type LineAmountOffer,
  type PieceEstimate,
} from './line-amount';
import {
  packBridgeOf,
  productKindOf,
  type LineUnit,
  type ProductSizing,
} from './line-unit';

/** What {@link linePaidOf} answers. */
export interface PaidOne {
  /** The price of one, in currency units. */
  price: number;
  /** The base units of the settle's unit that one buys (plan 0259). */
  paidFor: number;
  /** Whether one comes whole, so the quantity is rounded up to it (M4). */
  whole: boolean;
  /** Whether the price of one is itself an estimate (M3). */
  estimated: boolean;
}

/**
 * What a settle records as paid under this offer (plan 0259, section 2.1):
 * the price of one, in currency units; `paidFor`, the base units of the
 * settle's unit that one buys; `whole`, whether that one comes whole, so the
 * quantity is rounded up to it ({@link wholeQuantityOf}); and `estimated`,
 * whether the price of one is itself an estimate. Null when nothing can be
 * recorded.
 *
 * - `UNIT`: one piece or pack, `paidFor` 1, never whole. A kilo piece records
 *   its `piecePrice` and is estimated; a pack records its `price` and is
 *   exact. A product sold by the kilo or the litre records what the line says
 *   one piece weighs or holds of it, rounded to the cent and estimated, and
 *   nothing when the line says nothing or says it in the other unit (plan 0299,
 *   section 4). **The price of a kilo is never written as the price of a
 *   piece**, so a kilo piece with no piece price records nothing either.
 * - A loose product on its own unit (`GRAM` by the kilo, `MILLILITER` by the
 *   litre): the price of a kilo or a litre, `paidFor` 1000, not whole,
 *   estimated, because the scale decides.
 * - A kilo piece on a `GRAM` line: its `piecePrice`, `paidFor` its weight,
 *   whole, estimated. With no piece price it is read as loose, at the price of
 *   a kilo.
 * - A pack that serves the unit: its `price`, `paidFor` the pack's size,
 *   whole and exact, because the till charged whole packs (O3). A piece priced
 *   as one with a weight is whole too, and estimated, because the weight is
 *   approximate.
 * - A pack that says nothing in the unit, on a line that says what one holds:
 *   its `price`, `paidFor` that estimate, whole and estimated (plan 0299).
 * - Anything else: null.
 *
 * Framework free, because two services ask it: the gateway for a settle, and
 * core for a buy whose line it alone can name (plan 0299).
 *
 * Spent is then `price × quantity / paidFor` for every row, so 1 kg of 750 g
 * packs at 1,39 €, rounded to 1500 g, reads 2,78 €: what the till charged.
 */
export function linePaidOf(
  sizing: ProductSizing,
  offer: LineAmountOffer | null | undefined,
  unit: LineUnit,
  estimate: PieceEstimate | null = null
): PaidOne | null {
  if (!offer) {
    return null;
  }
  const kind = productKindOf(sizing);
  if (unit === 'UNIT') {
    if (kind === 'KILO_PIECE') {
      return paidOne(offer.piecePrice, 1, false, true);
    }
    if (kind === 'PACK') {
      return paidOne(offer.price, 1, false, false);
    }
    // The amount of one piece, by the one rule the page draws with, so the
    // price recorded is the price shown to the cent.
    const piece = lineAmountOf(1, 'UNIT', { kind, ...sizing }, offer, estimate);
    return piece === null ? null : paidOne(piece.cents / 100, 1, false, true);
  }
  if (unit === 'GRAM' && kind === 'KILO_PIECE') {
    const weight = wholeAmountOf(sizing.approxWeight);
    const piecePrice = offer.piecePrice;
    if (weight !== null && piecePrice !== null) {
      return paidOne(piecePrice, weight, true, true);
    }
    return paidOne(offer.price, 1000, false, true);
  }
  if (
    (unit === 'GRAM' && kind === 'BY_THE_KILO') ||
    (unit === 'MILLILITER' && kind === 'BY_THE_LITRE')
  ) {
    return paidOne(offer.price, 1000, false, true);
  }
  if (kind === 'PACK') {
    const bridge = packBridgeOf(sizing);
    const size = bridge === null ? null : wholeAmountOf(bridge.amount);
    if (bridge !== null && bridge.unit === unit && size !== null) {
      // A sized pack is exact. A piece priced as one is served by its weight,
      // which is approximate.
      return paidOne(offer.price, size, true, sizing.unitSize === null);
    }
    const each = estimateIn(estimate, unit);
    if (each !== null) {
      return paidOne(offer.price, each, true, true);
    }
  }
  return null;
}

/**
 * The whole packs a quantity needs when what served it comes whole (plan 0259
 * O2 and M4). No paid, or one that is not whole: the quantity as sent. Whole:
 * rounded up to the next multiple of `paidFor`, so a 1000 g ask of 750 g
 * packs is 1500 g. The small tolerance keeps an exact multiple from being
 * pushed one pack up by floating point.
 */
export function wholeQuantityOf(
  quantity: number,
  paid: Pick<PaidOne, 'paidFor' | 'whole'> | null | undefined
): number {
  if (!paid || !paid.whole || paid.paidFor <= 0) {
    return quantity;
  }
  return Math.ceil(quantity / paid.paidFor - 1e-9) * paid.paidFor;
}

/** A size or weight as a whole number of base units, or null when it has none. */
function wholeAmountOf(amount: number | null): number | null {
  if (amount === null || !Number.isFinite(amount)) {
    return null;
  }
  const whole = Math.round(amount);
  return whole > 0 ? whole : null;
}

function paidOne(
  price: number | null,
  paidFor: number,
  whole: boolean,
  estimated: boolean
): PaidOne | null {
  return price === null || !Number.isFinite(price)
    ? null
    : { price, paidFor, whole, estimated };
}
