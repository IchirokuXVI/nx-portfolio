import { lineProductOf } from '@portfolio/luna-shopper/basket-rules';
import type { LineUnit } from '@portfolio/luna-shopper/contracts';
import { normalizeContent } from '../lists/line-content';

/**
 * How a basket decides that two covered lines are one thing to buy (plan 0201,
 * section 2).
 *
 * The same thing appears in two zones, "Milk" in the flat list and in the
 * parents' house list, and the point of a basket is one row to buy once. Two
 * lines are one row when they **count as the same product**, and failing a
 * product, when they carry the same normalized name and count as the same
 * category (plan 0298, {@link effectiveCategories}).
 *
 * Before plan 0201 the key was the whole product set of a line. Two lines that
 * both wanted Pascual milk were two rows when one of them also allowed Puleva,
 * and the same product stood in the basket twice.
 */

/**
 * The fold itself lives in `lists/line-content.ts`, because the add uses it too
 * (plan 0091, section 1): a list that holds one line per normalized name and a
 * basket that merges on normalized text have to agree.
 *
 * Re-exported here so the rule still reads as one module, and so the callers
 * that already read it from here need no edit.
 */
export { normalizeContent };

/** What the key of a line is decided from. */
export interface KeyedLine {
  lineId: string;
  content: string;
  /** The products of the line, in the order the line holds them. */
  itemIds: readonly string[];
  favoriteItemId: string | null;
  /** The product of its latest buy in this trip, or null. */
  tripItemId: string | null;
  /** What its quantity counts, which is part of its key (plan 0246 M6). */
  unit: LineUnit;
  /** The category the line stores, or null (plan 0297). */
  categoryId: string | null;
  /**
   * The line is deleted. Only a finished trip draws one, and it then gives no
   * other line a category (plan 0298).
   */
  deleted?: boolean;
}

/** What the category of a line is decided from (plan 0298). */
export interface CategorizedLine {
  content: string;
  categoryId: string | null;
  /** The product the line counts as, or null. */
  productId: string | null;
  deleted?: boolean;
}

/** The category a line counts as, or null. */
export type CategoryOf = (line: CategorizedLine) => string | null;

/**
 * The category each line of a basket counts as (plan 0298, section 1).
 *
 * `covered` is the lines the basket draws. A line with a stored category counts
 * as it. A line with none counts as the one category the covered lines of its
 * name store, over every unit, and as none when they store none or several:
 * beside two categories nothing says which one it is, and a wrong guess buys
 * the wrong thing. A line with a product has no category here, whatever it
 * stores, and gives none.
 *
 * The answer is a function, so a line that is not covered is asked by the same
 * rule and still changes nobody else's category.
 */
export function effectiveCategories(
  covered: readonly CategorizedLine[]
): CategoryOf {
  const stored = new Map<string, Set<string>>();
  for (const line of covered) {
    if (line.productId || line.deleted || !line.categoryId) {
      continue;
    }
    const name = normalizeContent(line.content);
    const held = stored.get(name);
    if (held) {
      held.add(line.categoryId);
    } else {
      stored.set(name, new Set([line.categoryId]));
    }
  }
  return (line) => {
    if (line.productId) {
      return null;
    }
    if (line.categoryId) {
      return line.categoryId;
    }
    const held = stored.get(normalizeContent(line.content));
    return held?.size === 1 ? [...held][0] : null;
  };
}

/**
 * The cheapest product of each line that needs a price, by line id.
 *
 * Only the gateway reads prices, so only a full read carries any (plan 0201,
 * section 1). Every other caller hands {@link NO_PICKS}, and a line with
 * several products and no favourite then counts as its first product.
 */
export type BasketPicks = ReadonlyMap<string, string>;

/** A caller with no prices: a card, a summary, a write answer, the back office. */
export const NO_PICKS: BasketPicks = new Map();

/** The product a line counts as in a basket, or null. */
export function productOf(line: KeyedLine, picks: BasketPicks): string | null {
  return lineProductOf(line, picks.get(line.lineId));
}

/**
 * The key two lines must share to be one basket row.
 *
 * The product wins when there is one, because it is an identity rather than a
 * spelling: two households typing "leche" and "Milk" for the same carton merge
 * on the product and would never have merged on the text. A line with no
 * product falls back to its text.
 *
 * The two are namespaced apart so a product id can never collide with a piece
 * of text somebody typed.
 *
 * **A row is one unit** (plan 0246 M6), so the unit is appended: two lines of
 * one product in two units, which only lines holding several products can be,
 * are two rows, and no sum of a row adds grams to pieces.
 *
 * **A row with no product is its name and its category** (plan 0298). The
 * category is a last part, and a row with none keeps the key of before that
 * plan. A product's key ignores it.
 */
export function rowKeyOf(
  content: string,
  productId: string | null,
  unit: LineUnit,
  categoryId: string | null
): string {
  if (productId) {
    return `item:${productId}:${unit}`;
  }
  const key = `text:${normalizeContent(content)}:${unit}`;
  return categoryId ? `${key}:${categoryId}` : key;
}
