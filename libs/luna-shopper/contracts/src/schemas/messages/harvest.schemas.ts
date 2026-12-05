import {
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
} from '../../lib/enums/harvest.enums';
import {
  CONTENT_LOCALES,
  ITEM_USAGE_MAX_IDS,
  PACK_COUNT_MAX,
  PACK_COUNT_MIN,
  PIECE_COUNT_MAX,
  PIECE_COUNT_MIN,
  UNIT_BASES,
} from '../../lib/messages/catalog.messages';
import {
  ADAPTER_CAPABILITIES,
  ADAPTER_KEYS,
  BRAND_SPELLINGS_MAX,
  DISCOVERED_PLACE_PATTERNS,
  HARVEST_PATTERNS,
  HARVEST_PRESET_PATTERNS,
  HARVEST_SCHEDULE_PATTERNS,
  POSTAL_CODE_DISCOVERY_PATTERNS,
  SOURCE_ENTRY_PATTERNS,
  SOURCE_LOCATION_PATTERNS,
  SUPERMARKET_SOURCE_PATTERNS,
} from '../../lib/messages/harvest.messages';
import { SOURCE_SIZE_UNITS } from '../../lib/units/source-size';
import {
  array,
  boolean,
  enumOf,
  freeObject,
  integer,
  JsonSchema,
  nonEmptyString,
  nullableString,
  object,
  paginated,
  ref,
  schemaId,
  string,
} from '../builders';
import { adminCredentialProperties, COMMON_IDS } from '../common.schemas';
import { CATALOG_SCHEMA_IDS, categorySlugs } from './catalog.schemas';
import { SOURCE_PROBE_SCHEMA_IDS } from './source-probe.ids';

/**
 * Harvester schemas (plan 0038). The harvester's own surface: runs and their
 * progress, the places a store discovery run found, the per chain source
 * configuration, and the links between catalog items and a chain's products.
 *
 * Every subject here is platform admin gated. `sourceEntry.createItem` answers a
 * catalog `ItemView`, which is a deliberate cross domain `$ref`: promoting a
 * discovery entry creates a real catalog item, and describing it twice is how the
 * two drift.
 */
export const HARVEST_SCHEMA_IDS = {
  harvestRunMode: schemaId('enums/HarvestRunMode'),
  harvestRunTrigger: schemaId('enums/HarvestRunTrigger'),
  harvestRunStatus: schemaId('enums/HarvestRunStatus'),
  harvestRunStopReason: schemaId('enums/HarvestRunStopReason'),
  sourceEntryStatus: schemaId('enums/SourceEntryStatus'),
  postalCodeDiscoveryStatus: schemaId('enums/PostalCodeDiscoveryStatus'),
  itemSourceMatch: schemaId('enums/ItemSourceMatch'),
  discoveredPlaceStatus: schemaId('enums/DiscoveredPlaceStatus'),
  sourceLocationStatus: schemaId('enums/SourceLocationStatus'),
  adapterKey: schemaId('enums/AdapterKey'),
  harvestWarningCode: schemaId('enums/HarvestWarningCode'),
  harvestRunWrites: schemaId('enums/HarvestRunWrites'),
  harvestDetailFetch: schemaId('enums/HarvestDetailFetch'),
  adapterCapabilityTable: schemaId('harvest/AdapterCapabilityTable'),

  harvestRunWarning: schemaId('harvest/HarvestRunWarning'),
  harvestRunView: schemaId('harvest/HarvestRunView'),
  harvestRunExportResult: schemaId('harvest/HarvestRunExportResult'),
  harvestDocument: schemaId('harvest/HarvestDocument'),
  discoveredPlaceView: schemaId('harvest/DiscoveredPlaceView'),
  // The link, its candidates and the bulk link by reference (plan 0193).
  placeMatchRung: schemaId('enums/PlaceMatchRung'),
  placeLinkField: schemaId('enums/PlaceLinkField'),
  placeLinkSkipReason: schemaId('enums/PlaceLinkSkipReason'),
  placeLocationCandidate: schemaId('harvest/PlaceLocationCandidate'),
  placeLinkResult: schemaId('harvest/PlaceLinkResult'),
  // The shop a link could not take a reference from (plan 0195).
  locationRefHolder: schemaId('harvest/LocationRefHolder'),
  placeRefLink: schemaId('harvest/PlaceRefLink'),
  placeRefSkip: schemaId('harvest/PlaceRefSkip'),
  linkPlacesByRefResult: schemaId('harvest/LinkPlacesByRefResult'),
  discoveredPlaceGroup: schemaId('harvest/DiscoveredPlaceGroup'),
  discoveredPlaceGroupsResult: schemaId('harvest/DiscoveredPlaceGroupsResult'),
  sourceCatalogEntryView: schemaId('harvest/SourceCatalogEntryView'),
  sourceEntryPriceView: schemaId('harvest/SourceEntryPriceView'),
  sourceEntryAcceptResult: schemaId('harvest/SourceEntryAcceptResult'),
  sourceLocationCandidate: schemaId('harvest/SourceLocationCandidate'),
  sourceLocationView: schemaId('harvest/SourceLocationView'),
  supermarketSourceView: schemaId('harvest/SupermarketSourceView'),
  postalCodeDiscoveryRequestView: schemaId(
    'harvest/PostalCodeDiscoveryRequestView'
  ),
  discoveredPlaceCounts: schemaId('harvest/DiscoveredPlaceCounts'),
  postalCodeDiscoverySummaryView: schemaId(
    'harvest/PostalCodeDiscoverySummaryView'
  ),

  harvestRunPage: schemaId('harvest/HarvestRunPage'),
  // Plan 0120: run requests saved under a name.
  harvestRunPresetInput: schemaId('harvest/HarvestRunPresetInput'),
  // Owner decision 129b: a run's own request, a file import's source kind and
  // window included. Never what a preset takes.
  harvestRunInputRecord: schemaId('harvest/HarvestRunInputRecord'),
  harvestRunPresetLastRun: schemaId('harvest/HarvestRunPresetLastRun'),
  harvestRunPresetView: schemaId('harvest/HarvestRunPresetView'),
  harvestRunPresetPage: schemaId('harvest/HarvestRunPresetPage'),
  listPresetsRequest: schemaId('msg/harvestPreset.list/request'),
  presetIdRequest: schemaId('msg/harvestPreset.id/request'),
  createPresetRequest: schemaId('msg/harvestPreset.create/request'),
  updatePresetRequest: schemaId('msg/harvestPreset.update/request'),
  // Plan 0206: a preset that starts by itself, and how long a run takes.
  runEstimate: schemaId('harvest/RunEstimate'),
  harvestScheduleOutcome: schemaId('enums/HarvestScheduleOutcome'),
  harvestScheduleBlock: schemaId('enums/HarvestScheduleBlock'),
  harvestScheduleLastRun: schemaId('harvest/HarvestScheduleLastRun'),
  harvestScheduleView: schemaId('harvest/HarvestScheduleView'),
  harvestSchedulePage: schemaId('harvest/HarvestSchedulePage'),
  listSchedulesRequest: schemaId('msg/harvestSchedule.list/request'),
  scheduleIdRequest: schemaId('msg/harvestSchedule.id/request'),
  createScheduleRequest: schemaId('msg/harvestSchedule.create/request'),
  updateScheduleRequest: schemaId('msg/harvestSchedule.update/request'),
  setScheduleEnabledRequest: schemaId('msg/harvestSchedule.setEnabled/request'),
  discoveredPlacePage: schemaId('harvest/DiscoveredPlacePage'),
  sourceCatalogEntryPage: schemaId('harvest/SourceCatalogEntryPage'),
  sourceLocationPage: schemaId('harvest/SourceLocationPage'),
  supermarketSourcePage: schemaId('harvest/SupermarketSourcePage'),
  postalCodeDiscoveryRequestPage: schemaId(
    'harvest/PostalCodeDiscoveryRequestPage'
  ),

  // The two reads the brand registry composes over (plan 0115, sections 7 and 8).
  brandSuggestionChain: schemaId('harvest/BrandSuggestionChain'),
  brandSuggestionView: schemaId('harvest/BrandSuggestionView'),
  brandSuggestionPage: schemaId('harvest/BrandSuggestionPage'),
  brandSpellingView: schemaId('harvest/BrandSpellingView'),
  brandSpellingsResult: schemaId('harvest/BrandSpellingsResult'),
  listBrandSuggestionsRequest: schemaId(
    'msg/sourceEntry.brandSuggestions/request'
  ),
  brandSpellingsRequest: schemaId('msg/sourceEntry.brandSpellings/request'),

  spawnRunRequest: schemaId('msg/harvest.spawn/request'),
  runIdRequest: schemaId('msg/harvest.run.id/request'),
  listRunsRequest: schemaId('msg/harvest.run.list/request'),
  exportRunRequest: schemaId('msg/harvest.export/request'),
  listPlacesRequest: schemaId('msg/place.list/request'),
  groupPlacesRequest: schemaId('msg/place.groups/request'),
  importPlaceRequest: schemaId('msg/place.import/request'),
  linkPlaceRequest: schemaId('msg/place.link/request'),
  linkPlacesByRefRequest: schemaId('msg/place.linkByRef/request'),
  placeIdRequest: schemaId('msg/place.id/request'),
  listSourceLocationsRequest: schemaId('msg/sourceLocation.list/request'),
  mapSourceLocationRequest: schemaId('msg/sourceLocation.map/request'),
  sourceLocationIdRequest: schemaId('msg/sourceLocation.id/request'),
  listEntriesRequest: schemaId('msg/sourceEntry.list/request'),
  // Plan 0160: the rows that name one product.
  listEntriesByItemRequest: schemaId('msg/sourceEntry.listByItem/request'),
  itemSourceEntryView: schemaId('harvest/ItemSourceEntryView'),
  itemSourceEntryPage: schemaId('harvest/ItemSourceEntryPage'),
  // Plan 0178: the queue's rows, with the brands each printed brand names.
  queuedSourceEntryView: schemaId('harvest/QueuedSourceEntryView'),
  queuedSourceEntryPage: schemaId('harvest/QueuedSourceEntryPage'),
  entryIdRequest: schemaId('msg/sourceEntry.id/request'),
  settleItemRequest: schemaId('msg/sourceEntry.settleItem/request'),
  // Plan 0239: what names a product, for a merge and a delete.
  itemUsageRequest: schemaId('msg/sourceEntry.itemUsage/request'),
  itemUsageResult: schemaId('harvest/SourceEntryItemUsageResult'),
  settleItemAtChainResult: schemaId('harvest/SettleItemAtChainResult'),
  sourceEntryPriceWithheld: schemaId('harvest/SourceEntryPriceWithheld'),
  acceptEntryRequest: schemaId('msg/sourceEntry.accept/request'),
  createItemFromEntryRequest: schemaId('msg/sourceEntry.createItem/request'),
  // Plan 0100: a whole decisions file, in one call.
  sourceEntryExpectation: schemaId('harvest/SourceEntryExpectation'),
  // Plan 0277: the row's content as the decider read it.
  sourceEntryObserved: schemaId('harvest/SourceEntryObserved'),
  acceptEntryOperation: schemaId('harvest/AcceptSourceEntryOperation'),
  createItemEntryOperation: schemaId(
    'harvest/CreateItemFromSourceEntryOperation'
  ),
  sourceEntryDecisionOutcome: schemaId('harvest/SourceEntryDecisionOutcome'),
  sourceEntryPriceSkip: schemaId('harvest/SourceEntryPriceSkip'),
  applyEntryDecisionsRequest: schemaId(
    'msg/sourceEntry.applyDecisions/request'
  ),
  applyEntryDecisionsResult: schemaId(
    'msg/sourceEntry.applyDecisions/response'
  ),
  upsertSourceRequest: schemaId('msg/supermarketSource.upsert/request'),
  sourceIdRequest: schemaId('msg/supermarketSource.id/request'),
  setSourceEnabledRequest: schemaId('msg/supermarketSource.setEnabled/request'),
  listSourcesRequest: schemaId('msg/supermarketSource.list/request'),
  listDiscoveryRequestsRequest: schemaId(
    'msg/postalCodeDiscovery.list/request'
  ),
  discoverySummaryRequest: schemaId('msg/postalCodeDiscovery.summary/request'),
  addDiscoveryRequest: schemaId('msg/postalCodeDiscovery.add/request'),
  discoveryRequestIdRequest: schemaId('msg/postalCodeDiscovery.id/request'),
} as const;

