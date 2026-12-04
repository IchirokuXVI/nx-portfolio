import type { HarvestDocument } from '../../schemas/harvest-document';
import {
  DEFAULT_SCOPE_PRIORITY,
  PriceScopeKind,
  type PostalCodeSource,
  type PriceSourceKind,
  type UnitOfMeasure,
} from '../enums/catalog.enums';
import type {
  DiscoveredPlaceStatus,
  HarvestDetailFetch,
  HarvestRunMode,
  HarvestRunStatus,
  HarvestRunStopReason,
  HarvestRunTrigger,
  HarvestRunWrites,
  HarvestScheduleBlock,
  HarvestScheduleOutcome,
  HarvestWarningCode,
  ItemSourceMatch,
  PlaceLinkField,
  PlaceLinkSkipReason,
  PlaceMatchRung,
  PostalCodeDiscoveryStatus,
  SourceEntryStatus,
  SourceLocationStatus,
} from '../enums/harvest.enums';
import type { PageQuery, Paginated } from '../pagination';
import type { SourceSizeUnit } from '../units/source-size';
import type { AdminCredential } from './admin-auth.messages';
import type {
  BrandMatchView,
  BulkOperationError,
  ContentLocale,
  ItemView,
  LocalizedText,
  LocationRefHolder,
  OfferKeptReason,
  UnitBasis,
} from './catalog.messages';
import type { SourceProbeSummary } from './source-probe.messages';

/**
 * Harvester message contracts (plan 0038). The gateway calls these on the
 * harvester over NATS, under `/v1/admin/harvest/`. **Every subject here is
 * platform admin gated**: nothing in this plan is open to ordinary users, and the
 * one user facing addition that was designed (a public per item refresh) went to
 * backlog 0006 with its cooldown.
 *
 * The harvester owns its own database and holds `itemId`, `supermarketId`,
 * `supermarketLocationId` and `priceScopeId` as **opaque** values: it never joins
 * across the service boundary and reaches catalog only through the catalog
 * subjects in `catalog.messages.ts`.
 *
 * Timestamps cross the wire as ISO 8601 strings, like every other view here.
 */

export const HARVEST_PATTERNS = {
  spawn: 'harvest.spawn',
  abort: 'harvest.abort',
  /**
   * Take back everything a run wrote (plan 0082). Allowed on a finished run
   * whose mode writes prices, refused on a second attempt and on a run that
   * writes none.
   *
   * Not the same act as {@link abort}. An abort stops a run and **keeps** what
   * it already fetched, because prices already fetched are valid data. A revert
   * says the data was wrong and deletes it, which is why a run has to be
   * finished before it can be reverted: abort it first, then revert what it
   * flushed.
   */
  revert: 'harvest.revert',
  runGet: 'harvest.run.get',
  runList: 'harvest.run.list',
  /**
   * Everything one run observed, as a {@link HarvestDocument} (plan 0086,
   * section 6.2).
   *
   * The other half of {@link HarvestRunMode.FILE_IMPORT}, and the reason the
   * file schema is one schema: a walk runs on the compose stack where there is
   * room for 4,383 requests, its export is uploaded to a cluster that is not
   * allowed to crawl, and that cluster's rows, ladder, queue and prices are
   * exactly what a walk there would have produced.
   *
   * A **read**, so it is not gated by `HARVEST_ENABLED`: exporting from a
   * machine that crawled to one that cannot is the point of it.
   */
  export: 'harvest.export',
  /**
   * Start a run from a saved preset (plan 0120, section 5).
   *
   * Its own subject rather than a `presetId` on {@link spawn}: a spawn that
   * named a preset and a scope would have to decide which one wins, and a
   * request that carries nothing but the id cannot be asked. The run stores a
   * copy of the preset's input, validated again at the start, and the preset's
   * id beside it.
   */
  spawnFromPreset: 'harvest.spawnFromPreset',
} as const;

/**
 * Run requests saved under a name, one chain each (plan 0120).
 *
 * A preset is validated exactly as a spawn is, so a preset that saves is a run
 * that can start as long as nothing changed in between. Editing or deleting
 * one never changes a run: every run keeps its own copy of the input.
 */
export const HARVEST_PRESET_PATTERNS = {
  list: 'harvestPreset.list',
  get: 'harvestPreset.get',
  create: 'harvestPreset.create',
  update: 'harvestPreset.update',
  delete: 'harvestPreset.delete',
} as const;

/**
 * A preset that starts by itself (plan 0206): a time of day, the days of the
 * week and a timezone, polled by a timer in the harvester.
 *
 * A schedule is created and switched on only with
 * `acknowledgedAutomaticFetch: true`, which says the person was told that the
 * chain is then fetched with nobody asking. The preset of a schedule never
 * changes: delete the schedule and create another.
 */
export const HARVEST_SCHEDULE_PATTERNS = {
  list: 'harvestSchedule.list',
  get: 'harvestSchedule.get',
  create: 'harvestSchedule.create',
  update: 'harvestSchedule.update',
  setEnabled: 'harvestSchedule.setEnabled',
  delete: 'harvestSchedule.delete',
} as const;

export const DISCOVERED_PLACE_PATTERNS = {
  list: 'place.list',
  /**
   * Section 6.1 step 4's report: the run's places grouped by chain, with a count,
   * a sample and whether catalog already knows that chain. A flat page cannot say
   * it, and it is what the owner reads before choosing what to import.
   */
  groups: 'place.groups',
  import: 'place.import',
  /**
   * Bind a place to a shop the catalog already holds (plan 0152, section 3).
   * It fills only the fields the shop lacks, and never creates one.
   */
  link: 'place.link',
  /**
   * Link every undecided place to the one shop that carries its own reference
   * (plan 0193). Without `apply` it answers what it would do and writes
   * nothing.
   */
  linkByRef: 'place.linkByRef',
  reject: 'place.reject',
} as const;

/**
 * The one queue, for every chain and every source kind (plan 0086, D7 and
 * section 10).
 *
 * These four replace `sourceAlias.accept`, `sourceAlias.createItem`,
 * `sourceAlias.reject`, `itemSourceRef.confirm`, `itemSourceRef.reject` and
 * `itemSourceRef.setManual`, which were three queues over three tables saying
 * the same three things. A Mercadona product a walk found, a DEZA listing and a
 * printed leaflet name are three observations of the same kind of thing, so
 * there is one table, one status column and one set of decisions about a row.
 *
 * **Accepting writes the prices the row holds**, one per scope, each stamped
 * with the run that observed it. That is what lets an admin who works the queue
 * after an eighteen minute walk get the prices that walk saw without running it
 * again, and what lets two regional leaflets of one chain each put their price
 * into their own scope from one decision.
 *
 * `itemSourceRef.setManual` has no replacement. It linked an item to an external
 * id by hand so that a refresh fetched it; nothing fetches by id any more, and a
 * product no run has observed has no row, no price and nothing to link.
 */
export const SOURCE_ENTRY_PATTERNS = {
  list: 'sourceEntry.list',
  accept: 'sourceEntry.accept',
  createItem: 'sourceEntry.createItem',
  reject: 'sourceEntry.reject',
  /**
   * A whole decisions file, in one call, all or nothing (plan 0100).
   *
   * The curation toolchain decides a queue offline and applies the file
   * afterwards. Replaying it through {@link SOURCE_ENTRY_PATTERNS.accept} and
   * {@link SOURCE_ENTRY_PATTERNS.createItem} is one request per row, so a file
   * that goes wrong at row 300 leaves the queue half worked and the operator
   * with no way to say which half. This subject takes the whole file, checks
   * every row before it writes anything, and refuses the file rather than
   * landing part of it.
   *
   * `reject` has no bulk twin on purpose. Junk is a person's call, and a wrong
   * reject hides a row from the queue that nobody will look at again.
   */
  applyDecisions: 'sourceEntry.applyDecisions',
  /**
   * The brand keys queued rows carry that no registered brand holds (plan 0115,
   * section 7).
   *
   * **A suggestion is a key, not a spelling.** Queued is `CANDIDATE` or
   * `UNRESOLVED`: the products still waiting for a person. An `ACTIVE` row is
   * already a product and a `REJECTED` row is one the owner said is not
   * tracked, so neither counts. A product carried by two chains is two source
   * rows and counts twice, which is the number the queue shows.
   *
   * The registry lives in catalog, so the caller sends the registered keys in
   * with the request: the harvester holds no copy of them.
   */
  brandSuggestions: 'sourceEntry.brandSuggestions',
  /**
   * How each chain spells one registered brand (plan 0115, section 8).
   *
   * Every source row carrying the key **except `REJECTED`**, grouped by chain
   * and by the verbatim spelling. Not paged: one brand has a handful of
   * spellings, and the answer is capped rather than cut into pages.
   */
  brandSpellings: 'sourceEntry.brandSpellings',
  /**
   * The source rows bound to one product, with how many rows of the same
   * chain share each row's EAN (plan 0160).
   *
   * Every row whose `itemId` is the product: `ACTIVE` rows are bound, and a
   * `CANDIDATE` row carries it as a proposal, which its `status` says. A
   * shared EAN is how two walk rows of one chain end up on one product.
   */
  listByItem: 'sourceEntry.listByItem',
  /**
   * Settle a product at a chain (plan 0191): make catalog agree with the rows
   * of the chain that are bound to the product now.
   *
   * A bound row that is moved to another product, or rejected, leaves behind
   * what it wrote on the old product: price rows, offers and shop rows. Nothing
   * in catalog names the row that wrote them, so nothing else takes them back.
   * `accept`, `createItem` and `reject` call this for the old product. A person
   * calls it for a product a row left before the plan landed.
   */
  settleItem: 'sourceEntry.settleItem',
  /**
   * How many rows name each of these products, and which chains hold an
   * `ACTIVE` row of each (plan 0239). Catalog asks it, with the operator's
   * credential, before a merge (rule R28) and before a delete. Counts and
   * chains only, never the rows.
   */
  itemUsage: 'sourceEntry.itemUsage',
} as const;

/**
 * Which shop of theirs is which of ours (plan 0084, section 7).
 *
 * A source that answers availability per shop names its shops by its own code,
 * and only a person can say which catalog location each one is. These are the
 * five acts of that queue: read it, bind a row, unbind it, and take a place we
 * do not sell from out of the queue for good.
 *
 * **Mapping a shop does not backfill it.** The availability a run skipped stays
 * skipped until the next run, which is the opposite of `sourceEntry.accept`: a
 * price the run observed sits on the row it observed it for, and a shop's
 * availability is one boolean per product across a whole assortment that no run
 * stored.
 */
export const SOURCE_LOCATION_PATTERNS = {
  list: 'sourceLocation.list',
  map: 'sourceLocation.map',
  unmap: 'sourceLocation.unmap',
  ignore: 'sourceLocation.ignore',
  unignore: 'sourceLocation.unignore',
} as const;

export const SUPERMARKET_SOURCE_PATTERNS = {
  upsert: 'supermarketSource.upsert',
  get: 'supermarketSource.get',
  list: 'supermarketSource.list',
  setEnabled: 'supermarketSource.setEnabled',
  /**
   * Take a chain's source row away again.
   *
   * The row is keyed on the chain, so a row created against the wrong chain
   * cannot be moved to the right one: `upsert` would write a second row rather
   * than move the first. Deleting it is the only way back, and without this the
   * mistake was permanent.
   *
   * **It refuses while a run of that chain is in flight**, because the run
   * reads its worker count and its rate from the row it is holding.
   */
  delete: 'supermarketSource.delete',
} as const;

/**
 * The adapter keys the harvester knows how to run (plan 0038, section 4.2).
 *
 * `deza-web` is the second storefront and the first whose only claim is per shop
 * availability (plan 0085). It shares `CATALOG_DISCOVERY` with `mercadona-api`,
 * because a walk of a chain's whole assortment is a catalog discovery whatever
 * the source looks like, so this field is what the runner selects its client
 * from rather than the mode.
 */
export const ADAPTER_KEYS = [
  'mercadona-api',
  'deza-web',
  // A rendered page again, and behind Cloudflare (plan 0090). It writes prices,
  // which `deza-web` does not, and it is the only adapter that needs a browser.
  'carrefour-web',
  // The one source that publishes an EAN, a price and the window the price is
  // valid for in the same read (plan 0089). It is also the only one whose
  // assortment is **not a catalog**: the site publishes the week's offers, so a
  // run is a snapshot and the catalog is built by running every week. It names
  // its own shops too, which is why `STORE_DISCOVERY` dispatches on this field
  // as well.
  'lidl-api',
  // Server rendered HTML with no EAN, like DEZA, but priced: one price list for
  // every shop of the chain (plan 0169). Its store locator names every shop in
  // one request.
  'eljamon-web',
  // JSON APIs behind Akamai, priced per online fulfilment store, with no EAN
  // (plan 0174). It names its own shops, and each shop names the fulfilment
  // store that prices its area.
  'dia-api',
  'osm-places',
  'manual',
] as const;
export type AdapterKey = (typeof ADAPTER_KEYS)[number];

