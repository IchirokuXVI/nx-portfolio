import type { Basket, BasketRow } from './basket-view';
import { isCrossedOutRow } from './basket-view';
import { catalogName } from './catalog-browse';
import { serverFold } from './line-same-name';
import type { LocalizedName } from './shopping-profile';

/**
 * What a row with no product is on the shopping list: its name and its category
 * (backend `0298`; velista `0226`). Everything velista knows about that rule is in
 * this file, so the fold, the memory twin and the page cannot tell it three ways.
 *
 * Two lines are one row when they share the name, the unit and the category they
 * **store**. A line with none is a row of its own beside the ones that have one: no
 * line takes a category from another (the owner, 2026-12-22). A line with a product
 * has no category here, whatever it stores.
 */

/** The category a line has in the shopping list, given the product it counts as. */
export function rowCategoryOf(
  line: { readonly categoryId?: string | null },
  productId: string | null
): string | null {
  return productId === null ? (line.categoryId ?? null) : null;
}

/** Whether two names are one name, as the server folds it. */
export function sameRowName(a: string, b: string): boolean {
  return serverFold(a) === serverFold(b);
}

/**
 * The other rows of the shopping list with the name of each row and another
 * category, by row key (velista `0226`, target 8). A row with none has no entry.
 *
 * Only rows with no product, because a product says what a row is. No category is
 * a category of its own here: "Soup" under Prepared meals and "Soup" under none
 * are worth a look. Two rows that differ by unit alone are not, because their
 * amounts already say it. A crossed out row asks and answers nothing: there is
 * nothing left to buy of it, so nobody can take it for the wrong one.
 */
export function basketRowNamesakes(
  rows: readonly BasketRow[]
): ReadonlyMap<string, readonly BasketRow[]> {
  const byName = new Map<string, BasketRow[]>();
  for (const row of rows) {
    if (row.productId !== null || isCrossedOutRow(row)) {
      continue;
    }
    const name = serverFold(row.content);
    const held = byName.get(name);
    if (held === undefined) {
      byName.set(name, [row]);
    } else {
      held.push(row);
    }
  }

  const namesakes = new Map<string, readonly BasketRow[]>();
  for (const held of byName.values()) {
    for (const row of held) {
      const others = held.filter(
        (other) => other.categoryId !== row.categoryId
      );
      if (others.length > 0) {
        namesakes.set(row.rowKey, others);
      }
    }
  }
  return namesakes;
}

/**
 * The name of the category of a row: the tree's when the page holds the tree,
 * and the read's otherwise, so a heading and the row under it say one name. Null for
 * no category and for one that neither can name.
 */
export function basketCategoryName(
  categoryId: string | null,
  named: {
    readonly parents: ReadonlyMap<string, LocalizedName> | null;
    readonly categories: Basket['categories'];
    readonly locale: string;
  }
): string | null {
  if (categoryId === null) {
    return null;
  }
  const root = named.parents?.get(categoryId);
  return root === undefined
    ? (named.categories.get(categoryId) ?? null)
    : catalogName(root, named.locale);
}