const numberOrNull = (): JsonSchema => ({ type: ['number', 'null'] });
/** A pack count (plan 0162): a whole number in the bounds, or null. */
const packCountOrNull = (): JsonSchema => ({
  type: ['integer', 'null'],
  minimum: PACK_COUNT_MIN,
  maximum: PACK_COUNT_MAX,
});
/** A piece count (plan 0278): a whole number in the bounds, or null. */
const pieceCountOrNull = (): JsonSchema => ({
  type: ['integer', 'null'],
  minimum: PIECE_COUNT_MIN,
  maximum: PIECE_COUNT_MAX,
});
/** The unit a source's size is in (plan 0177), or null. */
const sizeUnitOrNull = (): JsonSchema => ({
  anyOf: [{ type: 'string', enum: [...SOURCE_SIZE_UNITS] }, { type: 'null' }],
});
const integerOrNull = (): JsonSchema => ({ type: ['integer', 'null'] });
/** A tag bag kept exactly as the provider sent it (plan 0038, section 8.2). */
const stringMap = (): JsonSchema => ({
  type: 'object',
  additionalProperties: { type: 'string' },
});
/**
 * A bag a producer filled and nothing here reads (plan 0086, section 6.1).
 * Nullable, because a source that said nothing extra says null rather than an
 * empty object it never wrote.
 */
const nullableObject = (): JsonSchema => ({
  type: ['object', 'null'],
  additionalProperties: true,
});

// --- Views -----------------------------------------------------------------

const supermarketSourceView = object(
  HARVEST_SCHEMA_IDS.supermarketSourceView,
  {
    id: nonEmptyString(),
    supermarketId: nonEmptyString(),
    adapterKey: ref(HARVEST_SCHEMA_IDS.adapterKey),
    enabled: boolean(),
    autoImportPlaces: boolean(),
    config: freeObject(),
    workers: integer({ minimum: 1 }),
    maxRequestsPerSecond: { type: 'number', exclusiveMinimum: 0 },
    lastRunAt: nullableString(),
    lastSuccessAt: nullableString(),
    consecutiveFailures: integer({ minimum: 0 }),
    // Plan 0219: the newest probe that is not ABORTED. Not required, so a
    // typed fixture written before it stays valid.
    lastProbe: {
      anyOf: [
        ref(SOURCE_PROBE_SCHEMA_IDS.sourceProbeSummary),
        { type: 'null' },
      ],
    },
  },
  [
    'id',
    'supermarketId',
    'adapterKey',
    'enabled',
    'autoImportPlaces',
    'config',
    'workers',
    'maxRequestsPerSecond',
    'lastRunAt',
    'lastSuccessAt',
    'consecutiveFailures',
  ]
);

const harvestRunView = object(
  HARVEST_SCHEMA_IDS.harvestRunView,
  {
    id: nonEmptyString(),
    // Null for a store discovery run, which belongs to a postal code and a
    // radius rather than to one chain.
    supermarketId: nullableString(),
    sourceId: nullableString(),
    mode: ref(HARVEST_SCHEMA_IDS.harvestRunMode),
    trigger: ref(HARVEST_SCHEMA_IDS.harvestRunTrigger),
    status: ref(HARVEST_SCHEMA_IDS.harvestRunStatus),
    requestedAt: string({ format: 'date-time' }),
    startedAt: nullableString(),
    finishedAt: nullableString(),
    heartbeatAt: nullableString(),
    totalPlanned: integerOrNull(),
    processed: integer({ minimum: 0 }),
    created: integer({ minimum: 0 }),
    updated: integer({ minimum: 0 }),
    unchanged: integer({ minimum: 0 }),
    notFound: integer({ minimum: 0 }),
    // Offers a rule dropped or queued (plan 0081, section 7).
    skipped: integer({ minimum: 0 }),
    failed: integer({ minimum: 0 }),
    stage: nullableString(),
    stageLabel: nullableString(),
    warnings: array(ref(HARVEST_SCHEMA_IDS.harvestRunWarning)),
    documentSha256: nullableString(),
    abortRequestedAt: nullableString(),
    error: nullableString(),
    // Free form on purpose: a summary for a person reading a finished run, not a
    // structure anything decides on (plan 0085, section 3).
    report: freeObject(),
    correlationId: nullableString(),
    requestedByUserId: nullableString(),
    // Plan 0082. The status is untouched by a revert: it says how the run
    // ended, and that did not change.
    revertedAt: nullableString(),
    revertedByUserId: nullableString(),
    revertedPriceCount: integerOrNull(),
    // Plan 0120. Not required, like the provenance fields of plan 0118: the back
    // office types its fixtures with the generated wire types, and every run
    // this service answers carries it anyway.
    presetId: nullableString(),
    // Owner decision 114a, not required for the same reason. The run's own
    // request as it was started, in a preset's input shape, and never the
    // preset's current one. Null when the stored input cannot be read.
    input: {
      anyOf: [ref(HARVEST_SCHEMA_IDS.harvestRunInputRecord), { type: 'null' }],
    },
    // Owner decision 130b, not required for the same reason: a digest of the
    // source row's adapter and config the run was spawned under, never the
    // config itself. Null for a run with no source row, for a run the postal
    // code queue started, and for every run stored before the column existed.
    configFingerprint: nullableString(),
    // Owner decisions 127b and 137b, not required for the same reason: the
    // adapter that walked the run, read at its spawn. A reader treats null,
    // absent or an unknown key as a walk total that is not comparable.
    adapterKey: {
      anyOf: [ref(HARVEST_SCHEMA_IDS.adapterKey), { type: 'null' }],
    },
    // Plan 0206, not required for the same reason. `estimate` is absent on the
    // dashboard's runs, which do not compute it.
    scheduleId: nullableString(),
    interrupted: boolean(),
    // Plan 0215, not required for the same reason: why a FAILED run stopped
    // before its work was done, null for every other run.
    stopReason: {
      anyOf: [ref(HARVEST_SCHEMA_IDS.harvestRunStopReason), { type: 'null' }],
    },
    estimate: ref(HARVEST_SCHEMA_IDS.runEstimate),
  },
  [
    'id',
    'supermarketId',
    'sourceId',
    'mode',
    'trigger',
    'status',
    'requestedAt',
    'startedAt',
    'finishedAt',
    'heartbeatAt',
    'totalPlanned',
    'processed',
    'created',
    'updated',
    'unchanged',
    'notFound',
    'skipped',
    'failed',
    'stage',
    'stageLabel',
    'warnings',
    'documentSha256',
    'abortRequestedAt',
    'error',
    'report',
    'correlationId',
    'requestedByUserId',
    'revertedAt',
    'revertedByUserId',
    'revertedPriceCount',
  ]
);

/**
 * One decision a run made that was not a write (plan 0081, section 7). Every
 * skip and every queue entry is one, so the run page reads as a list of them.
 */
const harvestRunWarning = object(
  HARVEST_SCHEMA_IDS.harvestRunWarning,
  {
    code: ref(HARVEST_SCHEMA_IDS.harvestWarningCode),
    offerId: nullableString(),
    page: integerOrNull(),
    name: nullableString(),
    message: string(),
  },
  ['code', 'offerId', 'page', 'name', 'message']
);

/**
 * One catalog shop a place may be (plans 0152 and 0193). A hint for a person:
 * nothing links on a candidate.
 */
const placeLocationCandidate = object(
  HARVEST_SCHEMA_IDS.placeLocationCandidate,
  {
    supermarketLocationId: nonEmptyString(),
    supermarketId: nonEmptyString(),
    label: {
      anyOf: [ref(CATALOG_SCHEMA_IDS.localizedText), { type: 'null' }],
    },
    address: nullableString(),
    city: nullableString(),
    postalCode: nullableString(),
    rung: ref(HARVEST_SCHEMA_IDS.placeMatchRung),
    // Whole metres from the place. Null for a shop with no position.
    metres: integerOrNull(),
  },
  [
    'supermarketLocationId',
    'supermarketId',
    'label',
    'address',
    'city',
    'postalCode',
    'rung',
    'metres',
  ]
);

const discoveredPlaceView = object(
  HARVEST_SCHEMA_IDS.discoveredPlaceView,
  {
    id: nonEmptyString(),
    runId: nullableString(),
    provider: nonEmptyString(),
    externalRef: nonEmptyString(),
    brandKey: nullableString(),
    brandName: nullableString(),
    name: nullableString(),
    // Position is the one thing every OSM element has, which is why discovery is
    // geographic and never filtered on a postcode two thirds of them lack.
    latitude: { type: 'number' },
    longitude: { type: 'number' },
    street: nullableString(),
    city: nullableString(),
    postalCode: nullableString(),
    // Where that code came from: the `addr:postcode` tag, or the nearest
    // centroid within the bound, or neither (plan 0097, section 3).
    postalCodeSource: {
      anyOf: [ref(CATALOG_SCHEMA_IDS.postalCodeSource), { type: 'null' }],
    },
    // The run's own country, not an OSM tag: it keys the centroid lookup that
    // fills the postcode on import (plan 0061, section 4).
    country: nullableString(),
    website: nullableString(),
    openingHours: nullableString(),
    tags: stringMap(),
    // The price scope key the run declared: a warehouse or an offer region
    // (plan 0152, section 1). Import joins the chain's scope with this key.
    scopeKey: nullableString(),
    status: ref(HARVEST_SCHEMA_IDS.discoveredPlaceStatus),
    supermarketLocationId: nullableString(),
    firstSeenAt: string({ format: 'date-time' }),
    lastSeenAt: string({ format: 'date-time' }),
    // The shops a `NEW` place may be, best first, on the list read only (plan
    // 0193). Empty for every other status and on every other read.
    candidates: array(ref(HARVEST_SCHEMA_IDS.placeLocationCandidate)),
  },
  [
    'id',
    'runId',
    'provider',
    'externalRef',
    'brandKey',
    'brandName',
    'name',
    'latitude',
    'longitude',
    'street',
    'city',
    'postalCode',
    'postalCodeSource',
    'country',
    'website',
    'openingHours',
    'tags',
    'scopeKey',
    'status',
    'supermarketLocationId',
    'firstSeenAt',
    'lastSeenAt',
    'candidates',
  ]
);

/**
 * The shop that holds an external reference (plan 0195): its chain, its label
 * and its address, which is what a person tells one shop from another by.
 */
const locationRefHolder = object(
  HARVEST_SCHEMA_IDS.locationRefHolder,
  {
    supermarketLocationId: nonEmptyString(),
    supermarketId: nonEmptyString(),
    supermarketName: ref(CATALOG_SCHEMA_IDS.localizedText),
    label: {
      anyOf: [ref(CATALOG_SCHEMA_IDS.localizedText), { type: 'null' }],
    },
    address: nullableString(),
    city: nullableString(),
    externalProvider: nullableString(),
  },
  [
    'supermarketLocationId',
    'supermarketId',
    'supermarketName',
    'label',
    'address',
    'city',
    'externalProvider',
  ]
);

/**
 * What a link did (plan 0193): the place, and each thing the link wrote on
 * the shop because the shop lacked it.
 *
 * `refHeldBy` is present only when the link left the reference of the shop
 * empty, because another shop holds the reference of the place (plan 0195).
 */
const placeLinkResult = object(
  HARVEST_SCHEMA_IDS.placeLinkResult,
  {
    place: ref(HARVEST_SCHEMA_IDS.discoveredPlaceView),
    filled: array(ref(HARVEST_SCHEMA_IDS.placeLinkField)),
    refHeldBy: {
      anyOf: [ref(HARVEST_SCHEMA_IDS.locationRefHolder), { type: 'null' }],
    },
  },
  ['place', 'filled']
);