/**
 * The adapters a source row may be written with (plan 0153).
 *
 * Every key but `osm-places`. OpenStreetMap is asked for every postal code
 * whatever the rows say, so a row for it switches nothing on, and an operator
 * who enables one has been told something false. The key stays in
 * {@link ADAPTER_KEYS}, because a place still names it as its provider and a
 * row written before this list existed still has to read.
 */
export const SOURCE_ADAPTER_KEYS = ADAPTER_KEYS.filter(
  (key): key is Exclude<AdapterKey, 'osm-places'> => key !== 'osm-places'
);
export type SourceAdapterKey = (typeof SOURCE_ADAPTER_KEYS)[number];

/**
 * What a source is able to tell us, stated once for every adapter (plan 0103,
 * section 4).
 *
 * Each field is a fact about the storefront rather than a switch somebody sets.
 * The spawn turns them into the fields a run requires, and the back office turns
 * the same facts into the fields a form offers, so the two cannot
 * disagree about what a chain needs. Three arrays in `harvest-run.service.ts`
 * and one constant in `runs-page.ts` said this before, and they already
 * disagreed: the backend required a price scope for `carrefour-web` and the form
 * never offered one, so a Carrefour walk was refused for a field nobody was
 * shown.
 */
export interface AdapterCapabilities {
  /** The source states a price, so a run of it has somewhere to write prices. */
  writesPrices: boolean;
  /** The source names the scope of each price, so it needs no default. */
  scopesItsOwn: boolean;
  /** The source publishes its own shop list, so a store discovery takes no radius. */
  listsItsOwnStores: boolean;
  /** The source has a product page, so an EAN backfill has something to read. */
  hasProductPages: boolean;
  /**
   * A walk of this source has a detail phase that a known product can skip
   * (plan 0119, section 3), so a run takes `details`.
   *
   * True for `mercadona-api`: its listing carries no EAN and no brand, so a
   * walk fetched one detail per product. And for `eljamon-web`, whose listing
   * carries no category path below the top level (plan 0169, section 5.2).
   * LIDL reads a product whole in one
   * request, and Carrefour reads its product pages in a backfill of its own, so
   * neither has a detail phase to skip.
   */
  skipsKnownDetails: boolean;
  /**
   * The language this source's own text is written in, or null when nothing is
   * known (plan 0111, section 7).
   *
   * A printed name belongs to the language the chain prints in, so accepting a
   * queued row files it under that key rather than under a constant. A null
   * means the string belongs to no language this build can name, and the accept
   * then requires the operator to say which rather than guessing.
   */
  printedLocale: ContentLocale | null;
  /**
   * The scope priorities this adapter's walk may write, and null for an adapter
   * whose walk is given no scopes to write (plan 0108, section 4).
   *
   * Mercadona prices by warehouse, so a walk writes `REGION` scopes and nothing
   * coarser or finer. A `NATIONAL` row for this chain is an operator's summary
   * and not something a crawl of one warehouse may claim, and a `STORE` row is a
   * hand entered price a crawl must never overwrite. The spawn refuses a scope
   * outside the band, naming the scope and its priority.
   *
   * **A band and not one number**, because a chain that genuinely prices at two
   * tiers states so here rather than in a runner conditional (D5). The bounds
   * are inclusive and are read against {@link PriceScopeView.priority}, which is
   * the stored integer and never the kind: a chain that prices by province sits
   * at 250 with no new kind, and a band is what lets an adapter say whether that
   * is its business.
   */
  walkablePriorities: { min: number; max: number } | null;
  /**
   * How the source tells stock (plan 0220, section 15.3): `per-shop` when it
   * names the shops that carry a product, `per-scope` when each listed row or
   * a scoped answer states it, and null when the source says nothing about
   * stock.
   */
  stockIndicator: StockIndicator | null;
  /**
   * A walk of this source can read the whole listing of a scope, so a product
   * the listing did not name is a miss (plan 0220, section 2). False for a
   * source whose listing is capped, a window of offers, or a selection.
   *
   * A chain's own `config.delistCountsCrawl` can turn it on for a Carrefour
   * crawl (section 15.4). That switch is read by the harvester and does not
   * change this table.
   */
  provesDelisting: boolean;
  /**
   * The source can fetch the price of one product alone, in one plain request
   * with no session, so a shopper can refresh it (harvester plan 0216, section
   * 6). True for `mercadona-api` (one JSON request by product and warehouse)
   * and `lidl-api` (one page by path, the page a walk reads too). False for
   * `eljamon-web`, whose page price can differ from the listing price a walk
   * writes, so a refresh and the next walk would overwrite each other; for
   * `carrefour-web`, whose product page parser reads no price; for `dia-api`,
   * whose client has no product read; and for every source that writes no
   * price.
   */
  refreshesOneProduct: boolean;
  /**
   * The count of one finished walk of this source says about how big the next
   * walk of it is (owner decision 127b), so the back office may draw "about M"
   * beside a run in flight from an earlier run's total.
   *
   * False for `deza-web` alone. Its walk is capped queries split by search term
   * until a pass adds nothing new or a budget ends (plan 0085), so two walks of
   * one assortment can count different totals, and an earlier total is not a
   * fair estimate. True for every other adapter. An adapter this build does
   * not know answers false, which draws no estimate.
   */
  comparableWalkTotal: boolean;
}

/**
 * The ways a source tells stock (plan 0220, section 15.3).
 *
 * `per-shop`: the source names the shops that carry a product (DEZA's popup).
 * `per-scope`: each listed row, or a scoped answer, states it (DIA's
 * `unitsInStock`, a Mercadona warehouse 404).
 */
export const STOCK_INDICATORS = ['per-shop', 'per-scope'] as const;
export type StockIndicator = (typeof STOCK_INDICATORS)[number];

/**
 * The facts, per adapter.
 *
 * **A reader that does not know an adapter must answer no to everything.** A
 * back office one release behind a backend that added an adapter then draws a
 * plain form rather than a broken one, and the spawn is still the thing that
 * refuses a bad request.
 */
export const ADAPTER_CAPABILITIES: Record<AdapterKey, AdapterCapabilities> = {
  // The store finder publishes all 1,675 shops in one static document, with a
  // postal code and coordinates on every one of them (plan 0106). Plan 0038
  // said this chain named none and had to be found through OpenStreetMap; that
  // was a finding about OpenStreetMap's data and was never true of Mercadona's.
  'mercadona-api': {
    writesPrices: true,
    // A walk is given the warehouses it walks, and the warehouse is the scope's
    // own `externalKey` (plan 0108, section 1). It named no scope of its own
    // while the warehouse lived on `source.config`, which is how a run keyed
    // `4661` in config wrote Córdoba's prices onto A Coruña's scope.
    scopesItsOwn: true,
    listsItsOwnStores: true,
    hasProductPages: false,
    skipsKnownDetails: true,
    printedLocale: 'es',
    // The LOCAL_AREA band alone (plan 0116, section 3): a warehouse is what this
    // chain prices by, and a crawl of one warehouse may claim neither the chain's
    // NATIONAL summary nor a STORE row somebody typed.
    walkablePriorities: {
      min: DEFAULT_SCOPE_PRIORITY[PriceScopeKind.LOCAL_AREA],
      max: DEFAULT_SCOPE_PRIORITY[PriceScopeKind.LOCAL_AREA],
    },
    // A detail that answers 404 is "not stocked in this warehouse", and the
    // listing of a warehouse is whole (plan 0220, section 2.1).
    stockIndicator: 'per-scope',
    provesDelisting: true,
    // One JSON request by product id and warehouse, no session (plan 0216).
    refreshesOneProduct: true,
    comparableWalkTotal: true,
  },
  // The site prints no price at all, so a scope would be a required field that
  // does nothing (plan 0085).
  'deza-web': {
    writesPrices: false,
    scopesItsOwn: false,
    // `/centros/` names every shop of the chain with its code, and each shop
    // page states the postal code (plan 0222). Away from Córdoba a run of the
    // postal code queue costs one request.
    listsItsOwnStores: true,
    hasProductPages: false,
    skipsKnownDetails: false,
    printedLocale: 'es',
    // A walk that writes no price writes no scope, so there is no band to state.
    walkablePriorities: null,
    // The popup names the shops that carry a product, and each query answers
    // at most 300 rows, so no listing is whole (plan 0085).
    stockIndicator: 'per-shop',
    provesDelisting: false,
    refreshesOneProduct: false,
    // Capped queries split by search term (plan 0085): two walks of one
    // assortment can count different totals (owner decision 127b).
    comparableWalkTotal: false,
  },
  'carrefour-web': {
    writesPrices: true,
    scopesItsOwn: false,
    // The store finder's document names every point of sale (plan 0223).
    listsItsOwnStores: true,
    hasProductPages: true,
    skipsKnownDetails: false,
    printedLocale: 'es',
    // One default scope, chosen at the spawn, and no list. Nothing is selected,
    // so there is nothing for a band to refuse.
    walkablePriorities: null,
    // `units_in_stock` is in the payload and nothing reads it. The 1008 row
    // ceiling keeps a crawl from proving absence, unless the chain's own
    // `config.delistCountsCrawl` says otherwise (plan 0220, section 15.4).
    stockIndicator: null,
    provesDelisting: false,
    refreshesOneProduct: false,
    comparableWalkTotal: true,
  },
  // The one source that states the region of every price it publishes and names
  // its own 730 shops (plan 0089).
  'lidl-api': {
    writesPrices: true,
    scopesItsOwn: true,
    listsItsOwnStores: true,
    hasProductPages: true,
    skipsKnownDetails: false,
    printedLocale: 'es',
    // It reads every region the week's offers name and creates what is missing,
    // so a run selects no scope and the band has nothing to say about it.
    walkablePriorities: null,
    // A window of offers, not an assortment: a price ends by its own
    // `validUntil` (plan 0089).
    stockIndicator: null,
    provesDelisting: false,
    // One page request by path, no session: the page a walk reads (plan 0216).
    refreshesOneProduct: true,
    comparableWalkTotal: true,
  },
  'eljamon-web': {
    writesPrices: true,
    // One price list for the whole chain (plan 0169, section 2), written into
    // the default scope the spawn is given, which is the chain's NATIONAL one.
    scopesItsOwn: false,
    // The store locator returns every shop in one request (section 3).
    listsItsOwnStores: true,
    // The product pages carry no EAN, so a backfill has nothing to read.
    hasProductPages: false,
    // A new product gets one product page for its category path (section 5.2).
    skipsKnownDetails: true,
    printedLocale: 'es',
    walkablePriorities: null,
    // The page states no stock, and the national list is whole (plan 0220,
    // section 2.3).
    stockIndicator: null,
    provesDelisting: true,
    refreshesOneProduct: false,
    comparableWalkTotal: true,
  },
  'dia-api': {
    writesPrices: true,
    // A walk is given the fulfilment stores it walks, and the store code is
    // the scope's own externalKey (plan 0174, section 3.1).
    scopesItsOwn: true,
    // The shop file lists every shop (plan 0174, section 5).
    listsItsOwnStores: true,
    // The detail carries no EAN, so a backfill has nothing to read.
    hasProductPages: false,
    // The listing carries everything a price run needs, so there is no
    // detail phase to skip (plan 0174, section 1).
    skipsKnownDetails: false,
    printedLocale: 'es',
    // The LOCAL_AREA band alone, as mercadona-api: a fulfilment store is what
    // this chain prices by. The chain's NATIONAL scope is the run's default
    // scope and never one of the scopes it walks (plan 0174, section 3.2).
    walkablePriorities: {
      min: DEFAULT_SCOPE_PRIORITY[PriceScopeKind.LOCAL_AREA],
      max: DEFAULT_SCOPE_PRIORITY[PriceScopeKind.LOCAL_AREA],
    },
    // `unitsInStock` on each listed row, and the store listing is whole
    // (plan 0220, section 2.2).
    stockIndicator: 'per-scope',
    provesDelisting: true,
    refreshesOneProduct: false,
    comparableWalkTotal: true,
  },
  // OpenStreetMap carries a place's name and never a language for it, and a
  // shop name is a proper noun in any case, so there is nothing to claim here.
  'osm-places': {
    writesPrices: false,
    scopesItsOwn: false,
    listsItsOwnStores: false,
    hasProductPages: false,
    skipsKnownDetails: false,
    printedLocale: null,
    walkablePriorities: null,
    stockIndicator: null,
    provesDelisting: false,
    refreshesOneProduct: false,
    comparableWalkTotal: true,
  },
  // Nothing is printed: whatever a manual row holds, an operator typed, and the
  // operator says which language they typed it in.
  manual: {
    writesPrices: false,
    scopesItsOwn: false,
    listsItsOwnStores: false,
    hasProductPages: false,
    skipsKnownDetails: false,
    printedLocale: null,
    walkablePriorities: null,
    stockIndicator: null,
    provesDelisting: false,
    refreshesOneProduct: false,
    comparableWalkTotal: true,
  },
};

