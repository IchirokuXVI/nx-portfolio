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
 * The rule, over the lines that hold no product, for each name in any unit:
 *
 * - A line with a category counts as that category.
 * - A line with none counts as the only category of its name, when the lines of
 *   that name store exactly one. With two or more, or with none, it counts as none.
 *
 * Two lines are one row when they share the name, the unit and the category they
 * count as. A line with a product counts as no category.
 */

/** One covered line, as the rule reads it. */
export interface CategorizedLine {
  readonly content: string;
  /** The category the line stores, or null. */
  readonly categoryId: string | null;
  /** The product the line counts as, or null. */
  readonly productId: string | null;
}

/** The category each line counts as, decided over all of `lines`. */
export function countedCategories(
  lines: readonly CategorizedLine[]
): (line: CategorizedLine) => string | null {
  const stored = new Map<string, Set<string>>();
  for (const line of lines) {
    if (line.productId !== null || line.categoryId === null) {
      continue;
    }
    const name = serverFold(line.content);
    const held = stored.get(name);
    if (held === undefined) {
      stored.set(name, new Set([line.categoryId]));
    } else {
      held.add(line.categoryId);
    }
  }
  return (line) => {
    if (line.productId !== null) {
      return null;
    }
    if (line.categoryId !== null) {
      return line.categoryId;
    }
    const held = stored.get(serverFold(line.content));
    return held?.size === 1 ? ([...held][0] ?? null) : null;
  };
}

/** Whether two names are one name, as the server folds it. */
export function sameRowName(a: string, b: string): boolean {
  return serverFold(a) === serverFold(b);
}

/**
 * Whether these lines, as they leave the basket, can change what the lines that stay
 * count as, which only a read can say (velista `0226`, target 2).
 *
 * The rule above looks at every line of a name. So the answer is yes when a line that
 * leaves has no product and either another row with no product has its name, or its
 * own row holds lines that store different categories: a line with none that stays
 * alone there counts as none, under another heading.
 *
 * Only for a line that leaves. One that stays changes no category, whatever its
 * numbers do; one that joins is a read already, because no row holds it; and an
 * event about a category itself carries no entries, which is always a read.
 */
export function movesRowCategories(
  rows: readonly BasketRow[],
  lineIds: ReadonlySet<string>
): boolean {
  return rows.some(
    (row) =>
      row.productId === null &&
      row.entries.some((entry) => lineIds.has(entry.lineId)) &&
      (row.entries.some(
        (entry) => entry.categoryId !== row.entries[0]?.categoryId
      ) ||
        rows.some(
          (other) =>
            other !== row &&
            other.productId === null &&
            sameRowName(other.content, row.content)
        ))
  );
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
 * The name of a category a row counts as: the tree's when the page holds the tree,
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
