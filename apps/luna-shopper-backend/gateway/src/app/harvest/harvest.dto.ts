import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import {
  BRAND_LABEL_MAX_LENGTH,
  BULK_DECISION_MAX_OPERATIONS,
  CATEGORY_SLUG_MAX_LENGTH,
  CONTENT_LOCALES,
  DiscoveredPlaceStatus,
  HarvestDetailFetch,
  HarvestRunMode,
  HarvestRunStatus,
  HarvestRunTrigger,
  HarvestRunWrites,
  PACK_COUNT_MAX,
  PACK_COUNT_MIN,
  PIECE_COUNT_MAX,
  PIECE_COUNT_MIN,
  PostalCodeDiscoveryStatus,
  PriceSourceKind,
  SOURCE_ADAPTER_KEYS,
  SOURCE_SIZE_UNITS,
  SourceEntryStatus,
  SourceLocationStatus,
  UnitOfMeasure,
  type ContentLocale,
  type HarvestDocument,
  type SourceAdapterKey,
  type SourceSizeUnit,
} from '@portfolio/luna-shopper/contracts';
import { asQueryFlag, PageQueryDto } from '@portfolio/luna-shopper/platform';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

/**
 * What an operator may type into a postal code field.
 *
 * Letters and digits, because a Spanish code is five digits and a Dutch one is
 * not, and nothing else at all: the queue listing puts the value straight into a
 * `LIKE` prefix, and a `%` there would match every code, which reads as a filter
 * that does nothing rather than one that found nothing.
 */
const POSTAL_CODE_PATTERN = /^[A-Za-z0-9 -]{1,16}$/;

/**
 * The admin harvest surface's request bodies (plan 0038, section 7).
 *
 * Every route this backs is platform admin gated inside the harvester. Nothing
 * here is open to ordinary users; the one user facing addition that was designed
 * went to backlog 0006 with its cooldown.
 */