/**
 * The capabilities of an adapter this build knows, and "I know nothing"
 * otherwise: every boolean false, and no printed language.
 *
 * The lookup is a function rather than an index so the "answers no to
 * everything" rule is written once. A caller reading the record directly gets
 * `undefined` for an adapter added after it shipped, and every call site would
 * have to remember to handle it.
 *
 * A null `printedLocale` is that rule for the language too, and it is the safe
 * direction for the same reason: an unknown adapter's printed string gets filed
 * under no language rather than guessed into one, so the accept asks the
 * operator instead of writing a name in a language nobody checked.
 */
export function adapterCapabilities(
  adapterKey: string | null | undefined
): AdapterCapabilities {
  return (
    ADAPTER_CAPABILITIES[adapterKey as AdapterKey] ?? {
      writesPrices: false,
      scopesItsOwn: false,
      listsItsOwnStores: false,
      hasProductPages: false,
      skipsKnownDetails: false,
      printedLocale: null,
      walkablePriorities: null,
      stockIndicator: null,
      provesDelisting: false,
      refreshesOneProduct: false,
      comparableWalkTotal: false,
    }
  );
}

// --- Views -----------------------------------------------------------------

/**
 * One chain's fetching configuration. `workers` and `maxRequestsPerSecond` do two
 * different jobs and are deliberately separate knobs (plan 0038, section 6.3):
 * the first bounds how many requests are in flight, the second bounds our impact
 * on the source. A single per worker delay would be a bug at any concurrency
 * above one, so the rate limit is one shared token bucket rather than a sleep.
 */
export interface SupermarketSourceView {
  id: string;
  supermarketId: string;
  adapterKey: AdapterKey;
  enabled: boolean;
  /**
   * The shops this chain names may enter the catalog without a person looking
   * first (plan 0107, section 3.1).
   *
   * Off by default, and a separate decision from {@link enabled} for the reason
   * `HARVEST_ENABLED` is separate from the Helm switch: reading a chain's shops
   * and letting them into the catalog unreviewed are two things an operator
   * decides at two different times.
   *
   * **A place still has to pass the completeness check**, and one that fails it
   * becomes an ordinary `NEW` row in the review queue. The flag is a fast lane
   * and not a replacement for the queue.
   */
  autoImportPlaces: boolean;
  config: Record<string, unknown>;
  workers: number;
  maxRequestsPerSecond: number;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  consecutiveFailures: number;
  /**
   * The newest probe of the source that is not `ABORTED`, or null when none
   * (plan 0219, section 8). Optional, as `presetId` is on a run.
   */
  lastProbe?: SourceProbeSummary | null;
}

/**
 * A run, its counters and its progress. `supermarketId` is null for a store
 * discovery run, which belongs to a postal code and a radius rather than to a
 * chain: it finds many chains at once and several of them will not exist as
 * `Supermarket` rows until it finishes.
 *
 * The counters, `stage`, `stageLabel` and `heartbeatAt` are what survives a page
 * reload; live progress is polling `harvest.run.get` (plan 0038, section 6.6),
 * not a second push path in the gateway.
 */
export interface HarvestRunView {
  id: string;
  supermarketId: string | null;
  sourceId: string | null;
  mode: HarvestRunMode;
  trigger: HarvestRunTrigger;
  status: HarvestRunStatus;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  heartbeatAt: string | null;
  /** Null until the run knows how much work it has (after the tree walk). */
  totalPlanned: number | null;
  /**
   * Units of planned work done, in the unit of `totalPlanned` (plan 0217). The
   * unit is the product, or the place in a store discovery, except Carrefour
   * catalog (listings), DIA catalog (leaves) and DIA store discovery (shop
   * details). A run that finished whole ends with this at most `totalPlanned`;
   * a run from before plan 0217 of those three runners may read above it.
   *
   * No counter of this view counts a price. A run's prices are in `report`
   * alone, as `pricesRecorded`, `pricesPublished`, `pricesConfirmed` and
   * `pricesConflicted`.
   */
  processed: number;
  /** Source rows created, or places created in a store discovery. */
  created: number;
  /**
   * Source rows whose source group changed, or places changed. Never a price:
   * before plan 0217 it held each price catalog inserted as well, and the stored
   * runs whose report states that amount were corrected.
   */
  updated: number;
  /** Source rows seen and left as they were, or places refreshed. */
  unchanged: number;
  /**
   * A source answered that it does not stock the product here, which is a
   * value and not a failure. A Mercadona 404 is the only one.
   */
  notFound: number;
  /**
   * Offers a rule dropped or sent to the queue (plan 0081, section 7). Backlog
   * 0001 section 7.2 listed it among the counters and plan 0038 dropped it
   * because nothing skipped anything. Now something does.
   */
  skipped: number;
  failed: number;
  stage: string | null;
  stageLabel: string | null;
  /**
   * Every decision the run made that was not a write, with the offer it was
   * about (plan 0081, section 7). The run page reads as a list of them.
   */
  warnings: HarvestRunWarning[];
  /**
   * The digest of the document a FILE_IMPORT run read, null for every other
   * mode. A second upload of the same file for the same chain is refused until
   * the first run is reverted.
   */
  documentSha256: string | null;
  abortRequestedAt: string | null;
  error: string | null;
  /**
   * What the run has to say about itself beyond its counters, empty when it has
   * nothing (plan 0085, section 3).
   *
   * It exists because **completeness cannot be proven against every source**. A
   * DEZA query returns at most 300 rows however it is filtered, so a run splits
   * a capped section by search term until a pass adds nothing new or a budget
   * runs out, and the honest artifact is then the list of sections it could not
   * finish rather than a number. The same bag carries the availability rows a
   * person had typed, which plan 0084 section 3 declines to overwrite and
   * requires the run to report instead.
   *
   * Deliberately free form. It is a summary for a person reading a finished run,
   * not a structure anything decides on, and pinning a schema to it would make
   * every new kind of remark a contract change.
   */
  report: Record<string, unknown>;
  correlationId: string | null;
  requestedByUserId: string | null;
  /**
   * When this run's writes were taken back (plan 0082), null for a run that
   * still stands.
   *
   * **The status is not changed by a revert.** The status says how the run
   * ended and that did not change, so a reverted run keeps its own and carries
   * this beside it.
   */
  revertedAt: string | null;
  /** The operator who reverted it. */
  revertedByUserId: string | null;
  /**
   * How many `item_prices` rows the revert deleted, null until one happens.
   *
   * The rows the run inserted, including those an accept in the queue wrote on
   * its behalf. Rows the run only confirmed were reset rather than deleted and
   * are not counted here.
   */
  revertedPriceCount: number | null;
  /**
   * The preset this run was started from (plan 0120, section 7), null for a
   * run somebody filled the form in for.
   *
   * No foreign key stands behind it, so a run whose preset was deleted still
   * names it. What the run did is its own `input`, never read back from the
   * preset.
   */
  presetId: string | null;
  /**
   * The run's own request, as it was started (owner decision 114a): what
   * `harvest_runs.input` stored, in the shape of a preset's input. **Never the
   * preset's current input.** A preset can be edited after its runs, and this
   * field is how a run still says what it read.
   *
   * **A record of what ran, not a request.** It has the type of a preset's
   * input only for its shape. The values are the resolved ones the spawn
   * stored, so a default is stated (`writes`, `details`, `radiusMetres`,
   * `country`). A run stored before `writes` or `details` existed states the
   * value its runner read in their place: both writes, every detail. The spawn
   * refuses some of those stated values for some chains, so never send this
   * back as a run request and never save it as a preset. A file import states
   * its source kind and its window too (owner decision 129b), which is why the
   * type is {@link HarvestRunInputRecord} and not a preset's input. Two things
   * the run stored are left out. A file import's document is the run's
   * `documentSha256` here, and the chain is the run's own `supermarketId`.
   *
   * **Null when the stored input cannot be read**: not an object, a mode this
   * build does not know, or a field of the wrong type. Null says the request is
   * unknown, never that it was empty, and an unknown request counts as
   * narrowed. {@link isNarrowedRun} reads this field, null included, and
   * {@link isNarrowedRunRequest} holds that rule.
   */
  input: HarvestRunInputRecord | null;
  /**
   * What shaped the walk outside its request, as a digest (owner decision
   * 130b): sha256, hex, over a canonical JSON of the source row's `adapterKey`
   * and its whole `config`, taken when the run was spawned. A Carrefour seed
   * path is the example: it lives in `config`, it can shrink a walk, and the
   * request does not state it.
   *
   * **A digest and never the configuration**, because a digest is enough to
   * compare two runs and it stays small on every run row and list answer. Two
   * runs whose digests are equal walked under the same configuration. The rate
   * (`workers`, `maxRequestsPerSecond`) and `enabled` are not in it: they change
   * how fast a walk goes, not what it walks.
   *
   * A store discovery that OpenStreetMap walks (no chain, or a chain whose
   * adapter lists no shops) carries the digest of `osm-places` with an empty
   * config instead (owner decision 137b), so two such runs carry one digest.
   * The postal code queue stores both fields by the same rule as a person's
   * spawn. Null for a file import, which no adapter walks, and for every run
   * stored before that rule.
   * {@link walkedUnderSameConfig} is the one rule that compares two of them,
   * and a null on either side answers no.
   */
  configFingerprint: string | null;
  /**
   * The adapter that walked the run, as it was when the run was spawned
   * (owner decisions 127b and 137b): the source row's, or `osm-places` for a
   * store discovery OpenStreetMap walks. A reader can thus ask
   * {@link adapterCapabilities} about the run without the sources list.
   *
   * Null where {@link configFingerprint} is: a file import, and every run
   * stored before that rule. **A reader must treat a null, absent or unknown key as
   * an adapter whose walk total is not comparable**: `adapterCapabilities`
   * answers `comparableWalkTotal: false` for it, so no estimate is drawn.
   */
  adapterKey: AdapterKey | null;
  /**
   * The schedule that started this run (plan 0206, section 9), null for a run
   * a person or the postal code queue started. A deleted schedule leaves it.
   */
  scheduleId: string | null;
  /**
   * Whether the run was stopped by the harvester going down and not by a
   * person (plan 0206, section 7): `ABORTED` with no `abortRequestedAt`, or
   * `STALE`. A scheduled run that was interrupted is started again one time.
   */
  interrupted: boolean;
  /**
   * Why a `FAILED` run stopped before its work was done (plan 0215), null for
   * every other run. `SOURCE_BLOCKED` is a run the chain refused until its
   * guard stopped it: it kept what it read, and it is not interrupted, so no
   * schedule starts it again into the block.
   */
  stopReason: HarvestRunStopReason | null;
  /**
   * About how long a run like this one takes, from earlier runs and never from
   * this one (plan 0206, section 8). The view states no time remaining:
   * `startedAt` and `estimate.seconds` are both here, and the client subtracts.
   *
   * Absent only on the dashboard's runs, which do not compute it.
   */
  estimate?: RunEstimate;
}

/**
 * About how long a run takes (plan 0206, section 8).
 *
 * The median of the newest five runs that completed and were not reverted,
 * from the first of these that has one: runs of the same preset, runs of the
 * same source and mode, or a constant per adapter.
 */
export interface RunEstimate {
  seconds: number;
  /** Where the number came from. */
  basis: 'PRESET' | 'SOURCE' | 'DEFAULT';
  /** How many finished runs it was taken from, 0 for DEFAULT. */
  samples: number;
}

/**
 * One thing a run decided and did not write (plan 0081, section 7).
 *
 * `offerId` is the leaflet tile id where there is one, so the admin can find the
 * tile in the document he uploaded. A warning carried through from the extractor
 * itself names a page and no offer.
 */
export interface HarvestRunWarning {
  code: HarvestWarningCode;
  /** The leaflet tile this is about, or null for an extractor warning. */
  offerId: string | null;
  /** The page it was printed on, when the document said. */
  page: number | null;
  /** The printed name, so a row reads without opening the document. */
  name: string | null;
  message: string;
}