const placeRefLink = object(
  HARVEST_SCHEMA_IDS.placeRefLink,
  {
    place: ref(HARVEST_SCHEMA_IDS.discoveredPlaceView),
    shop: ref(HARVEST_SCHEMA_IDS.placeLocationCandidate),
    filled: array(ref(HARVEST_SCHEMA_IDS.placeLinkField)),
  },
  ['place', 'shop', 'filled']
);

const placeRefSkip = object(
  HARVEST_SCHEMA_IDS.placeRefSkip,
  {
    place: ref(HARVEST_SCHEMA_IDS.discoveredPlaceView),
    reason: ref(HARVEST_SCHEMA_IDS.placeLinkSkipReason),
    shops: array(ref(HARVEST_SCHEMA_IDS.placeLocationCandidate)),
  },
  ['place', 'reason', 'shops']
);

/**
 * The bulk link by reference (plan 0193). `applied: false` is the dry answer:
 * the same lists, and nothing written.
 */
const linkPlacesByRefResult = object(
  HARVEST_SCHEMA_IDS.linkPlacesByRefResult,
  {
    applied: boolean(),
    linked: array(ref(HARVEST_SCHEMA_IDS.placeRefLink)),
    skipped: array(ref(HARVEST_SCHEMA_IDS.placeRefSkip)),
  },
  ['applied', 'linked', 'skipped']
);

const discoveredPlaceGroup = object(
  HARVEST_SCHEMA_IDS.discoveredPlaceGroup,
  {
    brandKey: nullableString(),
    brandName: nullableString(),
    count: integer({ minimum: 0 }),
    known: boolean(),
    supermarketId: nullableString(),
    sample: array(ref(HARVEST_SCHEMA_IDS.discoveredPlaceView)),
  },
  ['brandKey', 'brandName', 'count', 'known', 'supermarketId', 'sample']
);

const discoveredPlaceGroupsResult = object(
  HARVEST_SCHEMA_IDS.discoveredPlaceGroupsResult,
  { groups: array(ref(HARVEST_SCHEMA_IDS.discoveredPlaceGroup)) },
  ['groups']
);

/**
 * One product as a source described it, and what became of it (plan 0086,
 * sections 3.1 and 10).
 *
 * Two groups of fields on one row: the source's, which every run rewrites
 * verbatim, and a person's, which a run only reads. `sourceKind` is the
 * discriminator every code path reads; nothing parses `externalId`.
 */
const sourceCatalogEntryProperties = {
  id: nonEmptyString(),
  supermarketId: nonEmptyString(),
  externalId: nonEmptyString(),
  sourceKind: ref(CATALOG_SCHEMA_IDS.priceSourceKind),
  name: nonEmptyString(),
  brand: nullableString(),
  ean: nullableString(),
  unitSize: numberOrNull(),
  sizeUnit: sizeUnitOrNull(),
  // Whether the source sells the product by weight (plan 0181).
  soldByWeight: boolean(),
  // Plan 0244: the approximate weight of one piece in grams, null beside a
  // size. Stated but not required, so a reader built before it validates.
  approxWeight: numberOrNull(),
  sizeFormat: nullableString(),
  // Plan 0248: the container the chain prints, verbatim. Stated but not
  // required, so a reader built before it keeps validating what it holds.
  packaging: nullableString(),
  packCount: packCountOrNull(),
  categoryPath: array(string()),
  // Plan 0268: every path the chain files the product under, root first, in
  // the chain's own words. Stated but not required, so a reader built before
  // it keeps validating what it holds.
  categoryPaths: {
    ...array(array(string())),
    description:
      'Every category path the chain files the product under, each root first, in walk order, in the chain’s own words. Context for a person, never a category of ours. Empty until a walk of the chain states them.',
  },
  url: nullableString(),
  // Plan 0198: the photo address the chain prints, on the chain's own host.
  imageUrl: nullableString(),
  // Stored, shown, and never interpreted (plan 0086, section 6.1).
  extra: nullableObject(),
  timesSeen: integer({ minimum: 0 }),
  firstSeenAt: string({ format: 'date-time' }),
  lastSeenAt: string({ format: 'date-time' }),
  firstRunId: nullableString(),
  lastRunId: nullableString(),
  itemId: nullableString(),
  candidateEntryId: nullableString(),
  status: ref(HARVEST_SCHEMA_IDS.sourceEntryStatus),
  matchedBy: {
    anyOf: [ref(HARVEST_SCHEMA_IDS.itemSourceMatch), { type: 'null' }],
  },
  confidence: { type: 'number', minimum: 0, maximum: 1 },
  decidedAt: nullableString(),
  // Plan 0220. Stated but not required, so a reader built before it keeps
  // validating what it holds.
  delistedAt: {
    ...nullableString(),
    description:
      'When every scope a whole walk counted lost this product, and null while any of them still lists it. Written by the delisting counter alone, and it never changes the status.',
  },
  // Inline, because there is one per scope and a chain has a handful of
  // scopes, and the queue cannot decide a row without seeing what it holds.
  prices: array(ref(HARVEST_SCHEMA_IDS.sourceEntryPriceView)),
  // Plan 0249. Stated but not required, so a reader built before it keeps
  // validating what it holds.
  sizeDoubt: {
    anyOf: [
      {
        type: 'object',
        properties: {
          implied: { type: 'number', minimum: 0 },
          unit: ref(CATALOG_SCHEMA_IDS.unitOfMeasure),
          ratio: { type: 'number', minimum: 0 },
          label: nullableString(),
          runId: nonEmptyString(),
        },
        required: ['implied', 'unit', 'ratio', 'label', 'runId'],
        additionalProperties: false,
      },
      { type: 'null' },
    ],
    description:
      'The size the row’s own price and comparison price imply, in base units, when it disagrees with the stated size beyond about 15%, and null otherwise. Evidence for a person, never a correction: the stated size stays what the source sent. While it is set, creating a product from the row requires a named `unitSize`.',
  },
};
const sourceCatalogEntryRequired = [
  'id',
  'supermarketId',
  'externalId',
  'sourceKind',
  'name',
  'brand',
  'ean',
  'unitSize',
  'sizeUnit',
  'soldByWeight',
  'sizeFormat',
  'packCount',
  'categoryPath',
  'url',
  'imageUrl',
  'extra',
  'timesSeen',
  'firstSeenAt',
  'lastSeenAt',
  'firstRunId',
  'lastRunId',
  'itemId',
  'candidateEntryId',
  'status',
  'matchedBy',
  'confidence',
  'decidedAt',
  'prices',
];
const sourceCatalogEntryView = object(
  HARVEST_SCHEMA_IDS.sourceCatalogEntryView,
  sourceCatalogEntryProperties,
  sourceCatalogEntryRequired
);
/** A source row on the product's own read, with its EAN counted (plan 0160). */
const itemSourceEntryView = object(
  HARVEST_SCHEMA_IDS.itemSourceEntryView,
  {
    ...sourceCatalogEntryProperties,
    eanSharedBy: { type: ['integer', 'null'], minimum: 1 },
    scopeSharedWith: {
      ...array(nonEmptyString()),
      description:
        'The other rows of this chain and source kind that are bound to the same product and hold an open price at a scope this row also holds one at (plan 0191). Catalog keeps one current price per product, scope and kind, so when the amounts differ and the rows are not both sold by weight, neither price is written. Empty for a row that is not ACTIVE.',
    },
  },
  [...sourceCatalogEntryRequired, 'eanSharedBy', 'scopeSharedWith']
);
/**
 * A row as the queue answers it (plan 0178). Composed at the gateway: the
 * harvester answers the rows and catalog answers what each printed key names.
 */
const queuedSourceEntryView = object(
  HARVEST_SCHEMA_IDS.queuedSourceEntryView,
  {
    ...sourceCatalogEntryProperties,
    brandMatches: {
      ...array(ref(CATALOG_SCHEMA_IDS.brandMatchView)),
      description:
        'Every registered brand the row’s printed brand names, the key’s own brand first and then each brand a homonym points that key at. Empty when the row prints no brand or nothing registered answers to it. Several brands is an ordinary answer: which one made the product is read from the product.',
    },
  },
  [...sourceCatalogEntryRequired, 'brandMatches']
);

/**
 * The latest price one scope stated for one row (plan 0086, section 3.2).
 *
 * A chain has several leaflets at once because each is for a region, and the
 * decision about a product is one while the prices are one per scope.
 */
const sourceEntryPriceView = object(
  HARVEST_SCHEMA_IDS.sourceEntryPriceView,
  {
    id: nonEmptyString(),
    priceScopeId: nonEmptyString(),
    sourceKind: {
      anyOf: [ref(CATALOG_SCHEMA_IDS.priceSourceKind), { type: 'null' }],
      description:
        'The kind of the run that stated this price (plan 0190), which is the kind an accept writes it to catalog under. It can differ from the kind of the row: a row that a website walk owns can hold a leaflet price. Null only for a price from before plan 0190 whose kind could not be read. Such a price is not written by an accept.',
    },
    // Null when the source stated only a comparison figure.
    price: numberOrNull(),
    currency: nonEmptyString(),
    unitPrice: numberOrNull(),
    unitPriceLabel: nullableString(),
    // Plan 0189: read from the label on every request, so it is stated and
    // never required, as it is on a catalog price (plan 0157).
    unitBasis: {
      anyOf: [{ type: 'string', enum: [...UNIT_BASES] }, { type: 'null' }],
    },
    validFrom: nullableString(),
    validUntil: nullableString(),
    details: nullableObject(),
    observedAt: string({ format: 'date-time' }),
    runId: nullableString(),
  },
  [
    'id',
    'priceScopeId',
    'sourceKind',
    'price',
    'currency',
    'unitPrice',
    'unitPriceLabel',
    'validFrom',
    'validUntil',
    'details',
    'observedAt',
    'runId',
  ]
);

/**
 * What deciding a queued row did (plan 0086, section 7). `pricesWritten` is
 * the point of answering anything beyond the row, and zero is a normal answer
 * for a source that prints no price.
 */
const sourceEntryAcceptResult = object(
  HARVEST_SCHEMA_IDS.sourceEntryAcceptResult,
  {
    entry: ref(HARVEST_SCHEMA_IDS.sourceCatalogEntryView),
    pricesWritten: integer({ minimum: 0 }),
    createdItem: {
      anyOf: [ref(CATALOG_SCHEMA_IDS.itemView), { type: 'null' }],
    },
    pricesWithheld: {
      ...array(ref(HARVEST_SCHEMA_IDS.sourceEntryPriceWithheld)),
      description:
        'The scopes whose price was not written, because another bound row of the chain states another amount there (plan 0191). The row is bound all the same.',
    },
    settled: {
      anyOf: [
        ref(HARVEST_SCHEMA_IDS.settleItemAtChainResult),
        { type: 'null' },
      ],
      description:
        'What settling the product the row left did (plan 0191). Null when the row was not bound before, or was bound to this same product.',
    },
  },
  ['entry', 'pricesWritten', 'createdItem', 'pricesWithheld', 'settled']
);

/**
 * A price that was not sent to catalog (plan 0191): two rows of one chain and
 * one source kind are bound to one product and state two amounts at one scope.
 */
const sourceEntryPriceWithheld = object(
  HARVEST_SCHEMA_IDS.sourceEntryPriceWithheld,
  {
    entryId: nonEmptyString(),
    priceScopeId: nonEmptyString(),
    otherEntryIds: array(nonEmptyString()),
    kindUnknown: {
      type: 'boolean',
      enum: [true],
      description:
        'Present and true when the price was not sent because it is a price from before plan 0190 whose kind could not be read. A price is never sent under a guessed kind. otherEntryIds is then empty.',
    },
  },
  ['entryId', 'priceScopeId', 'otherEntryIds']
);

/** What names these products in the harvester (plan 0239). */
const itemUsageRequest = object(
  HARVEST_SCHEMA_IDS.itemUsageRequest,
  {
    ...adminCredentialProperties,
    itemIds: {
      ...array(nonEmptyString()),
      minItems: 1,
      maxItems: ITEM_USAGE_MAX_IDS,
    },
  },
  ['userId', 'itemIds']
);