export class SpawnHarvestRunDto {
  @ApiProperty({ enum: HarvestRunMode })
  @IsEnum(HarvestRunMode)
  mode!: HarvestRunMode;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Required for CATALOG_DISCOVERY and FILE_IMPORT, and for a STORE_DISCOVERY of a chain that publishes its own shop list (`lidl-api`, `mercadona-api`, `eljamon-web`, `dia-api`).',
  })
  @IsOptional()
  @IsUUID()
  supermarketId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The scope the run writes its prices for. Required for a CATALOG_DISCOVERY of a chain whose adapter yields prices and names none of its own (`carrefour-web`, and `eljamon-web`, whose one chain wide price list goes to the chain’s NATIONAL scope). A `deza-web` one accepts it and ignores it, because the site prints none, and a `lidl-api` one refuses it, because that chain publishes a price per region and creates the scopes itself. A `mercadona-api` one takes `priceScopeIds` instead. A `dia-api` one takes `priceScopeIds` too, and beside them this field optionally names the chain’s NATIONAL scope, which receives the prices of the fulfilment store an anonymous visitor is priced by.',
  })
  @IsOptional()
  @IsUUID()
  priceScopeId?: string;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description:
      'The scopes a `mercadona-api` or a `dia-api` CATALOG_DISCOVERY covers, one warehouse or one online fulfilment store each, and required and non-empty for one. Each scope’s own `externalKey` is the warehouse or the store the walk fetches, so a run cannot walk one warehouse and label its prices with another. A list and not one id because the detail phase, which is where the eighteen minutes go, is shared across warehouses: six of them cost about 5,300 requests together against 26,298 apart. A scope with no key is refused, and so is one whose priority is outside the band the adapter’s walk may write.',
  })
  @IsOptional()
  @IsArray()
  @IsUUID(undefined, { each: true })
  priceScopeIds?: string[];

  @ApiPropertyOptional({
    maxLength: 16,
    description:
      'Required for STORE_DISCOVERY, unless the chain named publishes its own shop list. It decides the price scope through the chain’s own resolver; the radius below decides the store list. Two questions, two sources (plan 0038, section 2.8). A chain that names its own shops needs neither, and filters with `postalCodes` instead.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  postalCode?: string;

  @ApiPropertyOptional({ maxLength: 2, default: 'es' })
  @IsOptional()
  @IsString()
  @MaxLength(2)
  country?: string;

  @ApiPropertyOptional({
    minimum: 100,
    maximum: 50000,
    default: 3000,
    description:
      'A radius, never a postcode filter: two thirds of OSM stores carry no postcode, and a postal code’s bounding box spans a whole city. 3 km returned 26 supermarkets around 14013.',
  })
  @IsOptional()
  @IsInt()
  @Min(100)
  @Max(50_000)
  radiusMetres?: number;

  @ApiPropertyOptional({
    type: [String],
    description: 'Restrict the report to these `brand:wikidata` keys.',
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  brandKeys?: string[];

  @ApiPropertyOptional({
    type: [String],
    description:
      'Restrict a STORE_DISCOVERY of a chain that publishes its own shop list to the shops in these postal codes. It matches each shop’s own code exactly and is never a radius: the chain states the code, so an exact match is a well posed question where a bounding box is not. An empty list is every shop the chain publishes; the document is one request either way, and what the filter saves is the warehouse lookup per code.',
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(16, { each: true })
  postalCodes?: string[];

  @ApiPropertyOptional({
    default: false,
    description:
      'Read product pages for the EAN instead of crawling the assortment (plan 0090, section 12.1). `carrefour-web` only. A crawl reads 851 listing pages in about an hour; a backfill reads one page per product that has no EAN yet, of the order of 18,000 the first time, so the two are never one run. Stopping a backfill costs nothing: an EAN is written as it is read, and a product that has one is never fetched again.',
  })
  @IsOptional()
  @IsBoolean()
  detailBackfill?: boolean;

  @ApiPropertyOptional({
    type: () => [ScopeCopyDto],
    description:
      'Scopes that also receive what the run writes at a walked scope (plan 0118). CATALOG_DISCOVERY only, and never with `detailBackfill`. A copy fetches nothing, so a target is any tier and needs no key of the chain’s own. `from` is a scope the run writes: one of `priceScopeIds` for `mercadona-api`, `priceScopeId` for an adapter given one scope, and any keyed scope of the chain for `lidl-api`. Each `from` appears once, every target once in the whole run, and no target is walked by the run. Every copied price records the scope it was read at.',
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ScopeCopyDto)
  scopeCopies?: ScopeCopyDto[];

  @ApiPropertyOptional({
    enum: HarvestRunWrites,
    default: HarvestRunWrites.PRICES_AND_AVAILABILITY,
    description:
      'What the run writes of what it read (plan 0119). CATALOG_DISCOVERY only, and never with `detailBackfill`. Products are ingested whatever it says; it decides whether the prices, the availability or both are written, for walked scopes and copies alike. `PRICES` is refused for an adapter that states no price. It saves no request: prices and availability come from the same listing walk. The resolved value is stored on the run.',
  })
  @IsOptional()
  @IsEnum(HarvestRunWrites)
  writes?: HarvestRunWrites;

  @ApiPropertyOptional({
    enum: HarvestDetailFetch,
    description:
      'Which products a walk fetches the detail of (plan 0119). CATALOG_DISCOVERY only, and only for an adapter whose capability `skipsKnownDetails` is true (`mercadona-api`, `eljamon-web`), where it defaults to `NEW`: for `mercadona-api` the detail of a product whose row has no EAN yet, or has no row, and for `eljamon-web`, which has no EAN, the product page of a product with no row. `ALL` fetches every detail, which is what a walk of ten warehouses where every product is known costs about 5,700 requests for instead of 1,510. Stating it for any other adapter is refused, and leaving it out resolves to `ALL`. The resolved value is stored on the run.',
  })
  @IsOptional()
  @IsEnum(HarvestDetailFetch)
  details?: HarvestDetailFetch;
}

/** One walked scope and the scopes its prices and availability are copied to (plan 0118). */
export class ScopeCopyDto {
  @ApiProperty({
    format: 'uuid',
    description: 'A scope the run writes, by id.',
  })
  @IsUUID()
  from!: string;

  @ApiProperty({
    type: [String],
    format: 'uuid',
    description:
      'The scopes that receive a copy of what the run wrote at `from`. At least one.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID(undefined, { each: true })
  to!: string[];
}

/**
 * The name a product created from a queued leaflet row is saved with (plan
 * 0081, section 3; plan 0079).
 *
 * One locale is enough: a leaflet prints Spanish, and a product with no English
 * name is legal since plan 0079. A reader in English sees the Spanish string
 * through the fallback, and the catalog screens list what still wants
 * translating.
 */
export class LocalizedNameDto {
  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  es?: string;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  en?: string;
}

/**
 * The three official kinds, which are the only ones an upload may write (plan
 * 0086, section 9). `catalog.addPrices` enforces the same rule; stating it here
 * refuses the request before it crosses the broker.
 */
export const IMPORTABLE_SOURCE_KINDS = [
  PriceSourceKind.OFFICIAL_API,
  PriceSourceKind.OFFICIAL_WEB,
  PriceSourceKind.OFFICIAL_LEAFLET,
] as const;

/**
 * One file import (plan 0086, section 6).
 *
 * The document is **not** described field by field here. It has its own
 * versioned JSON Schema in the contracts library, the gateway validates against
 * that before the document crosses the broker, and restating the shape as a DTO
 * would be a second copy to drift from the first.
 */
export class ImportHarvestDocumentDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'The chain this file is from. The document hints.chain_id fills the upload screen picker and is never a lookup key: ids do not survive an environment change.',
  })
  @IsUUID()
  supermarketId!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The scope a price that names no group of shops is written for. Most leaflets are nationwide, so usually the chain NATIONAL scope, which then reaches every scope of that chain. Required only when the document actually carries such a price: a file that scopes every price of its own needs no default, and one that states no price needs no scope at all.',
  })
  @IsOptional()
  @IsUUID()
  priceScopeId?: string;

  @ApiProperty({
    enum: IMPORTABLE_SOURCE_KINDS,
    description:
      'What observed these products, which is what the rows and the prices are stamped with. Not what the upload is: a re-imported Mercadona walk is OFFICIAL_API, because that is what saw the price.',
  })
  @IsIn([...IMPORTABLE_SOURCE_KINDS])
  sourceKind!: PriceSourceKind;

  @ApiPropertyOptional({
    format: 'date',
    description:
      'Override the document validity.from, as a local day in Spain. Required when the document states none: the backend refuses a run with a null bound.',
  })
  @IsOptional()
  @IsDateString()
  validFrom?: string;

  @ApiPropertyOptional({
    format: 'date',
    description:
      'Override the document validity.until, as a local day in Spain. Inclusive: a file valid to the 23rd is valid through the whole of the 23rd.',
  })
  @IsOptional()
  @IsDateString()
  validUntil?: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      'The file, as a HarvestDocument: a leaflet extractor, a person typing a chain’s prices, or another cluster’s harvest export all produce one. Validated against the versioned schema this backend can read; a document that fails is answered 400 with every failure named by its JSON path and its product id.',
  })
  @IsObject()
  document!: HarvestDocument;
}

/** A chain an import creates, named by the operator (plan 0153). */
export class NewChainDto {
  @ApiProperty({ minLength: 1, maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @ApiProperty({ enum: CONTENT_LOCALES })
  @IsIn([...CONTENT_LOCALES])
  locale!: ContentLocale;
}

export class ImportDiscoveredPlaceDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Attach to an existing chain instead of resolving it by `brand:wikidata`.',
  })
  @IsOptional()
  @IsUUID()
  supermarketId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The scope the new shop prices against. When omitted, the chain’s scope whose `externalKey` is the place’s `scopeKey`, and a STORE scope of its own when the place declares none.',
  })
  @IsOptional()
  @IsUUID()
  priceScopeId?: string;

  @ApiPropertyOptional({
    description:
      'Create a new shop although the catalog holds one the place may be. Without it, a match answers 409 `place_matches_location` and writes nothing.',
  })
  @IsOptional()
  @IsBoolean()
  force?: boolean;

  @ApiPropertyOptional({
    type: NewChainDto,
    description:
      'The chain to create when no chain matches the place (plan 0153), with the language its name is written in. An OpenStreetMap place states no language, so without this its import answers 409 when no chain matches. A chain that matches, by the place or by this name, is used instead. Not combined with `supermarketId`.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => NewChainDto)
  newChain?: NewChainDto;
}

/**
 * A body flag exactly as the caller spelled it (plan 0193).
 *
 * The pipe converts implicitly, and its conversion of a boolean is
 * `Boolean(value)`: the string `"false"` arrives as `true`. For a flag that
 * decides whether a call writes, that turns a caller's typo into the write it
 * meant to withhold. Handing `@IsBoolean` the raw value makes it refuse
 * anything but a real `true` or `false`.
 */
const asSent = ({ obj, key }: { obj: Record<string, unknown>; key: string }) =>
  obj[key];

/** Bind a discovered place to a shop the catalog already holds (plan 0152). */
export class LinkDiscoveredPlaceDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'The shop this place is. It decides the chain: a place that resolves to no chain links with no question.',
  })
  @IsUUID()
  supermarketLocationId!: string;

  @ApiPropertyOptional({
    description:
      'Link although the place resolves to another chain than the shop belongs to. Without it that case answers 409 `place_names_another_chain` and writes nothing.',
  })
  @IsOptional()
  @Transform(asSent)
  @IsBoolean()
  acrossChains?: boolean;
}