/**
 * A supermarket a store discovery run found, as OpenStreetMap describes it. The
 * whole tag bag is kept as fetched so provenance stays intact and a mapping
 * change is visible rather than lost (plan 0038, section 8.2).
 *
 * `brandKey` is `brand:wikidata`, not the brand name: `Dia` and `Maxi Dia` share
 * one QID while name matching would split them. It is a good default identity the
 * owner can override, not an oracle.
 */
export interface DiscoveredPlaceView {
  id: string;
  runId: string | null;
  provider: string;
  externalRef: string;
  brandKey: string | null;
  brandName: string | null;
  name: string | null;
  latitude: number;
  longitude: number;
  street: string | null;
  city: string | null;
  postalCode: string | null;
  /**
   * Where {@link postalCode} came from (plan 0097, section 3), mirroring the
   * column `SupermarketLocation` already carries.
   *
   * `SOURCE` is the `addr:postcode` tag, which about a third of places have.
   * `DERIVED` is the nearest centroid within the bound, asked of catalog during
   * the run. Null alongside a null code, so "we have no idea" stays expressible:
   * a place whose nearest centroid is beyond the bound takes neither.
   *
   * A guessed code has to say it was guessed wherever it is shown, because the
   * counts of section 2 are counted on it.
   */
  postalCodeSource: PostalCodeSource | null;
  /**
   * The country the run that found it was searching, not an OSM tag (plan 0061,
   * section 4). It reaches catalog on import, where it keys the centroid lookup
   * that fills the postcode two thirds of these places lack.
   */
  country: string | null;
  website: string | null;
  openingHours: string | null;
  tags: Record<string, string>;
  /**
   * The price scope key the run declared for this shop (plan 0152, section 1):
   * a Mercadona warehouse or a LIDL offer region. Null when the source declares
   * none, which is every OpenStreetMap place. Import joins the chain's scope
   * with this `externalKey` unless the caller names another.
   */
  scopeKey: string | null;
  status: DiscoveredPlaceStatus;
  supermarketLocationId: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  /**
   * The catalog shops this place may be, best first (plan 0193).
   *
   * Filled for a `NEW` place on the list read only. It is empty for every
   * other status and on every other read. It is worked out on the read and
   * stored nowhere, so a shop that was linked, edited or created a moment ago
   * is already in the answer. A candidate is a hint for a person: nothing
   * links on one.
   */
  candidates: PlaceLocationCandidate[];
}

/**
 * The store discovery result, grouped by chain (plan 0038, section 6.1 step 4).
 * The run creates nothing: a radius over a city returns 75 places of which half
 * are independent corner shops, so import is a second, explicit step.
 */
export interface DiscoveredPlaceGroup {
  brandKey: string | null;
  brandName: string | null;
  count: number;
  /** Whether a `Supermarket` row already carries this `externalBrandKey`. */
  known: boolean;
  supermarketId: string | null;
  /** A handful of places, for the owner to recognise the chain by. */
  sample: DiscoveredPlaceView[];
}

/**
 * One product as a source described it, and what became of it (plan 0086,
 * sections 3.1 and 10).
 *
 * **One row for every source kind.** A Mercadona product a walk found, a DEZA
 * listing and a printed leaflet name are three observations of the same kind of
 * thing, and `sourceKind` is the discriminator every code path reads. Nothing
 * parses `externalId`: it is the chain's own product id where the source has
 * one, and a hash of the normalized name and size where it does not.
 *
 * The fields fall into two groups, and the split is the contract. The first is
 * the **source's**, and every run rewrites it verbatim: `name`, `brand`, `ean`,
 * `unitSize`, `sizeUnit`, `soldByWeight`, `sizeFormat`, `categoryPath`, `url`,
 * `extra`. The second is a
 * **person's**, or the EAN rung's, and a run only reads it: `itemId`,
 * `candidateEntryId`, `status`, `matchedBy`, `confidence`, `decidedAt`.
 *
 * **A decision never rewrites the name** (D8). Accepting sets `itemId` and
 * touches none of the first group, so the item can be renamed to anything at all
 * and the next walk or file that produces the same key hits this same row.
 */
export interface SourceCatalogEntryView {
  id: string;
  supermarketId: string;
  /** The chain's id, or a hash of the normalized name and size for a source with none. */
  externalId: string;
  /** What kind of observation made this row. Not derived from the key's shape. */
  sourceKind: PriceSourceKind;
  /** Verbatim, Spanish, never rewritten by a decision. */
  name: string;
  brand: string | null;
  /** The one identifier that joins across chains. Leaflets and DEZA rarely fill it. */
  ean: string | null;
  unitSize: number | null;
  /**
   * The unit `unitSize` is in, as the source's own adapter stated it (plan
   * 0177). Null when `unitSize` is null, on a row no run has seen since that
   * plan, and for a size printed in a unit the catalog does not hold, such as
   * a length. The printed text cannot say it: one source converts `75cl` to
   * 750 and another keeps `6x33cl` at 198.
   */
  sizeUnit: SourceSizeUnit | null;
  /**
   * Whether the source sells the product by weight (plan 0181): a piece of
   * cheese, a tray of meat, loose fruit, whose weight is not the same on
   * every pack. The row then states no size (`unitSize` and `sizeUnit` are
   * null) and every price it holds is the price of a kilo. A product created
   * from it defaults to `KILOGRAM` with no size.
   *
   * False on a row no run has read whole since that plan, and for a source
   * whose payload has no field that says it.
   */
  soldByWeight: boolean;
  /**
   * The approximate weight of one piece, in grams, as the last run that saw
   * the row read it (plan 0244, section 5.5). The source's, so every run
   * rewrites it. Null whenever `unitSize` is set, and for a row whose source
   * states no weight.
   *
   * Independent of {@link soldByWeight}: a piece priced as one has a weight
   * and is not sold by weight. Optional until the harvester fills it on every
   * view it builds.
   */
  approxWeight?: number | null;
  /** The source's own size text, and half of the key for a source with no id. */
  sizeFormat: string | null;
  /**
   * The container the chain prints (`Brik`, `Botella`, `Pack-4`), verbatim, as
   * the last full read stated it (plan 0248). Null for a row whose source
   * prints none, which is every chain but Mercadona, and for a Mercadona row no
   * run has read whole since that plan. It tells two containers of one product
   * apart, and they are never proposed as each other.
   */
  packaging: string | null;
  /**
   * How many units the pack holds, as the last run that saw the row read it
   * (plan 0162). Null when the source stated no count. It is the source's, so
   * every run rewrites it exactly as it rewrites `sizeFormat`.
   */
  packCount: number | null;
  categoryPath: string[];
  /**
   * Every category path the chain files the product under, each root first,
   * in walk order, in the chain's own words (plan 0268). Context for the
   * curator and the queue, never a category of ours. After a run that
   * replaced the list, the first path is the one `categoryPath` holds. A run
   * that added to it keeps the stored paths in their order and appends, so
   * the first path can then differ from `categoryPath`. Empty for a row no
   * walk of its chain has stated paths for since that plan.
   */
  categoryPaths: string[][];
  url: string | null;
  /**
   * The address of the photo the chain prints for the product, verbatim, or
   * null (plan 0198). It is on the chain's own host. Shown in the queue so a
   * person can see what a link would be.
   */
  imageUrl: string | null;
  /**
   * The last observation's `extra` bag: a leaflet's page and raw text, a
   * chain's loyalty block, whatever the producer knew and the import does not
   * read (plan 0086, section 6.1).
   *
   * **Stored, shown, and never interpreted.** It is what lets a person decide a
   * row the import could not. If a rule ever wants to read something out of it,
   * that is the moment it becomes a field of the file schema, in a new version.
   */
  extra: Record<string, unknown> | null;
  /** Every observation adds one. */
  timesSeen: number;
  firstSeenAt: string;
  lastSeenAt: string;
  /** The run that created it. A revert deletes undecided rows by this and `lastRunId`. */
  firstRunId: string | null;
  /** The run that last observed it. An export is keyed on this. */
  lastRunId: string | null;
  /** Set on ACTIVE, and on CANDIDATE as the proposal. Opaque, as every catalog id is. */
  itemId: string | null;
  /**
   * A sibling row of this chain the fuzzy rung proposed, when that sibling has
   * no item yet (rung 4).
   *
   * It is how a leaflet name and a walk's product id meet: the admin creates the
   * item from whichever row carries the EAN, and both resolve.
   */
  candidateEntryId: string | null;
  status: SourceEntryStatus;
  /** Null when nothing answered, i.e. on an UNRESOLVED row. */
  matchedBy: ItemSourceMatch | null;
  /** 0..1. 1 for EAN and MANUAL, 0.6 for a fuzzy proposal, 0 for UNRESOLVED. */
  confidence: number;
  /** When the status left the queue, by a person or by the EAN rung. */
  decidedAt: string | null;
  /**
   * When every scope a whole walk counted lost this product (plan 0220,
   * section 4.3), and null while any of them still lists it. Written by the
   * delisting counter alone, and it never changes `status`.
   */
  delistedAt: string | null;
  /**
   * The latest price each scope stated for this row, one per scope (D3).
   *
   * Inline rather than a second call: there is one per scope and a chain has a
   * handful of scopes, and the queue cannot decide a row without seeing what it
   * is waiting on. An accept writes every one of these that is still valid.
   */
  prices: SourceEntryPriceView[];
  /**
   * The size the row's own price and comparison price imply, when it
   * disagrees with the stated one beyond about 15% (plan 0249), and null
   * otherwise. Written by the ingest alone, from what it read.
   *
   * **Evidence, never a correction.** `unitSize` stays what the source sent,
   * because the chain prints wrong comparison prices too. While it is set, a
   * product is created from the row only with a `unitSize` the request
   * names, and rung 4 neither proposes from the row nor proposes it. An
   * accept onto an existing product is untouched.
   */
  sizeDoubt: SourceEntrySizeDoubtView | null;
}

/** A size its own unit price disproves (plan 0249, section 3). */
export interface SourceEntrySizeDoubtView {
  /** The implied size, in {@link unit}. */
  implied: number;
  /** The base unit both sizes are compared in: grams, millilitres or units. */
  unit: UnitOfMeasure;
  /** `implied / stated`, with the stated size in the same unit. */
  ratio: number;
  /**
   * The comparison price's label the check read, as the chain printed it, or
   * null when the row's prices were not loaded with it.
   */
  label: string | null;
  /** The run whose observation recorded the doubt. */
  runId: string;
}

/**
 * The latest price one scope stated for one row (plan 0086, section 3.2).
 *
 * A chain has several leaflets at once because each is for a region, that is,
 * for a price scope, and two of them print the same product. The **decision**
 * about that product is one, for the chain; the **prices** are one per scope.
 * So they are a row of their own, and accepting the entry writes every one of
 * them that is still valid, each into its own scope and stamped with the run
 * that observed it.
 *
 * **And one per kind of source** (plan 0190). A website and a leaflet of one
 * chain can share a row, and each states its own price, so a row can hold two
 * prices for one scope, one of each kind.
 */
export interface SourceEntryPriceView {
  id: string;
  /** Opaque here, as every catalog id is. */
  priceScopeId: string;
  /**
   * The kind of the run that stated this price (plan 0190), which is the kind
   * an accept writes it to catalog under. It can differ from the `sourceKind`
   * of the row, which says who owns the text of the row: a row that a website
   * walk owns can hold a leaflet price.
   *
   * Null only for a price from before plan 0190 whose kind could not be
   * read. Such a price is shown and is not written by an accept.
   */
  sourceKind: PriceSourceKind | null;
  /**
   * The till price for one unit. Null when the source stated only a comparison
   * figure, a per kilogram price with no pack price.
   */
  price: number | null;
  currency: string;
  /** The source's own normalized price, stored verbatim and never recomputed. */
  unitPrice: number | null;
  /**
   * What the adapter says that number is per. It is the text the source
   * printed when that text is true of the number, and the adapter's own `L`,
   * `kg` or `ud` when the source labelled another figure (plan 0189). Display
   * text, never a unit: {@link unitBasis} is the unit.
   */
  unitPriceLabel: string | null;
  /**
   * What {@link unitPrice} is per, read from the label by the table catalog
   * reads its own prices with (plans 0157 and 0189). Null for a label the
   * table does not name.
   */
  unitBasis: UnitBasis | null;
  /** A file's window. Null for a storefront price, which has none. */
  validFrom: string | null;
  validUntil: string | null;
  /** The observation's `extra` bag at the time. Shown, never read by a rule. */
  details: Record<string, unknown> | null;
  /** When the source stated it. */
  observedAt: string;
  /** The run that observed it, and the run an accept stamps its price row with. */
  runId: string | null;
}