/** One entry per product asked about (plan 0239). */
const itemUsageResult = object(
  HARVEST_SCHEMA_IDS.itemUsageResult,
  {
    usage: array({
      type: 'object',
      properties: {
        itemId: nonEmptyString(),
        rowCount: integer({ minimum: 0 }),
        activeSupermarketIds: array(nonEmptyString()),
      },
      required: ['itemId', 'rowCount', 'activeSupermarketIds'],
      additionalProperties: false,
    }),
  },
  ['usage']
);

/** Settle a product at a chain (plan 0191). */
const settleItemRequest = object(
  HARVEST_SCHEMA_IDS.settleItemRequest,
  {
    ...adminCredentialProperties,
    itemId: nonEmptyString(),
    supermarketId: nonEmptyString(),
    dryRun: boolean(),
  },
  ['userId', 'itemId', 'supermarketId']
);

/**
 * What settling a product at a chain did, or with `dryRun` would do (plan
 * 0191). The two answers have one shape and count the same things.
 */
const settleItemAtChainResult = object(
  HARVEST_SCHEMA_IDS.settleItemAtChainResult,
  {
    itemId: nonEmptyString(),
    supermarketId: nonEmptyString(),
    dryRun: boolean(),
    boundEntryIds: {
      ...array(nonEmptyString()),
      description:
        'The rows of the chain that are bound to the product now. Catalog is made to agree with these.',
    },
    pricesWithdrawn: {
      ...integer({ minimum: 0 }),
      description:
        'Price rows a harvest run wrote that were removed from the product. A row a person typed is never one of them.',
    },
    pricesWithdrawnAt: array({
      type: 'object',
      properties: {
        priceScopeId: nonEmptyString(),
        sourceKind: ref(CATALOG_SCHEMA_IDS.priceSourceKind),
        deleted: integer({ minimum: 1 }),
      },
      required: ['priceScopeId', 'sourceKind', 'deleted'],
      additionalProperties: false,
    }),
    pricesRestated: {
      ...integer({ minimum: 0 }),
      description:
        'Prices of the bound rows that are the current price of their scope and kind after the call, one per scope and kind. It counts what is stated and current, not what changed.',
    },
    pricesNotCurrent: {
      ...array({
        type: 'object',
        properties: {
          priceScopeId: nonEmptyString(),
          sourceKind: ref(CATALOG_SCHEMA_IDS.priceSourceKind),
        },
        required: ['priceScopeId', 'sourceKind'],
        additionalProperties: false,
      }),
      description:
        'Prices a bound row states that are not the current price of their scope and kind. Catalog holds a newer row there that says something else, written by a run that no bound row and no leaving row names. That row stays.',
    },
    pricesNotWritable: {
      ...array({
        type: 'object',
        properties: {
          priceScopeId: nonEmptyString(),
          sourceKind: ref(CATALOG_SCHEMA_IDS.priceSourceKind),
          copiedFromScopeId: nonEmptyString(),
        },
        required: ['priceScopeId', 'sourceKind', 'copiedFromScopeId'],
        additionalProperties: false,
      }),
      description:
        'Prices a bound row states that catalog cannot write, because the scope the price was copied from is gone. Nothing at that scope and kind changed.',
    },
    pricesWritten: {
      ...integer({ minimum: 0 }),
      description:
        'Price rows catalog inserted for those statements. Zero on a product that was already settled.',
    },
    pricesKeptAsWritten: {
      ...array({
        type: 'object',
        properties: {
          priceScopeId: nonEmptyString(),
          sourceKind: ref(CATALOG_SCHEMA_IDS.priceSourceKind),
          heldAs: ref(CATALOG_SCHEMA_IDS.priceSourceKind),
        },
        required: ['priceScopeId', 'sourceKind', 'heldAs'],
        additionalProperties: false,
      }),
      description:
        'Statements catalog did not apply, because it holds the price of that run at that scope under another kind (heldAs) than the kind of the run (sourceKind). The price stays as it was written.',
    },
    pricesWithheld: array(ref(HARVEST_SCHEMA_IDS.sourceEntryPriceWithheld)),
    offersRemoved: {
      ...array(nonEmptyString()),
      description:
        'The price scopes whose offer was removed. Always empty while a bound row of the chain names the product.',
    },
    offersKept: array({
      type: 'object',
      properties: {
        priceScopeId: nonEmptyString(),
        reason: {
          type: 'string',
          enum: ['PRICED', 'SHOP_ROW', 'PERSON', 'NO_TRAIL'],
        },
      },
      required: ['priceScopeId', 'reason'],
      additionalProperties: false,
    }),
    shopRowsRemoved: integer({ minimum: 0 }),
    shopRowsCleared: integer({ minimum: 0 }),
    shopRowConflicts: {
      ...array({
        type: 'object',
        properties: {
          supermarketLocationId: nonEmptyString(),
          held: { type: ['boolean', 'null'] },
        },
        required: ['supermarketLocationId', 'held'],
        additionalProperties: false,
      }),
      description:
        'Shop rows whose availability a person wrote. They are left alone.',
    },
  },
  [
    'itemId',
    'supermarketId',
    'dryRun',
    'boundEntryIds',
    'pricesWithdrawn',
    'pricesWithdrawnAt',
    'pricesRestated',
    'pricesNotCurrent',
    'pricesNotWritable',
    'pricesWritten',
    'pricesKeptAsWritten',
    'pricesWithheld',
    'offersRemoved',
    'offersKept',
    'shopRowsRemoved',
    'shopRowsCleared',
    'shopRowConflicts',
  ]
);

/**
 * The file a run exports and a run imports (plan 0086, section 6).
 *
 * **A free object here on purpose.** It has its own versioned JSON schema under
 * `schemas/harvest-document/`, which the gateway validates an upload against
 * before it crosses the broker and the harvester validates again at the spawn.
 * Restating the field list here would be a second copy to drift from the one
 * that actually decides, exactly as the spawn request's `document` already is.
 *
 * It exists as a named schema so the export route can `$ref` it: a gateway route
 * documents its body from something this library publishes, and a document is
 * what that route answers.
 */
const harvestDocument: JsonSchema = {
  $id: HARVEST_SCHEMA_IDS.harvestDocument,
  description:
    'A HarvestDocument (plan 0086, section 6.1), validated against its own versioned JSON schema rather than against this description.',
  ...freeObject(),
};

/** A run's export: the document, with what a caller needs to name the file. */
const harvestRunExportResult = object(
  HARVEST_SCHEMA_IDS.harvestRunExportResult,
  {
    supermarketId: nonEmptyString(),
    priceScopeId: nullableString(),
    document: ref(HARVEST_SCHEMA_IDS.harvestDocument),
  },
  ['supermarketId', 'priceScopeId', 'document']
);

/**
 * One catalog shop an unmapped source shop may be (plan 0154). A suggestion
 * only: nothing maps a shop but a person.
 */
const sourceLocationCandidate = object(
  HARVEST_SCHEMA_IDS.sourceLocationCandidate,
  {
    supermarketLocationId: nonEmptyString(),
    label: {
      anyOf: [ref(CATALOG_SCHEMA_IDS.localizedText), { type: 'null' }],
    },
    address: nullableString(),
    postalCode: nullableString(),
    score: { type: 'number', minimum: 0, maximum: 1 },
    strong: boolean(),
    // Present and true only on the candidate the chain's own shop list names
    // with the same code (plan 0222). Still a proposal.
    sameCode: boolean(),
  },
  ['supermarketLocationId', 'label', 'address', 'postalCode', 'score', 'strong']
);

/**
 * One shop a source names (plan 0084, section 6). Keyed on the source's own
 * code, so a shop the chain renames keeps its mapping.
 */
const sourceLocationView = object(
  HARVEST_SCHEMA_IDS.sourceLocationView,
  {
    id: nonEmptyString(),
    supermarketId: nonEmptyString(),
    externalId: nonEmptyString(),
    printedName: nonEmptyString(),
    supermarketLocationId: nullableString(),
    status: ref(HARVEST_SCHEMA_IDS.sourceLocationStatus),
    matchedBy: ref(HARVEST_SCHEMA_IDS.itemSourceMatch),
    firstSeenAt: nonEmptyString(),
    lastSeenAt: nonEmptyString(),
    firstRunId: nullableString(),
    lastRunId: nullableString(),
    candidates: array(ref(HARVEST_SCHEMA_IDS.sourceLocationCandidate)),
  },
  [
    'id',
    'supermarketId',
    'externalId',
    'printedName',
    'supermarketLocationId',
    'status',
    'matchedBy',
    'firstSeenAt',
    'lastSeenAt',
    'firstRunId',
    'lastRunId',
    'candidates',
  ]
);

/**
 * One row of the postal code discovery queue (plan 0063, section 3).
 *
 * `discoveredAt` is the cooldown's anchor and `nextAttemptAt` the backoff's, and
 * they are separate columns because a success and a failure earn very different
 * waits: thirty days for "we looked", minutes for "try again" (section 4).
 */
const discoveredPlaceCounts = object(
  HARVEST_SCHEMA_IDS.discoveredPlaceCounts,
  {
    total: integer({ minimum: 0 }),
    imported: integer({ minimum: 0 }),
    rejected: integer({ minimum: 0 }),
    undecided: integer({ minimum: 0 }),
  },
  ['total', 'imported', 'rejected', 'undecided']
);

const postalCodeDiscoveryRequestView = object(
  HARVEST_SCHEMA_IDS.postalCodeDiscoveryRequestView,
  {
    id: nonEmptyString(),
    country: nonEmptyString(),
    postalCode: nonEmptyString(),
    status: ref(HARVEST_SCHEMA_IDS.postalCodeDiscoveryStatus),
    requestedAt: string({ format: 'date-time' }),
    lastAttemptedAt: nullableString(),
    discoveredAt: nullableString(),
    nextAttemptAt: nullableString(),
    attempts: integer({ minimum: 0 }),
    runId: nullableString(),
    error: nullableString(),
    placeName: nullableString(),
    dismissed: boolean(),
    foundByItsRuns: ref(HARVEST_SCHEMA_IDS.discoveredPlaceCounts),
    locatedInIt: ref(HARVEST_SCHEMA_IDS.discoveredPlaceCounts),
  },
  [
    'id',
    'country',
    'postalCode',
    'status',
    'requestedAt',
    'lastAttemptedAt',
    'discoveredAt',
    'nextAttemptAt',
    'attempts',
    'runId',
    'error',
    'placeName',
    'dismissed',
    'foundByItsRuns',
    'locatedInIt',
  ]
);

/**
 * The queue at a glance (plan 0097, section 7.1). `draining` is the field that
 * makes this worth a subject rather than three counts on a screen.
 */
const postalCodeDiscoverySummaryView = object(
  HARVEST_SCHEMA_IDS.postalCodeDiscoverySummaryView,
  {
    queued: integer({ minimum: 0 }),
    running: integer({ minimum: 0 }),
    done: integer({ minimum: 0 }),
    failed: integer({ minimum: 0 }),
    parked: integer({ minimum: 0 }),
    oldestQueuedAt: nullableString(),
    draining: boolean(),
  },
  [
    'queued',
    'running',
    'done',
    'failed',
    'parked',
    'oldestQueuedAt',
    'draining',
  ]
);

const harvestRunPage = paginated(
  HARVEST_SCHEMA_IDS.harvestRunPage,
  HARVEST_SCHEMA_IDS.harvestRunView
);
const discoveredPlacePage = paginated(
  HARVEST_SCHEMA_IDS.discoveredPlacePage,
  HARVEST_SCHEMA_IDS.discoveredPlaceView
);
const sourceCatalogEntryPage = paginated(
  HARVEST_SCHEMA_IDS.sourceCatalogEntryPage,
  HARVEST_SCHEMA_IDS.sourceCatalogEntryView
);
const itemSourceEntryPage = paginated(
  HARVEST_SCHEMA_IDS.itemSourceEntryPage,
  HARVEST_SCHEMA_IDS.itemSourceEntryView
);
const queuedSourceEntryPage = paginated(
  HARVEST_SCHEMA_IDS.queuedSourceEntryPage,
  HARVEST_SCHEMA_IDS.queuedSourceEntryView
);
const sourceLocationPage = paginated(
  HARVEST_SCHEMA_IDS.sourceLocationPage,
  HARVEST_SCHEMA_IDS.sourceLocationView
);