/** The bulk link of places to the shops made from them (plan 0193). */
export class LinkPlacesByRefDto {
  @ApiPropertyOptional({
    description:
      'Write the links. Absent or false changes nothing and answers what a call with it would do.',
  })
  @IsOptional()
  @Transform(asSent)
  @IsBoolean()
  apply?: boolean;
}

/**
 * How many categories one created product may name (plan 0166). The same
 * bound the catalog item routes state, for the same reason: a product sits in
 * two or three aisles, never the whole tree.
 */
const ENTRY_CATEGORY_MAX = 10;

/** Bind a queued row to a product the catalog already holds (plan 0086, section 7). */
export class AcceptSourceEntryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  itemId!: string;
}

/**
 * Create the product a queued row is for, and bind it, in one call.
 *
 * **Every field is optional**, which is the difference from the alias form this
 * replaces: the row already holds a default for each, so an operator sends only
 * what he changed and the backend fills the rest. What he cannot change is the
 * row itself, which keeps what the source printed whatever the item is called.
 */
export class CreateItemFromEntryDto {
  @ApiPropertyOptional({ type: LocalizedNameDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => LocalizedNameDto)
  name?: LocalizedNameDto;

  @ApiPropertyOptional({ maxLength: 120, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  brand?: string | null;

  @ApiPropertyOptional({
    maxLength: 32,
    nullable: true,
    description:
      'Override the EAN the row printed. The product holds a real barcode or none (plan 0184): an in-store code (13 digits that start with 2) or an invalid code, from here or from the row, creates the product with no EAN. The row keeps what the chain printed.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  ean?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber()
  unitSize?: number | null;

  @ApiPropertyOptional({
    type: 'integer',
    nullable: true,
    minimum: PACK_COUNT_MIN,
    maximum: PACK_COUNT_MAX,
    description:
      'Override the pack count the row read (plan 0162). Null creates the product with none.',
  })
  @IsOptional()
  @IsInt()
  @Min(PACK_COUNT_MIN)
  @Max(PACK_COUNT_MAX)
  packCount?: number | null;

  @ApiPropertyOptional({
    type: 'integer',
    nullable: true,
    minimum: PIECE_COUNT_MIN,
    maximum: PIECE_COUNT_MAX,
    description:
      'How many loose pieces the product holds (plan 0278), stated by whoever decides the row (plan 0285). It has no fallback to the row, which holds no piece count: absent and null create the product with none. Catalog checks it against the product as it will be saved, with the pack count the row read when `packCount` is absent. On the per row route, catalog refuses a value its rules do not allow with `item_piece_count_not_allowed`. On the bulk decisions route, that refusal refuses the whole file at step `CREATE_ITEMS` with the sentence of catalog in the top level `error`, as it does for any product catalog refuses, and no operation carries a code.',
  })
  @IsOptional()
  @IsInt()
  @Min(PIECE_COUNT_MIN)
  @Max(PIECE_COUNT_MAX)
  pieceCount?: number | null;

  @ApiPropertyOptional({
    type: [String],
    minItems: 1,
    maxItems: ENTRY_CATEGORY_MAX,
    description:
      'Override the categories the row’s source path resolves to, as one or more leaf slugs in the order meant, for example `["ice-cream"]` (plan 0166, section 3). Slugs rather than ids, because a decisions file is read by a person. Absent resolves from the path; an unknown slug is refused with `category_not_found`.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ENTRY_CATEGORY_MAX)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(CATEGORY_SLUG_MAX_LENGTH, { each: true })
  categorySlugs?: string[];

  @ApiPropertyOptional({
    enum: UnitOfMeasure,
    description: 'Override the unit the source’s own size text mapped to.',
  })
  @IsOptional()
  @IsEnum(UnitOfMeasure)
  defaultUnit?: UnitOfMeasure;
}

/**
 * The content of a queued row a decision was made on (plan 0277, section 1),
 * each field as the queue listing printed it.
 *
 * Every field is required and null is a value: a partial `observed` would
 * guard less than it seems to, and a reader of the file could not tell. So
 * each nullable field carries `@ValidateIf` for null alone, and an absent one
 * still fails its validators.
 *
 * Every field is read as sent ({@link asSent}): the pipe's implicit
 * conversion would turn `soldByWeight: "false"` into true and `unitSize:
 * "360"` into 360, and a check compared on a converted value can pass a row it
 * should refuse. A value of the wrong JSON type is a 400.
 */
export class SourceEntryObservedDto {
  @ApiProperty({ minLength: 1 })
  @Transform(asSent)
  @IsString()
  @MinLength(1)
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  @Transform(asSent)
  @ValidateIf((_, value) => value !== null)
  @IsString()
  brand!: string | null;

  @ApiProperty({ type: String, nullable: true })
  @Transform(asSent)
  @ValidateIf((_, value) => value !== null)
  @IsString()
  ean!: string | null;

  @ApiProperty({ type: String, nullable: true })
  @Transform(asSent)
  @ValidateIf((_, value) => value !== null)
  @IsString()
  sizeFormat!: string | null;

  @ApiProperty({ type: Number, nullable: true })
  @Transform(asSent)
  @ValidateIf((_, value) => value !== null)
  @IsNumber()
  unitSize!: number | null;

  @ApiProperty({ enum: SOURCE_SIZE_UNITS, nullable: true })
  @Transform(asSent)
  @ValidateIf((_, value) => value !== null)
  @IsIn([...SOURCE_SIZE_UNITS])
  sizeUnit!: SourceSizeUnit | null;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    minimum: PACK_COUNT_MIN,
    maximum: PACK_COUNT_MAX,
  })
  @Transform(asSent)
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(PACK_COUNT_MIN)
  @Max(PACK_COUNT_MAX)
  packCount!: number | null;

  @ApiProperty()
  @Transform(asSent)
  @IsBoolean()
  soldByWeight!: boolean;

  @ApiProperty({ type: Number, nullable: true })
  @Transform(asSent)
  @ValidateIf((_, value) => value !== null)
  @IsNumber()
  approxWeight!: number | null;

  /** The container the chain printed, compared since decision 154a. */
  @ApiProperty({ type: String, nullable: true })
  @Transform(asSent)
  @ValidateIf((_, value) => value !== null)
  @IsString()
  packaging!: string | null;
}

/**
 * The row as the decisions file saw it (plan 0100, and plan 0277).
 *
 * A row whose status has moved was decided by somebody else. Beside the
 * status, `lastSeenAt`, `observed` or both, and each one present is compared:
 * a moved `lastSeenAt` means a later run observed the row again, and a moved
 * field of `observed` means the row says something else now. Both are optional
 * here; the harvester refuses an operation that carries neither, as it checks
 * the other combinations of {@link SourceEntryDecisionDto}.
 *
 * Optional means absent, not null. `@IsOptional` would let a null through,
 * which the contract schema refuses, so each of the two skips its validators
 * only when it is undefined and a null is a 400.
 */
export class SourceEntryExpectationDto {
  @ApiProperty({ enum: SourceEntryStatus })
  @IsEnum(SourceEntryStatus)
  status!: SourceEntryStatus;

  @ApiPropertyOptional({
    format: 'date-time',
    description:
      'Exactly the string the queue listing printed for this row. When present, a row observed again since then fails the check, whatever it says. At least one of this and `observed` is present.',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsDateString()
  lastSeenAt?: string;

  @ApiPropertyOptional({
    type: SourceEntryObservedDto,
    description:
      'The fields the decision was made on, exactly as the queue listing printed them, every one present with null where the row holds nothing. When present, each field is compared with the row under the route’s lock, and a field that differs fails the operation with `EXPECT_MISMATCH` naming it. A row a later walk saw again but that says the same passes. Prices are not compared. At least one of this and `lastSeenAt` is present.',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => SourceEntryObservedDto)
  observed?: SourceEntryObservedDto;
}

/**
 * One decision of a decisions file (plan 0100).
 *
 * **One class for both kinds, with `kind` deciding which fields matter.** A
 * discriminated union of two DTO classes is not something `class-validator`
 * expresses without a custom decorator, and the combinations are checked in the
 * harvester anyway, where they have to be: the gateway is one caller among
 * several rather than a wall. What this class buys is the type of every field
 * and the cap on the list.
 */
export class SourceEntryDecisionDto {
  @ApiProperty({
    enum: ['accept', 'createItem'],
    description:
      'accept binds the row to a product; createItem creates the product and binds the row to it. There is no bulk reject: junk is a person’s call.',
  })
  @IsIn(['accept', 'createItem'])
  op!: 'accept' | 'createItem';

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  entryId!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'accept: a product the catalog already holds. Exactly one of this and itemRef.',
  })
  @IsOptional()
  @IsUUID()
  itemId?: string;

  @ApiPropertyOptional({
    maxLength: 120,
    description:
      'accept: a product a createItem of this same file creates, which is how a second row of the same product is bound before an id exists.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  itemRef?: string;

  @ApiPropertyOptional({
    maxLength: 120,
    description: 'createItem: this file’s own name for the product it creates.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  ref?: string;

  @ApiPropertyOptional({
    type: CreateItemFromEntryDto,
    description:
      'createItem: the product to create. Every field is optional, because the row already holds a default for each, with one exception (plan 0184): the product needs an English name, and this route translates nothing, so `item.name.en` is stated here. A createItem that ends with no English name is refused with `NAME_EN_MISSING`.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => CreateItemFromEntryDto)
  item?: CreateItemFromEntryDto;

  @ApiProperty({ type: SourceEntryExpectationDto })
  @ValidateNested()
  @Type(() => SourceEntryExpectationDto)
  expect!: SourceEntryExpectationDto;
}

export class ApplySourceEntryDecisionsDto {
  @ApiPropertyOptional({
    maxLength: 120,
    description:
      'The curation session this file came out of. Provenance, echoed back in the answer so a report can be filed under it; the backend stores no run of its own for a decisions file.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  runId?: string;

  @ApiProperty({
    type: [SourceEntryDecisionDto],
    maxItems: BULK_DECISION_MAX_OPERATIONS,
    description:
      'The whole file, applied in the order given. A longer file is refused rather than split: two chunks are two transactions, so the first can land while the second fails.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BULK_DECISION_MAX_OPERATIONS)
  @ValidateNested({ each: true })
  @Type(() => SourceEntryDecisionDto)
  operations!: SourceEntryDecisionDto[];
}

export class UpsertSupermarketSourceDto {
  // Narrower than the view's `AdapterKey`: a row written before plan 0153 may
  // still read `osm-places`, and nothing may write one (admin plan 0034).
  @ApiProperty({
    enum: SOURCE_ADAPTER_KEYS,
    description:
      '`osm-places` is refused with 400: OpenStreetMap is asked for every postal code, so a source row for it switches nothing on.',
  })
  @IsIn([...SOURCE_ADAPTER_KEYS])
  adapterKey!: SourceAdapterKey;

  @ApiPropertyOptional({
    description:
      'A source is created disabled. Turning fetching on for a third party is a decision made explicitly, never a side effect of describing the chain.',
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description:
      'Let the shops this chain names enter the catalog without a person looking first. Off by default, and a separate decision from `enabled`: reading the shops of a chain and trusting them are decided at two different times. A shop that is missing a position, its own postal code, a country or a chain still goes to the review queue. A name is not required: many chains publish none, and the address is what identifies a shop.',
  })
  @IsOptional()
  @IsBoolean()
  autoImportPlaces?: boolean;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description:
      'Adapter specific settings, such as `carrefour-web`’s `detailBudget`. It no longer holds a warehouse: a Mercadona walk reads each warehouse from the price scope it writes for, so the two cannot disagree (plan 0108).',
  })
  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 64,
    description:
      'How many requests may be in flight at once: sockets and memory. NOT the rate — see maxRequestsPerSecond.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(64)
  workers?: number;

  @ApiPropertyOptional({
    minimum: 0.1,
    maximum: 100,
    description:
      'The politeness rate, held by one token bucket every worker blocks on. Watch for 429s and treat any as a signal to halve this rather than to retry harder.',
  })
  @IsOptional()
  @IsNumber()
  @Min(0.1)
  @Max(100)
  maxRequestsPerSecond?: number;
}

/** Bind one source shop to a catalog location (plan 0084, section 7). */
export class MapSourceLocationDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'Must belong to the same chain as the row being mapped; the harvester checks that against catalog rather than trusting the picker.',
  })
  @IsUUID()
  supermarketLocationId!: string;
}

export class SetSourceEnabledDto {
  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;
}

/** Settle a product at a chain (plan 0191). */
export class SettleItemAtChainDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'The chain whose rows are read. Catalog is made to agree with the rows of this chain that are bound to the product now.',
  })
  @IsUUID()
  supermarketId!: string;

  @ApiPropertyOptional({
    description:
      'True answers what a call would remove and write, and writes nothing. The answer has the shape of a real call and counts the same things. Absent is false.',
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

// --- Queries ---------------------------------------------------------------

export class HarvestRunListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  supermarketId?: string;

  @ApiPropertyOptional({ enum: HarvestRunMode })
  @IsOptional()
  @IsEnum(HarvestRunMode)
  mode?: HarvestRunMode;

  @ApiPropertyOptional({ enum: HarvestRunStatus })
  @IsOptional()
  @IsEnum(HarvestRunStatus)
  status?: HarvestRunStatus;

  @ApiPropertyOptional({
    description:
      'Reverted runs only, or unreverted runs only (plan 0082). Absent lists both. A filter of its own rather than a status, because a revert does not change how the run ended. Only the texts `true` and `false` are accepted: any other text, a flag with no value or a flag named twice is a 400.',
  })
  @IsOptional()
  @Transform(asQueryFlag)
  @IsBoolean()
  reverted?: boolean;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The runs started from this preset (plan 0120). A deleted preset still filters its runs, which keep its id.',
  })
  @IsOptional()
  @IsUUID()
  presetId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The runs one schedule started (plan 0206). A deleted schedule still filters its runs, which keep its id.',
  })
  @IsOptional()
  @IsUUID()
  scheduleId?: string;

  @ApiPropertyOptional({
    enum: HarvestRunTrigger,
    description:
      'The runs of one trigger: MANUAL for a person, SCHEDULED for a schedule, SYSTEM for the postal code queue.',
  })
  @IsOptional()
  @IsEnum(HarvestRunTrigger)
  trigger?: HarvestRunTrigger;
}

export class DiscoveredPlaceListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  runId?: string;

  @ApiPropertyOptional({
    description: 'A `brand:wikidata` key, e.g. `Q377705`.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  brandKey?: string;

  @ApiPropertyOptional({ enum: DiscoveredPlaceStatus })
  @IsOptional()
  @IsEnum(DiscoveredPlaceStatus)
  status?: DiscoveredPlaceStatus;

  @ApiPropertyOptional({
    description: 'ISO 3166-1 alpha-2. Pair it with `postalCode`.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2)
  country?: string;

  @ApiPropertyOptional({
    description:
      'The places located in this code, whichever run found them. It reads the place own postal code and never the run centre, so a run centred on 14013 does not put its Cordoba city neighbours in this answer.',
  })
  @IsOptional()
  @Matches(POSTAL_CODE_PATTERN)
  @MaxLength(16)
  postalCode?: string;
}

export class DiscoveredPlaceGroupQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  runId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 20, default: 3 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(20)
  sampleSize?: number;
}

/**
 * The one queue, of one chain or of every chain (plan 0086, section 10).
 *
 * `supermarketId` is **on the DTO** rather than a `@Query('supermarketId')`
 * argument beside it. `createValidationPipe` sets `whitelist` with
 * `forbidNonWhitelisted`, so a property the declared class does not carry is
 * refused with a 400 however correctly the handler then reads it from a
 * parameter of its own.
 */
export class SourceEntryListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'One chain’s rows. Absent lists every chain’s: the chain narrows the queue rather than addressing it, and a row names the chain it came from.',
  })
  @IsOptional()
  @IsUUID()
  supermarketId?: string;

  @ApiPropertyOptional({
    enum: SourceEntryStatus,
    description:
      'Absent lists CANDIDATE and UNRESOLVED, which is the queue: the rows waiting for a person. Naming one reaches a decision to look up or undo.',
  })
  @IsOptional()
  @IsEnum(SourceEntryStatus)
  status?: SourceEntryStatus;

  @ApiPropertyOptional({
    enum: PriceSourceKind,
    description:
      'Which kind of observation to show, so an operator working through one file’s rows is not interleaved with a walk’s 4,000.',
  })
  @IsOptional()
  @IsEnum(PriceSourceKind)
  sourceKind?: PriceSourceKind;

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  query?: string;

  @ApiPropertyOptional({
    maxLength: BRAND_LABEL_MAX_LENGTH,
    description:
      'Only the rows whose brand keys to this. The value is keyed before it is matched, so `El Pozo` and `elpozo` find the same rows, and a value that makes no key at all matches nothing rather than being refused.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(BRAND_LABEL_MAX_LENGTH)
  brandKey?: string;

  @ApiPropertyOptional({
    description:
      'True lists only the rows every counted scope lost (`delistedAt` set), false leaves them out, and omitted lists both (plan 0220). Only the texts `true` and `false` are accepted: any other text, a flag with no value or a flag named twice is a 400.',
  })
  @IsOptional()
  @Transform(asQueryFlag)
  @IsBoolean()
  delisted?: boolean;

  @ApiPropertyOptional({
    description:
      'True lists only the rows whose size their own price and comparison price disprove (`sizeDoubt` set, plan 0249), false leaves them out, and omitted lists both (admin plan 0072). Only the texts `true` and `false` are accepted: any other text, a flag with no value or a flag named twice is a 400.',
  })
  @IsOptional()
  @Transform(asQueryFlag)
  @IsBoolean()
  sizeDoubt?: boolean;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The one row with this id, whatever its status, which is how the back office addresses one entry (admin plan 0073). Every other filter given still applies, and with no `status` the default CANDIDATE and UNRESOLVED clause is not added.',
  })
  @IsOptional()
  @IsUUID()
  entryId?: string;
}

/**
 * The shops queue, one chain at a time (plan 0084, section 7).
 *
 * `supermarketId` is **on the DTO** rather than a `@Query('supermarketId')`
 * argument beside it. `createValidationPipe` sets `whitelist` with
 * `forbidNonWhitelisted`, so a property the declared class does not carry is
 * refused with a 400 however correctly the handler then reads it from a
 * parameter of its own.
 */
export class SourceLocationListQueryDto extends PageQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  supermarketId!: string;

  @ApiPropertyOptional({
    enum: SourceLocationStatus,
    description:
      'The queue defaults to UNMAPPED in the back office, because it exists to be drained. The other two are reachable so a wrong mapping can be found and undone.',
  })
  @IsOptional()
  @IsEnum(SourceLocationStatus)
  status?: SourceLocationStatus;
}

/** What the postal code queue screen filters on (plan 0097, section 7). */
export class PostalCodeDiscoveryListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ maxLength: 2, description: 'ISO 3166-1 alpha-2.' })
  @IsOptional()
  @IsString()
  @MaxLength(2)
  country?: string;

  @ApiPropertyOptional({ enum: PostalCodeDiscoveryStatus })
  @IsOptional()
  @IsEnum(PostalCodeDiscoveryStatus)
  status?: PostalCodeDiscoveryStatus;

  @ApiPropertyOptional({
    description:
      'Prefix match. A postal code is read left to right, so `140` means Cordoba city rather than every code with a 140 in the middle of it.',
  })
  @IsOptional()
  @Matches(POSTAL_CODE_PATTERN)
  @MaxLength(16)
  postalCode?: string;

  @ApiPropertyOptional({
    description:
      'Omitted lists the working set, which is the codes nobody has dismissed. True lists the dismissed ones alone, so one can be found and put back. Only the texts `true` and `false` are accepted: any other text, a flag with no value or a flag named twice is a 400.',
  })
  @IsOptional()
  @Transform(asQueryFlag)
  @IsBoolean()
  dismissed?: boolean;
}

/**
 * An operator adds one code (plan 0097, section 6.1).
 *
 * One code per call. Adding twenty is twenty calls, under the partial failure
 * rules `apps/luna-shopper-admin/plans/0020` already wrote for bulk work: a bulk
 * endpoint is a transaction boundary and a timeout budget this service does not
 * have and this screen does not need.
 */
export class AddPostalCodeDiscoveryDto {
  @ApiProperty({ maxLength: 2, description: 'ISO 3166-1 alpha-2.' })
  @IsString()
  @MaxLength(2)
  country!: string;

