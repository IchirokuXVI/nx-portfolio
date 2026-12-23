import type { LocalizedName } from './shopping-profile';

/**
 * One section of a shop, an aisle as the shop is walked (velista `0120`, backend
 * `0167`).
 *
 * `GET /v1/catalog/locations/:id/sections` answers a shop's list in the order it is
 * walked, which is the order the basket draws its aisles in. Which products are in a
 * section is **not** decided here: the basket read carries the answer on every
 * product as {@link BasketProduct.sectionIds}, because the rule reads coverage across
 * the shop's own tables. What this adds is the order and the name, and the coverage
 * for a line with no product (see {@link aisleOfCategory}).
 *
 * A section belongs to one shop and to nothing else (backend `0200`): a chain has no
 * sections and a shop inherits none, so a shop that answers none has none.
 *
 * `categoryIds` is what the section covers: a root, which means all of its leaves, or
 * a leaf alone (backend `0200`). No product is matched by it: a client that did would
 * be a second copy of the server's rule.
 */
export interface ShopSection {
  readonly id: string;
  readonly slug: string;
  /** Resolved where drawn, with `catalogName`: a section named in one language still reads. */
  readonly name: LocalizedName;
  readonly position: number;
  readonly categoryIds: readonly string[];
}

/**
 * The one aisle a line with no product stands in, given the root category it stores,
 * or null when no aisle of the shop covers it (velista `0226`, target 6; the owner,
 * 2026-12-22).
 *
 * The server's rule for a product is that an aisle covers it when the aisle names one
 * of its leaves, or the root of one. A line stores a root and nobody knows its leaf, so
 * an aisle covers it when it names the root, or any leaf of it.
 *
 * An aisle that names the root wins over one that names a leaf: it holds the whole
 * category, and the other holds a part the line may not be in. Among equals the first
 * one walked wins, so the shopper reads the line before walking past it. One aisle and
 * not all of them, unlike a product: each aisle of a product does hold it, and here
 * each one after the first is a guess.
 */
export function aisleOfCategory(
  categoryId: string,
  sections: readonly ShopSection[],
  roots: ReadonlyMap<string, string>
): ShopSection | null {
  return (
    sections.find((one) => one.categoryIds.includes(categoryId)) ??
    sections.find((one) =>
      one.categoryIds.some((id) => roots.get(id) === categoryId)
    ) ??
    null
  );
}