// --- Brand suggestions and spellings (plan 0115, sections 7 and 8) ----------

const brandSuggestionChain = object(
  HARVEST_SCHEMA_IDS.brandSuggestionChain,
  { supermarketId: nonEmptyString(), productCount: integer() },
  ['supermarketId', 'productCount']
);

const brandSuggestionView = object(
  HARVEST_SCHEMA_IDS.brandSuggestionView,
  {
    key: nonEmptyString({
      description: 'The unregistered brand key queued rows carry.',
    }),
    spelling: nonEmptyString({
      description:
        'The most common verbatim spelling: the label the back office proposes.',
    }),
    productCount: integer({
      description:
        'Queued source rows carrying the key. A product two chains carry counts twice.',
    }),
    firstSeenAt: nonEmptyString(),
    chains: array(ref(HARVEST_SCHEMA_IDS.brandSuggestionChain)),
  },
  ['key', 'spelling', 'productCount', 'firstSeenAt', 'chains']
);

const brandSuggestionPage = paginated(
  HARVEST_SCHEMA_IDS.brandSuggestionPage,
  HARVEST_SCHEMA_IDS.brandSuggestionView
);

const brandSpellingView = object(
  HARVEST_SCHEMA_IDS.brandSpellingView,
  {
    supermarketId: nonEmptyString(),
    spelling: nonEmptyString({
      description: 'The brand as the chain printed it.',
    }),
    productCount: integer(),
    queuedCount: integer({
      description: 'Of those, the rows still CANDIDATE or UNRESOLVED.',
    }),
  },
  ['supermarketId', 'spelling', 'productCount', 'queuedCount']
);

const brandSpellingsResult = object(
  HARVEST_SCHEMA_IDS.brandSpellingsResult,
  {
    spellings: {
      ...array(ref(HARVEST_SCHEMA_IDS.brandSpellingView)),
      maxItems: BRAND_SPELLINGS_MAX,
      description: `Ordered by chain then by count descending, and capped at ${BRAND_SPELLINGS_MAX} rows. Not paged: one brand has a handful of spellings.`,
    },
  },
  ['spellings']
);