/**
 * One shop a source names, and the catalog location it points at once somebody
 * says which (plan 0084, section 6).
 *
 * **The key is the source's own code, not the name it prints.** DEZA labels each
 * shop `T1` to `T7`, `C1`, `C2` and `Z1` in the markup and prints "Ronda del
 * Marrubial" beside it. Only the first survives a rename, and a mapping keyed on
 * the display name detaches the day marketing retitles a shop, into `UNMAPPED`,
 * which reads as "they closed it".
 */
export interface SourceLocationView {
  id: string;
  supermarketId: string;
  /** The source's own key for the shop, e.g. `T1`. */
  externalId: string;
  /** What the source displayed, exactly. */
  printedName: string;
  /** The catalog location this is, set on `ACTIVE` only. */
  supermarketLocationId: string | null;
  status: SourceLocationStatus;
  /** `NAME_SIZE` for the default exact name match, `MANUAL` when a person bound it. */
  matchedBy: ItemSourceMatch;
  firstSeenAt: string;
  lastSeenAt: string;
  /** The run that created the row, and the run that last saw the shop. */
  firstRunId: string | null;
  lastRunId: string | null;
  /**
   * The chain's shops this row may be, best first, at most three (plan 0154).
   *
   * Filled on an `UNMAPPED` row only, and empty on every other status. A
   * candidate is a suggestion: nothing maps a shop but `PUT .../location`.
   */
  candidates: SourceLocationCandidate[];
}

/**
 * One catalog shop an unmapped source shop may be (plan 0154, section 1).
 *
 * `score` is the share of the printed name's tokens that the location's label,
 * address or postal code holds, and `strong` says it holds every one of them.
 */
export interface SourceLocationCandidate {
  supermarketLocationId: string;
  label: LocalizedText | null;
  address: string | null;
  postalCode: string | null;
  score: number;
  strong: boolean;
  /**
   * The chain's own shop list names a shop with this row's code, and that shop
   * is linked to this location (plan 0222). A proposal, never a mapping.
   */
  sameCode?: boolean;
}

// --- Run requests ----------------------------------------------------------

/**
 * Start a run. Which fields matter depends on `mode` (plan 0086, section 9):
 * STORE_DISCOVERY takes a postal code and a radius; CATALOG_DISCOVERY takes a
 * supermarket, and a `priceScopeId` when the chain's adapter yields prices;
 * FILE_IMPORT takes a supermarket, a scope, a source kind and a document.
 * Answers a conflict carrying the active run's id when one is already in
 * progress for that supermarket.
 */
export interface SpawnHarvestRunRequest extends AdminCredential {
  mode: HarvestRunMode;
  supermarketId?: string;
  /**
   * The scope the prices are written for.
   *
   * Required for a FILE_IMPORT, and for a CATALOG_DISCOVERY of a chain whose
   * adapter yields prices and names none of its own (`carrefour-web`). A
   * `deza-web` discovery accepts one and ignores it, because the site prints no
   * price and a required field that does nothing is a lie in a form.
   */
  priceScopeId?: string;
  /**
   * The scopes a walk covers, one warehouse each (plan 0108, section 2).
   *
   * Required and non-empty for a `mercadona-api` catalog discovery, and read by
   * nothing else. Each scope's own `externalKey` **is** the warehouse the walk
   * fetches, so the two cannot disagree: the pair used to be `config.warehouse`
   * and a scope chosen at the spawn, and a run configured for one and started
   * with the other wrote a whole crawl of prices under the wrong label with no
   * error anywhere.
   *
   * A list and not one id, because the cost of a walk is dominated by the
   * product detail phase and that phase is shared across warehouses: six
   * warehouses are about 5,300 requests together against 26,298 apart. Which
   * scopes a run may take is {@link AdapterCapabilities.walkablePriorities}, and
   * a scope with no `externalKey` is refused because there is no warehouse to
   * walk for it.
   */
  priceScopeIds?: string[];
  postalCode?: string;
  country?: string;
  radiusMetres?: number;
  /** Restrict a store discovery run's report to these `brand:wikidata` keys. */
  brandKeys?: string[];
  /**
   * Restrict a store discovery run to the shops in these postal codes, for a
   * chain that publishes its own shop list (plan 0106, section 4).
   *
   * The match is on the shop's **own** postal code, exactly. A radius here
   * would rebuild the ambiguity plan 0038 section 2.8 found in OpenStreetMap,
   * where the twelve Mercadonas inside 14013's bounding box sit in four other
   * codes; the chain states each shop's code itself, so an exact match is a
   * well posed question.
   *
   * **An empty array and an absent field are the same thing**, which is every
   * shop. What the filter saves is not the one request for the document, which
   * is read whole either way: it is the second request kind, because a run
   * filtered to four codes resolves four warehouses instead of 1,213.
   */
  postalCodes?: string[];
  /**
   * What observed the products in a FILE_IMPORT's document, which is what its
   * rows and its prices are stamped with (plan 0086, section 6.2).
   *
   * **Not what the upload is.** A re-imported Mercadona walk stamps
   * `OFFICIAL_API`, because that is what saw the price; the upload only carried
   * it. It must be one of the three official kinds: no upload may write a user
   * kind, which is the rule `catalog.addPrices` already enforces.
   */
  sourceKind?: PriceSourceKind;
  /**
   * The file, for a FILE_IMPORT run (plan 0086, section 6). Validated against
   * its own versioned schema by the gateway before it crosses the broker, and
   * by the harvester again at run start: the harvester owns the schema version,
   * and a broker message is not a trusted input.
   */
  document?: HarvestDocument;
  /**
   * The admin validity override, as YYYY-MM-DD local days in Spain. Required
   * when the document's own bound is null, and offered always; the backend
   * turns both into Europe/Madrid instants.
   */
  validFrom?: string | null;
  validUntil?: string | null;
  /**
   * Read product pages for the EAN instead of crawling the assortment (plan
   * 0090, section 12.1). `carrefour-web` only.
   *
   * **It is a switch and not a mode**, because it is the same run against the
   * same chain asking a second question of the same pages. A price crawl reads
   * 851 listing pages in about an hour and is complete on its own terms; a
   * backfill reads one product page per product that has no EAN yet, which is
   * of the order of 18,000 loads the first time and almost none after it.
   *
   * **The two never happen in one run.** A price crawl that waited for the
   * backfill is a price crawl that never finishes, so a backfill is started
   * on its own, can be aborted at any point, and loses nothing when it is: an
   * EAN is written as it is read, and a product that already has one is never
   * fetched again.
   */
  detailBackfill?: boolean;
  /**
   * The scopes that also receive what this run writes at a walked scope (plan
   * 0118).
   *
   * A copy fetches nothing: 52 Mercadona warehouses fall into 10 price
   * signatures, so one walk per group written to every member of it costs a
   * tenth of the requests. Every copied row records the scope it was read at.
   * `CATALOG_DISCOVERY` only, and never with {@link detailBackfill}.
   */
  scopeCopies?: ScopeCopy[];
  /**
   * What the run writes of what it read (plan 0119, section 7). Default
   * `PRICES_AND_AVAILABILITY`.
   *
   * `CATALOG_DISCOVERY` only, and never with {@link detailBackfill}. `PRICES` is
   * refused for an adapter that states no price. The resolved value is stored
   * on the run's input, so a run says what it did after a default changes.
   */
  writes?: HarvestRunWrites;
  /**
   * Which products a Mercadona walk fetches the detail of (plan 0119, section
   * 5). Default `NEW`, for an adapter whose capability `skipsKnownDetails` is
   * true, and `ALL` for every other one.
   *
   * `CATALOG_DISCOVERY` only. Stating it for an adapter that has no detail
   * phase to skip is refused; leaving it out is not, and resolves to `ALL`.
   */
  details?: HarvestDetailFetch;
}

/**
 * One walked scope and the scopes its prices and availability are copied to
 * (plan 0118, section 2).
 *
 * A target is any tier and needs no `externalKey`, because nothing is fetched
 * for it. It receives a copy from one `from` at most, and it is never walked in
 * the same run, so a copy never lands on top of a walk.
 */
export interface ScopeCopy {
  /** A scope the run writes, by id. */
  from: string;
  /** The scopes that receive a copy of what the run wrote at `from`. */
  to: string[];
}

/**
 * Everything one run observed, as a file (plan 0086, section 6.2).
 *
 * Offered on a finished `CATALOG_DISCOVERY` or `FILE_IMPORT`. **A later run of
 * the same chain moves rows out of the answer as it observes them again**, since
 * the set is every row whose `lastRunId` is this run, so the newest run of a
 * chain is the one to export.
 */
export interface ExportHarvestRunRequest extends AdminCredential {
  runId: string;
}

/**
 * The document a run exported, with what a caller needs to name the file.
 *
 * The ids ride beside the document rather than being read out of its `hints`,
 * because the hints are for the upload screen and nothing may depend on them
 * being there.
 */
export interface HarvestRunExportResult {
  /** The chain the run was for. */
  supermarketId: string;
  /** The scope the run's prices were observed for, null when it had none. */
  priceScopeId: string | null;
  document: HarvestDocument;
}

export interface HarvestRunIdRequest extends AdminCredential {
  runId: string;
}

export interface ListHarvestRunsRequest extends PageQuery, AdminCredential {
  supermarketId?: string;
  mode?: HarvestRunMode;
  status?: HarvestRunStatus;
  /**
   * Reverted runs only, or unreverted runs only (plan 0082, section 6). Absent
   * lists both, which is what the runs screen asks for.
   *
   * A filter of its own rather than a status, because a revert does not change
   * how the run ended: a reverted run is still the COMPLETED or FAILED run it
   * was.
   */
  reverted?: boolean;
  /** The runs started from this preset (plan 0120, section 7). */
  presetId?: string;
  /** The runs started by this schedule (plan 0206, section 9). */
  scheduleId?: string;
  /** The runs of one trigger, such as only the scheduled ones. */
  trigger?: HarvestRunTrigger;
}

// --- Run presets (plan 0120) -----------------------------------------------

/**
 * What a preset saves: the request a spawn receives, less the credential and
 * less `supermarketId`, which is the preset's own column (plan 0120, section 3).
 *
 * The file import fields are left out too. A `FILE_IMPORT` is never a preset,
 * because it needs a document uploaded at the time.
 *
 * **What is stored is the validated request**, with the defaults of plan 0119
 * resolved, so a preset that saved `details: NEW` keeps saying `NEW` if the
 * default ever changes.
 */
export type HarvestRunPresetInput = Omit<
  SpawnHarvestRunRequest,
  | keyof AdminCredential
  | 'supermarketId'
  | 'sourceKind'
  | 'document'
  | 'validFrom'
  | 'validUntil'
>;

/**
 * A run's own request as the run view states it (owner decision 129b): a
 * preset's input, and for a `FILE_IMPORT` the source kind and the window the
 * spawn stored beside it.
 *
 * **A type of its own so a preset still cannot carry them.** A preset is
 * {@link HarvestRunPresetInput}, which leaves the file import fields out, and
 * this type is only ever read off a run.
 *
 * Every field it adds is absent on a run of another mode, and on a file import
 * stored before the run view read them, never null.
 */
export interface HarvestRunInputRecord extends HarvestRunPresetInput {
  /**
   * What the prices of a `FILE_IMPORT` are stamped with: what observed them,
   * not what uploaded them. The spawn stores one of the three official kinds,
   * but the schema and the reader accept any `PriceSourceKind`.
   */
  sourceKind?: PriceSourceKind;
  /**
   * The window of a `FILE_IMPORT`'s prices as the spawn resolved it: ISO 8601
   * instants, **not** the local days a spawn request takes. Both or neither:
   * absent when the document stated no window and none was given, which is
   * what a walk's export is.
   */
  validFrom?: string;
  validUntil?: string;
}

export {
  isNarrowedRun,
  isNarrowedRunRequest,
  walkedUnderSameConfig,
} from './run-narrowing';
export type { NarrowableRunRequest } from './run-narrowing';

/** The latest run started from a preset, for the presets list. */
export interface HarvestRunPresetLastRun {
  id: string;
  status: HarvestRunStatus;
  requestedAt: string;
}

/** One saved run request (plan 0120, section 6). */
export interface HarvestRunPresetView {
  id: string;
  supermarketId: string;
  name: string;
  input: HarvestRunPresetInput;
  createdAt: string;
  updatedAt: string;
  /** The latest run started from this preset, null when none was. */
  lastRun: HarvestRunPresetLastRun | null;
  /**
   * About how long a run of this preset takes (plan 0206, section 8). Always
   * present on what the harvester answers.
   */
  estimate?: RunEstimate;
}

