import {
  isLineUnit,
  type BasketLinePick,
} from '@portfolio/luna-shopper/contracts';
import {
  NO_PICKS,
  productOf,
  rowKeyOf,
  type BasketPicks,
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
 * **Each line is keyed from itself alone.** The category in its key is the one
 * it stores (plan 0298), so no line moves another to a different row.
 */
export class BasketLineKeys {
  private readonly keys = new Map<string, string>();
  private readonly products = new Map<string, string | null>();
  private readonly categories = new Map<string, string | null>();
  /** What each line would count as if it held no product. */
  private readonly unheld = new Map<string, string | null>();

  constructor(private readonly picks: BasketPicks = NO_PICKS) {}

  /**
   * Work out the product, the category and the key of each line, covered or
   * gone alike.
   */
  add(lines: readonly KeyedLine[]): this {
    for (const line of lines) {
      const productId = productOf(line, this.picks);
      const categoryId = productId ? null : line.categoryId;
      this.products.set(line.lineId, productId);
      this.categories.set(line.lineId, categoryId);
      this.unheld.set(
        line.lineId,
        productOf({ ...line, itemIds: [] }, this.picks)
      );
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
   * it in a row it may not belong to.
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
      line.categoryId ?? null
    );

  /**
   * The key a line had, or got, under another name or category (plan 0298).
   *
   * The product is the one the line counts as now, because no change records a
   * product. So an edit of a line that holds one gives the same key twice:
   * neither its name nor its category ever decided its row.
   *
   * The survivor of a merge is the exception: its change says if it held a
   * product. One that held none was in the row of its name and category, or of
   * the product bought for it in this trip.
   */
  readonly keyAs = (
    line: { id: string },
    as: {
      content: string;
      unit: string;
      categoryId: string | null;
      heldProduct?: boolean;
    }
  ): string =>
    rowKeyOf(
      as.content,
      as.heldProduct === false
        ? (this.unheld.get(line.id) ?? null)
        : this.productOf(line.id),
      isLineUnit(as.unit) ? as.unit : 'UNIT',
      as.categoryId
    );

  /** The product a line counts as, or null. */
  productOf(lineId: string): string | null {
    return this.products.get(lineId) ?? null;
  }

  /**
   * The category a line is keyed by (plan 0298): the one it stores, and null
   * for a line that counts as a product.
   */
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