const listBrandSuggestionsRequest = object(
  HARVEST_SCHEMA_IDS.listBrandSuggestionsRequest,
  {
    ...adminCredentialProperties,
    registeredKeys: array(nonEmptyString()),
    query: string(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
    order: string(),
  },
  ['userId', 'registeredKeys']
);

const brandSpellingsRequest = object(
  HARVEST_SCHEMA_IDS.brandSpellingsRequest,
  { ...adminCredentialProperties, keys: array(nonEmptyString()) },
  ['userId', 'keys']
);
const supermarketSourcePage = paginated(
  HARVEST_SCHEMA_IDS.supermarketSourcePage,
  HARVEST_SCHEMA_IDS.supermarketSourceView
);
const postalCodeDiscoveryRequestPage = paginated(
  HARVEST_SCHEMA_IDS.postalCodeDiscoveryRequestPage,
  HARVEST_SCHEMA_IDS.postalCodeDiscoveryRequestView
);

// --- Requests --------------------------------------------------------------

/**
 * The fields a run request and a preset share (plan 0120, section 3): every
 * field a spawn takes, less the credential, the chain and the four fields only a
 * file import reads.
 */
const runRequestProperties: Record<string, JsonSchema> = {
  mode: ref(HARVEST_SCHEMA_IDS.harvestRunMode),
  priceScopeId: string(),
  // The scopes a Mercadona walk covers, one warehouse each (plan 0108,
  // section 2). The warehouse is the scope's own `externalKey`, so the run
  // cannot walk one warehouse and label its prices with another.
  priceScopeIds: array(string()),
  postalCode: string(),
  country: string(),
  radiusMetres: integer({ minimum: 1 }),
  brandKeys: array(string()),
  // Restrict a store discovery to the shops in these postal codes, matched
  // on the shop's own code and never as a radius (plan 0106, section 4).
  // Empty and absent are the same thing, which is every shop.
  postalCodes: array(string()),
  // Read product pages for the EAN instead of crawling the assortment (plan
  // 0090, section 12.1). A switch and not a mode: the same run against the
  // same chain, asking a second question of the same pages, and never at the
  // same time as a price crawl.
  detailBackfill: boolean(),
  // The scopes that also receive what the run writes at a walked scope (plan
  // 0118). The rules that relate them to the walk live in the harvester's
  // spawn validation, which a saved preset goes through as well.
  scopeCopies: array({
    type: 'object',
    additionalProperties: false,
    required: ['from', 'to'],
    properties: { from: string(), to: array(string()) },
  }),
  // What the run writes of what it read, and which products a Mercadona walk
  // fetches the detail of (plan 0119). Both are CATALOG_DISCOVERY options,
  // and the spawn stores the resolved values on the run's input.
  writes: ref(HARVEST_SCHEMA_IDS.harvestRunWrites),
  details: ref(HARVEST_SCHEMA_IDS.harvestDetailFetch),
};

const spawnRunRequest = object(
  HARVEST_SCHEMA_IDS.spawnRunRequest,
  {
    ...adminCredentialProperties,
    ...runRequestProperties,
    supermarketId: string(),
    // What observed the products in a FILE_IMPORT's document, which is what its
    // rows and its prices are stamped with (plan 0086, section 6.2). Not what
    // the upload is: a re-imported Mercadona walk stamps OFFICIAL_API.
    sourceKind: ref(CATALOG_SCHEMA_IDS.priceSourceKind),
    // The file, for a FILE_IMPORT run. A free object here on purpose: it is
    // validated against its own versioned schema (plan 0086, section 6.1) by
    // the gateway before it crosses the broker and by the harvester again at
    // run start, and restating that shape here would be a second copy to drift.
    document: freeObject(),
    validFrom: nullableString(),
    validUntil: nullableString(),
  },
  ['userId', 'mode']
);

/**
 * A saved run request (plan 0120, section 3). The mode is the one required
 * field, as on a spawn: which of the rest a mode needs is the harvester's spawn
 * validation, which a preset goes through when it is saved and again when a run
 * starts from it.
 */
const harvestRunPresetInput = object(
  HARVEST_SCHEMA_IDS.harvestRunPresetInput,
  runRequestProperties,
  ['mode']
);

/**
 * A run's own request as its view states it (owner decision 129b): a preset's
 * input, and for a FILE_IMPORT the source kind and the window the spawn stored.
 * The window is ISO 8601 instants, not the local days a spawn takes, and it is
 * both or neither. Every added field is absent on a run of another mode.
 */
const harvestRunInputRecord = object(
  HARVEST_SCHEMA_IDS.harvestRunInputRecord,
  {
    ...runRequestProperties,
    sourceKind: ref(CATALOG_SCHEMA_IDS.priceSourceKind),
    validFrom: string({ format: 'date-time' }),
    validUntil: string({ format: 'date-time' }),
  },
  ['mode']
);
const harvestRunPresetLastRun = object(
  HARVEST_SCHEMA_IDS.harvestRunPresetLastRun,
  {
    id: nonEmptyString(),
    status: ref(HARVEST_SCHEMA_IDS.harvestRunStatus),
    requestedAt: string({ format: 'date-time' }),
  },
  ['id', 'status', 'requestedAt']
);
const harvestRunPresetView = object(
  HARVEST_SCHEMA_IDS.harvestRunPresetView,
  {
    id: nonEmptyString(),
    supermarketId: nonEmptyString(),
    name: nonEmptyString(),
    input: ref(HARVEST_SCHEMA_IDS.harvestRunPresetInput),
    createdAt: string({ format: 'date-time' }),
    updatedAt: string({ format: 'date-time' }),
    // The latest run started from the preset, null when none was.
    lastRun: {
      anyOf: [
        ref(HARVEST_SCHEMA_IDS.harvestRunPresetLastRun),
        { type: 'null' },
      ],
    },
    // Plan 0206. Not required, so the fixtures the back office types with the
    // wire types stay valid; the harvester always answers it.
    estimate: ref(HARVEST_SCHEMA_IDS.runEstimate),
  },
  ['id', 'supermarketId', 'name', 'input', 'createdAt', 'updatedAt', 'lastRun']
);
const harvestRunPresetPage = paginated(
  HARVEST_SCHEMA_IDS.harvestRunPresetPage,
  HARVEST_SCHEMA_IDS.harvestRunPresetView
);
const listPresetsRequest = object(
  HARVEST_SCHEMA_IDS.listPresetsRequest,
  {
    ...adminCredentialProperties,
    supermarketId: string(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
    order: string(),
  },
  ['userId']
);
const presetIdRequest = object(
  HARVEST_SCHEMA_IDS.presetIdRequest,
  { ...adminCredentialProperties, presetId: nonEmptyString() },
  ['userId', 'presetId']
);
const createPresetRequest = object(
  HARVEST_SCHEMA_IDS.createPresetRequest,
  {
    ...adminCredentialProperties,
    supermarketId: nonEmptyString(),
    name: nonEmptyString({ maxLength: 80 }),
    input: ref(HARVEST_SCHEMA_IDS.harvestRunPresetInput),
  },
  ['userId', 'supermarketId', 'name', 'input']
);
const updatePresetRequest = object(
  HARVEST_SCHEMA_IDS.updatePresetRequest,
  {
    ...adminCredentialProperties,
    presetId: nonEmptyString(),
    name: nonEmptyString({ maxLength: 80 }),
    input: ref(HARVEST_SCHEMA_IDS.harvestRunPresetInput),
  },
  ['userId', 'presetId']
);
/** About how long a run takes (plan 0206, section 8). */
const runEstimate = object(
  HARVEST_SCHEMA_IDS.runEstimate,
  {
    seconds: integer({ minimum: 0 }),
    basis: { type: 'string', enum: ['PRESET', 'SOURCE', 'DEFAULT'] },
    samples: integer({ minimum: 0 }),
  },
  ['seconds', 'basis', 'samples']
);
const harvestScheduleLastRun = object(
  HARVEST_SCHEMA_IDS.harvestScheduleLastRun,
  {
    id: nonEmptyString(),
    status: ref(HARVEST_SCHEMA_IDS.harvestRunStatus),
    requestedAt: string({ format: 'date-time' }),
  },
  ['id', 'status', 'requestedAt']
);
/**
 * `HH:mm`, 24 hour. A length and not a pattern, as every message schema here
 * states: the gateway DTO and the harvester both check the form itself.
 */
const timeOfDay = (): JsonSchema =>
  string({
    minLength: 5,
    maxLength: 5,
    description: 'HH:mm on a 24 hour clock, such as 03:00.',
  });
/** ISO weekday numbers, 1 is Monday and 7 is Sunday, each at most once. */
const daysOfWeek = (): JsonSchema => ({
  type: 'array',
  items: { type: 'integer', minimum: 1, maximum: 7 },
  minItems: 1,
  maxItems: 7,
  uniqueItems: true,
});
const harvestScheduleView = object(
  HARVEST_SCHEMA_IDS.harvestScheduleView,
  {
    id: nonEmptyString(),
    presetId: nonEmptyString(),
    presetName: nonEmptyString(),
    supermarketId: nonEmptyString(),
    timeOfDay: timeOfDay(),
    daysOfWeek: daysOfWeek(),
    timezone: nonEmptyString(),
    enabled: boolean(),
    nextRunAt: nullableString(),
    // What stands in the way of the next slot now, computed on read.
    blockedBy: {
      anyOf: [ref(HARVEST_SCHEMA_IDS.harvestScheduleBlock), { type: 'null' }],
    },
    lastSlotAt: nullableString(),
    lastOutcome: {
      anyOf: [ref(HARVEST_SCHEMA_IDS.harvestScheduleOutcome), { type: 'null' }],
    },
    lastOutcomeAt: nullableString(),
    lastOutcomeNote: nullableString(),
    lastRun: {
      anyOf: [ref(HARVEST_SCHEMA_IDS.harvestScheduleLastRun), { type: 'null' }],
    },
    estimate: ref(HARVEST_SCHEMA_IDS.runEstimate),
    createdAt: string({ format: 'date-time' }),
    updatedAt: string({ format: 'date-time' }),
  },
  [
    'id',
    'presetId',
    'presetName',
    'supermarketId',
    'timeOfDay',
    'daysOfWeek',
    'timezone',
    'enabled',
    'nextRunAt',
    'blockedBy',
    'lastSlotAt',
    'lastOutcome',
    'lastOutcomeAt',
    'lastOutcomeNote',
    'lastRun',
    'estimate',
    'createdAt',
    'updatedAt',
  ]
);
const harvestSchedulePage = paginated(
  HARVEST_SCHEMA_IDS.harvestSchedulePage,
  HARVEST_SCHEMA_IDS.harvestScheduleView
);
const listSchedulesRequest = object(
  HARVEST_SCHEMA_IDS.listSchedulesRequest,
  {
    ...adminCredentialProperties,
    supermarketId: string(),
    presetId: string(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
    order: string(),
  },
  ['userId']
);
const scheduleIdRequest = object(
  HARVEST_SCHEMA_IDS.scheduleIdRequest,
  { ...adminCredentialProperties, scheduleId: nonEmptyString() },
  ['userId', 'scheduleId']
);
const createScheduleRequest = object(
  HARVEST_SCHEMA_IDS.createScheduleRequest,
  {
    ...adminCredentialProperties,
    presetId: nonEmptyString(),
    timeOfDay: timeOfDay(),
    daysOfWeek: daysOfWeek(),
    timezone: nonEmptyString({ maxLength: 64 }),
    // A consent, so a boolean and nothing that reads as one. The harvester
    // refuses anything but true.
    acknowledgedAutomaticFetch: boolean(),
  },
  [
    'userId',
    'presetId',
    'timeOfDay',
    'daysOfWeek',
    'acknowledgedAutomaticFetch',
  ]
);
const updateScheduleRequest = object(
  HARVEST_SCHEMA_IDS.updateScheduleRequest,
  {
    ...adminCredentialProperties,
    scheduleId: nonEmptyString(),
    timeOfDay: timeOfDay(),
    daysOfWeek: daysOfWeek(),
    timezone: nonEmptyString({ maxLength: 64 }),
  },
  ['userId', 'scheduleId']
);
const setScheduleEnabledRequest = object(
  HARVEST_SCHEMA_IDS.setScheduleEnabledRequest,
  {
    ...adminCredentialProperties,
    scheduleId: nonEmptyString(),
    enabled: boolean(),
    acknowledgedAutomaticFetch: boolean(),
  },
  ['userId', 'scheduleId', 'enabled']
);
const runIdRequest = object(
  HARVEST_SCHEMA_IDS.runIdRequest,
  { ...adminCredentialProperties, runId: nonEmptyString() },
  ['userId', 'runId']
);
const listRunsRequest = object(
  HARVEST_SCHEMA_IDS.listRunsRequest,
  {
    ...adminCredentialProperties,
    supermarketId: string(),
    mode: ref(HARVEST_SCHEMA_IDS.harvestRunMode),
    status: ref(HARVEST_SCHEMA_IDS.harvestRunStatus),
    // Plan 0082, section 6. Absent lists both.
    reverted: boolean(),
    // Plan 0120: the runs started from one preset.
    presetId: string(),
    // Plan 0206: the runs one schedule started, and the runs of one trigger.
    scheduleId: string(),
    trigger: ref(HARVEST_SCHEMA_IDS.harvestRunTrigger),
    cursor: string(),
    limit: integer({ minimum: 1 }),
    order: string(),
  },
  ['userId']
);

/** A read, so it is not gated by HARVEST_ENABLED (plan 0086, section 6.2). */
const exportRunRequest = object(
  HARVEST_SCHEMA_IDS.exportRunRequest,
  { ...adminCredentialProperties, runId: nonEmptyString() },
  ['userId', 'runId']
);

const listPlacesRequest = object(
  HARVEST_SCHEMA_IDS.listPlacesRequest,
  {
    ...adminCredentialProperties,
    runId: string(),
    brandKey: string(),
    status: ref(HARVEST_SCHEMA_IDS.discoveredPlaceStatus),
    country: string(),
    postalCode: string(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
    order: string(),
  },
  ['userId']
);
const groupPlacesRequest = object(
  HARVEST_SCHEMA_IDS.groupPlacesRequest,
  {
    ...adminCredentialProperties,
    runId: string(),
    sampleSize: integer({ minimum: 1 }),
  },
  ['userId']
);
const importPlaceRequest = object(
  HARVEST_SCHEMA_IDS.importPlaceRequest,
  {
    ...adminCredentialProperties,
    placeId: nonEmptyString(),
    supermarketId: string(),
    priceScopeId: string(),
    // Create a new shop although the catalog holds one it may be (plan 0152).
    force: boolean(),
    // The chain to create when none matches (plan 0153).
    newChain: {
      type: 'object',
      properties: {
        name: nonEmptyString(),
        locale: { type: 'string', enum: [...CONTENT_LOCALES] },
      },
      required: ['name', 'locale'],
      additionalProperties: false,
    },
  },
  ['userId', 'placeId']
);
const linkPlaceRequest = object(
  HARVEST_SCHEMA_IDS.linkPlaceRequest,
  {
    ...adminCredentialProperties,
    placeId: nonEmptyString(),
    supermarketLocationId: nonEmptyString(),
    // Link although the place resolves to another chain (plan 0193).
    acrossChains: boolean(),
  },
  ['userId', 'placeId', 'supermarketLocationId']
);
const linkPlacesByRefRequest = object(
  HARVEST_SCHEMA_IDS.linkPlacesByRefRequest,
  { ...adminCredentialProperties, apply: boolean() },
  ['userId']
);
const placeIdRequest = object(
  HARVEST_SCHEMA_IDS.placeIdRequest,
  { ...adminCredentialProperties, placeId: nonEmptyString() },
  ['userId', 'placeId']
);

const listSourceLocationsRequest = object(
  HARVEST_SCHEMA_IDS.listSourceLocationsRequest,
  {
    ...adminCredentialProperties,
    supermarketId: nonEmptyString(),
    status: ref(HARVEST_SCHEMA_IDS.sourceLocationStatus),
    cursor: string(),
    limit: integer({ minimum: 1 }),
    order: string(),
  },
  ['userId', 'supermarketId']
);
const mapSourceLocationRequest = object(
  HARVEST_SCHEMA_IDS.mapSourceLocationRequest,
  {
    ...adminCredentialProperties,
    sourceLocationId: nonEmptyString(),
    supermarketLocationId: nonEmptyString(),
  },
  ['userId', 'sourceLocationId', 'supermarketLocationId']
);
const sourceLocationIdRequest = object(
  HARVEST_SCHEMA_IDS.sourceLocationIdRequest,
  { ...adminCredentialProperties, sourceLocationId: nonEmptyString() },
  ['userId', 'sourceLocationId']
);

const listEntriesRequest = object(
  HARVEST_SCHEMA_IDS.listEntriesRequest,
  {
    ...adminCredentialProperties,
    // Absent lists every chain's rows. The chain narrows the queue, it does not
    // address it, and a row names the chain it came from.
    supermarketId: string(),
    // Absent lists the two that are waiting for a person, which is the queue.
    status: ref(HARVEST_SCHEMA_IDS.sourceEntryStatus),
    sourceKind: ref(CATALOG_SCHEMA_IDS.priceSourceKind),
    query: string(),
    // Keyed before it is matched, so a value that makes no key matches nothing
    // rather than being refused (plan 0124, section 7).
    brandKey: string(),
    // Plan 0220: true lists the gone rows only, false leaves them out.
    delisted: boolean(),
    // Admin plan 0072: true lists the rows whose size is in doubt only.
    sizeDoubt: boolean(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
    order: string(),
  },
  ['userId']
);
const listEntriesByItemRequest = object(
  HARVEST_SCHEMA_IDS.listEntriesByItemRequest,
  {
    ...adminCredentialProperties,
    itemId: nonEmptyString(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
  },
  ['userId', 'itemId']
);
const entryIdRequest = object(
  HARVEST_SCHEMA_IDS.entryIdRequest,
  { ...adminCredentialProperties, entryId: nonEmptyString() },
  ['userId', 'entryId']
);
const acceptEntryRequest = object(
  HARVEST_SCHEMA_IDS.acceptEntryRequest,
  {
    ...adminCredentialProperties,
    entryId: nonEmptyString(),
    itemId: nonEmptyString(),
  },
  ['userId', 'entryId', 'itemId']
);
/**
 * Every field but the row is optional: the row already holds a default for each
 * (plan 0086, section 7), so an operator sends only what he changed.
 */
const createItemFromEntryRequest = object(
  HARVEST_SCHEMA_IDS.createItemFromEntryRequest,
  {
    ...adminCredentialProperties,
    entryId: nonEmptyString(),
    // One locale is enough since plan 0079: a reader in English sees the
    // Spanish string through the fallback.
    name: {
      type: 'object',
      additionalProperties: false,
      properties: { es: string(), en: string() },
    },
    brand: nullableString(),
    ean: nullableString(),
    unitSize: numberOrNull(),
    packCount: packCountOrNull(),
    // Plan 0285: no fallback to the row, which holds no piece count.
    pieceCount: pieceCountOrNull(),
    // Plan 0166: leaf slugs. Absent resolves from the row's source path.
    categorySlugs: categorySlugs(),
    defaultUnit: ref(CATALOG_SCHEMA_IDS.unitOfMeasure),
  },
  ['userId', 'entryId']
);

// --- A whole decisions file, in one call (plan 0100) ------------------------

/**
 * The content of a queued row a decision depends on (plan 0277), each field
 * as the entry view prints it. Every field is required, with null where the
 * row holds nothing, because a partial one would guard less than it seems to.
 */
const sourceEntryObserved = object(
  HARVEST_SCHEMA_IDS.sourceEntryObserved,
  {
    name: nonEmptyString(),
    brand: nullableString(),
    ean: nullableString(),
    sizeFormat: nullableString(),
    unitSize: numberOrNull(),
    sizeUnit: sizeUnitOrNull(),
    packCount: packCountOrNull(),
    soldByWeight: boolean(),
    approxWeight: numberOrNull(),
    packaging: nullableString(),
  },
  [
    'name',
    'brand',
    'ean',
    'sizeFormat',
    'unitSize',
    'sizeUnit',
    'packCount',
    'soldByWeight',
    'approxWeight',
    'packaging',
  ]
);

/**
 * The row as the decisions file saw it. A moved status means somebody else
 * decided. Beside it, `lastSeenAt`, `observed` or both: a moved `lastSeenAt`
 * means a later run observed the row again, and a moved field of `observed`
 * means the row says something else now (plan 0277). The harvester refuses an
 * operation that carries neither, so the schema leaves both optional.
 */
const sourceEntryExpectation = object(
  HARVEST_SCHEMA_IDS.sourceEntryExpectation,
  {
    status: ref(HARVEST_SCHEMA_IDS.sourceEntryStatus),
    lastSeenAt: nonEmptyString(),
    observed: ref(HARVEST_SCHEMA_IDS.sourceEntryObserved),
  },
  ['status']
);

const acceptEntryOperation = object(
  HARVEST_SCHEMA_IDS.acceptEntryOperation,
  {
    op: { const: 'accept' },
    entryId: nonEmptyString(),
    itemId: nonEmptyString(),
    itemRef: nonEmptyString(),
    expect: ref(HARVEST_SCHEMA_IDS.sourceEntryExpectation),
  },
  ['op', 'entryId', 'expect']
);

const createItemEntryOperation = object(
  HARVEST_SCHEMA_IDS.createItemEntryOperation,
  {
    op: { const: 'createItem' },
    entryId: nonEmptyString(),
    ref: nonEmptyString(),
    item: {
      type: 'object',
      additionalProperties: false,
      properties: {
        name: {
          type: 'object',
          additionalProperties: false,
          properties: { es: string(), en: string() },
        },
        brand: nullableString(),
        ean: nullableString(),
        unitSize: numberOrNull(),
        packCount: packCountOrNull(),
        pieceCount: pieceCountOrNull(),
        categorySlugs: categorySlugs(),
        defaultUnit: ref(CATALOG_SCHEMA_IDS.unitOfMeasure),
      },
    },
    expect: ref(HARVEST_SCHEMA_IDS.sourceEntryExpectation),
  },
  ['op', 'entryId', 'ref', 'item', 'expect']
);

const applyEntryDecisionsRequest = object(
  HARVEST_SCHEMA_IDS.applyEntryDecisionsRequest,
  {
    ...adminCredentialProperties,
    runId: nonEmptyString(),
    operations: array({
      anyOf: [
        ref(HARVEST_SCHEMA_IDS.acceptEntryOperation),
        ref(HARVEST_SCHEMA_IDS.createItemEntryOperation),
      ],
    }),
  },
  ['userId', 'operations']
);

const sourceEntryDecisionOutcome = object(
  HARVEST_SCHEMA_IDS.sourceEntryDecisionOutcome,
  {
    op: { enum: ['accept', 'createItem'] },
    entryId: nonEmptyString(),
    ref: nullableString(),
    applied: boolean(),
    itemId: nullableString(),
    pricesWritten: integer({ minimum: 0 }),
    error: {
      anyOf: [ref(CATALOG_SCHEMA_IDS.bulkOperationError), { type: 'null' }],
    },
  },
  ['op', 'entryId', 'ref', 'applied', 'itemId', 'pricesWritten', 'error']
);

/** A row that was bound but whose prices step four could not write. */
const sourceEntryPriceSkip = object(
  HARVEST_SCHEMA_IDS.sourceEntryPriceSkip,
  {
    entryId: nonEmptyString(),
    itemId: nonEmptyString(),
    reason: string(),
  },
  ['entryId', 'itemId', 'reason']
);

const applyEntryDecisionsResult = object(
  HARVEST_SCHEMA_IDS.applyEntryDecisionsResult,
  {
    runId: nullableString(),
    applied: boolean(),
    failedStep: {
      anyOf: [{ enum: ['VALIDATE', 'CREATE_ITEMS', 'BIND'] }, { type: 'null' }],
    },
    error: nullableString(),
    results: array(ref(HARVEST_SCHEMA_IDS.sourceEntryDecisionOutcome)),
    priceSkips: array(ref(HARVEST_SCHEMA_IDS.sourceEntryPriceSkip)),
    orphanedItemIds: array(nonEmptyString()),
  },
  [
    'runId',
    'applied',
    'failedStep',
    'error',
    'results',
    'priceSkips',
    'orphanedItemIds',
  ]
);

const upsertSourceRequest = object(
  HARVEST_SCHEMA_IDS.upsertSourceRequest,
  {
    ...adminCredentialProperties,
    supermarketId: nonEmptyString(),
    adapterKey: ref(HARVEST_SCHEMA_IDS.adapterKey),
    enabled: boolean(),
    config: freeObject(),
    workers: integer({ minimum: 1 }),
    maxRequestsPerSecond: { type: 'number', exclusiveMinimum: 0 },
  },
  ['userId', 'supermarketId', 'adapterKey']
);
const sourceIdRequest = object(
  HARVEST_SCHEMA_IDS.sourceIdRequest,
  { ...adminCredentialProperties, supermarketId: nonEmptyString() },
  ['userId', 'supermarketId']
);
const setSourceEnabledRequest = object(
  HARVEST_SCHEMA_IDS.setSourceEnabledRequest,
  {
    ...adminCredentialProperties,
    supermarketId: nonEmptyString(),
    enabled: boolean(),
  },
  ['userId', 'supermarketId', 'enabled']
);
const listSourcesRequest = object(
  HARVEST_SCHEMA_IDS.listSourcesRequest,
  {
    ...adminCredentialProperties,
    cursor: string(),
    limit: integer({ minimum: 1 }),
    order: string(),
  },
  ['userId']
);

const listDiscoveryRequestsRequest = object(
  HARVEST_SCHEMA_IDS.listDiscoveryRequestsRequest,
  {
    ...adminCredentialProperties,
    country: string(),
    status: ref(HARVEST_SCHEMA_IDS.postalCodeDiscoveryStatus),
    postalCode: string(),
    dismissed: boolean(),
    cursor: string(),
    limit: integer({ minimum: 1 }),
    order: string(),
  },
  ['userId']
);

/** A read of counts, so it takes nothing but the operator's credential. */
const discoverySummaryRequest = object(
  HARVEST_SCHEMA_IDS.discoverySummaryRequest,
  { ...adminCredentialProperties },
  ['userId']
);

const addDiscoveryRequest = object(
  HARVEST_SCHEMA_IDS.addDiscoveryRequest,
  {
    ...adminCredentialProperties,
    country: nonEmptyString(),
    postalCode: nonEmptyString(),
    discoverNow: boolean(),
  },
  ['userId', 'country', 'postalCode', 'discoverNow']
);

const discoveryRequestIdRequest = object(
  HARVEST_SCHEMA_IDS.discoveryRequestIdRequest,
  { ...adminCredentialProperties, requestId: nonEmptyString() },
  ['userId', 'requestId']
);

/**
 * What every adapter can tell us, published as a value rather than a shape
 * (plan 0103, section 4.1).
 *
 * `const` and not `properties`, because the table itself is the contract. The
 * spawn enforces these facts and the back office draws its form from
 * them, so the document has to carry the answers and not only the question. The
 * value is {@link ADAPTER_CAPABILITIES} itself, so the schema cannot state a
 * capability the backend does not enforce.
 */
const adapterCapabilityTable: JsonSchema = {
  $id: HARVEST_SCHEMA_IDS.adapterCapabilityTable,
  type: 'object',
  description:
    'What each adapter is able to tell us. `writesPrices` means the source states a price, so a run of it needs somewhere to write prices. `scopesItsOwn` means the source names the scope of every price, so it needs no default. `listsItsOwnStores` means a store discovery takes no postal code and no radius. `hasProductPages` means an EAN backfill has something to read. `skipsKnownDetails` means a walk has a detail phase that a known product can skip, so a run takes `details`. `printedLocale` is the language the source writes its own text in, and null when nothing is known, so accepting a queued row files a printed name under the language it was printed in rather than under a constant. `walkablePriorities` is the band of scope priorities the walk of this adapter may write, and null for an adapter whose walk is given no scopes: a Mercadona crawl of one warehouse writes LOCAL_AREA rows and may claim neither the NATIONAL summary of the chain nor a STORE row somebody typed. `stockIndicator` is how the source tells stock: `per-shop` when it names the shops that carry a product, `per-scope` when each listed row or a scoped answer states it, and null when it says nothing about stock. `provesDelisting` means a walk can read the whole listing of a scope, so a product the listing did not name counts as a miss. `comparableWalkTotal` means the count of one finished walk says about how big the next walk of the source is, so an earlier total may be drawn as an estimate; false for `deza-web`, whose capped queries can count different totals for one assortment. A reader that does not know an adapter must answer no to every boolean, null to the language, null to the band and null to the stock indicator rather than throw.',
  const: ADAPTER_CAPABILITIES,
};

export const harvestSchemas: JsonSchema[] = [
  adapterCapabilityTable,
  enumOf(HARVEST_SCHEMA_IDS.harvestRunMode, Object.values(HarvestRunMode)),
  enumOf(
    HARVEST_SCHEMA_IDS.harvestRunTrigger,
    Object.values(HarvestRunTrigger)
  ),
  enumOf(HARVEST_SCHEMA_IDS.harvestRunStatus, Object.values(HarvestRunStatus)),
  enumOf(
    HARVEST_SCHEMA_IDS.harvestRunStopReason,
    Object.values(HarvestRunStopReason)
  ),
  enumOf(
    HARVEST_SCHEMA_IDS.sourceEntryStatus,
    Object.values(SourceEntryStatus)
  ),
  enumOf(HARVEST_SCHEMA_IDS.itemSourceMatch, Object.values(ItemSourceMatch)),
  enumOf(
    HARVEST_SCHEMA_IDS.discoveredPlaceStatus,
    Object.values(DiscoveredPlaceStatus)
  ),
  enumOf(
    HARVEST_SCHEMA_IDS.sourceLocationStatus,
    Object.values(SourceLocationStatus)
  ),
  enumOf(HARVEST_SCHEMA_IDS.placeMatchRung, Object.values(PlaceMatchRung)),
  enumOf(HARVEST_SCHEMA_IDS.placeLinkField, Object.values(PlaceLinkField)),
  enumOf(
    HARVEST_SCHEMA_IDS.placeLinkSkipReason,
    Object.values(PlaceLinkSkipReason)
  ),
  enumOf(HARVEST_SCHEMA_IDS.adapterKey, ADAPTER_KEYS),
  enumOf(
    HARVEST_SCHEMA_IDS.harvestWarningCode,
    Object.values(HarvestWarningCode)
  ),
  enumOf(HARVEST_SCHEMA_IDS.harvestRunWrites, Object.values(HarvestRunWrites)),
  enumOf(
    HARVEST_SCHEMA_IDS.harvestDetailFetch,
    Object.values(HarvestDetailFetch)
  ),
  enumOf(
    HARVEST_SCHEMA_IDS.postalCodeDiscoveryStatus,
    Object.values(PostalCodeDiscoveryStatus)
  ),
  enumOf(
    HARVEST_SCHEMA_IDS.harvestScheduleOutcome,
    Object.values(HarvestScheduleOutcome)
  ),
  enumOf(
    HARVEST_SCHEMA_IDS.harvestScheduleBlock,
    Object.values(HarvestScheduleBlock)
  ),
  supermarketSourceView,
  harvestRunWarning,
  harvestRunView,
  harvestDocument,
  harvestRunExportResult,
  placeLocationCandidate,
  discoveredPlaceView,
  locationRefHolder,
  placeLinkResult,
  placeRefLink,
  placeRefSkip,
  linkPlacesByRefResult,
  discoveredPlaceGroup,
  discoveredPlaceGroupsResult,
  sourceCatalogEntryView,
  itemSourceEntryView,
  queuedSourceEntryView,
  sourceEntryPriceView,
  sourceEntryAcceptResult,
  sourceLocationCandidate,
  sourceLocationView,
  discoveredPlaceCounts,
  postalCodeDiscoveryRequestView,
  postalCodeDiscoverySummaryView,
  harvestRunPage,
  discoveredPlacePage,
  sourceCatalogEntryPage,
  itemSourceEntryPage,
  queuedSourceEntryPage,
  sourceLocationPage,
  brandSuggestionChain,
  brandSuggestionView,
  brandSuggestionPage,
  brandSpellingView,
  brandSpellingsResult,
  listBrandSuggestionsRequest,
  brandSpellingsRequest,
  supermarketSourcePage,
  postalCodeDiscoveryRequestPage,
  spawnRunRequest,
  harvestRunPresetInput,
  harvestRunInputRecord,
  harvestRunPresetLastRun,
  harvestRunPresetView,
  harvestRunPresetPage,
  listPresetsRequest,
  presetIdRequest,
  createPresetRequest,
  updatePresetRequest,
  runEstimate,
  harvestScheduleLastRun,
  harvestScheduleView,
  harvestSchedulePage,
  listSchedulesRequest,
  scheduleIdRequest,
  createScheduleRequest,
  updateScheduleRequest,
  setScheduleEnabledRequest,
  runIdRequest,
  listRunsRequest,
  exportRunRequest,
  listPlacesRequest,
  groupPlacesRequest,
  importPlaceRequest,
  linkPlaceRequest,
  linkPlacesByRefRequest,
  placeIdRequest,
  listSourceLocationsRequest,
  mapSourceLocationRequest,
  sourceLocationIdRequest,
  listEntriesRequest,
  listEntriesByItemRequest,
  entryIdRequest,
  settleItemRequest,
  itemUsageRequest,
  itemUsageResult,
  settleItemAtChainResult,
  sourceEntryPriceWithheld,
  acceptEntryRequest,
  createItemFromEntryRequest,
  sourceEntryObserved,
  sourceEntryExpectation,
  acceptEntryOperation,
  createItemEntryOperation,
  sourceEntryDecisionOutcome,
  sourceEntryPriceSkip,
  applyEntryDecisionsRequest,
  applyEntryDecisionsResult,
  upsertSourceRequest,
  sourceIdRequest,
  setSourceEnabledRequest,
  listSourcesRequest,
  listDiscoveryRequestsRequest,
  discoverySummaryRequest,
  addDiscoveryRequest,
  discoveryRequestIdRequest,
];

export const harvestMessageContracts: Record<
  string,
  { request: string; response: string }
> = {
  [HARVEST_PATTERNS.spawn]: {
    request: HARVEST_SCHEMA_IDS.spawnRunRequest,
    response: HARVEST_SCHEMA_IDS.harvestRunView,
  },
  [HARVEST_PATTERNS.abort]: {
    request: HARVEST_SCHEMA_IDS.runIdRequest,
    response: HARVEST_SCHEMA_IDS.harvestRunView,
  },
  [HARVEST_PATTERNS.revert]: {
    request: HARVEST_SCHEMA_IDS.runIdRequest,
    response: HARVEST_SCHEMA_IDS.harvestRunView,
  },
  [HARVEST_PATTERNS.runGet]: {
    request: HARVEST_SCHEMA_IDS.runIdRequest,
    response: HARVEST_SCHEMA_IDS.harvestRunView,
  },
  [HARVEST_PATTERNS.runList]: {
    request: HARVEST_SCHEMA_IDS.listRunsRequest,
    response: HARVEST_SCHEMA_IDS.harvestRunPage,
  },
  [HARVEST_PATTERNS.export]: {
    request: HARVEST_SCHEMA_IDS.exportRunRequest,
    response: HARVEST_SCHEMA_IDS.harvestRunExportResult,
  },
  [HARVEST_PATTERNS.spawnFromPreset]: {
    request: HARVEST_SCHEMA_IDS.presetIdRequest,
    response: HARVEST_SCHEMA_IDS.harvestRunView,
  },
  [HARVEST_PRESET_PATTERNS.list]: {
    request: HARVEST_SCHEMA_IDS.listPresetsRequest,
    response: HARVEST_SCHEMA_IDS.harvestRunPresetPage,
  },
  [HARVEST_PRESET_PATTERNS.get]: {
    request: HARVEST_SCHEMA_IDS.presetIdRequest,
    response: HARVEST_SCHEMA_IDS.harvestRunPresetView,
  },
  [HARVEST_PRESET_PATTERNS.create]: {
    request: HARVEST_SCHEMA_IDS.createPresetRequest,
    response: HARVEST_SCHEMA_IDS.harvestRunPresetView,
  },
  [HARVEST_PRESET_PATTERNS.update]: {
    request: HARVEST_SCHEMA_IDS.updatePresetRequest,
    response: HARVEST_SCHEMA_IDS.harvestRunPresetView,
  },
  // The preset that is gone, by its own id, as every delete here answers. The
  // runs started from it keep their record and still name it.
  [HARVEST_PRESET_PATTERNS.delete]: {
    request: HARVEST_SCHEMA_IDS.presetIdRequest,
    response: COMMON_IDS.idResult,
  },
  [HARVEST_SCHEDULE_PATTERNS.list]: {
    request: HARVEST_SCHEMA_IDS.listSchedulesRequest,
    response: HARVEST_SCHEMA_IDS.harvestSchedulePage,
  },
  [HARVEST_SCHEDULE_PATTERNS.get]: {
    request: HARVEST_SCHEMA_IDS.scheduleIdRequest,
    response: HARVEST_SCHEMA_IDS.harvestScheduleView,
  },
  [HARVEST_SCHEDULE_PATTERNS.create]: {
    request: HARVEST_SCHEMA_IDS.createScheduleRequest,
    response: HARVEST_SCHEMA_IDS.harvestScheduleView,
  },
  [HARVEST_SCHEDULE_PATTERNS.update]: {
    request: HARVEST_SCHEMA_IDS.updateScheduleRequest,
    response: HARVEST_SCHEMA_IDS.harvestScheduleView,
  },
  [HARVEST_SCHEDULE_PATTERNS.setEnabled]: {
    request: HARVEST_SCHEMA_IDS.setScheduleEnabledRequest,
    response: HARVEST_SCHEMA_IDS.harvestScheduleView,
  },
  // The schedule that is gone, by its own id, as every delete here answers.
  // Its runs keep their record and still name it.
  [HARVEST_SCHEDULE_PATTERNS.delete]: {
    request: HARVEST_SCHEMA_IDS.scheduleIdRequest,
    response: COMMON_IDS.idResult,
  },
  [DISCOVERED_PLACE_PATTERNS.list]: {
    request: HARVEST_SCHEMA_IDS.listPlacesRequest,
    response: HARVEST_SCHEMA_IDS.discoveredPlacePage,
  },
  [DISCOVERED_PLACE_PATTERNS.groups]: {
    request: HARVEST_SCHEMA_IDS.groupPlacesRequest,
    response: HARVEST_SCHEMA_IDS.discoveredPlaceGroupsResult,
  },
  [DISCOVERED_PLACE_PATTERNS.import]: {
    request: HARVEST_SCHEMA_IDS.importPlaceRequest,
    response: HARVEST_SCHEMA_IDS.discoveredPlaceView,
  },
  // The place and what the link wrote on the shop (plan 0193).
  [DISCOVERED_PLACE_PATTERNS.link]: {
    request: HARVEST_SCHEMA_IDS.linkPlaceRequest,
    response: HARVEST_SCHEMA_IDS.placeLinkResult,
  },
  [DISCOVERED_PLACE_PATTERNS.linkByRef]: {
    request: HARVEST_SCHEMA_IDS.linkPlacesByRefRequest,
    response: HARVEST_SCHEMA_IDS.linkPlacesByRefResult,
  },
  [DISCOVERED_PLACE_PATTERNS.reject]: {
    request: HARVEST_SCHEMA_IDS.placeIdRequest,
    response: HARVEST_SCHEMA_IDS.discoveredPlaceView,
  },
  [SOURCE_LOCATION_PATTERNS.list]: {
    request: HARVEST_SCHEMA_IDS.listSourceLocationsRequest,
    response: HARVEST_SCHEMA_IDS.sourceLocationPage,
  },
  [SOURCE_LOCATION_PATTERNS.map]: {
    request: HARVEST_SCHEMA_IDS.mapSourceLocationRequest,
    response: HARVEST_SCHEMA_IDS.sourceLocationView,
  },
  [SOURCE_LOCATION_PATTERNS.unmap]: {
    request: HARVEST_SCHEMA_IDS.sourceLocationIdRequest,
    response: HARVEST_SCHEMA_IDS.sourceLocationView,
  },
  [SOURCE_LOCATION_PATTERNS.ignore]: {
    request: HARVEST_SCHEMA_IDS.sourceLocationIdRequest,
    response: HARVEST_SCHEMA_IDS.sourceLocationView,
  },
  [SOURCE_LOCATION_PATTERNS.unignore]: {
    request: HARVEST_SCHEMA_IDS.sourceLocationIdRequest,
    response: HARVEST_SCHEMA_IDS.sourceLocationView,
  },
  [SOURCE_ENTRY_PATTERNS.list]: {
    request: HARVEST_SCHEMA_IDS.listEntriesRequest,
    response: HARVEST_SCHEMA_IDS.sourceCatalogEntryPage,
  },
  [SOURCE_ENTRY_PATTERNS.listByItem]: {
    request: HARVEST_SCHEMA_IDS.listEntriesByItemRequest,
    response: HARVEST_SCHEMA_IDS.itemSourceEntryPage,
  },
  [SOURCE_ENTRY_PATTERNS.accept]: {
    request: HARVEST_SCHEMA_IDS.acceptEntryRequest,
    response: HARVEST_SCHEMA_IDS.sourceEntryAcceptResult,
  },
  [SOURCE_ENTRY_PATTERNS.createItem]: {
    request: HARVEST_SCHEMA_IDS.createItemFromEntryRequest,
    response: HARVEST_SCHEMA_IDS.sourceEntryAcceptResult,
  },
  [SOURCE_ENTRY_PATTERNS.reject]: {
    request: HARVEST_SCHEMA_IDS.entryIdRequest,
    response: HARVEST_SCHEMA_IDS.sourceCatalogEntryView,
  },
  [SOURCE_ENTRY_PATTERNS.itemUsage]: {
    request: HARVEST_SCHEMA_IDS.itemUsageRequest,
    response: HARVEST_SCHEMA_IDS.itemUsageResult,
  },
  [SOURCE_ENTRY_PATTERNS.settleItem]: {
    request: HARVEST_SCHEMA_IDS.settleItemRequest,
    response: HARVEST_SCHEMA_IDS.settleItemAtChainResult,
  },
  [SOURCE_ENTRY_PATTERNS.applyDecisions]: {
    request: HARVEST_SCHEMA_IDS.applyEntryDecisionsRequest,
    response: HARVEST_SCHEMA_IDS.applyEntryDecisionsResult,
  },
  [SOURCE_ENTRY_PATTERNS.brandSuggestions]: {
    request: HARVEST_SCHEMA_IDS.listBrandSuggestionsRequest,
    response: HARVEST_SCHEMA_IDS.brandSuggestionPage,
  },
  [SOURCE_ENTRY_PATTERNS.brandSpellings]: {
    request: HARVEST_SCHEMA_IDS.brandSpellingsRequest,
    response: HARVEST_SCHEMA_IDS.brandSpellingsResult,
  },
  [SUPERMARKET_SOURCE_PATTERNS.upsert]: {
    request: HARVEST_SCHEMA_IDS.upsertSourceRequest,
    response: HARVEST_SCHEMA_IDS.supermarketSourceView,
  },
  [SUPERMARKET_SOURCE_PATTERNS.get]: {
    request: HARVEST_SCHEMA_IDS.sourceIdRequest,
    response: HARVEST_SCHEMA_IDS.supermarketSourceView,
  },
  [SUPERMARKET_SOURCE_PATTERNS.list]: {
    request: HARVEST_SCHEMA_IDS.listSourcesRequest,
    response: HARVEST_SCHEMA_IDS.supermarketSourcePage,
  },
  [SUPERMARKET_SOURCE_PATTERNS.setEnabled]: {
    request: HARVEST_SCHEMA_IDS.setSourceEnabledRequest,
    response: HARVEST_SCHEMA_IDS.supermarketSourceView,
  },
  // The row that is gone, by its own id, which is what every delete here
  // answers. There is no view to send back: the caller asked for the row not to
  // exist any more.
  [SUPERMARKET_SOURCE_PATTERNS.delete]: {
    request: HARVEST_SCHEMA_IDS.sourceIdRequest,
    response: COMMON_IDS.idResult,
  },
  [POSTAL_CODE_DISCOVERY_PATTERNS.list]: {
    request: HARVEST_SCHEMA_IDS.listDiscoveryRequestsRequest,
    response: HARVEST_SCHEMA_IDS.postalCodeDiscoveryRequestPage,
  },
  [POSTAL_CODE_DISCOVERY_PATTERNS.summary]: {
    request: HARVEST_SCHEMA_IDS.discoverySummaryRequest,
    response: HARVEST_SCHEMA_IDS.postalCodeDiscoverySummaryView,
  },
  // The three writes all answer the row they touched, so the screen redraws it
  // from the reply instead of listing again.
  [POSTAL_CODE_DISCOVERY_PATTERNS.add]: {
    request: HARVEST_SCHEMA_IDS.addDiscoveryRequest,
    response: HARVEST_SCHEMA_IDS.postalCodeDiscoveryRequestView,
  },
  [POSTAL_CODE_DISCOVERY_PATTERNS.requeue]: {
    request: HARVEST_SCHEMA_IDS.discoveryRequestIdRequest,
    response: HARVEST_SCHEMA_IDS.postalCodeDiscoveryRequestView,
  },
  [POSTAL_CODE_DISCOVERY_PATTERNS.dismiss]: {
    request: HARVEST_SCHEMA_IDS.discoveryRequestIdRequest,
    response: HARVEST_SCHEMA_IDS.postalCodeDiscoveryRequestView,
  },
};
