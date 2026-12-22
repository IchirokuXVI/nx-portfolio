import {
  isLineUnit,
  type BasketLinePick,
} from '@portfolio/luna-shopper/contracts';
import {
  effectiveCategories,
  NO_PICKS,
  productOf,
  rowKeyOf,
  type BasketPicks,
  type CategoryOf,
  type KeyedLine,
} from './line-dedup';

/**
 * The key of every line one read knows about (plan 0201, section 2).
 *
 * A row is the group of lines that count as one product, and what a line
 * counts as needs its products, its favourite, its purchases in the trip and,
 * for a full read, the pick of the gateway. The read works that out once for
 * each line and every later question asks here: the grouping, the marks, the
 * removed rows and the changes view. So two of them cannot put one line in two
 * rows inside one request.
 *
 * It holds the lines that are covered and the lines that left the coverage
 * alike. A line that left is keyed with no purchases, so it counts as its
 * favourite or its first product.
 *
 * **The covered lines come first, all in one call** ({@link add}), because the
 * category a line with none counts as is decided over all of them (plan 0298).
 * A line that left comes after ({@link addDeparted}) and decides nothing for
 * the others.
 */
export class BasketLineKeys {
  private readonly keys = new Map<string, string>();
  private readonly products = new Map<string, string | null>();
  private readonly categories = new Map<string, string | null>();
  private countsAs: CategoryOf = effectiveCategories([]);

  constructor(private readonly picks: BasketPicks = NO_PICKS) {}

  /** Work out the product, the category and the key of every covered line. */
  add(covered: readonly KeyedLine[]): this {
    this.countsAs = effectiveCategories(
      covered.map((line) => ({
        content: line.content,
        categoryId: line.categoryId,
        productId: productOf(line, this.picks),
        deleted: line.deleted,
      }))
    );
    return this.addDeparted(covered);
  }

  /** The same for lines the basket no longer covers. */
  addDeparted(lines: readonly KeyedLine[]): this {
    for (const line of lines) {
      const productId = productOf(line, this.picks);
      const categoryId = this.countsAs({
        content: line.content,
        categoryId: line.categoryId,
        productId,
      });
      this.products.set(line.lineId, productId);
      this.categories.set(line.lineId, categoryId);
      this.keys.set(
        line.lineId,
        rowKeyOf(line.content, productId, line.unit, categoryId)
      );
    }
    return this;
  }

  /**
   * The key of a line.
   *
   * A line that was never added falls to its text. That is a line nothing in
   * the request read the products of, and guessing a product for it would put
   * it in a row it may not belong to. Its category is asked as any line's is.
   */
  readonly keyOf = (line: {
    id: string;
    content: string;
    unit?: string | null;
    categoryId?: string | null;
  }): string =>
    this.keys.get(line.id) ??
    rowKeyOf(
      line.content,
      null,
      isLineUnit(line.unit) ? line.unit : 'UNIT',
      this.countsAs({
        content: line.content,
        categoryId: line.categoryId ?? null,
        productId: null,
      })
    );

  /** The product a line counts as, or null. */
  productOf(lineId: string): string | null {
    return this.products.get(lineId) ?? null;
  }

  /** The category a line counts as (plan 0298), or null. */
  categoryOf(lineId: string): string | null {
    return this.categories.get(lineId) ?? null;
  }
}

/**
 * The picks of a request, by line.
 *
 * The gateway sends one for each line it priced. A second pick for one line is
 * a caller bug, and the first is kept so the answer does not depend on the
 * order of a retry.
 */
export function picksOf(
  picks: readonly BasketLinePick[] | undefined
): BasketPicks {
  if (!picks || picks.length === 0) {
    return NO_PICKS;
  }
  const byLine = new Map<string, string>();
  for (const pick of picks) {
    if (!byLine.has(pick.lineId)) {
      byLine.set(pick.lineId, pick.itemId);
    }
  }
  return byLine;
}