  @ApiProperty({
    maxLength: 16,
    description:
      'A code catalog does not hold is refused with `postal_code_unknown`: the centroid table is the whole national list, so a code missing from it is a typo.',
  })
  @Matches(POSTAL_CODE_PATTERN)
  @MaxLength(16)
  postalCode!: string;

  @ApiProperty({
    description:
      'True queues it for the worker. False parks it, which is a row the worker never claims until somebody queues it.',
  })
  @IsBoolean()
  discoverNow!: boolean;
}

/**
 * What a preset saves (plan 0120, section 3): the body a run is started with,
 * less `supermarketId`, which is the preset's own field.
 *
 * Derived from {@link SpawnHarvestRunDto} rather than restated, so a field a run
 * gains is a field a preset takes. The harvester validates it exactly as it
 * validates a spawn, when the preset is saved and again when a run starts from it.
 */
export class HarvestRunPresetInputDto extends OmitType(SpawnHarvestRunDto, [
  'supermarketId',
] as const) {}

/** Save a run request under a name (plan 0120, section 5). */
export class CreateHarvestRunPresetDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'The chain the preset belongs to. It never changes: a request that fits one chain’s scopes names nothing of another’s.',
  })
  @IsUUID()
  supermarketId!: string;

  @ApiProperty({
    maxLength: 80,
    description:
      'Unique within the chain regardless of case. A duplicate answers 409 naming the preset that holds the name.',
  })
  @IsString()
  @MaxLength(80)
  name!: string;

  @ApiProperty({
    type: () => HarvestRunPresetInputDto,
    description:
      'The run request, validated as a spawn is. What is stored is the request with the defaults resolved, so a preset that saved `details: NEW` keeps saying it if the default changes. `FILE_IMPORT` is refused, because it needs a document uploaded at the time, and so is a store discovery around a postal code, which belongs to no chain.',
  })
  @IsObject()
  @ValidateNested()
  @Type(() => HarvestRunPresetInputDto)
  input!: HarvestRunPresetInputDto;
}

