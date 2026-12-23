import { estimateUnitFor, lineAmountProductOf } from './line-amount';
import {
  askAmount,
  servesAsk,
  type LineAsk,
  type LineMember,
} from './line-products';

/**
 * What a line's price with one product waits on (velista `0227`, section 3):
 *
 * - `amount`: it has one, which `lineAmount` answers.
 * - `needsEstimate`: the shopper can bring it back by saying what one piece
 *   weighs or holds. The line says nothing, or says it in the other unit.
 * - `never`: a weight against a volume, or no price for the product. No
 *   estimate helps.
 */
export type PricedBy = 'amount' | 'needsEstimate' | 'never';

/**
 * Why a line has no price with this product, or that it has one, so no template
 * derives the causes again. A product whose record is not known reads as
 * `never`: the caller says it is still loading before it asks.
 */
export function pricedBy(line: LineAsk, member: LineMember): PricedBy {
  const { product, offer } = member;
  if (product === null || offer === null) {
    return 'never';
  }
  const sized = lineAmountProductOf(product);
  if (askAmount(line, sized, offer) !== null) {
    return 'amount';
  }
  return offer.price !== null &&
    Number.isFinite(offer.price) &&
    estimateUnitFor(line.unit, sized) !== null &&
    !servesAsk(line, product)
    ? 'needsEstimate'
    : 'never';
}
