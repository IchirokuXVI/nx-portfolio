/**
 * The packet the model is given (plan 0001).
 *
 * Carried over from backend plan 0098, with one addition: a candidate now
 * carries an `origin`. `catalog` is a row the main catalog already holds and
 * `run` is one this run created in the rehearsal catalog. The model is not told
 * that two databases exist; it is told which candidates it may name by id and
 * which it must name by `ref`, because a run created product has no real id
 * until `apply`.
 */

import {
  barcodesOf,
  chainName,
  chainNamesById,
  sourceBrands,
} from './rules.mjs';

/** An `extra` bag can hold a leaflet's whole page text; the model needs a taste. */
const MAX_EXTRA_CHARS = 2000;

function trimExtra(extra) {
  if (extra === null || extra === undefined) {
    return null;
  }
  const text = JSON.stringify(extra);
  if (text.length <= MAX_EXTRA_CHARS) {
    return extra;
  }
  return { truncated: true, preview: text.slice(0, MAX_EXTRA_CHARS) };
}

/**
 * Every path of the entry, read from what the gateway sent (backend plan
 * 0268). A gateway built before the field sends none, and a value of another
 * shape reads as no paths. The names stay verbatim.
 */
function categoryPathsOf(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((path) => Array.isArray(path))
    .map((path) => path.filter((name) => typeof name === 'string'))
    .filter((path) => path.length > 0);
}

/**
 * One candidate as the model sees it.
 *
 * A `run` candidate answers `ref` and no `itemId`, so the only thing the model
 * can write about it is the ref. That is not a courtesy: the rehearsal id is
 * meaningless against the main catalog and must never reach a decisions file.
 */
export function toCandidate(
  item,
  {
    origin = 'catalog',
    ref = null,
    proposedByLadder = false,
    chainRows = [],
  } = {}
) {
  return {
    ...(origin === 'run' ? { ref } : { itemId: item.id }),
    origin,
    nameEs: item.name?.es ?? null,
    nameEn: item.name?.en ?? null,
    brand: item.brand ?? null,
    unitSize: item.unitSize ?? null,
    defaultUnit: item.defaultUnit ?? null,
    // How many the pack holds (backend plans 0162 and 0177). It is what lets a
    // box sized `16 ud` and the same box sized 160 g be read as one format.
    packCount: item.packCount ?? null,
    // How many small pieces the whole product holds (backend plan 0278, plan
    // 0007). A bag of 35 g holding 50 candies is the same bag as an entry
    // sized `50 ud`. The entry carries no such field: a source entry holds
    // none.
    pieceCount: item.pieceCount ?? null,
    ean: item.ean ?? null,
    // Every barcode the product holds (backend plan 0185), `ean` first. A
    // maker prints a new barcode on the same product, so a candidate whose
    // `ean` differs from the entry's can still be the entry's product.
    eans: barcodesOf(item),
    // An item answers its categories as rows now (backend plan 0166), and the
    // slugs are the words the model names a category by.
    categorySlugs: (item.categories ?? [])
      .map((category) => category?.slug)
      .filter(Boolean),
    // The rows of the entry's own chain already bound to this product. A
    // chain lists one product once, so a candidate holding one is that row's
    // product and not this entry's: a brik beside a bottle, a pocket pack
    // beside a pack of tubs. Present only when there is one.
    ...(chainRows.length > 0 ? { chainRows } : {}),
    ...(proposedByLadder ? { proposedByLadder: true } : {}),
  };
}

/**
 * A bound row as a candidate's `chainRows` carries it: what the model needs
 * to see the difference, and the id the validator needs to name it.
 */
export function chainRowOf(row) {
  return {
    entryId: row.id ?? row.entryId ?? null,
    name: row.name ?? null,
    packaging: row.packaging ?? null,
    unitSize: row.unitSize ?? null,
    sizeUnit: row.sizeUnit ?? null,
    packCount: row.packCount ?? null,
    url: row.url ?? null,
  };
}

