/**
 * LIDL Spain's three services (plan 0089), grouped behind one boundary so
 * nothing else in Luna Shopper learns what their JSON looks like.
 *
 * Framework free by hard constraint: no TypeORM entity, no repository, no Nest
 * decorator, no `Item`, no `SupermarketItem`, no database. It depends on
 * `contracts` for the unit enum it maps onto, on `source-guard` for the run's
 * refusal guard (plan 0215), and on nothing else. A category
 * is answered as a slug of the taxonomy (plan 0166), never an id.
 *
 * **What this source gives that the other two do not**: an EAN-13 on most
 * products, a price with a validity window, and 730 shops each naming the price
 * region it belongs to. **What it does not give is a catalog**: the site
 * publishes the week's assortment, so a run is a snapshot and the catalog is
 * built by running every week.
 */

export {
  LIDL_CATEGORY_MAP,
  categoryPathOf,
  isGroceryCategory,
  resolveCategory,
} from './lib/categories';
export {
  LIDL_REFUSAL_POLICY,
  LidlClient,
  LidlHttpError,
} from './lib/lidl.client';
export {
  normalizeListPage,
  normalizeListRow,
  normalizeProduct,
  normalizeRegionPrices,
  normalizeStore,
  normalizeStorePage,
  openingHoursLine,
} from './lib/normalize';
export type {
  LidlListPage,
  LidlStorePage,
  NormalizeProductOptions,
} from './lib/normalize';
export { PHOTO_HOSTS, photoAddress, photoAddressRead } from './lib/photo';
export type { PhotoFields, PhotoRead } from './lib/photo';
export {
  approxWeightIn,
  approxWeightOf,
  isPrintedWeightRange,
  packCountIn,
  parseSize,
  weightRangeOf,
} from './lib/size';
export type { LidlSize, LidlWeightRange } from './lib/size';
export {
  LIDL_BASE_URL,
  LIDL_GROCERY_CATEGORIES,
  LIDL_PUBLIC_STORES_API_KEY,
  LIDL_STORES_URL,
} from './lib/types';
export type {
  LidlClientOptions,
  LidlListRow,
  LidlProduct,
  LidlRegion,
  LidlRegionPrice,
  LidlStore,
} from './lib/types';
// A probe per chain checks the storefront shape (plan 0219).
export {
  LIDL_PROBE_LISTING_LIMIT,
  LIDL_PROBE_REMEMBERED_LIMIT,
  probeLidl,
} from './lib/probe';
export type { LidlKnownProduct, LidlProbeOptions } from './lib/probe';