/** A chain's presets, or every chain's, ordered by name. */
export interface ListHarvestRunPresetsRequest
  extends PageQuery, AdminCredential {
  supermarketId?: string;
}

export interface HarvestRunPresetIdRequest extends AdminCredential {
  presetId: string;
}

/**
 * Save a run request under a name. Refused when the name is already used in
 * the chain in any case, and when the input would not pass a spawn's
 * validation.
 */
export interface CreateHarvestRunPresetRequest extends AdminCredential {
  supermarketId: string;
  name: string;
  input: HarvestRunPresetInput;
}

/**
 * Rename a preset, replace its input, or both. `input` is replaced whole and
 * validated again. The chain of a preset never changes.
 */
export interface UpdateHarvestRunPresetRequest extends AdminCredential {
  presetId: string;
  name?: string;
  input?: HarvestRunPresetInput;
}

// --- Schedules (plan 0206) ---------------------------------------------------

/** The last run a schedule started, for its row. */
export interface HarvestScheduleLastRun {
  id: string;
  status: HarvestRunStatus;
  requestedAt: string;
}

/** One schedule (plan 0206, section 4.3). */
export interface HarvestScheduleView {
  id: string;
  presetId: string;
  presetName: string;
  supermarketId: string;
  /** `HH:mm`, 24 hour, in {@link timezone}. */
  timeOfDay: string;
  /** ISO numbers, 1 is Monday and 7 is Sunday. */
  daysOfWeek: number[];
  /** An IANA name. */
  timezone: string;
  enabled: boolean;
  /** The next slot, null while the schedule is off. */
  nextRunAt: string | null;
  /**
   * Why no run can start at `nextRunAt` as things are now, or null (section
   * 6). Computed on read, so the back office can show it before the slot.
   */
  blockedBy: HarvestScheduleBlock | null;
  /** The slot the last fire was for. */
  lastSlotAt: string | null;
  lastOutcome: HarvestScheduleOutcome | null;
  lastOutcomeAt: string | null;
  /** The refusal, or the run that was in the way. */
  lastOutcomeNote: string | null;
  lastRun: HarvestScheduleLastRun | null;
  /** About how long a run of its preset takes. */
  estimate: RunEstimate;
  createdAt: string;
  updatedAt: string;
}

/** Ordered by `nextRunAt`, with the schedules that are off last. */
export interface ListHarvestSchedulesRequest
  extends PageQuery, AdminCredential {
  supermarketId?: string;
  presetId?: string;
}

export interface HarvestScheduleIdRequest extends AdminCredential {
  scheduleId: string;
}

/**
 * Start a preset by itself at a time of day. Refused unless
 * `acknowledgedAutomaticFetch` is true, which says the warning was shown.
 *
 * A schedule can be created while the source row is off, while the scheduler
 * is off, and while the preset would be refused: each of those is a state that
 * changes, and `blockedBy` and `lastOutcome` report it.
 */
export interface CreateHarvestScheduleRequest extends AdminCredential {
  presetId: string;
  timeOfDay: string;
  daysOfWeek: number[];
  /** Absent is `Europe/Madrid`. */
  timezone?: string;
  acknowledgedAutomaticFetch: boolean;
}

/** Change when a schedule fires. Its preset never changes. */
export interface UpdateHarvestScheduleRequest extends AdminCredential {
  scheduleId: string;
  timeOfDay?: string;
  daysOfWeek?: number[];
  timezone?: string;
}

/**
 * Switch a schedule on or off. Switching on needs
 * `acknowledgedAutomaticFetch: true`, as a create does.
 */
export interface SetHarvestScheduleEnabledRequest extends AdminCredential {
  scheduleId: string;
  enabled: boolean;
  acknowledgedAutomaticFetch?: boolean;
}

// --- Discovered place requests ---------------------------------------------

export interface ListDiscoveredPlacesRequest
  extends PageQuery, AdminCredential {
  runId?: string;
  brandKey?: string;
  status?: DiscoveredPlaceStatus;
  /**
   * ISO 3166-1 alpha-2, lowercase. Paired with {@link postalCode}, which is only
   * unique within a country.
   */
  country?: string;
  /**
   * The places **located in** this code, whichever run found them (plan 0097,
   * section 9). It reads the place's own postal code and never the run's, so it
   * answers the question a postal code detail screen asks: what would somebody
   * living here be shown.
   */
  postalCode?: string;
}

/**
 * Promote one discovered place into a `Supermarket` + `SupermarketLocation`.
 * The chain is created on demand rather than up front, because one run returns 17
 * brands and the owner will never shop at most of them.
 */
export interface ImportDiscoveredPlaceRequest extends AdminCredential {
  placeId: string;
  /** Attach to an existing chain instead of resolving by `brand:wikidata`. */
  supermarketId?: string;
  /**
   * The scope the new location prices against. When omitted, the chain's scope
   * whose `externalKey` is the place's {@link DiscoveredPlaceView.scopeKey}, and
   * a `STORE` scope of its own when the place declares none (plan 0152,
   * section 1).
   */
  priceScopeId?: string;
  /**
   * Create a new shop even though the catalog holds one the place may be
   * (plan 0152, section 2). Without it, a match answers 409
   * `place_matches_location` and writes nothing.
   */
  force?: boolean;
  /**
   * The chain to create when no chain matches the place (plan 0153). The
   * operator names it and says which language the name is in, which is what
   * an OpenStreetMap place cannot say for itself. A chain that already
   * matches, by the place or by this name, is used instead.
   */
  newChain?: NewChainInput;
}

/** A chain an import creates, named by the operator (plan 0153). */
export interface NewChainInput {
  name: string;
  locale: ContentLocale;
}

/** Bind a place to a shop the catalog already holds (plan 0152, section 3). */
export interface LinkDiscoveredPlaceRequest extends AdminCredential {
  placeId: string;
  /**
   * The shop the person named. It decides the chain (plan 0193): a place that
   * resolves to no chain links to it with no question.
   */
  supermarketLocationId: string;
  /**
   * Link although the place resolves to another chain than the shop belongs
   * to (plan 0193). Without it that case answers 409
   * `place_names_another_chain` and writes nothing. It mirrors `force` on
   * import.
   */
  acrossChains?: boolean;
}

/**
 * What a link did (plan 0193): the place, now imported and naming its shop,
 * and each thing the link wrote on the shop because the shop lacked it. An
 * empty `filled` is a link that wrote only the mark.
 */
export interface PlaceLinkResult {
  place: DiscoveredPlaceView;
  filled: PlaceLinkField[];
  /**
   * The shop that already holds the reference of the place (plan 0195).
   *
   * Present only when the shop linked had no reference and the link could not
   * give it this one, because the catalog holds one shop for each reference.
   * The link is made all the same: `filled` then lacks `EXTERNAL_REF`, and
   * the place names its shop through `supermarketLocationId`. Null when that
   * shop was gone by the time it was read.
   */
  refHeldBy?: LocationRefHolder | null;
}

/**
 * One catalog shop a discovered place may be. The places list carries them on
 * a `NEW` place (plan 0193), and the 409 `place_matches_location` lists them
 * under `details.candidates` (plan 0152, section 2).
 */
export interface PlaceLocationCandidate {
  supermarketLocationId: string;
  /** The chain of the shop, which a place with no chain cannot say itself. */
  supermarketId: string;
  label: LocalizedText | null;
  address: string | null;
  city: string | null;
  postalCode: string | null;
  rung: PlaceMatchRung;
  /**
   * How far the shop is from the place, in whole metres. Null for a shop with
   * no position.
   */
  metres: number | null;
}

/**
 * Link every `NEW` place to the shop that was made from it (plan 0193).
 *
 * A place is linked when exactly one catalog shop carries its `externalRef`
 * and that shop names the same `externalProvider`. Nothing else links here,
 * and no distance does.
 */
export interface LinkPlacesByRefRequest extends AdminCredential {
  /** Write the links. Absent or false answers what a call would do. */
  apply?: boolean;
}

/** One place the bulk act links, or would link without `apply`. */
export interface PlaceRefLink {
  place: DiscoveredPlaceView;
  /** The one shop that carries the reference of the place. */
  shop: PlaceLocationCandidate;
  /** What the link fills on the shop, or would fill. */
  filled: PlaceLinkField[];
}

/** One place the bulk act left alone, with the shops that made it do so. */
export interface PlaceRefSkip {
  place: DiscoveredPlaceView;
  reason: PlaceLinkSkipReason;
  shops: PlaceLocationCandidate[];
}

export interface LinkPlacesByRefResult {
  /** Whether this call wrote. False is the dry answer. */
  applied: boolean;
  linked: PlaceRefLink[];
  skipped: PlaceRefSkip[];
}

export interface DiscoveredPlaceIdRequest extends AdminCredential {
  placeId: string;
}

export interface GroupDiscoveredPlacesRequest extends AdminCredential {
  runId?: string;
  /** How many places to include per group as a sample. */
  sampleSize?: number;
}

export interface DiscoveredPlaceGroupsResult {
  groups: DiscoveredPlaceGroup[];
}

// --- Source entry requests (plan 0086, sections 7 and 10) -------------------

/**
 * The queue, of one chain or of every chain.
 *
 * **The chain narrows the read, it does not address it.** The table is unique on
 * (`supermarketId`, `externalId`), so a row's key means nothing outside its
 * chain, but the row itself names its chain and the queue is one queue: an
 * operator working it through has no reason to be asked which chain's rows are
 * waiting before he can see that any are. Absent `supermarketId` lists every
 * chain's, newest first, which is the order the queue reads in anyway.
 *
 * Absent `status` lists the two that are waiting for a person, which is what the
 * back office asks for; the other two are reachable so a decision can be looked
 * up and undone.
 *
 * Pages on (`lastSeenAt`, `id`) descending, which is the order a queue reads in.
 * `unmatchedOnly` is gone: it was the `NOT EXISTS` over `item_source_refs`, and
 * `status` says it now.
 */
export interface ListSourceEntriesRequest extends PageQuery, AdminCredential {
  /** One chain's rows. Absent lists every chain's. */
  supermarketId?: string;
  status?: SourceEntryStatus;
  /**
   * Which kind of observation to show, so an operator working through a
   * leaflet's rows is not interleaved with a walk's 4,000.
   */
  sourceKind?: PriceSourceKind;
  /** Free text over the name, the brand and the EAN. */
  query?: string;
  /**
   * Only the rows whose brand keys to this (plan 0124, section 7).
   *
   * The value is keyed before it is matched, so `El Pozo` and `elpozo` find the
   * same rows. A value that makes no key at all matches nothing rather than
   * being refused: a person typing punctuation gets an empty list, not an
   * error.
   */
  brandKey?: string;
  /**
   * True lists only the rows every counted scope lost (`delistedAt` set),
   * false leaves them out, and absent lists both (plan 0220, section 12).
   */
  delisted?: boolean;
  /**
   * True lists only the rows whose size their own price and comparison price
   * disprove (`sizeDoubtImplied` set, plan 0249), false leaves them out, and
   * absent lists both (admin plan 0072).
   */
  sizeDoubt?: boolean;
  /**
   * The one row with this id, whatever its status (admin plan 0073). Every
   * other filter given still applies, and with no `status` the default
   * `CANDIDATE` and `UNRESOLVED` clause is not added, because the row a link
   * names can be decided already.
   */
  entryId?: string;
}

export interface SourceEntryIdRequest extends AdminCredential {
  entryId: string;
}

/** The source rows that name one product (plan 0160). */
export interface ListSourceEntriesByItemRequest
  extends PageQuery, AdminCredential {
  itemId: string;
}

/** A source row on the product's own read, with its EAN counted (plan 0160). */
export interface ItemSourceEntryView extends SourceCatalogEntryView {
  /**
   * How many rows of this chain carry this EAN, this row included. More than
   * one says the chain lists the same barcode twice. Null for a row with no
   * EAN.
   */
  eanSharedBy: number | null;
  /**
   * The other rows of this chain and source kind that are bound to the same
   * product and hold an open price at a scope this row also holds an open
   * price at (plan 0191). Their ids, oldest decision first.
   *
   * Catalog keeps one current price per product, scope and kind, so two such
   * rows cannot both be shown. When their amounts differ and they are not
   * both sold by weight, neither price is written until a person makes a
   * second product or removes a row. Empty for a row that is not `ACTIVE`.
   */
  scopeSharedWith: string[];
}