/**
 * Every registered brand this entry's own printed brand names, the key's own
 * brand first. Empty when it names none.
 *
 * The registry is read by the library and never by the model: what the packet
 * carries is the brands this row resolved to, each with the chain that owns it
 * when it is a private label. An unregistered spelling answers the empty list,
 * which is the same answer a row with no brand at all gets, and the prompt says
 * what to do with either.
 *
 * Candidates are not annotated. A `LINK` takes the candidate's brand as it is,
 * because that brand is already a catalog product's brand and nothing here
 * would be deciding anything new about it.
 *
 * **A linked spelling resolves to the brand it spells** (plan 0005). `label` is
 * always the brand to write, so a chain printing `DEBORAH 48H` gets `Deborah`
 * on the first attempt, and `printedAs` names the spelling the chain printed so
 * the model knows what the name has to keep. It is null when the printed brand
 * is not a link.
 *
 * **A printed brand is a reading, not a verdict** (backend plan 0178). The list
 * used to be one brand, `brandMatch`, and a `CREATE` had to write it. Some
 * names belong to two businesses, so the list can now hold several and the
 * model chooses between them by what the product is. One brand is still the
 * ordinary case, and then there is nothing to choose.
 */
export function brandMatchesFor({ entry, brands, supermarkets }) {
  const chains = chainNamesById(supermarkets);
  return sourceBrands(brands, entry).map(({ brand, printedAs }) => ({
    label: brand.label,
    privateLabelOf: brand.privateLabelSupermarketId
      ? (chains.get(brand.privateLabelSupermarketId) ?? null)
      : null,
    printedAs,
  }));
}

/**
 * The two numbers of a size doubt the model can read, or null. The run id and
 * the ratio say nothing a decision turns on.
 */
function sizeDoubtOf(doubt) {
  if (!doubt || typeof doubt !== 'object' || doubt.implied == null) {
    return null;
  }
  return {
    implied: doubt.implied,
    unit: doubt.unit ?? null,
    label: doubt.label ?? null,
  };
}

/** What the model is asked about: the entry as observed, plus the pre-pass. */
export function buildEntryPacket({
  entry,
  supermarket,
  candidates,
  eanMatch,
  brands = new Map(),
  supermarkets = [],
  // The other queued entries of this chain printing the same EAN, as `start`
  // indexed them (plan 0006), or null when the barcode is this entry's alone.
  sharedEan = null,
}) {
  return {
    entry: {
      id: entry.id,
      name: entry.name,
      brand: entry.brand ?? null,
      ean: entry.ean ?? null,
      sharedEan:
        Array.isArray(sharedEan) && sharedEan.length > 0
          ? [...sharedEan]
          : null,
      unitSize: entry.unitSize ?? null,
      // The unit `unitSize` is in, as the source's own adapter stated it
      // (backend plan 0177), or null on a row no run has seen since.
      sizeUnit: entry.sizeUnit ?? null,
      // Whether the source sells it by weight (backend plan 0181). The row
      // then has no size, and its prices are the price of a kilo.
      soldByWeight: entry.soldByWeight === true,
      sizeFormat: entry.sizeFormat ?? null,
      // The size the row's own price and comparison price imply, when it
      // disagrees with `unitSize` (backend plan 0249), or null. Evidence only.
      sizeDoubt: sizeDoubtOf(entry.sizeDoubt),
      // The weight of one piece of a product sold by weight (backend plan
      // 0244), as the chain stated it, or null.
      approxWeight: entry.approxWeight ?? null,
      // The container the chain printed (backend plan 0248): a can and a
      // bottle of one name and size are two products (plan 0277, 154a).
      packaging: entry.packaging ?? null,
      packCount: entry.packCount ?? null,
      categoryPath: entry.categoryPath ?? [],
      // Every shelf the chain files the product under (backend plan 0268), in
      // the chain's own words. Empty for a row no walk has stated them for.
      categoryPaths: categoryPathsOf(entry.categoryPaths),
      url: entry.url ?? null,
      sourceKind: entry.sourceKind ?? null,
      status: entry.status ?? null,
      chainName: supermarket ? chainName(supermarket) : null,
      chainRegistered: Boolean(supermarket),
      brandMatches: brandMatchesFor({ entry, brands, supermarkets }),
      proposedItemId: entry.itemId ?? null,
      extra: trimExtra(entry.extra ?? null),
    },
    candidates,
    eanMatch: eanMatch ?? null,
  };
}