/** Rename a preset, replace its input, or both (plan 0120, section 5). */
export class UpdateHarvestRunPresetDto {
  @ApiPropertyOptional({
    maxLength: 80,
    description: 'Unique within the chain regardless of case.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional({
    type: () => HarvestRunPresetInputDto,
    description:
      'Replaces the saved input whole, and is validated again. Runs already started from the preset keep the input they were started with.',
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => HarvestRunPresetInputDto)
  input?: HarvestRunPresetInputDto;
}

export class HarvestRunPresetListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'One chain’s presets. Absent lists every chain’s.',
  })
  @IsOptional()
  @IsUUID()
  supermarketId?: string;
}

// --- Schedules (plan 0206) ---------------------------------------------------

/** `HH:mm`, 24 hour. */
const TIME_OF_DAY_PATTERN = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

/**
 * The value of a boolean field as the body spelled it.
 *
 * The pipe converts implicitly, and that conversion reads the string "false"
 * as true. For a consent or a switch that would turn something on that the
 * person did not turn on, so only a JSON true or false passes.
 */
const asSpelled = (field: string) =>
  Transform(({ obj }: { obj: Record<string, unknown> }) => obj?.[field]);

export class CreateHarvestScheduleDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'The preset the schedule starts. It never changes: to point at another, delete the schedule and create one. An unknown preset answers 404.',
  })
  @IsUUID()
  presetId!: string;

  @ApiProperty({
    example: '03:00',
    description: 'The time of day, `HH:mm` on a 24 hour clock, in `timezone`.',
  })
  @IsString()
  @Matches(TIME_OF_DAY_PATTERN)
  timeOfDay!: string;

  @ApiProperty({
    type: [Number],
    example: [1, 4],
    description:
      'The days it fires, 1 for Monday to 7 for Sunday, one to seven different days.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  daysOfWeek!: number[];

  @ApiPropertyOptional({
    maxLength: 64,
    example: 'Europe/Madrid',
    description: 'An IANA name. Absent is Europe/Madrid.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @ApiProperty({
    description:
      'Must be true. A schedule fetches the chain with nobody asking, and the person who sets one up is told so first: this field says the warning was shown. Only a JSON true passes.',
  })
  @asSpelled('acknowledgedAutomaticFetch')
  @IsBoolean()
  acknowledgedAutomaticFetch!: boolean;
}

/** Change when a schedule fires. Its preset never changes. */
export class UpdateHarvestScheduleDto extends OmitType(
  CreateHarvestScheduleDto,
  ['presetId', 'timeOfDay', 'daysOfWeek', 'acknowledgedAutomaticFetch'] as const
) {
  @ApiPropertyOptional({ example: '03:00' })
  @IsOptional()
  @IsString()
  @Matches(TIME_OF_DAY_PATTERN)
  timeOfDay?: string;

  @ApiPropertyOptional({ type: [Number], example: [1, 4] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  daysOfWeek?: number[];
}

export class SetHarvestScheduleEnabledDto {
  @ApiProperty({
    description:
      'True takes the next slot from now. False clears it and keeps the last outcome as the history. Only a JSON true or false passes.',
  })
  @asSpelled('enabled')
  @IsBoolean()
  enabled!: boolean;

  @ApiPropertyOptional({
    description:
      'Must be true to switch a schedule on, as on a create. Only a JSON true passes.',
  })
  @IsOptional()
  @asSpelled('acknowledgedAutomaticFetch')
  @IsBoolean()
  acknowledgedAutomaticFetch?: boolean;
}

export class HarvestScheduleListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'One chain’s schedules. Absent lists every chain’s.',
  })
  @IsOptional()
  @IsUUID()
  supermarketId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'The schedules of one preset.',
  })
  @IsOptional()
  @IsUUID()
  presetId?: string;
}