/**
 * A row as the queue answers it, with the brands its printed brand names
 * (plan 0178).
 *
 * Composed at the gateway, as the brand suggestions are: the registry lives in
 * catalog and the harvester holds no copy of it, so the harvester answers the
 * rows and catalog answers what each printed key names.
 *
 * **Several brands is an ordinary answer.** The key's own brand comes first,
 * and every brand a homonym points that key at follows. One printed name can
 * belong to two businesses, and which one made this product is read from the
 * product, by a person or by the curator. Empty when the row prints no brand
 * or nothing registered answers to it.
 */
export interface QueuedSourceEntryView extends SourceCatalogEntryView {
  brandMatches: BrandMatchView[];
}

/** Bind a queued row to a product the catalog already holds. */
export interface AcceptSourceEntryRequest extends AdminCredential {
  entryId: string;
  itemId: string;
}

/**
 * Create the product a queued row is for, and bind it, in one call.
 *
 * **Every field is optional**, because the row already holds a default for each:
 * `name.es` from `name`, the brand, the EAN, the size, the category the source's
 * own tree mapped to, and the default unit its size text mapped to. An operator
 * changes what he wants to change and sends only that.
 *
 * The row keeps what the source printed whatever the item ends up called (D8),
 * and `name.en` may be absent, which plan 0079 made legal: a shopper in English
 * sees the Spanish name through the fallback.
 */
export interface CreateItemFromSourceEntryRequest extends AdminCredential {
  entryId: string;
  name?: { es?: string; en?: string };
  brand?: string | null;
  ean?: string | null;
  unitSize?: number | null;
  /** Override the pack count the row read (plan 0162). Null creates a product with none. */
  packCount?: number | null;
  /**
   * How many loose pieces the product holds (plan 0278), stated by whoever
   * decides the row (plan 0285). It has no fallback to the row, because a source
   * entry holds none. Absent and null create a product with none. Catalog checks
   * it against the product as it will be saved and refuses a value its rules do
   * not allow. On this per row route the refusal answers
   * `item_piece_count_not_allowed`.
   */
  pieceCount?: number | null;
  /**
   * Override the categories the source's own path resolves to, as one or more
   * leaf slugs in the order meant (plan 0166, section 3). Absent resolves from
   * the row's `categoryPath`. Slugs rather than ids, because a decisions file is
   * read by a person; an unknown slug is refused with `category_not_found`.
   */
  categorySlugs?: string[];
  /** Override the unit the source's own size text mapped to. */
  defaultUnit?: UnitOfMeasure;
}

/**
 * What deciding a queued row did (plan 0086, section 7).
 *
 * `pricesWritten` is the point of answering anything beyond the row. The run
 * that observed the price is over by then, and without writing here an admin who
 * works the queue after an eighteen minute walk would have to run it again to
 * get the prices he just resolved. **Zero is a normal answer**: a DEZA row holds
 * no price because the site prints none, and the back office says so rather than
 * reading it as a failure.
 */
export interface SourceEntryAcceptResult {
  entry: SourceCatalogEntryView;
  /** How many `item_prices` rows the accept wrote, across every scope on the row. */
  pricesWritten: number;
  /** The product this call created, or null when it bound an existing one. */
  createdItem: ItemView | null;
  /**
   * The scopes whose price was not written, because another bound row of the
   * chain states another amount there (plan 0191). The row is bound all the
   * same. Empty when every open price of the row was sent.
   */
  pricesWithheld: SourceEntryPriceWithheld[];
  /**
   * What settling the product the row left did (plan 0191). Null when the row
   * was not bound before, or was bound to this same product.
   */
  settled: SettleItemAtChainResult | null;
}

/**
 * A price that was not sent to catalog (plan 0191, after plan 0155).
 *
 * Two rows of one chain and one source kind are bound to one product, both
 * hold an open price at one scope, and the amounts differ. Catalog keeps one
 * current price there, and no rule picks between two packs. The price that
 * was current before stays and ages until a person makes a second product or
 * removes a row.
 */
export interface SourceEntryPriceWithheld {
  /** The row whose price was not sent. */
  entryId: string;
  priceScopeId: string;
  /** The other bound rows that state another amount at that scope. */
  otherEntryIds: string[];
  /**
   * Present and true when the price was not sent for another reason (plan
   * 0190): it is a price from before that plan whose kind could not be read,
   * and a price is never sent under a guessed kind. `otherEntryIds` is then
   * empty. The row is still bound, and a row with no other open price is
   * offered with no price.
   */
  kindUnknown?: true;
}

/** The products a usage question names (plan 0239). */
export interface SourceEntryItemUsageRequest extends AdminCredential {
  /** At most `ITEM_USAGE_MAX_IDS` products. */
  itemIds: string[];
}

/** What the harvester holds that names one product (plan 0239). */
export interface SourceEntryItemUsage {
  itemId: string;
  /** Rows whose `itemId` is the product, whatever their status. */
  rowCount: number;
  /** The chains of the product's `ACTIVE` rows, each once, sorted. */
  activeSupermarketIds: string[];
}

/** One entry per product asked about, the ones nothing names included. */
export interface SourceEntryItemUsageResult {
  usage: SourceEntryItemUsage[];
}

/** Settle a product at a chain (plan 0191). */
export interface SettleItemAtChainRequest extends AdminCredential {
  itemId: string;
  supermarketId: string;
  /** True answers what a call would do, and writes nothing. */
  dryRun?: boolean;
}

/**
 * What settling a product at a chain did, or with `dryRun` would do (plan
 * 0191). The two answers have one shape and count the same things.
 */
export interface SettleItemAtChainResult {
  itemId: string;
  supermarketId: string;
  dryRun: boolean;
  /** The rows of the chain that are bound to the product now. */
  boundEntryIds: string[];
  /**
   * Price rows a harvest run wrote that were removed from the product. Only
   * what no bound row accounts for. A scope at which a bound row holds a
   * price row, open or not, loses only a row of the run of the row that left
   * or of the run of the price the bound rows state there now.
   */
  pricesWithdrawn: number;
  /** The same rows by scope and kind. A pair that lost no row is left out. */
  pricesWithdrawnAt: {
    priceScopeId: string;
    sourceKind: PriceSourceKind;
    deleted: number;
  }[];
  /**
   * Prices of the bound rows that are the current price of their scope and
   * kind in catalog after the call, one per scope and kind. A price catalog
   * already held as current changes nothing, so this counts what is stated
   * and current, not what changed. `pricesWritten` counts that.
   */
  pricesRestated: number;
  /**
   * Prices a bound row states that are **not** the current price of their
   * scope and kind. Catalog holds a newer row there that says something
   * else, written by a run that no bound row and no leaving row names, and
   * that row stays. A row can hold an older observation than catalog does: a
   * file import stamps the instant of its document.
   */
  pricesNotCurrent: { priceScopeId: string; sourceKind: PriceSourceKind }[];
  /**
   * Prices a bound row states that catalog cannot write, because the scope
   * the price was copied from is gone. Nothing at that scope and kind
   * changed.
   */
  pricesNotWritable: {
    priceScopeId: string;
    sourceKind: PriceSourceKind;
    copiedFromScopeId: string;
  }[];
  /**
   * `item_prices` rows catalog inserted for those statements. Zero on a
   * product that was already settled: a second call changes nothing.
   */
  pricesWritten: number;
  /**
   * Statements catalog did not apply, because it holds the price of that run
   * at that scope under another kind than the run's. The price stays under
   * the kind it was written with, and nothing at that scope and kind changes.
   */
  pricesKeptAsWritten: {
    priceScopeId: string;
    sourceKind: PriceSourceKind;
    heldAs: PriceSourceKind;
  }[];
  /** Prices of the bound rows that were not sent, and the rows they met. */
  pricesWithheld: SourceEntryPriceWithheld[];
  /**
   * The scopes whose offer was removed. Always empty while a bound row of the
   * chain names the product: a chain that lists a product sells it.
   */
  offersRemoved: string[];
  /** The offers that stayed although no bound row names the product, and why. */
  offersKept: { priceScopeId: string; reason: OfferKeptReason }[];
  /** Shop rows of the chain's shops that were removed whole. */
  shopRowsRemoved: number;
  /** Shop rows that keep a position a person typed, with no availability now. */
  shopRowsCleared: number;
  /** Shop rows whose availability a person wrote. Left alone. */
  shopRowConflicts: { supermarketLocationId: string; held: boolean | null }[];
}

// --- Bulk entry decisions (plan 0100) ---------------------------------------

/**
 * The row as the decisions file saw it, and the check that it still says so.
 *
 * A row whose status has moved was decided by somebody else, so `status` is
 * always compared. Beside it an operation carries `lastSeenAt`, `observed`, or
 * both, and each one present is compared (plan 0277):
 *
 * - `lastSeenAt` refuses a row that a later run observed again, because it may
 *   now say something different from what was decided about (plan 0100). It
 *   stands in for that question, and it also refuses every row a walk saw
 *   again unchanged, which is most of them.
 * - `observed` asks the question itself: the fields the decision was made on,
 *   as the decider read them. A row that still says the same is the row that
 *   was decided about, however often a walk saw it since, and a row that says
 *   something else is refused.
 *
 * A file with neither is refused as malformed by the harvester.
 */
export interface SourceEntryExpectation {
  status: SourceEntryStatus;
  /** ISO 8601, exactly as `SourceCatalogEntryView.lastSeenAt` printed it. */
  lastSeenAt?: string;
  /** The fields the decision was made on, as the queue view printed them. */
  observed?: SourceEntryObserved;
}

/**
 * The content of a queued row that a decision depends on (plan 0277, section
 * 1), each field exactly as {@link SourceCatalogEntryView} prints it. Every
 * field is present, with `null` where the row holds nothing, so a reader can
 * tell what was guarded.
 *
 * Prices are left out on purpose: a bind writes the prices the row holds when
 * the file lands, and a price that moves every week would refuse a decision
 * that does not depend on it.
 */
export interface SourceEntryObserved {
  name: string;
  brand: string | null;
  ean: string | null;
  sizeFormat: string | null;
  unitSize: number | null;
  sizeUnit: SourceSizeUnit | null;
  packCount: number | null;
  soldByWeight: boolean;
  approxWeight: number | null;
  /**
   * The container the chain printed (decision 154a): the matcher tells a can
   * from a bottle of one name and size by it, so a row whose packaging moved
   * is no longer the row the decision was about.
   */
  packaging: string | null;
}

/** Bind a queued row to a product, named directly or by a `ref` of this request. */
export interface AcceptSourceEntryOperation {
  op: 'accept';
  entryId: string;
  /** A product catalog already holds. Exactly one of this and `itemRef`. */
  itemId?: string;
  /** A product a `createItem` operation of this same request creates. */
  itemRef?: string;
  expect: SourceEntryExpectation;
}

/**
 * Create the product a queued row is for, and bind the row to it.
 *
 * `ref` names the product inside this request so a second row of the same
 * product can be bound to it by `itemRef` before the database has issued an id.
 *
 * **No English name is fetched here**, which is the one way this differs from
 * the per row route. That route pays one extra request to the chain for the one
 * product an operator is looking at; a thousand of them would be a thousand
 * requests inside one call, and the file already carries the name it decided on.
 * Every field the item omits falls back to what the row itself holds.
 */
export interface CreateItemFromSourceEntryOperation {
  op: 'createItem';
  entryId: string;
  ref: string;
  item: {
    name?: { es?: string; en?: string };
    brand?: string | null;
    ean?: string | null;
    unitSize?: number | null;
    /** Plan 0162. Absent takes the row's own count. */
    packCount?: number | null;
    /**
     * Plan 0285. The pieces of plan 0278, with no fallback to the row: absent
     * and null create a product with none. A value catalog does not allow
     * refuses the whole file at step `CREATE_ITEMS` with catalog's sentence in
     * the top level `error`, as any product catalog refuses does. No operation
     * carries a code, and no `item_piece_count_not_allowed` is answered here.
     */
    pieceCount?: number | null;
    /**
     * Plan 0166. One or more leaf slugs; absent resolves from the row's
     * `categoryPath`, as on the per row route.
     */
    categorySlugs?: string[];
    defaultUnit?: UnitOfMeasure;
  };
  expect: SourceEntryExpectation;
}

export type SourceEntryDecisionOperation =
  | AcceptSourceEntryOperation
  | CreateItemFromSourceEntryOperation;

/**
 * A whole decisions file, applied in one call (plan 0100).
 *
 * Capped at `BULK_DECISION_MAX_OPERATIONS`, and a longer file is refused rather
 * than split: two chunks are two transactions, so the first can land and the
 * second fail, which is the half worked queue this route exists to prevent.
 */
export interface ApplySourceEntryDecisionsRequest extends AdminCredential {
  /**
   * The curation session this file came out of, echoed back in the answer.
   *
   * Provenance and nothing else: the harvester stores no run of its own for a
   * decisions file, so this is what lets an operator reading a report tie the
   * writes back to the session that decided them.
   */
  runId?: string;
  operations: SourceEntryDecisionOperation[];
}

/** Which step of the four refused the file, when one did. */
export type SourceEntryDecisionStep = 'VALIDATE' | 'CREATE_ITEMS' | 'BIND';

export interface SourceEntryDecisionOutcome {
  op: SourceEntryDecisionOperation['op'];
  entryId: string;
  /** The `ref` a `createItem` named, or null for an `accept`. */
  ref: string | null;
  applied: boolean;
  /** The product the row is bound to now, when the operation applied. */
  itemId: string | null;
  /** How many `item_prices` rows this row's prices wrote. Zero is normal. */
  pricesWritten: number;
  /** Why nothing was written for this operation. */
  error: BulkOperationError | null;
}

/**
 * Step four could not write one row's prices, and why.
 *
 * **The bind still stands**, which is why this is a list of its own rather than
 * a failure. Prices are the one part of this route that is not all or nothing:
 * they cross into catalog one scope at a time, and a cross service rollback to
 * undo a price is not worth the saga it would take. A skipped row is named here
 * so the operator can write its prices again without replaying a decision that
 * already landed.
 */
export interface SourceEntryPriceSkip {
  entryId: string;
  /** The product the row was bound to, which the prices were meant for. */
  itemId: string;
  reason: string;
}

/**
 * What the file did (plan 0100).
 *
 * `applied` is the whole answer for the binds: either every operation bound or
 * none did. `results` says which check refused which row when it did not, and
 * `priceSkips` carries the rows step four could not price when it did.
 */
export interface ApplySourceEntryDecisionsResult {
  /** The `runId` the request named, echoed so a report can be filed under it. */
  runId: string | null;
  applied: boolean;
  /** The step that refused the file, or null when the file landed. */
  failedStep: SourceEntryDecisionStep | null;
  /** Why the file was refused as a whole, when no single operation was at fault. */
  error: string | null;
  /** One per operation, in the order the file named them. */
  results: SourceEntryDecisionOutcome[];
  priceSkips: SourceEntryPriceSkip[];
  /**
   * Products step two created that a step three failure could not delete.
   *
   * Unbound and nobody's, and named here rather than swallowed: a best effort
   * cleanup that quietly fails leaves the catalog holding products no row
   * points at and no record that it happened.
   */
  orphanedItemIds: string[];
}

// --- Source location requests (plan 0084, section 7) ------------------------

/**
 * The queue, one chain at a time. The chain is required because the table is
 * unique on (`supermarketId`, `externalId`) and a mapping only means anything
 * within one chain.
 */
export interface ListSourceLocationsRequest extends PageQuery, AdminCredential {
  supermarketId: string;
  status?: SourceLocationStatus;
}

/** Bind one row to a catalog location: `ACTIVE`, `matchedBy: MANUAL`. */
export interface MapSourceLocationRequest extends AdminCredential {
  sourceLocationId: string;
  supermarketLocationId: string;
}

export interface SourceLocationIdRequest extends AdminCredential {
  sourceLocationId: string;
}

// --- Supermarket source requests -------------------------------------------

export interface UpsertSupermarketSourceRequest extends AdminCredential {
  supermarketId: string;
  adapterKey: AdapterKey;
  enabled?: boolean;
  /** Trust this chain's own shop list, per plan 0107, section 3.1. */
  autoImportPlaces?: boolean;
  config?: Record<string, unknown>;
  workers?: number;
  maxRequestsPerSecond?: number;
}

export interface SupermarketSourceIdRequest extends AdminCredential {
  supermarketId: string;
}

export interface SetSupermarketSourceEnabledRequest extends AdminCredential {
  supermarketId: string;
  enabled: boolean;
}

export interface ListSupermarketSourcesRequest
  extends PageQuery, AdminCredential {}

// --- Brand suggestions and spellings (plan 0115, sections 7 and 8) ----------

/**
 * Ask for the keys queued rows carry that nothing in the registry holds.
 *
 * `registeredKeys` is the whole registry, sent in the message. The harvester
 * keeps no copy of it, because a copy is a second answer to "what is
 * registered" that can disagree with the first. The ceiling on that is
 * documented on `BRAND_PATTERNS.keys`.
 */
export interface ListBrandSuggestionsRequest
  extends PageQuery, AdminCredential {
  registeredKeys: string[];
  /** Keyed with `brandKey` before matching. A query with no key matches every row. */
  query?: string;
}

/** One chain's share of a suggestion. */
export interface BrandSuggestionChain {
  supermarketId: string;
  productCount: number;
}

/**
 * One unregistered brand key, as the queue sees it (plan 0115, section 7.2).
 *
 * The cursor is a keyset over `(productCount, key)`, and counts move as the
 * queue is worked, so a row can appear on two pages. The back office dedupes by
 * key.
 */
export interface BrandSuggestionView {
  key: string;
  /** The most common verbatim spelling: the label the back office proposes. */
  spelling: string;
  productCount: number;
  firstSeenAt: string;
  /** Every chain whose queued rows carry the key, most products first. */
  chains: BrandSuggestionChain[];
}

export type BrandSuggestionPage = Paginated<BrandSuggestionView>;

/** Ask how each chain spells the named keys. One key in practice. */
export interface BrandSpellingsRequest extends AdminCredential {
  keys: string[];
}

/**
 * How one chain spells one brand, and how many products it is on (plan 0115,
 * section 8).
 *
 * A spelling differing from the label only by case or accents is still its own
 * row: seeing `MAHOU` beside `Mahou` is the point of the read.
 */
export interface BrandSpellingView {
  supermarketId: string;
  /** The brand as the chain printed it, verbatim. */
  spelling: string;
  productCount: number;
  /** Of those, the ones still `CANDIDATE` or `UNRESOLVED`. */
  queuedCount: number;
}

/**
 * The full list, ordered by chain then by count descending, never paged.
 *
 * Capped at {@link BRAND_SPELLINGS_MAX}: one brand has a handful of spellings,
 * and a chain that has printed more than that has a data problem rather than a
 * paging problem.
 */
export interface BrandSpellingsResult {
  spellings: BrandSpellingView[];
}

/** The most spelling rows one brand's read answers with. */
export const BRAND_SPELLINGS_MAX = 200;

// --- Pages -----------------------------------------------------------------

export type HarvestRunPage = Paginated<HarvestRunView>;
export type HarvestRunPresetPage = Paginated<HarvestRunPresetView>;
export type HarvestSchedulePage = Paginated<HarvestScheduleView>;
export type DiscoveredPlacePage = Paginated<DiscoveredPlaceView>;
export type SourceCatalogEntryPage = Paginated<SourceCatalogEntryView>;
export type ItemSourceEntryPage = Paginated<ItemSourceEntryView>;
export type QueuedSourceEntryPage = Paginated<QueuedSourceEntryView>;
export type SourceLocationPage = Paginated<SourceLocationView>;
export type SupermarketSourcePage = Paginated<SupermarketSourceView>;

// --- The postal code discovery queue (plan 0063) ---------------------------

/**
 * The queue's own rows, for backlog `0009` to render (plan 0063, section 8).
 *
 * A read and **nothing else**. There is deliberately no enqueue subject and no
 * gateway route: nothing user facing may start a discovery run, because exposing
 * one would let anybody spend our Nominatim budget. Enqueueing happens one way
 * only, by the harvester consuming core's `postalCode.added` event.
 *
 * Defined here with its consumer unwritten on purpose: the shape is cheaper to
 * state now, beside the queue that produces it, than to retrofit later.
 */
export const POSTAL_CODE_DISCOVERY_PATTERNS = {
  list: 'postalCodeDiscovery.list',
  /** Counts by status, the oldest waiting row, and whether anything drains. */
  summary: 'postalCodeDiscovery.summary',
  /** An operator adds a code, queued now or parked (plan 0097, section 6.1). */
  add: 'postalCodeDiscovery.add',
  /** Discover it again, ignoring the cooldown (section 6.2). */
  requeue: 'postalCodeDiscovery.requeue',
  /** Hide a code nobody can geocode from the working set (section 6.3). */
  dismiss: 'postalCodeDiscovery.dismiss',
} as const;

/**
 * How many places one postal code has to show for itself, split by what became
 * of each (plan 0097, section 2).
 *
 * `total` is every row counted, and the three below it are the three
 * `DiscoveredPlaceStatus` values, so they add up to it. One grouped query
 * answers all four.
 */
export interface DiscoveredPlaceCounts {
  total: number;
  /** `IMPORTED`: an operator promoted it into a catalog location. */
  imported: number;
  /** `REJECTED`: an operator decided it is not a shop we want. */
  rejected: number;
  /** `NEW`: still waiting for somebody to decide. */
  undecided: number;
}

/** One code the queue has been asked about, and what became of it. */
export interface PostalCodeDiscoveryRequestView {
  id: string;
  /** ISO 3166-1 alpha-2, lowercase. */
  country: string;
  postalCode: string;
  status: PostalCodeDiscoveryStatus;
  /** When the code was first announced, not when it was last asked about. */
  requestedAt: string;
  lastAttemptedAt: string | null;
  /** When a run last **completed** for it. The cooldown counts from here. */
  discoveredAt: string | null;
  /** When a backed off retry becomes eligible. Null once the row is terminal. */
  nextAttemptAt: string | null;
  attempts: number;
  /** The last run this row produced, if any. Opaque outside the harvester. */
  runId: string | null;
  /** Why the last attempt failed, kept on a FAILED row for a person to read. */
  error: string | null;
  /**
   * What Nominatim calls this code, kept at the `GEOCODE` stage of the first run
   * (plan 0097, section 4).
   *
   * Null until a run has geocoded it. Nothing else in the system stores a name
   * for a postal code, and an operator reading a list of bare numbers cannot
   * tell Córdoba from Cáceres.
   */
  placeName: string | null;
  /** Hidden from the working set by an operator (section 6.3). A requeue clears it. */
  dismissed: boolean;
  /** Places this code's own runs wrote, wherever they turned out to be. */
  foundByItsRuns: DiscoveredPlaceCounts;
  /** Places whose own postal code is this one, whichever run found them. */
  locatedInIt: DiscoveredPlaceCounts;
}

export interface ListPostalCodeDiscoveryRequestsRequest
  extends PageQuery, AdminCredential {
  country?: string;
  status?: PostalCodeDiscoveryStatus;
  /** Prefix match, which is how a person narrows a numeric code. */
  postalCode?: string;
  /**
   * Absent means **not dismissed**, which is the working set (plan 0097,
   * section 7). True lists the dismissed rows alone.
   */
  dismissed?: boolean;
}

export type PostalCodeDiscoveryRequestPage =
  Paginated<PostalCodeDiscoveryRequestView>;

/**
 * An operator adds a code by hand (plan 0097, section 6.1).
 *
 * One code per call. Adding twenty is twenty calls, under the partial failure
 * rules `apps/luna-shopper-admin/plans/0020` already wrote for bulk work: a bulk
 * endpoint is a transaction boundary and a timeout budget this service does not
 * have and this screen does not need.
 */
export interface AddPostalCodeDiscoveryRequest extends AdminCredential {
  /** ISO 3166-1 alpha-2, lowercase. */
  country: string;
  postalCode: string;
  /**
   * True inserts a `QUEUED` row, which is what an announcement already writes.
   * False inserts a `PARKED` one, which the worker never claims.
   */
  discoverNow: boolean;
}

/** One queue row, by its id. */
export interface PostalCodeDiscoveryIdRequest extends AdminCredential {
  requestId: string;
}

/**
 * The queue at a glance, for the listing's header and for the dashboard card of
 * `apps/luna-shopper-admin/plans/0021` (plan 0097, section 7.1).
 *
 * `draining` is why this exists rather than being three counts on a screen. A
 * queue that fills and never empties is the designed behaviour of a cluster with
 * `HARVEST_ENABLED` false, and an operator pressing "discover again" there
 * deserves to be told so instead of watching a row sit at `QUEUED` for a week.
 */
export interface PostalCodeDiscoverySummaryView {
  queued: number;
  running: number;
  done: number;
  failed: number;
  parked: number;
  /** The oldest QUEUED row's `requestedAt`, or null when nothing waits. */
  oldestQueuedAt: string | null;
  /** `HARVEST_ENABLED` in this deployment. False means nothing drains. */
  draining: boolean;
}
