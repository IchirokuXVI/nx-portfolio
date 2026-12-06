import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  APPROX_WEIGHT_FILL_MAX,
  brandKey,
  BULK_DECISION_MAX_OPERATIONS,
  carriesQuantityStep,
  CONTENT_LOCALES,
  isQuantityStep,
  ITEM_LOOKUP_LIMITS,
  LINE_ITEM_SET_MAX,
  PACK_COUNT_FILL_MAX,
  PACK_COUNT_MAX,
  PACK_COUNT_MIN,
  packCountOf,
  PIECE_COUNT_MAX,
  PIECE_COUNT_MIN,
  PriceSourceKind,
  PRODUCT_GROUP_MEMBERS_MAX,
  QUANTITY_STEPS,
  readGtin,
  toBaseUnit,
  UnitOfMeasure,
  type ApproxWeightSetBy,
  type CreateItemInput,
  type CreateItemRequest,
  type CreateItemsRequest,
  type CreateItemsResult,
  type FillPackCountsRequest,
  type FillPackCountsResult,
  type FindItemByEanRequest,
  type FindItemByEanResult,
  type FindItemCreatedFromEntryRequest,
  type FindItemCreatedFromEntryResult,
  type FindItemsByEansRequest,
  type FindItemsByEansResult,
  type GetItemsRequest,
  type GetItemsResult,
  type ItemEanRefusal,
  type ItemEanRequest,
  type ItemExpectation,
  type ItemExpectationFailure,
  type ItemExpectationMismatch,
  type ItemIdRequest,
  type ItemOfferView,
  type ItemOrder,
  type ItemPage,
  type ItemView,
  type MergeItemRequest,
  type MergeItemResult,
  type ProductGroupOfferPage,
  type ProductGroupOfferView,
  type SearchItemsRequest,
  type SearchOffersRequest,
  type SetApproxWeightsRequest,
  type SetApproxWeightsResult,
  type TeachItemEansRequest,
  type TeachItemEansResult,
  type UpdateItemInput,
  type UpdateItemRequest,
  type UpdateItemsRequest,
  type UpdateItemsResult,
} from '@portfolio/luna-shopper/contracts';
import {
  BRAND_LABELS_DETAIL,
  BrandUnregisteredException,
  clampPageSize,
  ConflictException,
  DEFAULT_LOCALE,
  encodeCursor,
  ForbiddenException,
  getRequestContext,
  isUuid,
  ITEM_APPROX_WEIGHT_DETAIL,
  ITEM_EAN_DETAIL,
  ITEM_EAN_HOLDER_DETAIL,
  ITEM_EXPECTATION_FAILURES_DETAIL,
  ITEM_GRAMS_DETAIL,
  ITEM_IN_USE_LINES_DETAIL,
  ITEM_IN_USE_MERGED_DETAIL,
  ITEM_IN_USE_PRICES_DETAIL,
  ITEM_IN_USE_QUEUE_DETAIL,
  ITEM_MERGE_CHAINS_DETAIL,
  ITEM_MERGE_FORMAT_DETAIL,
  ITEM_MERGE_INTO_FORMAT_DETAIL,
  ITEM_MERGED_INTO_DETAIL,
  ITEM_MERGED_ITEM_DETAIL,
  ITEM_PACK_COUNT_DETAIL,
  ITEM_PIECE_COUNT_DETAIL,
  ITEM_QUANTITY_STEP_DETAIL,
  ITEM_QUANTITY_STEPS_ALLOWED_DETAIL,
  ITEM_UNIT_BECOMES_DETAIL,
  ITEM_UNIT_DETAIL,
  ITEM_UNIT_SIZE_DETAIL,
  ItemApproxWeightBesideSizeException,
  ItemEanHeldException,
  ItemExpectationFailedException,
  ItemInUseException,
  ItemKilogramHasSizeException,
  ItemMergedException,
  ItemMergeFormatDiffersException,
  ItemMergeTwoArticlesOneChainException,
  ItemPieceCountNotAllowedException,
  ItemQuantityStepNotAllowedException,
  ItemUnitNotBaseException,
  NotFoundException,
  requireProductEan,
  ValidationException,
  type SupportedLocale,
} from '@portfolio/luna-shopper/platform';
import {
  In,
  QueryFailedError,
  Repository,
  type SelectQueryBuilder,
} from 'typeorm';
import {
  Brand,
  Item,
  ProductGroup,
  SupermarketItem,
  type Category,
} from '../entities';
import { CatalogEventsPublisher } from '../events/catalog-events.publisher';
import {
  CatalogAuditService,
  type AuditedWrite,
  type ExtraAuditFields,
} from './catalog-audit.service';
import {
  decodeCursorForLocale,
  displayName,
  displayNameSql,
  piecePriceOf,
  toItemOfferView,
  toItemView,
  toProductGroupView,
} from './catalog.mappers';
import {
  CategoryService,
  toCategoryOnItem,
  type CategoryOnItem,
} from './category.service';
import {
  comparableBlockSql,
  comparableSortSql,
  recomputeComparablePrices,
} from './comparable-price.sql';
import {
  affectedPriceKeys,
  recomputeEffectivePrices,
} from './effective-price.service';
import { ItemEanStore } from './item-ean.store';
import { refreshLinkedImages } from './item-linked-image.service';
import {
  ITEM_REFERENCES,
  type ItemReferences,
  type QueueUsage,
} from './item-references.client';
import {
  PlatformAdminService,
  type CatalogActor,
} from './platform-admin.service';
import { ProductGroupService } from './product-group.service';
import {
  brandTypedSql,
  GROUP_SEARCH_TEXT,
  ITEM_SEARCH_TEXT,
  literalMatchSql,
  parseSearchTerm,
  TRIGRAM_THRESHOLD,
  TRIGRAM_WEIGHT,
  wholeWordMatchSql,
  type SearchTerm,
} from './search-term';
import { unitBasisOf } from './unit-basis';

interface ItemCursor {
  order: ItemOrder;
  /** The language the `value` was cut under (plan 0111, section 5). */
  locale: SupportedLocale;
  /**
   * A sort value for a keyset order; an offset for `relevance`. Under
   * `category`, `price` and `unitPrice` it is the name, which is the second
   * key of each of them (plan 0196).
   */
  value: string;
  id: string;
  /** Under `category`: the rank of the last row's first category in the tree. */
  rank?: number;
  /**
   * Under `price` and `unitPrice`: the last row's lowest price or unit price,
   * as Postgres printed it, so no digit is lost on the way back. Null means
   * the row had none, and every row after it has none either.
   */
  price?: string | null;
}

/** The orders that sort by a value worked out for each product (plan 0196). */
type KeyedOrder = 'category' | 'price' | 'unitPrice';

function isKeyedOrder(order: ItemOrder): order is KeyedOrder {
  return order === 'category' || order === 'price' || order === 'unitPrice';
}

/**
 * The rank of a product with no category: after every rank of the tree. A
 * constant and not the size of the tree, so a category added between two
 * pages does not move these rows across the cursor.
 */
const NO_CATEGORY_RANK = 2147483647;

/** The alias of the sort value in a keyed listing, and its raw column. */
const SORT_KEY = 'sort_key';

/** A numeric as Postgres prints it. A cursor that holds anything else starts over. */
const NUMERIC_TEXT = /^\d+(\.\d+)?$/;

/**
 * The first category of the product aliased `i`, as its rank in the tree
 * (plan 0196, section 1).
 *
 * The first category is the one at `item_categories.position` 0, or at the
 * lowest position when none is 0. The tree comes in as two arrays, the ids
 * and their ranks, read one time for the request. A scalar subquery and not a
 * join, for the reason {@link soldByChainSql} gives, and because a join beside
 * `take()` makes TypeORM cut the page in a second query.
 *
 * **The rank is looked up in the arrays and the arrays are not unnested.**
 * `array_position` finds the category among the ids, and its index reads the
 * rank beside it. Joining `unnest` of the two arrays said the same and built
 * a hash of the whole tree one time for each product: 700 ms for the first
 * page of 22,000 products against 67 ms for this, on the developer's catalog.
 * The one row read is the first of `uq_item_categories_position`, which
 * starts with the product and is in the order of the position.
 */
const FIRST_CATEGORY_RANK_SQL = `coalesce((
        SELECT (:treeRanks::int[])[array_position(:treeIds::uuid[], ic."categoryId")]
        FROM "item_categories" ic
        WHERE ic."itemId" = i."id"
        ORDER BY ic."position" ASC
        LIMIT 1
      ), ${NO_CATEGORY_RANK})`;

/**
 * The lowest price, or unit price, the product aliased `i` has at the scopes
 * of the read (plan 0196, section 1).
 *
 * The same test as `cheapest` in the ranked branch: a row of
 * `supermarket_items` at one of the scopes that is `available` and has a till
 * price (plan 0157). The price order takes the lowest `price` of those rows
 * and the unit price order the lowest `comparablePrice` (plan 0245, section
 * 4): among the kilo and litre figures when the product has one, else among
 * its counted figures in a block after them, which {@link comparableSortSql}
 * folds into one number the cursor carries. NULL when no row passes, and
 * under `unitPrice` when no row that passes has a figure.
 *
 * One lookup on `uq_supermarket_item_scope` for each product the filters
 * keep. No index serves the sort itself, and plan 0196 adds none.
 */
function lowestAtScopesSql(order: 'price' | 'unitPrice'): string {
  const value = order === 'price' ? 'sk."price"' : comparableSortSql('sk');
  return `(
        SELECT min(${value})
        FROM "supermarket_items" sk
        WHERE sk."itemId" = i."id"
          AND sk."priceScopeId" = ANY(:sortScopeIds::uuid[])
          AND sk."available"
          AND sk."price" IS NOT NULL
      )`;
}

/** A page of the listing branch, with the sort value of each row of a keyed order. */
interface ListedItems {
  rows: Item[];
  /** By product id. Empty for an order that sorts by a column of the product. */
  sortKeys: ReadonlyMap<string, string | number | null>;
}

const NO_SORT_KEYS: ReadonlyMap<string, string | number | null> = new Map();

/** Collects positional parameters while a query is assembled around them. */
function params() {
  const values: unknown[] = [];
  return {
    values,
    /** Binds a value and answers the placeholder that names it. */
    bind: (value: unknown): string => `$${values.push(value)}`,
  };
}

/**
 * The products the named chains sell (plan 0146, section 2), written once for
 * both branches of the search.
 *
 * The caller hands in the placeholder that names its own bound list, because the
 * two branches bind differently: the ranked one assembles positional parameters
 * and the listing one goes through the query builder's named ones. What must not
 * differ is the rule itself, which is why it is a function here and not a string
 * in each of them.
 *
 * **An `EXISTS` rather than a join**, so a product the chain sells at nine of its
 * scopes is still one row rather than nine.
 *
 * **`available` is part of the meaning and not an optimization.** A source row
 * saying the chain does not stock the product is exactly the row that must not
 * put it in that chain's catalog, and `bestOffer` and the `scopes` array already
 * exclude it for the same reason (plan 0109, section 2).
 *
 * It says nothing about price. A product the chain sells with no price row is
 * listed with its price fields null, as it would be with no filter at all.
 */
function soldByChainSql(placeholder: string): string {
  return `EXISTS (
        SELECT 1
        FROM "supermarket_items" si
        JOIN "price_scopes" ps ON ps."id" = si."priceScopeId"
        WHERE si."itemId" = i."id"
          AND ps."supermarketId" = ANY(${placeholder})
          AND si."available"
      )`;
}

/**
 * The products under one category (plan 0166, section 4), written once for
 * both branches of the search for the reason {@link soldByChainSql} is.
 *
 * A leaf's own products, or for a root the products under any of its children:
 * `c.id` matches a leaf and `c."parentId"` matches a root, and a row can only
 * ever match one of the two. An `EXISTS` so a product on two leaves of one root
 * is still one row, planned on `ix_item_categories_category`.
 */
function underCategorySql(placeholder: string): string {
  return `EXISTS (
        SELECT 1
        FROM "item_categories" ic
        JOIN "categories" c ON c."id" = ic."categoryId"
        WHERE ic."itemId" = i."id"
          AND (c."id" = ${placeholder}::uuid OR c."parentId" = ${placeholder}::uuid)
      )`;
}

/**
 * The products on no category at all (admin plan 0043, section 2): what the
 * "No category" entry of the back office's tree lists. A product needs a
 * category to be written, so these are the rows a source left behind.
 */
const WITHOUT_CATEGORY_SQL = `NOT EXISTS (
        SELECT 1
        FROM "item_categories" ic
        WHERE ic."itemId" = i."id"
      )`;

/**
 * The products one price scope shows no price for (plan 0187), written once
 * for both branches of the search and for the count beside each.
 *
 * A product is listed unless the scope holds a row for it that is an answer:
 * a price, or `available = false`, which is the scope saying it does not sell
 * the product. A row with no price that still says "sold" is not an answer,
 * and neither is no row at all.
 *
 * **Read from `supermarket_items` and never worked out from `item_prices`.**
 * That row is the price a shopper sees, materialized on every write (plan
 * 0080), so an out of date price is a price here too.
 *
 * **`NOT EXISTS` and not a left join with a null test**, so the planner can
 * answer each product from the unique index on the pair, or build the set of
 * one scope's rows once from the index on the scope.
 */
function withoutPriceAtScopeSql(placeholder: string): string {
  return `NOT EXISTS (
        SELECT 1
        FROM "supermarket_items" np
        WHERE np."itemId" = i."id"
          AND np."priceScopeId" = ${placeholder}::uuid
          AND (np."price" IS NOT NULL OR NOT np."available")
      )`;
}

/**
 * The one condition every list and search of products carries (plan 0239,
 * section 2): a live product, or with `merged` the merged ones alone.
 *
 * **Every query this service writes over `items` goes through it**, and
 * `item-merged-reads.spec.ts` reads this file to say so. A read by id does not:
 * it answers the survivor of a merged product rather than leaving it out.
 */
export function itemStateSql(alias: string, merged = false): string {
  return `${alias}."mergedIntoId" IS ${merged ? 'NOT NULL' : 'NULL'}`;
}

/** Thrown inside a dry run's transaction to roll it back with its answer. */
class MergeDryRun extends Error {
  constructor(readonly result: MergeItemResult) {
    super('dry run');
  }
}

/**
 * What the ranked branch matches on, bound once and spent by the page and by
 * its count (plan 0187). The two must not be able to disagree, so neither
 * writes the filter itself.
 */
interface RankedMatch {
  /** The placeholder of the normalized tsquery. */
  readonly query: string;
  /**
   * The placeholder of the text as typed, or `''` when the statement has no
   * part that reads it and so it was never bound.
   */
  readonly raw: string;
  /** The barcode test, or the constant `false` when the query is words. */
  readonly barcode: string;
  /** The trigram branch, or `''` when the query is too short for it. */
  readonly fuzzy: string;
  /** Every narrowing clause, to be joined with `AND`. */
  readonly filters: readonly string[];
}

/**
 * The `WHERE` of the ranked branch, for the page and for its count.
 *
 * The literal recheck binds its words here, so the caller writes this where
 * the statement reads it.
 */
function rankedWhereSql(
  match: RankedMatch,
  term: SearchTerm,
  bind: (value: unknown) => string
): string {
  return `(
        ${match.barcode}
        OR (
          (
            i."search_es" @@ to_tsquery('spanish', ${match.query})
            OR i."search_en" @@ to_tsquery('english', ${match.query})
          )
          AND ${literalMatchSql(ITEM_SEARCH_TEXT, term.words, bind)}
        )
        ${match.fuzzy}
      )
      ${match.filters.map((clause) => `AND ${clause}`).join('\n      ')}`;
}

/**
 * Global products (plan 0012), and the search over them (plan 0048).
 *
 * Writes are owner only; reads are open to any authenticated user.
 *
 * ## What plan 0048 changed here
 *
 * `search` used to be `ILIKE '%term%'` over two JSON fields, which cannot rank,
 * cannot spell and cannot see a product's group. It is now the per locale
 * `tsvector` columns the migration maintains, with `pg_trgm` beside them for the
 * misspellings full text search handles badly, and it ranks. The subject, the
 * request and the response are the ones that were already there: with no query
 * it still lists, because the admin surface uses it that way.
 *
 * `searchOffers` is the new read beside it, and the one the list composer runs
 * for a bare word: ranked **groups**, each carrying its cheapest member.
 *
 * ## Scopes are taken and never invented
 *
 * Both reads accept a set of price scope ids and quote prices from those and no
 * others. **This service never invents a default set**: resolving one from the
 * caller's shopping profile is the gateway's job (plan 0049, section 2.1), which
 * is what keeps catalog stateless about users.
 *
 * **Absent and empty scopes are the same answer** (plan 0069, section 2): a
 * ranked, paged read with every price field null. They were different for a
 * while, an empty array answering an empty page, and that was the wrong shape of
 * rule: the catalog is a list of things that exist, and a scope is how a price
 * gets attached to one, so having none says something about prices and nothing
 * about products. Which of the three states a caller is in — nothing said, a
 * place nobody serves, everywhere refused — is read from `coverage` on the scope
 * view, not from the size of this page.
 *
 * A group with no priced member still comes back for the same reason: the
 * composer is attaching identity, not quoting a price, and the harvester is off
 * outside development.
 */
@Injectable()
export class ItemService {
  private readonly logger = new Logger(ItemService.name);

  constructor(
    @InjectRepository(Item) private readonly items: Repository<Item>,
    @InjectRepository(ProductGroup)
    private readonly groups: Repository<ProductGroup>,
    @InjectRepository(SupermarketItem)
    private readonly prices: Repository<SupermarketItem>,
    // The registry every written brand is looked up in (plan 0115, section 4).
    // Read directly rather than through `BrandService`, because what the write
    // step needs is one lookup by key and nothing the service adds around it.
    @InjectRepository(Brand) private readonly brands: Repository<Brand>,
    private readonly productGroups: ProductGroupService,
    private readonly admin: PlatformAdminService,
    private readonly audit: CatalogAuditService,
    // Where a product's group moves is where plan 0070's fan out starts. Fire and
    // forget: an admin's write must not fail because nobody was listening.
    private readonly events: CatalogEventsPublisher,
    // The leaves a write names, and the categories every read answers with
    // (plan 0166). Last, so the specs that build this positionally keep their
    // earlier arguments where they were.
    private readonly categories: CategoryService,
    // Every barcode of every product (plan 0185). `items.ean` is the first
    // one, and this is where the rest live.
    private readonly eans: ItemEanStore,
    // What the harvester and core hold that names a product (plan 0239).
    // Optional so the specs that build this positionally and never merge
    // or delete need not pass it. A merge or a delete without it throws.
    @Optional()
    @Inject(ITEM_REFERENCES)
    private readonly references?: ItemReferences
  ) {}

  /**
   * A new product (plan 0012).
   *
   * It announces its group when it is created into one (plan 0070, section 5).
   * That is "joined", with nothing on the other side, and it is the same fact as
   * an update that moves a product into a group: a household subscribed to Milk
   * should get a milk the catalog has only just heard of, and there is no second
   * write coming that would tell them.
   */
  async create(req: CreateItemRequest): Promise<ItemView> {
    const actor = await this.admin.requireAdmin(req);
    // One or more leaves, checked before anything is written (plan 0166,
    // rules R2 and R3): a product always has a category. Named by id or, since
    // plan 0237 section 3.4, by slug.
    const [categoryIds] = await this.categoryIdLists([req]);
    const leaves = await this.categories.requireLeaves(categoryIds ?? []);
    const draft = this.items.create({
      name: req.name,
      imageUrl: req.imageUrl ?? null,
      sku: req.sku ?? null,
      // A real barcode or none (plan 0184): an in-store code, or a code with
      // a wrong length or check digit, is refused with `item_ean_invalid`.
      ean: requireProductEan(req.ean),
      unitSize: req.unitSize ?? null,
      ...approxWeightOf(req, actor),
      quantityStep: req.quantityStep ?? null,
      packCount: req.packCount ?? null,
      pieceCount: req.pieceCount ?? null,
      defaultUnit: req.defaultUnit,
      productGroupId: await this.resolveGroup(req.productGroupId ?? null),
    });
    // A base unit, and no size on a kilogram (plan 0237, section 3.3). Then
    // a weight only beside no size (plan 0244, section 3.2), then a step only
    // on a product sold by the kilo (plan 0261, section 2.2), then pieces
    // only on a sized product, above its pack (plan 0278, section 2).
    requireBaseUnit(draft, {});
    requireWeightBesideNoSize(draft, {});
    requireStepOnLooseProduct(draft, {});
    requirePiecesOnSizedProduct(draft, {});
    // The three brand columns, in the one step every write shares (plan 0115,
    // section 4). An unregistered brand is still accepted: refusing it is the
    // curator's decision, not the catalog's.
    this.applyBrand(draft, req.brand, await this.registeredBrands([req.brand]));
    // Guarded for the same reason {@link createMany} is: the barcode is unique
    // when present, so a product the catalog already holds under it refuses the
    // insert. Unguarded, that reaches the operator as a 500 saying nothing,
    // which is what the route's own `conflict: true` already promised not to do.
    let saved: Item;
    try {
      saved = await this.audit.write(actor, async (tx) => {
        // The categories are recorded beside the columns, as slugs in order
        // (plan 0237, section 3.5), because they are written in the same
        // transaction and are a field of the product to the person who asks.
        const row = await tx.create(Item, draft, {
          ...categoryAudit(leaves),
          ...createdFromAudit(req),
        });
        // In the same transaction as the product, so there is never a product
        // with no category to read.
        await this.categories.setItemCategories(tx.manager, row.id, leaves);
        // And its first barcode is a row of `item_eans` from the start (plan
        // 0185). A barcode another product holds as one of its further
        // barcodes fails here, on the primary key, as a duplicate
        // `items.ean` fails on its index.
        if (row.ean) {
          await this.eans.insert(tx.manager, row.id, row.ean);
        }
        return row;
      });
    } catch (error) {
      throw asEanConflict(error, EAN_TAKEN_ON_CREATE);
    }
    if (saved.productGroupId !== null) {
      this.events.itemGroupChanged(saved.id, null, saved.productGroupId);
    }
    return toItemView(saved, leaves.map(toCategoryOnItem), firstEanOf(saved));
  }

  /**
   * Several products, in one transaction, all or nothing (plan 0100).
   *
   * The step a bulk entry decision needs before it can bind anything: a
   * decisions file that creates forty products and binds forty rows to them
   * must create forty or none, because a half filled catalog leaves the
   * operator to work out which half and the binds that follow name every one.
   *
   * **Not a loop over {@link create}, and that is the whole point.** Forty calls
   * are forty transactions, so the thirty seventh failing leaves thirty six
   * products nothing points at. One transaction here fails as one thing.
   *
   * Announced after the commit, one event per product that landed in a group,
   * for the same reason {@link create} announces one: a household subscribed to
   * Milk should get a milk the catalog has only just heard of, and no second
   * write is coming that would tell them.
   */
  async createMany(req: CreateItemsRequest): Promise<CreateItemsResult> {
    const actor = await this.admin.requireAdmin(req);
    if (req.items.length === 0) {
      throw new ValidationException(
        'A bulk create needs at least one product.'
      );
    }
    if (req.items.length > BULK_DECISION_MAX_OPERATIONS) {
      throw new ValidationException(
        `A bulk create carries at most ${BULK_DECISION_MAX_OPERATIONS} ` +
          `products, and this one carries ${req.items.length}. Split the work ` +
          'into separate files: this request is refused whole rather than ' +
          'chunked, because two chunks are two transactions and the first can ' +
          'land while the second fails.'
      );
    }
    // Every barcode of the batch is a real one or absent (plan 0184), checked
    // before anything is read or written, so the first bad one refuses the
    // whole request. The trimmed codes are what the drafts below store.
    const eans = req.items.map((input) => requireProductEan(input.ean));
    this.refuseRepeatedEans(req.items);

    // Every group is resolved before the transaction opens, which is where the
    // audit service says validating reads belong. A group deleted between the
    // check and the write fails on the foreign key, and fails the whole batch.
    // Every distinct key of the batch in **one** query, not one per product
    // (plan 0115, section 4). A file of a thousand products is a thousand
    // lookups otherwise, for a registry of a few hundred rows.
    const registered = await this.registeredBrands(
      req.items.map((input) => input.brand)
    );
    if (req.requireRegisteredBrands === true) {
      refuseUnregisteredBrands(
        req.items.map((input) => input.brand),
        registered
      );
    }
    // Every leaf the batch names, in one query too (plan 0166), and each
    // product's list checked against it before anything is written. A list of
    // slugs is resolved to ids first, in one more query (plan 0237).
    const idLists = await this.categoryIdLists(req.items);
    const leavesOf = await this.categories.leaveChecker(
      idLists.map((ids) => ids ?? [])
    );

    const drafts: {
      draft: Item;
      leaves: Category[];
      input: CreateItemInput;
    }[] = [];
    for (const [index, input] of req.items.entries()) {
      const leaves = leavesOf(idLists[index] ?? []);
      const draft = this.items.create({
        name: input.name,
        imageUrl: input.imageUrl ?? null,
        sku: input.sku ?? null,
        ean: eans[index],
        unitSize: input.unitSize ?? null,
        ...approxWeightOf(input, actor),
        quantityStep: input.quantityStep ?? null,
        packCount: input.packCount ?? null,
        pieceCount: input.pieceCount ?? null,
        defaultUnit: input.defaultUnit,
        productGroupId: await this.resolveGroup(input.productGroupId ?? null),
      });
      requireBaseUnit(draft, { index });
      requireWeightBesideNoSize(draft, { index });
      requireStepOnLooseProduct(draft, { index });
      requirePiecesOnSizedProduct(draft, { index });
      this.applyBrand(draft, input.brand, registered);
      drafts.push({ draft, leaves, input });
    }

    let saved: { row: Item; leaves: Category[] }[];
    try {
      saved = await this.audit.write(actor, async (tx) => {
        const rows: { row: Item; leaves: Category[] }[] = [];
        for (const { draft, leaves, input } of drafts) {
          const row = await tx.create(Item, draft, {
            ...categoryAudit(leaves),
            ...createdFromAudit(input),
          });
          await this.categories.setItemCategories(tx.manager, row.id, leaves);
          if (row.ean) {
            await this.eans.insert(tx.manager, row.id, row.ean);
          }
          rows.push({ row, leaves });
        }
        return rows;
      });
    } catch (error) {
      throw asEanConflict(error, eanTakenInBatch(takenEanOf(error)));
    }

    for (const { row } of saved) {
      if (row.productGroupId !== null) {
        this.events.itemGroupChanged(row.id, null, row.productGroupId);
      }
    }
    return {
      items: saved.map(({ row, leaves }) =>
        toItemView(row, leaves.map(toCategoryOnItem), firstEanOf(row))
      ),
    };
  }

  /**
   * Edit a product (plan 0012).
   *
   * **This is where group membership moves one product at a time**, and
   * therefore one of the places plan 0070's fan out is triggered from.
   * `ProductGroupService` says so in its own class doc: nothing there assigns
   * items to groups, so "an admin adds three products to Milk" is three calls to
   * this method, and a sync hung off the group service would watch a service
   * that never fires.
   *
   * The other two places are {@link createMany} above, which creates a product
   * straight into a group, and `ProductGroupAssignmentService`, which replays a
   * whole curation session (plan 0100). Both announce the same event for the
   * same reason. Anything else that ever writes `productGroupId` has to as well.
   *
   * Announced only when the group actually moved, and only after the write. Every
   * other field an admin can change here means nothing to a subscribed line, and
   * the consumer's work is proportional to how many households subscribe to the
   * group, so an event for a rename would be a fan out over nothing.
   */
  async update(req: UpdateItemRequest): Promise<ItemView> {
    const actor = await this.admin.requireAdmin(req);
    const [view] = await this.applyUpdates(actor, [req], EAN_TAKEN_ON_UPDATE);
    return view;
  }

  /**
   * Several product edits in one transaction, all or nothing (plan 0166,
   * section 3).
   *
   * Each entry is applied exactly as {@link update} applies one, which is why
   * both go through {@link applyUpdates}; the difference is only that every
   * entry shares one transaction, so the first refusal refuses the whole
   * request and nothing is written. It is what the back office's "Set
   * categories" action sends, one entry per ticked row, and a set applied to
   * half the rows would leave the operator to work out which half.
   *
   * Capped and refused whole past the cap, for the reason {@link createMany}
   * gives: two chunks are two transactions.
   */
  async updateMany(req: UpdateItemsRequest): Promise<UpdateItemsResult> {
    const actor = await this.admin.requireAdmin(req);
    if (req.items.length === 0) {
      throw new ValidationException(
        'A bulk update needs at least one product.'
      );
    }
    if (req.items.length > BULK_DECISION_MAX_OPERATIONS) {
      throw new ValidationException(
        `A bulk update carries at most ${BULK_DECISION_MAX_OPERATIONS} ` +
          `products, and this one carries ${req.items.length}. Split the ` +
          'work: this request is refused whole rather than chunked, because ' +
          'two chunks are two transactions and the first can land while the ' +
          'second fails.'
      );
    }
    const seen = new Set<string>();
    for (const input of req.items) {
      if (seen.has(input.itemId)) {
        throw new ValidationException(
          `The product ${input.itemId} is named twice in one bulk update. ` +
            'Send one entry per product with every change it needs.'
        );
      }
      seen.add(input.itemId);
    }
    return {
      items: await this.applyUpdates(
        actor,
        req.items,
        EAN_TAKEN_IN_UPDATE_BATCH,
        req.requireRegisteredBrands === true
      ),
    };
  }

  /**
   * Delete a product that nothing names (plan 0239, section 4).
   *
   * A merged row is the record of its merge and is never deleted
   * (`item_merged`). Anything else that still names the product refuses the
   * delete with `item_in_use` and the counts: a price row, a product merged
   * into it, a harvester queue row, a shopper's line. Catalog cannot choose a
   * survivor, so the answer to a product that is named is a merge.
   *
   * **An operator's delete asks the harvester and core first**, with the
   * operator's credential. A service's delete does not: the harvester is the
   * one service that deletes, to undo products a decisions file created and
   * then could not bind (plan 0100), and it is the caller that knows they are
   * orphans. Catalog still checks its own prices and merges for it.
   *
   * The row is locked before catalog counts what names it, so a delete and a
   * merge of one product never both go ahead.
   */
  async delete(req: ItemIdRequest): Promise<{ id: string }> {
    const actor = await this.admin.requireAdmin(req);
    const row = await this.load(req.itemId);
    if (row.mergedIntoId) {
      throw itemMerged(row);
    }
    let queueRowCount = 0;
    let listLineCount = 0;
    if (actor.kind === 'admin') {
      const references = this.requireReferences();
      const [queue, lines] = await Promise.all([
        references.queueUsage(req, [row.id]),
        references.lineUsage(req, [row.id]),
      ]);
      queueRowCount = queue.get(row.id)?.rowCount ?? 0;
      listLineCount = lines.get(row.id) ?? 0;
    }
    await this.audit.write(actor, async (tx) => {
      // The row is locked, and read again under the lock, before anything is
      // counted. A merge locks both of its rows the same way first, so a
      // merge that is running makes this wait and its result is what is read
      // here, and a merge that starts after this waits for the delete. The
      // read above, outside the transaction, only spared the harvester and
      // core a question about a merged row.
      const [locked] = await tx.manager.find(Item, {
        where: { id: row.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) {
        throw new NotFoundException('Item not found');
      }
      if (locked.mergedIntoId) {
        throw itemMerged(locked);
      }
      const [counted] = (await tx.manager.query(
        `SELECT (SELECT count(*) FROM "item_prices" p WHERE p."itemId" = $1)::int
                  AS "priceCount",
                (SELECT count(*) FROM "items" m WHERE m."mergedIntoId" = $1)::int
                  AS "mergedFromCount"`,
        [row.id]
      )) as { priceCount: number; mergedFromCount: number }[];
      if (
        counted.priceCount > 0 ||
        counted.mergedFromCount > 0 ||
        queueRowCount > 0 ||
        listLineCount > 0
      ) {
        throw itemInUse(row.id, {
          ...counted,
          queueRowCount,
          listLineCount,
        });
      }
      try {
        await tx.delete(Item, locked);
      } catch (error) {
        // A product merged into this one after the count. The lock above
        // makes it unreachable; this keeps it a 409 and not a 500 if a
        // writer ever names a survivor without locking it.
        if (isForeignKeyViolation(error, 'fk_items_merged_into')) {
          throw itemInUse(row.id, {
            ...counted,
            mergedFromCount: Math.max(1, counted.mergedFromCount),
            queueRowCount,
            listLineCount,
          });
        }
        throw error;
      }
    });
    return { id: req.itemId };
  }

  /**
   * One product by id. A merged product answers its survivor, under the id
   * that was asked for, with `mergedInto` (plan 0239, section 2): a phone or
   * a line that still holds the old id draws the right product.
   */
  async get(req: ItemIdRequest): Promise<ItemView> {
    const row = await this.load(req.itemId);
    if (!row.mergedIntoId) {
      return (await this.viewer([row]))(row);
    }
    const survivor = await this.load(row.mergedIntoId);
    return {
      ...(await this.viewer([survivor]))(survivor),
      id: row.id,
      mergedInto: survivor.id,
    };
  }

  /**
   * Merge one product into another (plan 0239), in one transaction.
   *
   * The merged row stays, names the survivor, and leaves every list and
   * search. Its price rows, scope rows, shop rows, barcodes and photo links
   * move to the survivor, the survivor's prices are recomputed in
   * the same write, and a product already merged into the merged one is
   * moved onto the survivor (the one level rule). Its name, brand, size and
   * categories stay as they were: it is the record of what the product was.
   *
   * Refused, before anything is written: a product merged into itself, a
   * product that is merged already on either side (`item_merged`), two
   * formats (`item_merge_format_differs`) and two articles of one chain
   * (`item_merge_two_articles_one_chain`), the last two unless the request
   * allows them. The chains come from the harvester, asked with the
   * operator's credential, because the queue rows live in its database. It
   * is asked about both products and every product already merged into
   * either.
   *
   * A dry run runs the same transaction and rolls it back, so it answers
   * exactly what a merge writes, and it publishes nothing.
   */
  async merge(req: MergeItemRequest): Promise<MergeItemResult> {
    const actor = await this.admin.requireAdmin(req);
    if (actor.kind !== 'admin') {
      // The merge forwards the operator's token to the harvester, and a
      // service has none. No service merges products.
      throw new ForbiddenException('Only an operator merges products.');
    }
    if (req.itemId === req.intoItemId) {
      throw new ValidationException('A product cannot be merged into itself.');
    }
    const [item, into] = await this.loadInOrder([req.itemId, req.intoItemId]);
    this.refuseMerge(item, into, req);
    // The products already merged into either side are asked about too. The
    // harvester moves their rows when it hears of their merge, and an event
    // that was lost leaves the rows on their ids: those articles are still
    // the side's, so they count for rule R28 and for `queueRows`.
    const followers = (await this.items.query(
      `SELECT i."id", i."mergedIntoId"
         FROM "items" i
        WHERE i."mergedIntoId" = $1 OR i."mergedIntoId" = $2
        ORDER BY i."id"`,
      [item.id, into.id]
    )) as { id: string; mergedIntoId: string }[];
    const queue = await this.requireReferences().queueUsage(req, [
      item.id,
      into.id,
      ...followers.map((row) => row.id),
    ]);
    const sideOf = (id: string): QueueUsage =>
      queueOfSide(queue, [
        id,
        ...followers
          .filter((row) => row.mergedIntoId === id)
          .map((row) => row.id),
      ]);
    const itemSide = sideOf(item.id);
    refuseSecondArticle(item.id, into.id, itemSide, sideOf(into.id), req);

    const dryRun = req.dryRun === true;
    let result: MergeItemResult;
    try {
      result = await this.audit.write(actor, async (tx) => {
        const merged = await this.applyMerge(
          tx,
          item.id,
          into.id,
          itemSide.rowCount,
          req
        );
        if (dryRun) {
          throw new MergeDryRun({ ...merged, dryRun: true, mergedAt: null });
        }
        return merged;
      });
    } catch (error) {
      if (error instanceof MergeDryRun) {
        return error.result;
      }
      throw error;
    }
    this.events.itemMerged(item.id, into.id);
    // Each product that named the merged one names the survivor now, and is
    // announced as merged into it. A service that already moved its rows
    // finds nothing to move. One whose earlier event was lost moves them now,
    // which is what `queueRows` counted them for.
    for (const repointed of result.repointedItemIds) {
      this.events.itemMerged(repointed, into.id);
    }
    return result;
  }

  /**
   * Give a product one more barcode (plan 0185).
   *
   * The barcode is a real one or the request is refused with
   * `item_ean_invalid`, as on every other write. A barcode another product
   * holds is refused with `item_ean_held`, naming that product. A barcode this
   * product already holds changes nothing and answers the product as it is.
   *
   * A product with no first barcode takes this one as its first, so
   * `items.ean` is never empty while the product holds a barcode.
   *
   * A merged product takes none (`item_merged`, plan 0239): the barcode
   * belongs on its survivor.
   */
  async addEan(req: ItemEanRequest): Promise<ItemView> {
    const actor = await this.admin.requireAdmin(req);
    const ean = this.requireEan(req.ean);
    const row = await this.load(req.itemId);
    if (row.mergedIntoId) {
      // Its barcodes moved to the survivor, and one given to it now would
      // find a product no read shows (plan 0239).
      throw itemMerged(row);
    }
    let heldBy: string | null;
    try {
      heldBy = await this.audit.write(
        actor,
        async (tx) => (await this.giveEan(tx, row, ean)).heldBy
      );
    } catch (error) {
      // Two writers gave two products the barcode at once, and this one lost
      // on the primary key.
      throw asEanConflict(error, EAN_TAKEN_ON_UPDATE);
    }
    if (heldBy !== null) {
      throw eanHeld(ean, heldBy);
    }
    return (await this.viewer([row]))(row);
  }

  /**
   * Take one barcode off a product (plan 0185). A barcode the product does not
   * hold is a 404.
   *
   * When it was the product's first barcode, the oldest of the rest becomes
   * the first, and a product left with none has a null `ean`.
   */
  async removeEan(req: ItemEanRequest): Promise<ItemView> {
    const actor = await this.admin.requireAdmin(req);
    const ean = req.ean.trim();
    const row = await this.load(req.itemId);
    await this.audit.write(actor, async (tx) => {
      if (!(await this.eans.remove(tx.manager, row.id, ean))) {
        throw new NotFoundException(
          `Item ${row.id} does not hold the barcode ${ean}.`
        );
      }
      if (row.ean === ean) {
        const before = { ...row };
        row.ean = await this.oldestEan(tx, row.id);
        await tx.update(Item, before, row);
      }
    });
    return (await this.viewer([row]))(row);
  }

  /**
   * Teach products the barcodes their bound rows printed (plan 0185), in one
   * transaction.
   *
   * What a queue decision calls after it bound a row whose barcode its product
   * did not hold. **A pair that cannot be written is named in the answer and
   * does not fail the call**: the bind it follows has already landed, and one
   * barcode another product took in the meantime must not cost the rest of a
   * file theirs. Asking first is the caller's job, and the refusal that stops
   * a decision is made there, before anything is written.
   *
   * A pair that names a merged product teaches its survivor (plan 0239), and
   * a refusal still names the product the pair named.
   */
  async teachEans(req: TeachItemEansRequest): Promise<TeachItemEansResult> {
    const actor = await this.admin.requireAdmin(req);
    if (req.entries.length > BULK_DECISION_MAX_OPERATIONS) {
      throw new ValidationException(
        `A barcode batch carries at most ${BULK_DECISION_MAX_OPERATIONS} ` +
          `pairs, and this one carries ${req.entries.length}.`
      );
    }
    const refused: ItemEanRefusal[] = [];
    const pairs: { itemId: string; ean: string }[] = [];
    for (const entry of req.entries) {
      const reading = readGtin(entry.ean);
      if (reading.kind !== 'GTIN' || !isUuid(entry.itemId)) {
        refused.push({
          itemId: entry.itemId,
          ean: entry.ean,
          reason: reading.kind !== 'GTIN' ? 'INVALID' : 'NOT_FOUND',
          heldBy: null,
        });
      } else {
        pairs.push({ itemId: entry.itemId, ean: reading.gtin });
      }
    }
    if (pairs.length === 0) {
      return { added: 0, refused };
    }
    const rows = new Map(
      (
        await this.items.find({
          where: { id: In([...new Set(pairs.map((pair) => pair.itemId))]) },
        })
      ).map((row) => [row.id, row])
    );
    // A barcode taught to a merged product is its survivor's (plan 0239):
    // the merge moved every barcode there, and a decision made before the
    // merge still names the merged id. The survivors not named are read too.
    const survivorIds = [
      ...new Set(
        [...rows.values()]
          .map((row) => row.mergedIntoId)
          .filter((id): id is string => !!id && !rows.has(id))
      ),
    ];
    if (survivorIds.length > 0) {
      for (const row of await this.items.find({
        where: { id: In(survivorIds) },
      })) {
        rows.set(row.id, row);
      }
    }
    const rowOf = (itemId: string): Item | undefined => {
      const row = rows.get(itemId);
      return row?.mergedIntoId ? rows.get(row.mergedIntoId) : row;
    };

    let added = 0;
    try {
      added = await this.audit.write(actor, async (tx) => {
        let written = 0;
        for (const pair of pairs) {
          const row = rowOf(pair.itemId);
          if (!row) {
            refused.push({ ...pair, reason: 'NOT_FOUND', heldBy: null });
            continue;
          }
          const given = await this.giveEan(tx, row, pair.ean);
          if (given.heldBy !== null) {
            refused.push({ ...pair, reason: 'HELD', heldBy: given.heldBy });
          } else if (given.added) {
            written += 1;
          }
        }
        return written;
      });
    } catch (error) {
      throw asEanConflict(error, EAN_TAKEN_IN_UPDATE_BATCH);
    }
    return { added, refused };
  }

  /**
   * Write a pack count onto each product that has none (plan 0162, section 3).
   *
   * **One statement, and it never overwrites.** The `IS NULL` is the rule, not
   * a detail of it: a count that is set was either read by an earlier run or
   * typed by a person, and only {@link update} may change it, so a correction
   * survives every run after it. A pair naming a product that is gone writes
   * nothing and is not counted.
   *
   * **It never writes a pack count at or above a piece count** (plan 0278,
   * section 2). Such a product is skipped and logged, not counted in
   * `written`, so the rest of the call still lands.
   *
   * The harvester already left out every product whose sources disagree, so a
   * product named twice here is a caller's mistake and is refused whole rather
   * than settled by whichever pair came last.
   */
  async fillPackCounts(
    req: FillPackCountsRequest
  ): Promise<FillPackCountsResult> {
    const actor = await this.admin.requireAdmin(req);
    if (req.entries.length > PACK_COUNT_FILL_MAX) {
      throw new ValidationException(
        `A pack count fill carries at most ${PACK_COUNT_FILL_MAX} products, ` +
          `and this one carries ${req.entries.length}. Send several calls: ` +
          'each product is written on its own merit, so nothing is half done.'
      );
    }
    const ids = new Set<string>();
    for (const entry of req.entries) {
      if (ids.has(entry.itemId)) {
        throw new ValidationException(
          `The product ${entry.itemId} is named twice in one pack count fill.`
        );
      }
      if (packCountOf(entry.packCount) !== entry.packCount) {
        throw new ValidationException(
          `The pack count ${entry.packCount} for ${entry.itemId} is not a ` +
            `whole number from ${PACK_COUNT_MIN} to ${PACK_COUNT_MAX}.`
        );
      }
      ids.add(entry.itemId);
    }
    // An id that is not a uuid names no product, and casting it would fail the
    // whole statement rather than skip one pair.
    const entries = req.entries.filter((entry) => isUuid(entry.itemId));
    if (entries.length === 0) {
      return { written: 0 };
    }

    return this.audit.write(actor, async (tx) => {
      const params = [
        entries.map((entry) => entry.itemId),
        entries.map((entry) => entry.packCount),
      ];
      // `UPDATE ... RETURNING` answers `[rows, rowCount]` through `query()`.
      // A product a person gave a piece count takes only a pack count below
      // it (plan 0278, section 2): `item_piece_count_on_sized` refuses the
      // rest, and one refused row would fail the whole chunk.
      const [rows] = (await tx.manager.query(
        `UPDATE "items" AS i
            SET "packCount" = v."packCount", "updatedAt" = now()
           FROM unnest($1::uuid[], $2::smallint[]) AS v("id", "packCount")
          WHERE i."id" = v."id"
            AND i."packCount" IS NULL
            AND (i."pieceCount" IS NULL OR v."packCount" < i."pieceCount")
      RETURNING i."id", i."packCount"`,
        params
      )) as [{ id: string; packCount: number }[], number];
      // The answer has no room for a skip without a contract change, so the
      // products the piece count kept out are logged for the curator. A merged
      // product is left out of the log: its survivor is the one curated.
      const kept = (await tx.manager.query(
        `SELECT i."id"
           FROM "items" AS i
           JOIN unnest($1::uuid[], $2::smallint[]) AS v("id", "packCount")
             ON i."id" = v."id"
          WHERE ${itemStateSql('i')}
            AND i."packCount" IS NULL
            AND i."pieceCount" IS NOT NULL
            AND v."packCount" >= i."pieceCount"`,
        params
      )) as { id: string }[];
      if (kept.length > 0) {
        this.logger.warn(
          `A pack count fill skipped ${kept.length} product(s) whose piece ` +
            `count is not above the offered pack count: ` +
            kept.map((row) => row.id).join(', ')
        );
      }
      // Only the one column moved, so the trail records that and nothing
      // else: every other field reads the same on both sides.
      for (const row of rows) {
        await tx.recordUpdate(Item, { id: row.id, packCount: null }, {
          id: row.id,
          packCount: row.packCount,
        } as Item);
      }
      // A counted product divides its price by the pack count it now has
      // (plan 0245, section 3).
      await recomputeComparablePrices(
        tx.manager,
        rows.map((row) => row.id)
      );
      return { written: rows.length };
    });
  }

  /**
   * Write the approximate weight a run read onto each product with no size
   * (plan 0244, section 3.4).
   *
   * **It never writes a product that has a size, whatever its unit, and it
   * never overwrites a person.** That is the rule, not a detail of it: a
   * weight a person typed is `ADMIN`, and only {@link update} changes it. It
   * does not change `defaultUnit`, so a product that is still a sized pack is
   * skipped and counted, which is how a run shows a product the release task
   * did not reach. A product that already holds the weight is not written,
   * and a pair naming a product that is gone writes nothing; neither is
   * counted.
   *
   * The update is the plan's statement, applied to every pair at once as
   * {@link fillPackCounts} applies its own. The skips are counted from the
   * same rows, locked first, so the counts and the write agree. A product
   * named twice is a caller's mistake and refuses the whole call.
   *
   * **It never writes a product a person gave a step** (plan 0261, S6). A
   * weight would make it a kilo piece, which carries no step, so the run
   * would clear a person's decision. It is skipped and counted in
   * `skippedHasStep`, and the curator decides.
   */
  async setApproxWeights(
    req: SetApproxWeightsRequest
  ): Promise<SetApproxWeightsResult> {
    const actor = await this.admin.requireAdmin(req);
    if (req.entries.length > APPROX_WEIGHT_FILL_MAX) {
      throw new ValidationException(
        `A weight fill carries at most ${APPROX_WEIGHT_FILL_MAX} products, ` +
          `and this one carries ${req.entries.length}. Send several calls: ` +
          'each product is written on its own merit, so nothing is half done.'
      );
    }
    const ids = new Set<string>();
    for (const entry of req.entries) {
      if (ids.has(entry.itemId)) {
        throw new ValidationException(
          `The product ${entry.itemId} is named twice in one weight fill.`
        );
      }
      if (
        typeof entry.approxWeight !== 'number' ||
        !Number.isFinite(entry.approxWeight) ||
        entry.approxWeight <= 0
      ) {
        throw new ValidationException(
          `The weight ${entry.approxWeight} for ${entry.itemId} is not a ` +
            'number of grams above zero.'
        );
      }
      ids.add(entry.itemId);
    }
    // An id that is not a uuid names no product, and casting it would fail the
    // whole statement rather than skip one pair. Each weight is cut to the
    // column's four decimals here, so a weight the column already holds
    // compares equal and is not written again.
    const entries = req.entries
      .filter((entry) => isUuid(entry.itemId))
      .map((entry) => ({
        itemId: entry.itemId,
        approxWeight: Math.round(entry.approxWeight * 10_000) / 10_000,
      }));
    const none: SetApproxWeightsResult = {
      written: 0,
      skippedHasSize: 0,
      skippedSetByAdmin: 0,
      skippedHasStep: 0,
    };
    if (entries.length === 0) {
      return none;
    }

    return this.audit.write(actor, async (tx) => {
      const itemIds = entries.map((entry) => entry.itemId);
      // Locked in id order, as every edit locks, so a person's edit of the
      // same product waits for this call or this call for it.
      const held = (await tx.manager.query(
        `SELECT "id", "unitSize", "approxWeight", "approxWeightSetBy",
                "quantityStep"
           FROM "items"
          WHERE "id" = ANY($1::uuid[])
          ORDER BY "id"
            FOR UPDATE`,
        [itemIds]
      )) as {
        id: string;
        unitSize: string | null;
        approxWeight: string | null;
        approxWeightSetBy: string | null;
        quantityStep: number | null;
      }[];
      const result = { ...none };
      for (const row of held) {
        if (row.unitSize !== null) {
          result.skippedHasSize += 1;
        } else if (row.approxWeightSetBy === 'ADMIN') {
          result.skippedSetByAdmin += 1;
        } else if (row.quantityStep !== null) {
          result.skippedHasStep += 1;
        }
      }
      const before = new Map(held.map((row) => [row.id, row]));
      // `UPDATE ... RETURNING` answers `[rows, rowCount]` through `query()`.
      const [rows] = (await tx.manager.query(
        `UPDATE "items" AS i
            SET "approxWeight" = v."approxWeight",
                "approxWeightSetBy" = 'SOURCE',
                "updatedAt" = now()
           FROM unnest($1::uuid[], $2::numeric[]) AS v("id", "approxWeight")
          WHERE i."id" = v."id"
            AND i."unitSize" IS NULL
            AND (i."approxWeightSetBy" IS NULL OR i."approxWeightSetBy" = 'SOURCE')
            AND i."quantityStep" IS NULL
            AND i."approxWeight" IS DISTINCT FROM v."approxWeight"
      RETURNING i."id", i."approxWeight"`,
        [itemIds, entries.map((entry) => entry.approxWeight)]
      )) as [{ id: string; approxWeight: string }[], number];
      // Only the two weight columns moved, so the trail records those and
      // nothing else, as the pack count fill does.
      for (const row of rows) {
        const was = before.get(row.id);
        await tx.recordUpdate(
          Item,
          {
            id: row.id,
            approxWeight:
              was?.approxWeight == null ? null : Number(was.approxWeight),
            approxWeightSetBy: was?.approxWeightSetBy ?? null,
          },
          {
            id: row.id,
            approxWeight: Number(row.approxWeight),
            approxWeightSetBy: 'SOURCE',
          } as Item
        );
      }
      // The weight derives no figure today (plan 0245, decision C4), and the
      // rows are rewritten anyway, so a later plan that reads it needs no
      // second call site.
      await recomputeComparablePrices(
        tx.manager,
        rows.map((row) => row.id)
      );
      return { ...result, written: rows.length };
    });
  }

  /**
   * Several products by id, in one query (plan 0051, section 6.1).
   *
   * A **lookup rather than a search**, in the same sense {@link findByEan} is
   * one, and the two consequences follow from that: an id naming nothing is
   * absent from the answer instead of raising a 404, and no ordering is promised
   * because the caller is matching by id rather than reading a list.
   *
   * It exists so the basket screen can name every line's pick and every option
   * behind it in one round trip. Without it, twenty lines with three options each
   * would be sixty {@link get} calls to draw one page.
   *
   * ## Priced when asked (plan 0066, section 2)
   *
   * With `priceScopeIds` every item carries `bestOffer`: the cheapest of its rows
   * across exactly those scopes, or **null** when it has none there, so a caller
   * can tell "not priced at your shops" from "this read quotes no prices".
   * Absent and empty scopes are the same answer here, unlike {@link search}: a
   * lookup by id returns the same items either way, so the only question is
   * whether a price is attached.
   *
   * Cheapest **by price, not by unit price** (section 2.1). The price is what the
   * till charges; ranking by unit price is the better answer to "which milk is
   * cheaper" and belongs to backlog 0004 with the threshold that makes it usable.
   */
  async getMany(req: GetItemsRequest): Promise<GetItemsResult> {
    const ids = [...new Set(req.ids)].slice(0, ITEM_LOOKUP_LIMITS.maxIds);
    if (ids.length === 0) {
      return { items: [] };
    }
    const found = await this.items.find({ where: { id: In(ids) } });
    // A merged product answers its survivor under the asked id (plan 0239,
    // section 2), so the survivors that were not asked for are read too. A
    // survivor is never merged itself, so one more read is the whole chain.
    const known = new Set(found.map((row) => row.id));
    const missing = [
      ...new Set(
        found
          .map((row) => row.mergedIntoId)
          .filter((id): id is string => !!id && !known.has(id))
      ),
    ];
    const byId = new Map(
      [
        ...found,
        ...(missing.length === 0
          ? []
          : await this.items.find({ where: { id: In(missing) } })),
      ].map((row) => [row.id, row])
    );
    const entries = found.flatMap((asked) => {
      const shown = asked.mergedIntoId ? byId.get(asked.mergedIntoId) : asked;
      return shown ? [{ asked, shown }] : [];
    });
    const rows = [
      ...new Map(entries.map((e) => [e.shown.id, e.shown])).values(),
    ];
    const viewOf = await this.viewer(rows);
    // The survivor's view, under the asked id when it was asked for by a
    // merged one.
    const view = (
      entry: { asked: Item; shown: Item },
      offer?: ItemOfferView
    ): ItemView =>
      entry.asked === entry.shown
        ? viewOf(entry.shown, offer)
        : {
            ...viewOf(entry.shown, offer),
            id: entry.asked.id,
            mergedInto: entry.shown.id,
          };
    const scopeIds = req.priceScopeIds ?? [];
    if (scopeIds.length === 0) {
      // An arrow rather than a bare reference: `map` passes the index as the
      // second argument, which `view` reads as the offer.
      return { items: entries.map((entry) => view(entry)) };
    }
    if (req.offers === 'all') {
      const perItem = await this.allOffersFor(rows, scopeIds);
      return {
        items: entries.map((entry) => {
          const offers = perItem.get(entry.shown.id) ?? [];
          return {
            ...view(entry),
            // Filled from the same array rather than from a second query, so
            // "the cheapest" and "the first of all of them" cannot disagree
            // (plan 0109, section 2).
            bestOffer: offers[0] ?? null,
            offers,
          };
        }),
      };
    }
    const offers = await this.offersFor(rows, scopeIds);
    return {
      items: entries.map((entry) => ({
        ...view(entry),
        bestOffer: offers.get(entry.shown.id) ?? null,
      })),
    };
  }

  /**
   * The product created for one queue row (plan 0244, section 7.4): the one
   * whose `CREATE` audit row names it in `createdFromEntry`, or null.
   *
   * Release task 0006 asks before it creates, so a run that stopped between
   * the create and the bind in the harvester binds the product it already
   * made. Two such products answer the oldest, by audit time and then by
   * audit id. The view is {@link getMany}'s, so a product merged since says
   * `mergedInto` and a deleted one answers null.
   *
   * Admin only, as every write is. The statement reads `catalog_audit`
   * through `ix_catalog_audit_entity` on `entity`, and the json test runs
   * on the product rows only.
   */
  async findCreatedFromEntry(
    req: FindItemCreatedFromEntryRequest
  ): Promise<FindItemCreatedFromEntryResult> {
    await this.admin.requireAdmin(req);
    const entry = req.createdFromEntry?.trim();
    if (!entry) {
      throw new ValidationException('createdFromEntry names no row.', {
        messageArgs: { field: 'createdFromEntry' },
      });
    }
    const [found] = await this.items.query(
      `SELECT a."entityId" AS "itemId"
         FROM "catalog_audit" a
        WHERE a."entity" = 'items'
          AND a."action" = 'CREATE'
          AND a."after" ->> 'createdFromEntry' = $1
        ORDER BY a."at", a."id"
        LIMIT 1`,
      [entry]
    );
    if (!found) {
      return { item: null };
    }
    const { items } = await this.getMany({ ids: [String(found.itemId)] });
    return { item: items[0] ?? null };
  }

  /**
   * Look an item up by its barcode (plan 0038, section 6.2). A **lookup**, not a
   * search: EAN is unique when present, so this either finds the one item or
   * finds nothing, and finding nothing is a normal answer rather than a 404. It
   * is step 2 of the matching ladder, and it is what stops a promoted discovery
   * entry creating a duplicate of a product catalog already holds.
   *
   * **Any barcode of the product finds it** (plan 0185): the lookup reads
   * `item_eans`, where the first barcode is a row like the rest. An in-store
   * or invalid code that an old product still carries on `items.ean` is in no
   * row, so it finds nothing, which is the rule plan 0184 set for every
   * caller: such a code joins nothing.
   *
   * **A barcode a merged product still holds finds its survivor** (plan
   * 0239). A merge moves every barcode, so only a row written before writes
   * to a merged id were refused can hold one, and the lookup answers the
   * product a harvest should bind to.
   */
  async findByEan(req: FindItemByEanRequest): Promise<FindItemByEanResult> {
    const itemId = (await this.eans.holdersOf([req.ean])).get(req.ean);
    const [row] = itemId ? await this.withSurvivors([itemId]) : [];
    if (!row) {
      return { item: null };
    }
    return { item: (await this.viewer([row]))(row) };
  }

  /**
   * {@link findByEan} for a whole decisions file, in one query. The file's
   * barcode check used to ask once per barcode, and a thousand round trips
   * ran past the gateway's route timeout before anything was created.
   *
   * Answers only the barcodes catalog holds. A barcode absent from the answer
   * is free, and a repeated one is asked about once.
   */
  async findByEans(
    req: FindItemsByEansRequest
  ): Promise<FindItemsByEansResult> {
    const eans = [...new Set(req.eans)];
    if (eans.length > BULK_DECISION_MAX_OPERATIONS) {
      throw new ValidationException(
        `A barcode lookup carries at most ${BULK_DECISION_MAX_OPERATIONS} ` +
          `barcodes, and this one carries ${eans.length}.`
      );
    }
    if (eans.length === 0) {
      return { items: [] };
    }
    // Through `item_eans` (plan 0185), so a product is found by any of its
    // barcodes. Two of them in one request find one product, answered once:
    // the caller reads `eans` on the view to see which barcodes it holds.
    const itemIds = [...new Set((await this.eans.holdersOf(eans)).values())];
    if (itemIds.length === 0) {
      return { items: [] };
    }
    // A merged holder answers its survivor, once, as findByEan does.
    const rows = await this.withSurvivors(itemIds);
    const view = await this.viewer(rows);
    return { items: rows.map((row) => view(row)) };
  }

  /**
   * Ranked items (plan 0048, section 3), and a plain listing when there is no
   * query, which is what the admin surface uses it as.
   *
   * The ranking order is the plan's: **text relevance, then an exact brand or
   * name match, then unit price ascending** where a price exists. Relevance is
   * rounded to four places before it is compared, which is what gives the second
   * key anything to break: `ts_rank` is a float, two genuinely equal matches
   * differ in the fifteenth digit, and without the rounding "exact match wins"
   * would be a rule that never fired.
   *
   * ## A barcode is one of the things a query can be
   *
   * A query that is a whole barcode also matches `ean`, and the row carrying it
   * sorts above every text hit. This is a **search** and {@link findByEan} is
   * still a lookup: the two differ in what they are for, not in how they compare
   * the digits. The lookup answers the harvester's matching ladder, where the
   * only acceptable answer is that one product or none; this puts the scanned
   * product at the top of a dropdown that goes on offering the text matches
   * underneath, because somebody typing digits may not have been scanning at
   * all.
   */
  async search(req: SearchItemsRequest): Promise<ItemPage> {
    // Plan 0187: the worklist of one scope. The scope is checked before
    // anything is read, because an empty page for a scope that does not exist
    // would say "every product is priced there".
    const counted = req.withoutPriceAtScopeId !== undefined;
    if (req.withoutPriceAtScopeId !== undefined) {
      await this.requirePriceScope(req.withoutPriceAtScopeId);
    }
    if (req.categoryId !== undefined && !isUuid(req.categoryId)) {
      // An id that is not a uuid names no category, so the filter matches
      // nothing, as an unknown uuid does (plan 0166, section 3). Casting it
      // would fail the query instead.
      return { items: [], nextCursor: null, ...(counted ? { total: 0 } : {}) };
    }
    const limit = clampPageSize(req.limit);
    // The caller's language, off the request context the gateway propagated
    // (plan 0111, section 3).
    const locale = getRequestContext()?.locale ?? DEFAULT_LOCALE;
    const term = parseSearchTerm(req.query);
    const order = this.resolveOrder(req.order, term);
    // A cursor cut under another order starts over, as one cut under another
    // language does (plan 0196, section 1). Its sort value means nothing to
    // this order, and a seek on it would repeat rows or skip them.
    const decoded = decodeCursorForLocale<ItemCursor>(req.cursor, locale);
    const cursor = decoded?.order === order ? decoded : undefined;

    // One statement for the page and, for the worklist of plan 0187 alone,
    // one for the count. The count is of the whole request and not of what is
    // left after the cursor, so every page of one request carries one number.
    const [listed, matching] = await Promise.all([
      order === 'relevance' && term
        ? this.rankedItems(req, term, limit, cursor).then(
            (ranked): ListedItems => ({ rows: ranked, sortKeys: NO_SORT_KEYS })
          )
        : this.listedItems(req, term, order, locale, limit, cursor),
      !counted
        ? undefined
        : order === 'relevance' && term
          ? this.rankedCount(req, term)
          : this.listedCount(req, term),
    ]);
    const { rows, sortKeys } = listed;
    const total = matching === undefined ? {} : { total: matching };

    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor =
      !hasMore || !last
        ? null
        : this.nextCursor(order, locale, cursor, limit, last, sortKeys);

    const view = await this.viewer(page);
    const scopeIds = req.priceScopeIds ?? [];
    // Plan 0196, section 1: under `unitPrice` the offer on a row is the one
    // with the lowest unit price, so the row shows the number that placed it.
    const byUnitPrice = order === 'unitPrice';
    if (req.offers === 'all' && scopeIds.length > 0) {
      // Plan 0161, section 1: what `getMany` answers for `all`, for the same
      // reason. `bestOffer` is the first entry of the one array rather than a
      // second query, so the two cannot disagree. Under `unitPrice` it is
      // still an entry of that array, the one {@link lowestUnitPriceOffer}
      // picks, and the array keeps its order.
      const perItem = await this.allOffersFor(page, scopeIds);
      return {
        items: page.map((row) => {
          const offers = perItem.get(row.id) ?? [];
          return {
            ...view(row),
            bestOffer:
              (byUnitPrice ? lowestUnitPriceOffer(offers) : offers[0]) ?? null,
            offers,
          };
        }),
        nextCursor,
        ...total,
      };
    }
    const offers = await this.offersFor(page, req.priceScopeIds, byUnitPrice);
    return {
      items: page.map((row) => view(row, offers.get(row.id))),
      nextCursor,
      ...total,
    };
  }

  /**
   * Ranked groups, each with its cheapest member at the requested scopes (plan
   * 0048, section 3).
   *
   * **A group with no priced member still comes back**, with `cheapestItem` and
   * `offer` both null. That is the case, not an edge case: the harvester is off
   * outside development, so in staging and production almost every group is in
   * it, and a composer that dropped unpriced groups would show an empty dropdown
   * on a catalog full of exactly the right answers.
   *
   * **Barcodes are matched by {@link search} and not here**, which is why this
   * read gained nothing when they were. The rule the suggest endpoint enforces
   * is that a group beats an item for a bare *word*, and it holds because a word
   * names a kind of thing while a barcode names one product. Somebody who scans
   * a carton is not asking to be shown milk.
   */
  async searchOffers(req: SearchOffersRequest): Promise<ProductGroupOfferPage> {
    const limit = clampPageSize(req.limit);
    const locale = getRequestContext()?.locale ?? DEFAULT_LOCALE;
    const cursor = decodeCursorForLocale<ItemCursor>(req.cursor, locale);
    const term = parseSearchTerm(req.query);
    const offset = Number(cursor?.value ?? 0) || 0;
    const scopeIds = req.priceScopeIds ?? [];

    const p = params();
    const query = term ? p.bind(term.tsquery) : null;
    const raw = term ? p.bind(term.raw) : null;

    // The cheapest member, resolved inside the ranking query rather than after
    // it, because unit price is one of the ranking keys. With no scopes there is
    // nothing to join to, so the lateral is left out entirely and every group
    // answers with null prices.
    //
    // A member with a till price comes before any other key (plan 0157). The
    // members are different products, so the comparable figure is how they
    // are compared (plan 0245, section 4), a kilo or litre block before a
    // counted one, and only among offers somebody can pay: a leaflet row with
    // no price is not the cheapest beer in the group.
    const offerJoin =
      scopeIds.length === 0
        ? ''
        : `
      LEFT JOIN LATERAL (
        SELECT si."itemId", si."priceScopeId", si."price", si."currency",
               si."unitPrice", si."unitPriceLabel", si."priceObservedAt",
               si."priceSourceKind", si."priceCopiedFromScopeId", si."stale",
               si."outOfStockAt", si."comparablePrice", si."comparableBasis"
        FROM "supermarket_items" si
        JOIN "items" mi ON mi."id" = si."itemId"
        WHERE mi."productGroupId" = g."id"
          AND ${itemStateSql('mi')}
          AND si."priceScopeId" = ANY(${p.bind(scopeIds)})
          AND si."available"
        ORDER BY si."price" IS NULL ASC,
                 ${comparableBlockSql('si')} ASC,
                 si."comparablePrice" ASC NULLS LAST,
                 si."price" ASC NULLS LAST,
                 si."itemId" ASC
        LIMIT 1
      ) o ON true`;

    const relevance =
      query && raw
        ? `GREATEST(
             ts_rank(g."search_es", to_tsquery('spanish', ${query}), 1),
             ts_rank(g."search_en", to_tsquery('english', ${query}), 1),
             GREATEST(
               similarity(g."name" ->> 'es', ${raw}),
               similarity(g."name" ->> 'en', ${raw})
             ) * ${TRIGRAM_WEIGHT}
           )`
        : '0';
    // An exact name match comes next. Like the whole word key below, it is
    // written only when there is a term: with none it would be a bare `false`,
    // and Postgres refuses a constant in `ORDER BY`.
    const exact = raw
      ? `(lower(g."name" ->> 'es') = lower(${raw})
            OR lower(g."name" ->> 'en') = lower(${raw})) DESC,
               `
      : '';
    const where =
      term && query && raw
        ? `WHERE (
             (
               (
                 g."search_es" @@ to_tsquery('spanish', ${query})
                 OR g."search_en" @@ to_tsquery('english', ${query})
               )
               AND ${literalMatchSql(GROUP_SEARCH_TEXT, term.words, p.bind)}
             )
             ${
               term.fuzzy
                 ? `OR similarity(g."name" ->> 'es', ${raw}) > ${p.bind(
                     TRIGRAM_THRESHOLD
                   )}
                    OR similarity(g."name" ->> 'en', ${raw}) > ${p.bind(
                      TRIGRAM_THRESHOLD
                    )}`
                 : ''
             }
           )`
        : '';
    // The whole word key, as on the items: a group whose name *is* the typed
    // word comes before one that merely contains it. Written only when there is
    // a term, because Postgres refuses a bare constant in `ORDER BY`.
    const wholeWords = term
      ? `(${wholeWordMatchSql(GROUP_SEARCH_TEXT, term.words, p.bind)}) DESC,
               `
      : '';
    // The offer's comparable figure in its basis block (plan 0245), only when
    // the offer has a till price, the rule the
    // items' `cheapest` key follows (plan 0157). The lateral already prefers a
    // priced member, so this is null only for a group none of whose members has
    // a price here, which then ranks with the unpriced ones.
    const priced =
      scopeIds.length === 0
        ? 'NULL::numeric'
        : `CASE WHEN o."price" IS NULL THEN NULL ELSE ${comparableSortSql('o')} END`;

    const rows: RankedGroupRow[] = await this.groups.query(
      `
      SELECT g."id", g."name", g."slug", g."referenceUnit", g."synonyms",
             ${
               scopeIds.length === 0
                 ? `NULL::uuid AS "offerItemId", NULL::uuid AS "offerScopeId",
                    NULL::numeric AS "offerPrice", NULL::varchar AS "offerCurrency",
                    NULL::numeric AS "offerUnitPrice", NULL::varchar AS "offerUnitPriceLabel",
                    NULL::timestamptz AS "offerObservedAt",
                    NULL::"price_source_kind" AS "offerSourceKind",
                    NULL::uuid AS "offerCopiedFromScopeId",
                    NULL::boolean AS "offerStale",
                    NULL::timestamptz AS "offerOutOfStockAt",
                    NULL::numeric AS "offerComparablePrice",
                    NULL::"comparable_basis" AS "offerComparableBasis"`
                 : `o."itemId" AS "offerItemId", o."priceScopeId" AS "offerScopeId",
                    o."price" AS "offerPrice", o."currency" AS "offerCurrency",
                    o."unitPrice" AS "offerUnitPrice", o."unitPriceLabel" AS "offerUnitPriceLabel",
                    o."priceObservedAt" AS "offerObservedAt",
                    o."priceSourceKind" AS "offerSourceKind",
                    o."priceCopiedFromScopeId" AS "offerCopiedFromScopeId",
                    o."stale" AS "offerStale",
                    o."outOfStockAt" AS "offerOutOfStockAt",
                    o."comparablePrice" AS "offerComparablePrice",
                    o."comparableBasis" AS "offerComparableBasis"`
             },
             round(${relevance}::numeric, 4) AS "relevance"
      FROM "product_groups" g${offerJoin}
      ${where}
      ORDER BY ${wholeWords}"relevance" DESC,
               ${exact}${priced} ASC NULLS LAST,
               g."name" ->> 'en' ASC,
               g."id" ASC
      LIMIT ${p.bind(limit + 1)} OFFSET ${p.bind(offset)}
      `,
      p.values
    );

    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const groupIds = page.map((row) => row.id);

    // The whole membership of every group on the page, which is what choosing one
    // attaches to a line, and the cheapest few as products when they were asked
    // for (plan 0161, section 2). One query each for the page rather than one per
    // group.
    const memberCount = Math.min(req.members ?? 0, PRODUCT_GROUP_MEMBERS_MAX);
    const [membership, ranked] = await Promise.all([
      this.membersOf(groupIds),
      memberCount > 0
        ? this.cheapestMembersOf(groupIds, scopeIds, memberCount)
        : Promise.resolve(undefined),
    ]);

    // The cheapest member as a full ItemView, in one query for the page. The
    // ranking already knows which product it is; this is what it looks like. The
    // ranked members are loaded by the same query.
    const cheapestIds = page
      .map((row) => row.offerItemId)
      .filter((id): id is string => id !== null);
    const itemIds = [
      ...new Set([
        ...cheapestIds,
        ...[...(ranked?.values() ?? [])].flat().map((row) => row.itemId),
      ]),
    ];
    const members =
      itemIds.length === 0
        ? []
        : await this.items.find({ where: { id: In(itemIds) } });
    const byId = new Map(members.map((item) => [item.id, item]));
    // Plan 0161, section 1: every scope's price for each cheapest member.
    // Read after the members, because each offer's piece price is derived
    // from its product (plan 0244).
    const offers =
      req.offers === 'all' && scopeIds.length > 0
        ? await this.allOffersFor(
            cheapestIds.flatMap((id) => byId.get(id) ?? []),
            scopeIds
          )
        : undefined;
    const view = await this.viewer(members);

    return {
      items: page.map((row) =>
        this.toOfferView(row, byId, membership.get(row.id) ?? [], {
          offers,
          members: ranked ? (ranked.get(row.id) ?? []) : undefined,
          view,
        })
      ),
      nextCursor: hasMore
        ? encodeCursor({
            order: 'relevance',
            locale,
            value: String(offset + limit),
            id: '',
          })
        : null,
    };
  }

  /**
   * The members of each of these groups, capped per group, in one query.
   *
   * The cap is applied **in the database** with a window function rather than by
   * slicing what came back, because the unbounded read is the thing worth
   * avoiding: ten groups on a page and no cap is ten whole product ranges pulled
   * out of Postgres to answer one keystroke.
   *
   * Ordered by English name, then id. Any deterministic order would do for the
   * cap to be stable, and this one also decides the order the products sit in on
   * the line the composer is about to create, where alphabetical is a better
   * answer than insertion order.
   */
  private async membersOf(groupIds: string[]): Promise<Map<string, string[]>> {
    if (groupIds.length === 0) {
      return new Map();
    }
    const p = params();
    const rows: { id: string; productGroupId: string }[] =
      await this.items.query(
        `
      SELECT "id", "productGroupId"
      FROM (
        SELECT i."id", i."productGroupId",
               row_number() OVER (
                 PARTITION BY i."productGroupId"
                 ORDER BY i."name" ->> 'en' ASC, i."id" ASC
               ) AS rn
        FROM "items" i
        WHERE i."productGroupId" = ANY(${p.bind(groupIds)})
          AND ${itemStateSql('i')}
      ) ranked
      WHERE rn <= ${p.bind(LINE_ITEM_SET_MAX)}
      ORDER BY "productGroupId" ASC, rn ASC
      `,
        p.values
      );

    const byGroup = new Map<string, string[]>();
    for (const row of rows) {
      const current = byGroup.get(row.productGroupId);
      if (current === undefined) {
        byGroup.set(row.productGroupId, [row.id]);
      } else {
        current.push(row.id);
      }
    }
    return byGroup;
  }

  /**
   * The cheapest `count` members of each group, as the card's reveal draws them
   * (plan 0161, section 2), in one query for the page.
   *
   * **The same keys as the lateral in {@link searchOffers}**, applied twice:
   * once to pick each member's own offer, and once to rank the members by it.
   * That is what makes the first member the group's `cheapestItem`: the lateral
   * takes the lowest row of the whole group by those keys, and the lowest of
   * every member's lowest row is that same row. A member with no offer at these
   * scopes sorts after every member that has one, by English name then id,
   * which is the order {@link membersOf} uses.
   *
   * Capped **in the database** with a window function, for the reason
   * {@link membersOf} gives: ten groups must not pull ten whole ranges out of
   * Postgres to answer one keystroke.
   */
  private async cheapestMembersOf(
    groupIds: string[],
    scopeIds: string[],
    count: number
  ): Promise<Map<string, RankedMemberRow[]>> {
    const byGroup = new Map<string, RankedMemberRow[]>();
    if (groupIds.length === 0) {
      return byGroup;
    }
    const p = params();
    // With no scopes there is no offer to join, and every member ranks by name.
    const offerJoin =
      scopeIds.length === 0
        ? ''
        : `
          LEFT JOIN LATERAL (
            SELECT si."priceScopeId", si."price", si."currency",
                   si."unitPrice", si."unitPriceLabel", si."priceObservedAt",
                   si."priceSourceKind", si."priceCopiedFromScopeId", si."stale",
                   si."outOfStockAt", si."comparablePrice", si."comparableBasis"
            FROM "supermarket_items" si
            WHERE si."itemId" = i."id"
              AND si."priceScopeId" = ANY(${p.bind(scopeIds)})
              AND si."available"
            ORDER BY si."price" IS NULL ASC,
                     ${comparableBlockSql('si')} ASC,
                     si."comparablePrice" ASC NULLS LAST,
                     si."price" ASC NULLS LAST,
                     si."priceScopeId" ASC
            LIMIT 1
          ) o ON true`;
    const offerColumns =
      scopeIds.length === 0
        ? `NULL::uuid AS "offerScopeId",
           NULL::numeric AS "offerPrice", NULL::varchar AS "offerCurrency",
           NULL::numeric AS "offerUnitPrice", NULL::varchar AS "offerUnitPriceLabel",
           NULL::timestamptz AS "offerObservedAt",
           NULL::"price_source_kind" AS "offerSourceKind",
           NULL::uuid AS "offerCopiedFromScopeId",
           NULL::boolean AS "offerStale",
           NULL::timestamptz AS "offerOutOfStockAt",
           NULL::numeric AS "offerComparablePrice",
           NULL::"comparable_basis" AS "offerComparableBasis"`
        : `o."priceScopeId" AS "offerScopeId",
           o."price" AS "offerPrice", o."currency" AS "offerCurrency",
           o."unitPrice" AS "offerUnitPrice", o."unitPriceLabel" AS "offerUnitPriceLabel",
           o."priceObservedAt" AS "offerObservedAt",
           o."priceSourceKind" AS "offerSourceKind",
           o."priceCopiedFromScopeId" AS "offerCopiedFromScopeId",
           o."stale" AS "offerStale",
           o."outOfStockAt" AS "offerOutOfStockAt",
           o."comparablePrice" AS "offerComparablePrice",
           o."comparableBasis" AS "offerComparableBasis"`;
    const rank =
      scopeIds.length === 0
        ? `i."name" ->> 'en' ASC, i."id" ASC`
        : `o."price" IS NULL ASC,
           ${comparableBlockSql('o')} ASC,
           o."comparablePrice" ASC NULLS LAST,
           o."price" ASC NULLS LAST,
           o."priceScopeId" IS NULL ASC,
           CASE WHEN o."priceScopeId" IS NULL THEN i."name" ->> 'en' END ASC,
           i."id" ASC`;

    const rows: (RankedMemberRow & { rn: string })[] = await this.items.query(
      `
      SELECT *
      FROM (
        SELECT i."id" AS "itemId", i."productGroupId", ${offerColumns},
               row_number() OVER (
                 PARTITION BY i."productGroupId"
                 ORDER BY ${rank}
               ) AS rn
        FROM "items" i${offerJoin}
        WHERE i."productGroupId" = ANY(${p.bind(groupIds)})
          AND ${itemStateSql('i')}
      ) ranked
      WHERE rn <= ${p.bind(count)}
      ORDER BY "productGroupId" ASC, rn ASC
      `,
      p.values
    );

    for (const row of rows) {
      const current = byGroup.get(row.productGroupId);
      if (current === undefined) {
        byGroup.set(row.productGroupId, [row]);
      } else {
        current.push(row);
      }
    }
    return byGroup;
  }

  private toOfferView(
    row: RankedGroupRow,
    members: Map<string, Item>,
    itemIds: string[],
    extra: {
      /** Every scope's offer per cheapest member, when `offers: 'all'`. */
      offers?: Map<string, ItemOfferView[]>;
      /** The ranked members, when `members` was asked for. */
      members?: RankedMemberRow[];
      /**
       * A member as a view, with its categories and barcodes, both loaded for
       * the page in one query each.
       */
      view: ItemViewer;
    }
  ): ProductGroupOfferView {
    const toView = extra.view;
    const group = toProductGroupView({
      id: row.id,
      name: row.name,
      slug: row.slug,
      referenceUnit: row.referenceUnit,
      synonyms: row.synonyms,
    } as ProductGroup);

    const member = row.offerItemId ? members.get(row.offerItemId) : undefined;
    const offer =
      member && row.offerScopeId
        ? rawOfferView(member, row.offerScopeId, row)
        : null;

    const view: ProductGroupOfferView =
      !member || !offer
        ? { group, cheapestItem: null, offer: null, itemIds }
        : {
            group,
            cheapestItem: extra.offers
              ? {
                  ...toView(member, offer),
                  // The group's own offer leads the array, so `bestOffer` is
                  // its first entry without being changed (plan 0161, section
                  // 1). The lateral ranks one product's rows by unit price
                  // before price and `allOffersFor` by price first; for one
                  // product the two almost always agree, and where they do not
                  // the offer the group was ranked by is the one that stays.
                  offers: [
                    offer,
                    ...(extra.offers.get(member.id) ?? []).filter(
                      (other) => other.priceScopeId !== offer.priceScopeId
                    ),
                  ],
                }
              : toView(member, offer),
            offer,
            itemIds,
          };

    if (extra.members === undefined) {
      return view;
    }
    const ranked: ItemView[] = [];
    for (const entry of extra.members) {
      const item = members.get(entry.itemId);
      if (!item) {
        // Deleted between the two reads. A missing product is left out rather
        // than drawn without a name.
        continue;
      }
      ranked.push(
        // `members[0]` is `cheapestItem` exactly: the same product by the
        // ranking, and the same offer even where two of its scopes tie.
        offer && item.id === offer.itemId && ranked.length === 0
          ? toView(item, offer)
          : toView(
              item,
              entry.offerScopeId
                ? rawOfferView(item, entry.offerScopeId, entry)
                : undefined
            )
      );
    }
    return { ...view, members: ranked };
  }

  /**
   * The cheapest price each of these items has at these scopes.
   *
   * `DISTINCT ON` rather than a group by with a self join: one pass, and the
   * ordering inside it is the definition of cheapest, which is
   * {@link orderOffers} and is the same for every caller (plan 0157).
   *
   * {@link search} used to rank by unit price here, and that is how a leaflet
   * row with no till price and a unit price of 2 was quoted over a Mercadona row
   * at 0,69 € with none, while the basket, ranking by price, quoted the
   * Mercadona row for the same product. Every row this picks between prices one
   * product, so the till price is the comparison, and a search result and a
   * basket line cannot name two different best offers.
   *
   * `byUnitPrice` is the one exception, and only the listing ordered by unit
   * price asks for it (plan 0196, section 1). There the row was placed by its
   * lowest unit price, so the offer it shows is the row with that unit price,
   * by {@link orderOffersByUnitPrice}. A row with no till price still comes
   * after every row that has one.
   */
  private async offersFor(
    items: readonly Item[],
    priceScopeIds?: string[],
    byUnitPrice = false
  ): Promise<Map<string, ItemOfferView>> {
    const offers = new Map<string, ItemOfferView>();
    const itemIds = items.map((item) => item.id);
    if (itemIds.length === 0 || !priceScopeIds || priceScopeIds.length === 0) {
      return offers;
    }
    // Each offer's piece price is derived from its product (plan 0244).
    const byId = new Map(items.map((item) => [item.id, item]));
    const rows = await (byUnitPrice ? orderOffersByUnitPrice : orderOffers)(
      this.prices
        .createQueryBuilder('si')
        .distinctOn(['si."itemId"'])
        .where('si."itemId" IN (:...itemIds)', { itemIds })
        .andWhere('si."priceScopeId" IN (:...scopeIds)', {
          scopeIds: priceScopeIds,
        })
        .andWhere('si."available"')
    ).getMany();
    for (const row of rows) {
      offers.set(
        row.itemId,
        toItemOfferView(row, byId.get(row.itemId) ?? null)
      );
    }
    return offers;
  }

  /**
   * Every price each of these items has at these scopes, cheapest first (plan
   * 0109, section 2).
   *
   * {@link offersFor} without the `DISTINCT ON`, and that is the whole of the
   * difference: the same rows, the same `available` filter, the same ordering,
   * and nothing thrown away. It exists because the cheapest offer is the right
   * answer to "what will this cost" and cannot answer "what does this shop
   * charge": a product a chain stocks but is cheaper elsewhere has no row in the
   * collapsed answer at all, so a filter built on it silently drops exactly the
   * products it was asked about.
   *
   * Ranked by {@link orderOffers}, the ordering {@link offersFor} uses: this
   * quotes what the till charges (plan 0066, section 2.1), and the caller reads
   * the first entry as the cheapest.
   *
   * Unpaged, and bounded by the caller: a basket of forty lines against ten
   * scopes is four hundred rows in one query, which is less than the product
   * detail the same read already carries.
   */
  private async allOffersFor(
    items: readonly Item[],
    priceScopeIds?: string[]
  ): Promise<Map<string, ItemOfferView[]>> {
    const offers = new Map<string, ItemOfferView[]>();
    const itemIds = items.map((item) => item.id);
    if (itemIds.length === 0 || !priceScopeIds || priceScopeIds.length === 0) {
      return offers;
    }
    const byId = new Map(items.map((item) => [item.id, item]));
    const rows = await orderOffers(
      this.prices
        .createQueryBuilder('si')
        .where('si."itemId" IN (:...itemIds)', { itemIds })
        .andWhere('si."priceScopeId" IN (:...scopeIds)', {
          scopeIds: priceScopeIds,
        })
        // A row that says the product is not on the shelf is absent rather than
        // listed as unavailable, exactly as it is from the cheapest answer, so
        // "no row" is the client's one way of reading "not sold here".
        .andWhere('si."available"')
    ).getMany();
    for (const row of rows) {
      const offer = toItemOfferView(row, byId.get(row.itemId) ?? null);
      const list = offers.get(row.itemId);
      if (list) {
        list.push(offer);
      } else {
        offers.set(row.itemId, [offer]);
      }
    }
    return offers;
  }

  /** The ranked branch of {@link search}: one raw query, offset paginated. */
  private async rankedItems(
    req: SearchItemsRequest,
    term: SearchTerm,
    limit: number,
    cursor?: ItemCursor
  ): Promise<Item[]> {
    const offset = Number(cursor?.value ?? 0) || 0;
    const p = params();
    const match = this.rankedMatch(req, term, p, true);
    const { query, raw, barcode } = match;
    // The same test as a ranking key, with the two things SQL three valued logic
    // does to it spelled out.
    //
    // **`NULLS LAST`, because most products have no barcode at all**, and
    // `NULL = '8480000181077'` is NULL rather than false. A descending sort puts
    // nulls first by default, so without this every unbarcoded text match would
    // rank above the very product that was scanned.
    //
    // **Written only when there is a barcode to rank on**: Postgres refuses a
    // bare constant in `ORDER BY`, so the `false` that is harmless in the filter
    // is a syntax error here. Leaving the key out is the same ordering anyway,
    // since a key every row ties on decides nothing.
    const barcodeKey =
      term.ean === null ? '' : `(${barcode}) DESC NULLS LAST,\n               `;
    // The comparable figure in its basis block (plan 0245) is the last
    // ranking key, so it is joined even when the caller
    // asked for no prices in the answer: with no scopes there is nothing to join
    // and every row sorts as unpriced, which is the same order.
    //
    // Only over rows with a till price (plan 0157). A leaflet row with no price
    // and a unit price of 2 is not an offer, so a product whose only cheap unit
    // price is one of those ranks by its priced rows, or with the unpriced.
    const scopeIds = req.priceScopeIds ?? [];
    const cheapest =
      scopeIds.length === 0
        ? 'NULL::numeric'
        : `(
            SELECT min(${comparableSortSql('si')})
            FROM "supermarket_items" si
            WHERE si."itemId" = i."id"
              AND si."priceScopeId" = ANY(${p.bind(scopeIds)})
              AND si."available"
              AND si."price" IS NOT NULL
          )`;

    return this.items.query(
      `
      SELECT i.*
      FROM "items" i
      WHERE ${rankedWhereSql(match, term, p.bind)}
      ORDER BY ${barcodeKey}(${wholeWordMatchSql(
        ITEM_SEARCH_TEXT,
        term.words,
        p.bind
      )}) DESC,
               ${brandTypedSql('i."brand"', term.words, p.bind)} DESC,
               round(GREATEST(
                 ts_rank(i."search_es", to_tsquery('spanish', ${query}), 1),
                 ts_rank(i."search_en", to_tsquery('english', ${query}), 1),
                 GREATEST(
                   similarity(coalesce(i."brand", ''), ${raw}),
                   similarity(i."name" ->> 'es', ${raw}),
                   similarity(i."name" ->> 'en', ${raw})
                 ) * ${TRIGRAM_WEIGHT}
               )::numeric, 4) DESC,
               (
                 lower(coalesce(i."brand", '')) = lower(${raw})
                 OR lower(i."name" ->> 'es') = lower(${raw})
                 OR lower(i."name" ->> 'en') = lower(${raw})
               ) DESC,
               ${cheapest} ASC NULLS LAST,
               i."id" ASC
      LIMIT ${p.bind(limit + 1)} OFFSET ${p.bind(offset)}
      `,
      p.values
    );
  }

  /**
   * How many products the ranked branch matches (plan 0187): the `WHERE` of
   * {@link rankedItems}, from the same two functions, with no ordering, no
   * limit and no offset.
   *
   * No ordering is also why this statement does not always read the text as
   * typed, so it tells {@link rankedMatch} that only the filter is written.
   */
  private async rankedCount(
    req: SearchItemsRequest,
    term: SearchTerm
  ): Promise<number> {
    const p = params();
    const match = this.rankedMatch(req, term, p, false);
    const rows: { total: string }[] = await this.items.query(
      `
      SELECT count(*) AS "total"
      FROM "items" i
      WHERE ${rankedWhereSql(match, term, p.bind)}
      `,
      p.values
    );
    return Number(rows[0]?.total ?? 0);
  }

  /**
   * What {@link rankedItems} and {@link rankedCount} both match on.
   *
   * `ordered` says that the caller writes the ranking keys after the filter.
   * The page does and its count does not, and that decides one binding: see
   * the text as typed, below.
   */
  private rankedMatch(
    req: SearchItemsRequest,
    term: SearchTerm,
    p: ReturnType<typeof params>,
    ordered: boolean
  ): RankedMatch {
    // Through `catalog_norm` before the stemmer, because the item documents are
    // built from normalized text (plan 0156). The group search binds the same
    // tsquery unnormalized, since group documents still keep their accents.
    const query = `"catalog_norm"(${p.bind(term.tsquery)})`;
    // The text as typed is read by the ranking keys and by the fuzzy branch,
    // and by nothing else. A count has no ranking keys, so under four
    // characters, where the fuzzy branch is not written, no part of the count
    // names it. Postgres cannot type a parameter that the statement never
    // mentions, and it refuses the whole statement (42P18), so the text is
    // bound only for a statement that reads it. The page always does, which
    // leaves its text and its bind order as they were.
    const raw = ordered || term.fuzzy ? p.bind(term.raw) : '';
    // The barcode test, bound once and spent in both the filter and the
    // ordering, or the constant `false` when the query is words. A barcode names
    // one product, so the row carrying it is not merely the most relevant
    // answer, it is the answer, and it has to beat a text hit that scored above
    // the zero an all digit query earns from `ts_rank`.
    //
    // Any barcode of the product (plan 0185). The first test keeps an old
    // in-store code on `items.ean` findable by the person who pastes it, and
    // the second reads `item_eans` once for the whole statement.
    const barcode =
      term.ean === null ? 'false' : barcodeMatchSql(p.bind(term.ean));
    // The fuzzy branch, or nothing at all when the query is too short for
    // trigram distance to mean anything. It is the one part of the filter the
    // literal recheck is not applied to, and that is the point of it: a
    // misspelling has no literal occurrence to find.
    //
    // The threshold is bound inside the branch rather than beside the other
    // parameters, because a `$n` that no part of the statement mentions is a
    // bind error and not a harmless extra.
    const fuzzy = term.fuzzy
      ? `OR similarity(coalesce(i."brand", ''), ${raw}) > ${p.bind(
          TRIGRAM_THRESHOLD
        )}
        OR similarity(i."name" ->> 'es', ${raw}) > ${p.bind(TRIGRAM_THRESHOLD)}
        OR similarity(i."name" ->> 'en', ${raw}) > ${p.bind(TRIGRAM_THRESHOLD)}`
      : '';

    // Plan 0239: live products, or with `merged` the merged ones alone.
    const filters: string[] = [itemStateSql('i', req.merged === true)];
    if (req.categoryId) {
      filters.push(underCategorySql(p.bind(req.categoryId)));
    }
    if (req.productGroupId) {
      filters.push(`i."productGroupId" = ${p.bind(req.productGroupId)}::uuid`);
    }
    // Plan 0073, section 4, applied on both branches: an operator who types a
    // word while filtering to the ungrouped products means both, and a filter
    // that silently stopped applying when the ordering changed would be worse
    // than one that was never offered.
    if (req.withoutProductGroup) {
      filters.push('i."productGroupId" IS NULL');
    }
    // Admin plan 0043, on both branches for the reason the flag above gives.
    if (req.withoutCategory) {
      filters.push(WITHOUT_CATEGORY_SQL);
    }
    // Plan 0146: which chains sell the product, which is not what the scopes
    // below decide. Empty is the same as absent, so a person who cleared the
    // chain chips reads the catalog rather than an empty page.
    if (req.soldBy?.length) {
      filters.push(soldByChainSql(p.bind(req.soldBy)));
    }
    // Plan 0187: what this scope shows no price for, on both branches.
    if (req.withoutPriceAtScopeId !== undefined) {
      filters.push(withoutPriceAtScopeSql(p.bind(req.withoutPriceAtScopeId)));
    }
    return { query, raw, barcode, fuzzy, filters };
  }

  /**
   * The listing branch: the orders plan 0012 defined, keyset paginated as they
   * always were, with the search filter applied when there is a term.
   *
   * A caller can still ask for `name` with a query, and it means what it says:
   * every match, alphabetically. That is what an admin filtering a table wants,
   * and it is why the order parameter was not simply overridden.
   *
   * The three orders of plan 0196 take this branch too, with or without a
   * term: {@link listedByKey}.
   */
  private async listedItems(
    req: SearchItemsRequest,
    term: SearchTerm | null,
    order: ItemOrder,
    locale: SupportedLocale,
    limit: number,
    cursor?: ItemCursor
  ): Promise<ListedItems> {
    const qb = this.listedMatch(req, term).take(limit + 1);
    if (isKeyedOrder(order)) {
      return this.listedByKey(qb, req, order, locale, cursor);
    }
    this.applyOrder(qb, order, locale, cursor);
    return { rows: await qb.getMany(), sortKeys: NO_SORT_KEYS };
  }

  /**
   * The listing under `category`, `price` or `unitPrice` (plan 0196, section
   * 1): a value worked out for each product, then the name, then the id.
   *
   * **The value is a scalar subquery and never a join.** `take()` beside a
   * join makes TypeORM cut the page in a second query, and each filter of
   * {@link listedMatch} is an `EXISTS` for the same reason. It is selected
   * under an alias, so the page reads it back for the cursor with no second
   * statement, and the `ORDER BY` names the alias.
   *
   * **The keyset.** The category order has no null, because a product with
   * no category takes {@link NO_CATEGORY_RANK}, so the seek is one row
   * comparison on `(rank, name, id)`. A price order puts the products with no
   * price last, and its seek says so with one more leading member: whether
   * the value is null. After a row with price `p` come the higher prices, the
   * same price with a later `(name, id)`, and every row with none. After a
   * row with none come the rows with none and a later `(name, id)`.
   *
   * **With no scope, no product has a price.** The price orders then answer
   * every product in the order of the name, and the cursor says "no price"
   * for every row. That is correct and not an error.
   */
  private async listedByKey(
    qb: SelectQueryBuilder<Item>,
    req: SearchItemsRequest,
    order: KeyedOrder,
    locale: SupportedLocale,
    cursor?: ItemCursor
  ): Promise<ListedItems> {
    const name = displayNameSql('i', locale);
    const scopeIds = req.priceScopeIds ?? [];

    if (order !== 'category' && scopeIds.length === 0) {
      qb.orderBy(name, 'ASC').addOrderBy('i.id', 'ASC');
      if (cursor && cursor.price === null) {
        qb.andWhere(`(${name}, i.id) > (:cv, :cid)`, {
          cv: cursor.value,
          cid: cursor.id,
        });
      }
      const rows = await qb.getMany();
      return {
        rows,
        sortKeys: new Map(rows.map((row) => [row.id, null])),
      };
    }

    let key: string;
    if (order === 'category') {
      // The tree, read one time for the request and ranked in the service.
      const tree = await this.categories.treeRanks();
      key = FIRST_CATEGORY_RANK_SQL;
      qb.setParameters({ treeIds: tree.ids, treeRanks: tree.ranks });
      if (cursor && typeof cursor.rank === 'number') {
        qb.andWhere(`(${key}, ${name}, i.id) > (:cRank::int, :cv, :cid)`, {
          cRank: cursor.rank,
          cv: cursor.value,
          cid: cursor.id,
        });
      }
    } else {
      key = lowestAtScopesSql(order);
      qb.setParameters({ sortScopeIds: scopeIds });
      if (
        cursor &&
        (cursor.price === null ||
          (typeof cursor.price === 'string' && NUMERIC_TEXT.test(cursor.price)))
      ) {
        qb.andWhere(
          `((${key}) IS NULL, coalesce(${key}, 0), ${name}, i.id)
             > (:cNone::boolean, :cPrice::numeric, :cv, :cid)`,
          {
            cNone: cursor.price === null,
            cPrice: cursor.price ?? '0',
            cv: cursor.value,
            cid: cursor.id,
          }
        );
      }
    }

    qb.addSelect(key, SORT_KEY)
      .orderBy(SORT_KEY, 'ASC', 'NULLS LAST')
      .addOrderBy(name, 'ASC')
      .addOrderBy('i.id', 'ASC');
    const { entities, raw } =
      await qb.getRawAndEntities<Record<string, unknown>>();
    // By id and not by index, so nothing depends on the two arrays lining up.
    const sortKeys = new Map<string, string | number | null>(
      raw.map((row) => [
        String(row['i_id']),
        (row[SORT_KEY] ?? null) as string | number | null,
      ])
    );
    return { rows: entities, sortKeys };
  }

  /**
   * How many products the listing branch matches (plan 0187): the filters of
   * {@link listedItems} with no order and no cursor, so the number is of the
   * whole request on every page of it.
   */
  private async listedCount(
    req: SearchItemsRequest,
    term: SearchTerm | null
  ): Promise<number> {
    const row = await this.listedMatch(req, term)
      .select('count(*)', 'total')
      .getRawOne<{ total: string }>();
    return Number(row?.total ?? 0);
  }

  /** What {@link listedItems} and {@link listedCount} both match on. */
  private listedMatch(
    req: SearchItemsRequest,
    term: SearchTerm | null
  ): SelectQueryBuilder<Item> {
    const qb = this.items.createQueryBuilder('i');
    // Plan 0239, on both branches: live products, or the merged ones alone.
    qb.andWhere(itemStateSql('i', req.merged === true));
    if (term) {
      // The same filter the ranked branch applies, named parameters apart. It is
      // written twice because the two branches assemble their SQL differently,
      // and it has to stay one rule: an admin who narrows a table by a word and
      // then sorts it by name is asking for an ordering, not for a wider search.
      const words: Record<string, string> = {};
      const literal = literalMatchSql(ITEM_SEARCH_TEXT, term.words, (value) => {
        const name = `word${Object.keys(words).length}`;
        words[name] = String(value);
        return `:${name}`;
      });
      const fuzzy = term.fuzzy
        ? `OR similarity(coalesce(i."brand", ''), :raw) > :threshold
           OR similarity(i."name" ->> 'es', :raw) > :threshold
           OR similarity(i."name" ->> 'en', :raw) > :threshold`
        : '';
      qb.andWhere(
        `(
          ${term.ean === null ? 'false' : barcodeMatchSql(':ean')}
          OR (
            (
              i."search_es" @@ to_tsquery('spanish', "catalog_norm"(:tsquery))
              OR i."search_en" @@ to_tsquery('english', "catalog_norm"(:tsquery))
            )
            AND ${literal}
          )
          ${fuzzy}
        )`,
        {
          tsquery: term.tsquery,
          raw: term.raw,
          ...words,
          ...(term.fuzzy ? { threshold: TRIGRAM_THRESHOLD } : {}),
          // The barcode filters here too, so an admin who pastes one into a
          // table ordered by name finds the product rather than an empty table.
          // Only the ordering is the ranked branch's alone.
          ...(term.ean === null ? {} : { ean: term.ean }),
        }
      );
    }
    if (req.categoryId) {
      // The same rule the ranked branch applies, from the same function.
      qb.andWhere(underCategorySql(':categoryId'), {
        categoryId: req.categoryId,
      });
    }
    if (req.productGroupId) {
      qb.andWhere('i."productGroupId" = :groupId', {
        groupId: req.productGroupId,
      });
    }
    if (req.withoutProductGroup) {
      // Plan 0073, section 4: what curation has not reached. Applied beside the
      // group filter rather than instead of it, so asking for both answers with
      // nothing, which is what the two clauses together mean.
      qb.andWhere('i."productGroupId" IS NULL');
    }
    if (req.withoutCategory) {
      // Admin plan 0043: the products on no category at all. Beside a
      // category it answers nothing, which is what the two together mean.
      qb.andWhere(WITHOUT_CATEGORY_SQL);
    }
    if (req.soldBy?.length) {
      // The same rule the ranked branch applies, from the same function: the
      // chain chips must not stop narrowing the moment somebody types a word.
      qb.andWhere(soldByChainSql(':soldBy'), { soldBy: req.soldBy });
    }
    if (req.withoutPriceAtScopeId !== undefined) {
      // Plan 0187, from the same function as the ranked branch: a word typed
      // into the worklist narrows the worklist.
      qb.andWhere(withoutPriceAtScopeSql(':withoutPriceAtScopeId'), {
        withoutPriceAtScopeId: req.withoutPriceAtScopeId,
      });
    }
    return qb;
  }

  private nextCursor(
    order: ItemOrder,
    locale: SupportedLocale,
    cursor: ItemCursor | undefined,
    limit: number,
    last: Item,
    sortKeys: ReadonlyMap<string, string | number | null>
  ): string {
    if (order === 'relevance') {
      const offset = Number(cursor?.value ?? 0) || 0;
      return encodeCursor({
        order,
        locale,
        value: String(offset + limit),
        id: '',
      });
    }
    if (isKeyedOrder(order)) {
      // The name and the id, as under `name`, and the value that placed the
      // row before either of them (plan 0196, section 1).
      const key = sortKeys.get(last.id) ?? null;
      return encodeCursor({
        order,
        locale,
        value: displayName(last.name, locale),
        id: last.id,
        ...(order === 'category'
          ? { rank: Number(key ?? NO_CATEGORY_RANK) }
          : { price: key === null ? null : String(key) }),
      });
    }
    return encodeCursor({
      order,
      locale,
      value: this.cursorValue(order, locale, last),
      id: last.id,
    });
  }

  /**
   * The group an item is being assigned to, checked to exist.
   *
   * The foreign key would refuse a dangling id anyway; this turns that into a
   * "product group not found" rather than a driver error, and it is the only
   * place an assignment is ever made.
   */
  /**
   * A file that names one EAN twice is a file that contradicts itself.
   *
   * Postgres would refuse the second insert anyway, since EAN is unique when
   * present, and the batch would fail as a whole with the driver's message.
   * Saying it here names both products instead, before anything is written.
   */
  private refuseRepeatedEans(items: readonly CreateItemInput[]): void {
    const seen = new Set<string>();
    for (const item of items) {
      const ean = item.ean?.trim();
      if (!ean) {
        continue;
      }
      if (seen.has(ean)) {
        throw new ValidationException(
          `Two products of this request carry EAN ${ean}. An EAN names one ` +
            'product, so one of the two is the same product written twice.'
        );
      }
      seen.add(ean);
    }
  }

  private async resolveGroup(
    productGroupId: string | null
  ): Promise<string | null> {
    if (productGroupId === null) {
      return null;
    }
    const group = await this.productGroups.load(productGroupId);
    return group.id;
  }

  /**
   * The scope a worklist names, checked to exist (plan 0187).
   *
   * The 404 the price scope read answers, in the same words. An id that is
   * not a uuid names no scope either, and is refused here rather than failing
   * the cast in the statement.
   */
  private async requirePriceScope(priceScopeId: string): Promise<void> {
    const found: unknown[] = isUuid(priceScopeId)
      ? await this.items.query(
          'SELECT 1 FROM "price_scopes" WHERE "id" = $1::uuid LIMIT 1',
          [priceScopeId]
        )
      : [];
    if (found.length === 0) {
      throw new NotFoundException('Price scope not found');
    }
  }

  private async load(id: string): Promise<Item> {
    const row = await this.items.findOne({ where: { id } });
    if (!row) {
      throw new NotFoundException('Item not found');
    }
    return row;
  }

  /**
   * These products by id, each merged one replaced by its survivor (plan
   * 0239), every product once. An id that names nothing is left out. The
   * barcode lookups read through it: a lookup answers the product to bind
   * to, never a merged row.
   */
  private async withSurvivors(ids: readonly string[]): Promise<Item[]> {
    const found = await this.items.find({ where: { id: In([...ids]) } });
    const survivorIds = [
      ...new Set(
        found.map((row) => row.mergedIntoId).filter((id): id is string => !!id)
      ),
    ];
    const survivors =
      survivorIds.length === 0
        ? []
        : await this.items.find({ where: { id: In(survivorIds) } });
    const live = [...found, ...survivors].filter((row) => !row.mergedIntoId);
    return [...new Map(live.map((row) => [row.id, row])).values()];
  }

  /** The seam to the harvester and core, or a loud failure without it. */
  private requireReferences(): ItemReferences {
    if (!this.references) {
      throw new Error(
        'ItemService has no ItemReferences, so it cannot learn what the ' +
          'harvester and core hold. Provide ITEM_REFERENCES.'
      );
    }
    return this.references;
  }

  /**
   * The refusals a merge reads off the two rows (plan 0239, sections 1 and
   * 1.1), checked before the harvester is asked and again under the lock.
   */
  private refuseMerge(
    item: Item,
    into: Item,
    req: Pick<MergeItemRequest, 'allowFormatDifference'>
  ): void {
    for (const row of [item, into]) {
      if (row.mergedIntoId) {
        throw itemMerged(row);
      }
    }
    if (req.allowFormatDifference === true) {
      return;
    }
    const size = (row: Item) =>
      row.unitSize === null ? null : Number(row.unitSize);
    // The weight of a piece is part of its format (plan 0244, section 3.5):
    // two pieces of one name at different weights are two products. Exact
    // equality, as for a size.
    const weight = (row: Item) =>
      row.approxWeight === null || row.approxWeight === undefined
        ? null
        : Number(row.approxWeight);
    const formatOf = (row: Item) =>
      `${size(row) ?? 'no size'} ${row.defaultUnit}` +
      (weight(row) === null ? '' : ` of about ${weight(row)} g`);
    if (
      size(item) !== size(into) ||
      item.defaultUnit !== into.defaultUnit ||
      weight(item) !== weight(into)
    ) {
      throw new ItemMergeFormatDiffersException(
        `Item ${item.id} is ${formatOf(item)} ` +
          `and item ${into.id} is ${formatOf(into)}. Two formats are two ` +
          'products; send `allowFormatDifference` to merge them anyway.',
        {
          details: {
            [ITEM_MERGE_FORMAT_DETAIL]: {
              unitSize: size(item),
              defaultUnit: item.defaultUnit,
              approxWeight: weight(item),
            },
            [ITEM_MERGE_INTO_FORMAT_DETAIL]: {
              unitSize: size(into),
              defaultUnit: into.defaultUnit,
              approxWeight: weight(into),
            },
          },
        }
      );
    }
  }

  /**
   * The writes of a merge, inside the caller's transaction (plan 0239,
   * section 1). Both rows are locked first, in id order, and the refusals
   * of the rows are read again under the lock, so two merges that race on
   * one product cannot both pass.
   */
  private async applyMerge(
    tx: AuditedWrite,
    itemId: string,
    intoItemId: string,
    queueRows: number,
    req: Pick<MergeItemRequest, 'allowFormatDifference'>
  ): Promise<MergeItemResult> {
    const manager = tx.manager;
    const locked = await manager.find(Item, {
      where: { id: In([itemId, intoItemId]) },
      order: { id: 'ASC' },
      lock: { mode: 'pessimistic_write' },
    });
    const item = locked.find((row) => row.id === itemId);
    const into = locked.find((row) => row.id === intoItemId);
    if (!item || !into) {
      throw new NotFoundException('Item not found');
    }
    this.refuseMerge(item, into, req);

    // `query()` answers `[rows, rowCount]` for an UPDATE or a DELETE with
    // RETURNING, and the rows alone for a SELECT.
    const moved = async <T>(sql: string): Promise<T[]> =>
      ((await manager.query(sql, [itemId, intoItemId])) as [T[], number])[0];

    // 2. Every price row, side by side with the survivor's (plan 0080).
    const prices = await moved<{ priceScopeId: string }>(
      `UPDATE "item_prices" SET "itemId" = $2
        WHERE "itemId" = $1
    RETURNING "priceScopeId"`
    );
    // The materialized row of a scope the survivor has none at moves, because
    // it carries `available`, which no price row holds. Where the survivor
    // has one, its own stays and the merged row's derived copy goes, but not
    // before the survivor takes its `available`: a scope that offered either
    // product offers the survivor, as a scope that any shop says true of is
    // true (plan 0084). The recompute below never touches that column. A row
    // whose price a person set is the person's, and is left alone.
    await manager.query(
      `UPDATE "supermarket_items" s
          SET "available" = true, "updatedAt" = now()
         FROM "supermarket_items" m
        WHERE s."itemId" = $2
          AND m."itemId" = $1
          AND m."priceScopeId" = s."priceScopeId"
          AND m."available"
          AND NOT s."available"
          AND s."priceSourceKind" IS DISTINCT FROM $3`,
      [itemId, intoItemId, PriceSourceKind.ADMIN]
    );
    await manager.query(
      `DELETE FROM "supermarket_items" m
        WHERE m."itemId" = $1
          AND EXISTS (
            SELECT 1 FROM "supermarket_items" s
             WHERE s."itemId" = $2 AND s."priceScopeId" = m."priceScopeId"
          )`,
      [itemId, intoItemId]
    );
    const scopeRows = await moved<{ priceScopeId: string }>(
      `UPDATE "supermarket_items" SET "itemId" = $2
        WHERE "itemId" = $1
    RETURNING "priceScopeId"`
    );
    const scopes = new Set([
      ...prices.map((row) => row.priceScopeId),
      ...scopeRows.map((row) => row.priceScopeId),
    ]);
    const keys = new Map<string, { itemId: string; priceScopeId: string }>();
    for (const scopeId of scopes) {
      for (const key of await affectedPriceKeys(
        manager,
        [intoItemId],
        scopeId
      )) {
        keys.set(key.priceScopeId, key);
      }
    }
    await recomputeEffectivePrices(manager, [...keys.values()]);

    // 3. Shop rows. A row the survivor already holds stays on the merged row,
    // as a record, and is not deleted. The pins of plan 0167
    // (`supermarket_item_sections`) are not moved: nothing reads them since
    // plan 0200, and a release task removes them.
    const shopRows = await moved<{ id: string }>(
      `UPDATE "supermarket_location_items" m SET "itemId" = $2
        WHERE m."itemId" = $1
          AND NOT EXISTS (
            SELECT 1 FROM "supermarket_location_items" s
             WHERE s."itemId" = $2
               AND s."supermarketLocationId" = m."supermarketLocationId"
          )
    RETURNING m."id"`
    );
    const [kept] = (await manager.query(
      `SELECT count(*)::int AS "count"
         FROM "supermarket_location_items" WHERE "itemId" = $1`,
      [itemId]
    )) as { count: number }[];

    // 4. Every barcode (plan 0185), in the order the merged product held them.
    const barcodes = (
      await moved<{ ean: string; createdAt: Date }>(
        `UPDATE "item_eans" SET "itemId" = $2
          WHERE "itemId" = $1
      RETURNING "ean", "createdAt"`
      )
    )
      .sort(
        (a, b) =>
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
          a.ean.localeCompare(b.ean)
      )
      .map((row) => row.ean);

    // The photo links of the merged product's rows, before both lists are
    // worked out again.
    const linkedImages = await moved<{ sourceEntryId: string }>(
      `UPDATE "item_linked_images" SET "itemId" = $2
        WHERE "itemId" = $1
    RETURNING "sourceEntryId"`
    );

    // 5. The one level rule: a product merged into this one now names the
    // survivor.
    const repointed = await moved<{ id: string }>(
      `UPDATE "items" SET "mergedIntoId" = $2, "updatedAt" = now()
        WHERE "mergedIntoId" = $1
    RETURNING "id"`
    );
    for (const row of repointed) {
      await tx.recordUpdate(Item, { id: row.id, mergedIntoId: itemId }, {
        id: row.id,
        mergedIntoId: intoItemId,
      } as Item);
    }

    // The merged row's barcode goes first: `uq_items_ean` holds one row per
    // barcode, and the survivor may be about to take it.
    const mergedBefore = { ...item };
    const firstEan = item.ean;
    item.ean = null;
    item.mergedIntoId = intoItemId;
    item.mergedAt = new Date();
    await tx.update(Item, mergedBefore, item);

    const intoBefore = { ...into };
    if (into.ean === null && barcodes.length > 0) {
      into.ean =
        firstEan !== null && barcodes.includes(firstEan)
          ? firstEan
          : barcodes[0];
    }
    const result: MergeItemResult = {
      itemId,
      intoItemId,
      dryRun: false,
      mergedIntoId: intoItemId,
      mergedAt: item.mergedAt.toISOString(),
      prices: prices.length,
      scopeRows: scopeRows.length,
      shopRows: shopRows.length,
      shopRowsKept: kept?.count ?? 0,
      barcodes,
      survivorEan: into.ean,
      linkedImages: linkedImages.length,
      repointedItemIds: repointed.map((row) => row.id).sort(),
      queueRows,
    };
    // The survivor's trail row says what it received, beside any barcode it
    // took. This is the merge's mark on the survivor's side (plan 0239,
    // section 1, step 5).
    await tx.update(Item, intoBefore, into, {
      before: { mergedFrom: null },
      after: {
        mergedFrom: {
          itemId,
          prices: result.prices,
          scopeRows: result.scopeRows,
          shopRows: result.shopRows,
          barcodes,
          linkedImages: result.linkedImages,
          repointedItemIds: result.repointedItemIds,
        },
      },
    });
    await refreshLinkedImages(manager, { itemIds: [intoItemId, itemId] });
    return result;
  }

  /**
   * Several products by id, in the order asked for, or a 404 naming the first
   * that is missing. One product is the lookup {@link update} always made; more
   * are one query, because a bulk edit of a thousand rows must not be a
   * thousand round trips before it writes anything.
   */
  private async loadInOrder(ids: readonly string[]): Promise<Item[]> {
    if (ids.length === 1) {
      return [await this.load(ids[0])];
    }
    const found = await this.items.find({
      where: { id: In(ids.filter((id) => isUuid(id))) },
    });
    const byId = new Map(found.map((row) => [row.id, row]));
    return ids.map((id) => {
      const row = byId.get(id);
      if (!row) {
        throw new NotFoundException(`Item ${id} not found`);
      }
      return row;
    });
  }

  /**
   * What turns these products into views: their categories and their
   * barcodes, each read in one query for all of them. Every read and every
   * write answer goes through it, so no view leaves without either.
   */
  private async viewer(rows: readonly Item[]): Promise<ItemViewer> {
    const ids = rows.map((row) => row.id);
    const [categories, eans] = await Promise.all([
      this.categories.categoriesOf(ids),
      this.eans.eansOf(ids),
    ]);
    return (row, offer) =>
      toItemView(
        row,
        categories.get(row.id) ?? [],
        orderedEans(row.ean, eans.get(row.id) ?? []),
        offer
      );
  }

  /** The barcode a request names, trimmed, or a refusal. Never null. */
  private requireEan(ean: string): string {
    const code = requireProductEan(ean);
    if (code === null) {
      throw new ValidationException('A barcode is required.');
    }
    return code;
  }

  /**
   * Give `row` the barcode, inside the caller's transaction (plan 0185).
   *
   * Three answers: written, already this product's (nothing to do), or held by
   * another product, which is named and not written. A product with no first
   * barcode takes this one as its first.
   */
  private async giveEan(
    tx: AuditedWrite,
    row: Item,
    ean: string
  ): Promise<{ added: boolean; heldBy: string | null }> {
    const holder = await this.eans.holder(tx.manager, ean);
    if (holder === row.id) {
      return { added: false, heldBy: null };
    }
    if (holder !== null) {
      return { added: false, heldBy: holder };
    }
    await this.eans.insert(tx.manager, row.id, ean);
    if (row.ean === null) {
      const before = { ...row };
      row.ean = ean;
      await tx.update(Item, before, row);
    }
    return { added: true, heldBy: null };
  }

  /** The barcode a product has held longest, or null for a product with none. */
  private async oldestEan(
    tx: AuditedWrite,
    itemId: string
  ): Promise<string | null> {
    return (
      (await this.eans.eansOf([itemId], tx.manager)).get(itemId)?.[0] ?? null
    );
  }

  /**
   * Keep `item_eans` in step with an edit that changed `items.ean` (plan
   * 0185), inside the edit's own transaction and before the product is saved.
   *
   * The `ean` field of an update is the product's **first** barcode. Three
   * cases:
   *
   * - **A barcode the product already holds** is a reorder. It becomes the
   *   first, and the old first barcode stays one of the product's barcodes.
   * - **A barcode the product does not hold** replaces the first one: the old
   *   first barcode is taken off the product and the new one is given to it.
   *   The product's further barcodes are not touched.
   * - **Null** takes the first barcode off and promotes the oldest of the
   *   rest, so `items.ean` is never empty while the product holds a barcode.
   */
  private async moveFirstEan(
    tx: AuditedWrite,
    before: Item,
    row: Item,
    eanTaken: string
  ): Promise<void> {
    if (row.ean === before.ean) {
      return;
    }
    const holder =
      row.ean === null ? null : await this.eans.holder(tx.manager, row.ean);
    if (holder === row.id) {
      // A reorder: nothing leaves the product.
      return;
    }
    if (holder !== null) {
      // One of another product's barcodes. `uq_items_ean` cannot see it when
      // it is not that product's `items.ean`.
      throw new ConflictException(eanTaken);
    }
    if (before.ean) {
      await this.eans.remove(tx.manager, row.id, before.ean);
    }
    if (row.ean === null) {
      row.ean = await this.oldestEan(tx, row.id);
      return;
    }
    await this.eans.insert(tx.manager, row.id, row.ean);
  }

  /**
   * The one path every product edit takes, a single {@link update} and each
   * entry of {@link updateMany} alike, in one transaction.
   *
   * Every validating read happens first and in as few queries as the request
   * allows: the products, the brand keys and the leaves each in one. Then every
   * edit is written, its categories replaced where it names them, and the group
   * moves are announced after the commit, one per product whose group moved.
   */
  private async applyUpdates(
    actor: CatalogActor,
    inputs: readonly UpdateItemInput[],
    eanTaken: string,
    requireRegisteredBrands = false
  ): Promise<ItemView[]> {
    // Before anything is read: a person never states a run's weight.
    for (const input of inputs) {
      requireSourceWeightFromService(input.approxWeightSetBy, actor);
    }
    const rows = await this.loadInOrder(inputs.map((input) => input.itemId));
    const branded = inputs.filter((input) => input.brand !== undefined);
    const registered =
      branded.length === 0
        ? new Map<string, Brand>()
        : await this.registeredBrands(branded.map((input) => input.brand));
    if (requireRegisteredBrands) {
      refuseUnregisteredBrands(
        branded.map((input) => input.brand),
        registered
      );
    }
    const idLists = await this.categoryIdLists(inputs);
    const named = idLists.filter((ids): ids is string[] => ids !== undefined);
    const leavesOf =
      named.length === 0 ? null : await this.categories.leaveChecker(named);
    // Every group the request names, resolved before the transaction opens,
    // so an edit can be applied again inside it with nothing left to read.
    const groups = new Map<number, string | null>();
    for (const [index, input] of inputs.entries()) {
      if (input.productGroupId !== undefined) {
        groups.set(index, await this.resolveGroup(input.productGroupId));
      }
    }

    const edits: {
      row: Item;
      before: Item;
      groupBefore: string | null;
      leaves: Category[] | null;
    }[] = [];
    for (const [index, input] of inputs.entries()) {
      const row = rows[index];
      const before = { ...row };
      const groupBefore = row.productGroupId;
      this.applyEdits(row, input, registered, groups.get(index));
      refuseMergedEdit(before, row);
      // An entry that states what it expects is checked inside the
      // transaction, after its expectation: a unit refusal here would answer
      // for a row the caller may not have read (plan 0237, section 3.2).
      if (input.expect == null) {
        requireBaseUnitOnEdit(row, input);
        requireNoSourceOverAdmin(input, before);
      }
      const ids = idLists[index];
      const leaves =
        ids === undefined || leavesOf === null ? null : leavesOf(ids);
      edits.push({ row, before, groupBefore, leaves });
    }

    // An edit reaches the same unique index a create does, because a barcode
    // typed onto this product can be one another product already carries.
    let saved: Item[];
    try {
      saved = await this.audit.write(actor, async (tx) => {
        // Plan 0237, section 3.2: every entry that states what it expects is
        // compared with its row as the transaction holds it, before any edit
        // is written. A null expectation is read as none: the gateway refuses
        // it, but a caller on the bus is not validated by the gateway.
        const expecting = inputs
          .map((input, index) => ({ input, index }))
          .filter(({ input }) => input.expect != null);
        // Every product of the request is locked here, in one statement in
        // the order of its id, before anything is written.
        const locked = await this.lockForEdit(
          tx,
          inputs.map((input) => input.itemId),
          expecting.map(({ input }) => input.itemId)
        );
        if (expecting.length > 0) {
          refuseFailedExpectations(
            expecting.map(({ input }) => ({
              itemId: input.itemId,
              expect: input.expect as ItemExpectation,
            })),
            locked
          );
        }
        // Every edit is applied again onto its locked row, and that row is
        // what is saved, with or without an expectation. `save` writes each
        // column that differs from the database, so saving the row read
        // before the transaction would write back the old value of a field a
        // harvest wrote since, though the edit never named it. The pass above
        // stays for the refusals that need no lock.
        for (const [index, input] of inputs.entries()) {
          const row = locked.rows.get(input.itemId) as Item;
          const before = { ...row };
          const groupBefore = row.productGroupId;
          this.applyEdits(row, input, registered, groups.get(index));
          refuseMergedEdit(before, row);
          requireBaseUnitOnEdit(row, input);
          requireNoSourceOverAdmin(input, before);
          edits[index] = { ...edits[index], row, before, groupBefore };
        }
        // The categories each edit replaces, as they stand inside the
        // transaction, so the trail says what they were (plan 0237, section
        // 3.5). One read for the whole request.
        const replacing = edits
          .filter((edit) => edit.leaves !== null)
          .map((edit) => edit.row.id);
        const held =
          replacing.length === 0
            ? new Map<string, CategoryOnItem[]>()
            : await this.categories.categoriesOf(replacing, tx.manager);
        const written: Item[] = [];
        for (const edit of edits) {
          await this.moveFirstEan(tx, edit.before, edit.row, eanTaken);
          const categories =
            edit.leaves === null
              ? null
              : categoryChange(held.get(edit.row.id) ?? [], edit.leaves);
          // In the same audit row as the field edits, and only when the set
          // or its order moved: an unchanged set is no change.
          written.push(
            await tx.update(
              Item,
              edit.before,
              edit.row,
              categories ?? undefined
            )
          );
          if (categories !== null && edit.leaves !== null) {
            await this.categories.setItemCategories(
              tx.manager,
              edit.row.id,
              edit.leaves
            );
          }
        }
        // Plan 0245, section 3: an edit of the size, the unit, the pack count
        // or the weight leaves every price alone and moves the comparison
        // pair, so the rows of those products are rewritten in this
        // transaction.
        const resized = edits
          .filter((edit) => sizeMoved(edit.before, edit.row))
          .map((edit) => edit.row.id);
        await recomputeComparablePrices(tx.manager, resized);
        return written;
      });
    } catch (error) {
      throw asEanConflict(error, eanTaken);
    }

    for (const [index, row] of saved.entries()) {
      const groupBefore = edits[index].groupBefore;
      if (row.productGroupId !== groupBefore) {
        this.events.itemGroupChanged(row.id, groupBefore, row.productGroupId);
      }
    }
    // The products whose set did not change answer with the set they hold.
    const [held, eans] = await Promise.all([
      this.categories.categoriesOf(
        saved
          .filter((_, index) => edits[index].leaves === null)
          .map((row) => row.id)
      ),
      this.eans.eansOf(saved.map((row) => row.id)),
    ]);
    return saved.map((row, index) => {
      const leaves = edits[index].leaves;
      return toItemView(
        row,
        leaves === null
          ? (held.get(row.id) ?? [])
          : leaves.map(toCategoryOnItem),
        orderedEans(row.ean, eans.get(row.id) ?? [])
      );
    });
  }

  /**
   * The category ids each write names, by id or by slug (plan 0237, section
   * 3.4), or undefined for a write that names neither.
   *
   * One or the other, never both: two lists in one write could disagree, and
   * no rule could say which of the two was meant. Every slug of the request is
   * resolved in one query, and a slug that names nothing is
   * `category_not_found`. What comes back goes through the leaf check exactly
   * as a list of ids does.
   */
  private async categoryIdLists(
    inputs: readonly Pick<UpdateItemInput, 'categoryIds' | 'categorySlugs'>[]
  ): Promise<(string[] | undefined)[]> {
    for (const input of inputs) {
      if (
        input.categoryIds !== undefined &&
        input.categorySlugs !== undefined
      ) {
        throw new ValidationException(
          'categoryIds and categorySlugs: send one of the two, not both.',
          { messageArgs: { field: 'categorySlugs' } }
        );
      }
    }
    const slugLists = inputs
      .map((input) => input.categorySlugs)
      .filter((slugs): slugs is string[] => slugs !== undefined);
    const idsOf =
      slugLists.length === 0
        ? null
        : await this.categories.slugResolver(slugLists);
    return inputs.map((input) =>
      input.categorySlugs !== undefined && idsOf !== null
        ? idsOf(input.categorySlugs)
        : input.categoryIds
    );
  }

  /**
   * Every product of the request locked for the rest of the transaction, and
   * read through it, with the slugs of the categories of those whose edits
   * state an expectation (plan 0237, section 3.2).
   *
   * All of them in one statement ordered by id, so two requests that share
   * products take their locks in the same order and cannot deadlock. Locking
   * only the expecting rows, and leaving the rest to `save` in the order of
   * the request, let two batches that name the same two products in opposite
   * orders each hold one and wait for the other.
   *
   * Locked with no relations, because a `FOR UPDATE` fails over the outer
   * join a relation adds. Read through the transaction's own manager, never
   * through the pool.
   */
  private async lockForEdit(
    tx: AuditedWrite,
    itemIds: readonly string[],
    expectingIds: readonly string[]
  ): Promise<HeldItems> {
    const found = await tx.manager.find(Item, {
      where: { id: In([...new Set(itemIds)]) },
      order: { id: 'ASC' },
      lock: { mode: 'pessimistic_write' },
    });
    const rows = new Map(found.map((row) => [row.id, row]));
    for (const id of itemIds) {
      if (!rows.has(id)) {
        // Deleted between the read and the lock.
        throw new NotFoundException(`Item ${id} not found`);
      }
    }
    const categories =
      expectingIds.length === 0
        ? new Map<string, CategoryOnItem[]>()
        : await this.categories.categoriesOf([...expectingIds], tx.manager);
    return {
      rows,
      slugs: new Map(
        expectingIds.map((id) => [
          id,
          (categories.get(id) ?? []).map((category) => category.slug),
        ])
      ),
    };
  }

  /**
   * One product's edit onto its row, every field the request names.
   *
   * `group` is the request's product group, already resolved, so the edit
   * reads nothing and can be applied again inside the transaction.
   */
  private applyEdits(
    row: Item,
    input: UpdateItemInput,
    registered: ReadonlyMap<string, Brand>,
    group: string | null | undefined
  ): void {
    if (input.name !== undefined) {
      row.name = input.name;
    }
    if (input.brand !== undefined) {
      this.applyBrand(row, input.brand, registered);
    }
    if (input.imageUrl !== undefined) {
      row.imageUrl = input.imageUrl;
    }
    if (input.sku !== undefined) {
      row.sku = input.sku;
    }
    // Checked only when the write changes the barcode (plan 0184). A product
    // that already holds an in-store or invalid code still saves: the rule is
    // about a code being set, not about one that is already there. The back
    // office sends only the fields that changed, so it never meets this. A
    // client that sends the whole product back does, and refusing its
    // unchanged EAN would lock the product against every other edit.
    if (input.ean !== undefined && input.ean !== row.ean) {
      row.ean = requireProductEan(input.ean);
    }
    if (input.unitSize !== undefined) {
      row.unitSize = input.unitSize;
    }
    // A person's weight, which no run overwrites (plan 0244, section 3.1,
    // D2). A service may state `SOURCE` (section 7), which
    // {@link applyUpdates} checked against the caller and, beside the unit
    // rules, against the weight a person wrote. A null hands the weight back
    // to the source, so it names no writer.
    if (input.approxWeight !== undefined) {
      row.approxWeight = input.approxWeight;
      row.approxWeightSetBy =
        input.approxWeight === null
          ? null
          : input.approxWeightSetBy === 'SOURCE'
            ? 'SOURCE'
            : 'ADMIN';
    }
    // A person's step (plan 0261). It names no writer, because only a person
    // writes it (S7). The rules are checked after every field is applied.
    if (input.quantityStep !== undefined) {
      row.quantityStep = input.quantityStep;
    }
    if (input.packCount !== undefined) {
      row.packCount = input.packCount;
    }
    // A person's piece count (plan 0278), which only a person writes, so it
    // names no writer. The rules are checked after every field is applied.
    if (input.pieceCount !== undefined) {
      row.pieceCount = input.pieceCount;
    }
    if (input.defaultUnit !== undefined) {
      row.defaultUnit = input.defaultUnit;
    }
    if (input.productGroupId !== undefined && group !== undefined) {
      row.productGroupId = group;
    }
  }

  /**
   * The brand each of the given texts belongs to, by key (plan 0115, section 4,
   * and plan 0124, section 4.1).
   *
   * **One query for a whole batch**, which is why it takes a list rather than a
   * string: `createMany` resolves every distinct key of the file at once, and a
   * per product lookup would be a thousand round trips for a registry of a few
   * hundred rows. A single write calls it with one text, which is the same code
   * path with a list of one.
   *
   * The value is the **canonical** brand of the row a key found, not the row
   * itself, because that is what a product belongs to: a text printed
   * `DEBORAH 48H` reads `Deborah` from the moment somebody says the two are one
   * brand. One extra query for the canonical brands of whatever the first query
   * found, and only when something it found is linked.
   */
  private async registeredBrands(
    texts: readonly (string | null | undefined)[]
  ): Promise<ReadonlyMap<string, Brand>> {
    const keys = [
      ...new Set(
        texts
          .map((text) => brandKey(text))
          .filter((key): key is string => key !== null)
      ),
    ];
    if (keys.length === 0) {
      return new Map();
    }
    const rows = await this.brands.find({ where: { key: In(keys) } });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const missing = [
      ...new Set(
        rows
          .map((row) => row.canonicalBrandId)
          .filter((id): id is string => Boolean(id) && !byId.has(id as string))
      ),
    ];
    if (missing.length > 0) {
      for (const canonical of await this.brands.find({
        where: { id: In(missing) },
      })) {
        byId.set(canonical.id, canonical);
      }
    }
    return new Map(
      rows.map((row) => [
        row.key,
        (row.canonicalBrandId ? byId.get(row.canonicalBrandId) : row) ?? row,
      ])
    );
  }

  /**
   * The three brand columns for one written product (plan 0115, section 4).
   *
   * The one step `create`, `createMany` and `update` share, and the four cases
   * of the section, in order:
   *
   * 1. A text with no letters or digits has no key, so the product has no
   *    brand: all three columns are null. `-` and `---` from a LIDL leaflet
   *    reach here and need no special case of their own.
   * 2. A registered key stores that brand's **label**, whatever spelling the
   *    request sent, so `MAHOU` from a Carrefour accept is stored as `Mahou`.
   *    The label is copied onto `brand` rather than joined at read time because
   *    the search trigger, the trigram index and the ranking all read that
   *    column. When the key belongs to a spelling of another brand, the id and
   *    the label are the **canonical** brand's (plan 0124, section 4.1), while
   *    `brandKey` stays the key of the text as printed: that key is the only
   *    thing that can bring this product back if the link is ever undone.
   * 3. An unregistered brand is **still accepted**, trimmed, with its key beside
   *    it and no `brandId`. Refusing it is the curator's decision (curation plan
   *    `0004`) and not the catalog's: a person creating a product by hand in the
   *    back office has to be able to.
   */
  private applyBrand(
    row: Pick<Item, 'brand' | 'brandKey' | 'brandId'>,
    brand: string | null | undefined,
    registered: ReadonlyMap<string, Brand>
  ): void {
    const text = brand?.trim() ?? null;
    const key = brandKey(text);
    if (key === null) {
      row.brand = null;
      row.brandKey = null;
      row.brandId = null;
      return;
    }
    const held = registered.get(key);
    row.brand = held ? held.label : (text as string);
    row.brandKey = key;
    row.brandId = held ? held.id : null;
  }

  /**
   * Which order this read runs in.
   *
   * `relevance` is the default **when there is something to be relevant to**, and
   * the reason the admin listing did not change: with no query there is no score,
   * so the default stays `name`. An explicit order always wins, including
   * `relevance` with no query, which quietly degrades to `name` rather than
   * sorting everything by zero.
   *
   * `category`, `price` and `unitPrice` (plan 0196) are never a default. A
   * caller asks for each by name, with or without a query, and gets the
   * listing branch.
   */
  private resolveOrder(
    order: string | undefined,
    term: SearchTerm | null
  ): ItemOrder {
    if (
      order === 'created' ||
      order === 'updated' ||
      order === 'name' ||
      order === 'category' ||
      order === 'price' ||
      order === 'unitPrice'
    ) {
      return order;
    }
    if (order === 'relevance') {
      return term ? 'relevance' : 'name';
    }
    return term ? 'relevance' : 'name';
  }

  private applyOrder(
    qb: SelectQueryBuilder<Item>,
    order: ItemOrder,
    locale: SupportedLocale,
    cursor?: ItemCursor
  ): void {
    if (order === 'created' || order === 'updated') {
      const key = millisecondsOf(
        order === 'created' ? 'i."createdAt"' : 'i."updatedAt"'
      );
      qb.orderBy(key, 'DESC').addOrderBy('i.id', 'DESC');
      if (cursor) {
        qb.andWhere(`(${key}, i.id) < (:cv, :cid)`, {
          cv: cursor.value,
          cid: cursor.id,
        });
      }
    } else {
      qb.orderBy(displayNameSql('i', locale), 'ASC').addOrderBy('i.id', 'ASC');
      if (cursor) {
        qb.andWhere(`(${displayNameSql('i', locale)}, i.id) > (:cv, :cid)`, {
          cv: cursor.value,
          cid: cursor.id,
        });
      }
    }
  }

  private cursorValue(
    order: ItemOrder,
    locale: SupportedLocale,
    row: Item
  ): string {
    if (order === 'created') {
      return row.createdAt.toISOString();
    }
    if (order === 'updated') {
      return row.updatedAt.toISOString();
    }
    return displayName(row.name, locale);
  }
}

/**
 * A timestamp column cut to milliseconds, for the `created` and `updated`
 * orders.
 *
 * The cursor is cut from a JS Date, which holds milliseconds. The column holds
 * microseconds. Rows written by one statement share one timestamp, so a seek
 * on the raw column found every remaining row of that timestamp greater than
 * the cursor, and the next page came back empty. The order and the seek both
 * use this expression, so they have the cursor's precision.
 */
function millisecondsOf(column: string): string {
  return `date_trunc('milliseconds', ${column})`;
}

/** A product as a view, with what the page's two lookups found for it. */
type ItemViewer = (row: Item, offer?: ItemOfferView) => ItemView;

/**
 * Refuse a batch that asked for registered brands when a label it names is
 * not in the registry and is not a spelling of a brand that is (plan 0237,
 * section 3.6). `registered` already maps every spelling to its canonical
 * brand, so a key it holds passes either way, and a spelling then stores the
 * canonical label through `applyBrand`. A null brand, or a text with no key,
 * means no brand and passes. Every label that failed is named, once.
 */
/**
 * An edit of a merged row may not give it a barcode or a group (plan 0239).
 *
 * The merged row is the record of what the product was called, and its
 * other fields stay editable: a brand that only merged rows hold is refused
 * by `brand_in_use` until those rows are given no brand. A barcode on it
 * would find a product no read shows, and a group would announce it to the
 * lists that follow the group. Both belong on the survivor. An edit that
 * leaves either as it is passes, so a client that sends the whole row back
 * is not refused for a field it did not change.
 */
function refuseMergedEdit(before: Item, row: Item): void {
  if (
    row.mergedIntoId &&
    (row.ean !== before.ean || row.productGroupId !== before.productGroupId)
  ) {
    throw itemMerged(row);
  }
}

/** The refusal of a delete of a product something names (plan 0239). */
function itemInUse(
  itemId: string,
  counts: {
    priceCount: number;
    mergedFromCount: number;
    queueRowCount: number;
    listLineCount: number;
  }
): ItemInUseException {
  return new ItemInUseException(
    `Item ${itemId} is still named by ${counts.priceCount} price rows, ` +
      `${counts.mergedFromCount} merged products, ${counts.queueRowCount} ` +
      `queue rows and ${counts.listLineCount} list lines. Merge it into the ` +
      'product that replaces it: POST /v1/admin/catalog/items/:id/merge.',
    {
      details: {
        [ITEM_IN_USE_PRICES_DETAIL]: counts.priceCount,
        [ITEM_IN_USE_MERGED_DETAIL]: counts.mergedFromCount,
        [ITEM_IN_USE_QUEUE_DETAIL]: counts.queueRowCount,
        [ITEM_IN_USE_LINES_DETAIL]: counts.listLineCount,
      },
    }
  );
}

/** Whether a statement failed on this foreign key. */
function isForeignKeyViolation(error: unknown, constraint: string): boolean {
  const driver = (
    error as { driverError?: { code?: string; constraint?: string } }
  ).driverError;
  return (
    error instanceof QueryFailedError &&
    driver?.code === PG_FOREIGN_KEY_VIOLATION &&
    driver.constraint === constraint
  );
}

/** The refusal of a merged row, naming its survivor (plan 0239). */
function itemMerged(row: Item): ItemMergedException {
  return new ItemMergedException(
    `Item ${row.id} was merged into ${row.mergedIntoId}. Work on that ` +
      'product instead.',
    {
      details: {
        [ITEM_MERGED_ITEM_DETAIL]: row.id,
        [ITEM_MERGED_INTO_DETAIL]: row.mergedIntoId,
      },
    }
  );
}

/**
 * What the harvester holds for one side of a merge: a product and the
 * products already merged into it, summed (plan 0239).
 */
function queueOfSide(
  queue: ReadonlyMap<string, QueueUsage>,
  itemIds: readonly string[]
): QueueUsage {
  const chains = new Set<string>();
  let rowCount = 0;
  for (const id of itemIds) {
    const usage = queue.get(id);
    rowCount += usage?.rowCount ?? 0;
    for (const chain of usage?.activeSupermarketIds ?? []) {
      chains.add(chain);
    }
  }
  return { rowCount, activeSupermarketIds: [...chains].sort() };
}

/**
 * Rule R28 (plan 0239, section 1.1): two products that each hold an `ACTIVE`
 * row of one chain are two articles of that chain, and the survivor of their
 * merge would hold both. The owner allows it per pair. Each side is a product
 * with the products already merged into it.
 */
function refuseSecondArticle(
  itemId: string,
  intoItemId: string,
  itemSide: QueueUsage,
  intoSide: QueueUsage,
  req: Pick<MergeItemRequest, 'allowSecondArticle'>
): void {
  if (req.allowSecondArticle === true) {
    return;
  }
  const held = new Set(intoSide.activeSupermarketIds);
  const shared = [
    ...new Set(itemSide.activeSupermarketIds.filter((id) => held.has(id))),
  ].sort();
  if (shared.length > 0) {
    throw new ItemMergeTwoArticlesOneChainException(
      `Items ${itemId} and ${intoItemId} each hold a bound queue row of ` +
        `${shared.join(', ')}, so the merged product would hold two articles ` +
        'of one chain. Send `allowSecondArticle` to merge them anyway.',
      { details: { [ITEM_MERGE_CHAINS_DETAIL]: shared } }
    );
  }
}

function refuseUnregisteredBrands(
  texts: readonly (string | null | undefined)[],
  registered: ReadonlyMap<string, Brand>
): void {
  const labels = new Map<string, string>();
  for (const text of texts) {
    const key = brandKey(text);
    if (key !== null && !registered.has(key) && !labels.has(key)) {
      labels.set(key, (text as string).trim());
    }
  }
  if (labels.size > 0) {
    throw new BrandUnregisteredException(
      `The brand registry holds none of: ${[...labels.values()].join(', ')}.`,
      { details: { [BRAND_LABELS_DETAIL]: [...labels.values()] } }
    );
  }
}

/**
 * A product's categories as the trail records them (plan 0237, section 3.5):
 * the slugs, in the order the product holds them.
 */
function categoryAudit(leaves: readonly Pick<Category, 'slug'>[]): {
  categories: string[];
} {
  return { categories: leaves.map((leaf) => leaf.slug) };
}

/**
 * The categories an edit moves, before and after, or null when the edit names
 * the set the product already holds in the same order (plan 0237, section
 * 3.5). Null writes neither the rows nor a line of the trail.
 */
function categoryChange(
  held: readonly Pick<Category, 'slug'>[],
  leaves: readonly Pick<Category, 'slug'>[]
): ExtraAuditFields | null {
  const before = categoryAudit(held);
  const after = categoryAudit(leaves);
  const same =
    before.categories.length === after.categories.length &&
    before.categories.every((slug, index) => slug === after.categories[index]);
  return same ? null : { before, after };
}

/** The locked rows an expectation is compared with, and their category slugs. */
interface HeldItems {
  rows: ReadonlyMap<string, Item>;
  slugs: ReadonlyMap<string, readonly string[]>;
}

/**
 * Refuse the request when any product holds something its edit did not
 * expect (plan 0237, section 3.2). Every failure of the request is named, not
 * only the first, so an operator fixes the batch once.
 */
function refuseFailedExpectations(
  entries: readonly { itemId: string; expect: ItemExpectation }[],
  held: HeldItems
): void {
  const failures: ItemExpectationFailure[] = [];
  for (const { itemId, expect } of entries) {
    const fields = expectationMismatches(
      held.rows.get(itemId) as Item,
      held.slugs.get(itemId) ?? [],
      expect
    );
    if (fields.length > 0) {
      failures.push({ itemId, fields });
    }
  }
  if (failures.length > 0) {
    throw new ItemExpectationFailedException(
      `${failures.length} product(s) no longer hold what the edit expected: ` +
        failures.map((failure) => failure.itemId).join(', '),
      { details: { [ITEM_EXPECTATION_FAILURES_DETAIL]: failures } }
    );
  }
}

/**
 * Each field an expectation names that the row does not hold (plan 0237,
 * section 3.2). Only a field that is present is compared, and `null` expects
 * the row to hold nothing there.
 *
 * - `name` is both halves, each trimmed; a half the expectation leaves out
 *   expects no name in that language.
 * - `brand` is compared by key, against the label the row stores, so a
 *   different case or punctuation of one label agrees.
 * - `unitSize` and `approxWeight` are compared as numbers, because the
 *   columns are `numeric` and Postgres answers them as strings.
 * - `categorySlugs` is an ordered list.
 */
export function expectationMismatches(
  row: Pick<
    Item,
    | 'name'
    | 'brand'
    | 'unitSize'
    | 'approxWeight'
    | 'quantityStep'
    | 'defaultUnit'
    | 'packCount'
    | 'pieceCount'
  >,
  slugs: readonly string[],
  expect: ItemExpectation
): ItemExpectationMismatch[] {
  const mismatches: ItemExpectationMismatch[] = [];
  if (expect.name !== undefined) {
    const differs = CONTENT_LOCALES.some(
      (locale) =>
        trimmedOrNull(expect.name?.[locale]) !==
        trimmedOrNull(row.name?.[locale])
    );
    if (differs) {
      mismatches.push({
        field: 'name',
        expected: expect.name,
        actual: row.name,
      });
    }
  }
  if (
    expect.brand !== undefined &&
    brandKey(expect.brand) !== brandKey(row.brand)
  ) {
    mismatches.push({
      field: 'brand',
      expected: expect.brand,
      actual: row.brand,
    });
  }
  if (expect.unitSize !== undefined) {
    const actual = row.unitSize === null ? null : Number(row.unitSize);
    if (actual !== expect.unitSize) {
      mismatches.push({ field: 'unitSize', expected: expect.unitSize, actual });
    }
  }
  // As a number, for the reason `unitSize` is (plan 0244, section 3.3).
  if (expect.approxWeight !== undefined) {
    const actual =
      row.approxWeight === null || row.approxWeight === undefined
        ? null
        : Number(row.approxWeight);
    if (actual !== expect.approxWeight) {
      mismatches.push({
        field: 'approxWeight',
        expected: expect.approxWeight,
        actual,
      });
    }
  }
  // Plan 0261, section 2.4: a smallint, which Postgres answers as a number.
  if (expect.quantityStep !== undefined) {
    const actual = row.quantityStep ?? null;
    if (actual !== expect.quantityStep) {
      mismatches.push({
        field: 'quantityStep',
        expected: expect.quantityStep,
        actual,
      });
    }
  }
  if (
    expect.defaultUnit !== undefined &&
    row.defaultUnit !== expect.defaultUnit
  ) {
    mismatches.push({
      field: 'defaultUnit',
      expected: expect.defaultUnit,
      actual: row.defaultUnit,
    });
  }
  if (
    expect.packCount !== undefined &&
    (row.packCount ?? null) !== expect.packCount
  ) {
    mismatches.push({
      field: 'packCount',
      expected: expect.packCount,
      actual: row.packCount ?? null,
    });
  }
  // Plan 0278, section 3: a smallint, compared as a number as `packCount` is.
  if (expect.pieceCount !== undefined) {
    const actual =
      row.pieceCount === null || row.pieceCount === undefined
        ? null
        : Number(row.pieceCount);
    if (actual !== expect.pieceCount) {
      mismatches.push({
        field: 'pieceCount',
        expected: expect.pieceCount,
        actual,
      });
    }
  }
  if (expect.categorySlugs !== undefined) {
    const expected = expect.categorySlugs ?? [];
    const same =
      expected.length === slugs.length &&
      expected.every((slug, index) => slug === slugs[index]);
    if (!same) {
      mismatches.push({
        field: 'categorySlugs',
        expected: expect.categorySlugs,
        actual: [...slugs],
      });
    }
  }
  return mismatches;
}

/**
 * Refuse a product that would be stored in a unit the catalog does not keep
 * (plan 0237, section 3.3, and rule R9 of the register): `LITER` and `PACK`,
 * which become `MILLILITER` and `UNIT`, and a `KILOGRAM` with a size, which
 * is a weight in `GRAM`. The harvester sends neither, because it converts
 * with `toBaseUnit` before it creates a product, and the refusal names what
 * that conversion would give.
 *
 * It reads the row as it will be saved, so an edit that sets `defaultUnit`
 * alone on a sized product is refused. `where` names the product or the
 * position of the entry in a batch.
 */
export function requireBaseUnit(
  row: Pick<Item, 'unitSize' | 'defaultUnit'>,
  where: { itemId?: string; index?: number }
): void {
  const unitSize = row.unitSize === null ? null : Number(row.unitSize);
  const base = toBaseUnit(unitSize, row.defaultUnit);
  if (
    row.defaultUnit === UnitOfMeasure.LITER ||
    row.defaultUnit === UnitOfMeasure.PACK
  ) {
    throw new ItemUnitNotBaseException(
      `A product is not stored in ${row.defaultUnit}: send ${base.unit}` +
        (base.unitSize === null ? '.' : ` with a size of ${base.unitSize}.`),
      {
        details: {
          ...where,
          [ITEM_UNIT_DETAIL]: row.defaultUnit,
          [ITEM_UNIT_BECOMES_DETAIL]: base.unit,
          [ITEM_UNIT_SIZE_DETAIL]: base.unitSize,
        },
      }
    );
  }
  if (row.defaultUnit === UnitOfMeasure.KILOGRAM && unitSize !== null) {
    throw new ItemKilogramHasSizeException(
      `A product sold by the kilo has no size: send a null size, or ` +
        `${base.unitSize} ${base.unit}.`,
      {
        details: {
          ...where,
          [ITEM_UNIT_SIZE_DETAIL]: unitSize,
          [ITEM_GRAMS_DETAIL]: base.unitSize,
        },
      }
    );
  }
}

/**
 * {@link requireBaseUnit} for an edit, which is checked only when it names the
 * unit or the size. A product that already holds such a row still saves a
 * rename, as a product that holds an old in-store barcode still does (plan
 * 0184): the rule is about the unit a write sets, and refusing an untouched
 * one would lock the product against every other edit until somebody fixes
 * its unit.
 */
function requireBaseUnitOnEdit(row: Item, input: UpdateItemInput): void {
  if (input.defaultUnit !== undefined || input.unitSize !== undefined) {
    requireBaseUnit(row, { itemId: row.id });
  }
  // After the unit rule, so a `KILOGRAM` with a size still answers
  // `item_kilogram_has_size`. Only when the edit names the size or the
  // weight: a change of `defaultUnit` alone on a piece is a correction a
  // person makes (plan 0244, section 3.2), and it saves.
  if (input.unitSize !== undefined || input.approxWeight !== undefined) {
    requireWeightBesideNoSize(row, { itemId: row.id });
  }
  // Plan 0261, section 2.2: last, so the two codes above still answer
  // first. It runs for the unit too, unlike the weight rule: a change of
  // unit alone on a stepped product breaks `item_quantity_step_on_loose`,
  // and a check only the database catches is a 500.
  if (
    input.quantityStep !== undefined ||
    input.unitSize !== undefined ||
    input.approxWeight !== undefined ||
    input.defaultUnit !== undefined
  ) {
    requireStepOnLooseProduct(row, { itemId: row.id });
  }
  // Plan 0278, section 2: after every rule above, so their codes still
  // answer first. It runs for the pack count too: raising it to the piece
  // count breaks `item_piece_count_on_sized`.
  if (
    input.pieceCount !== undefined ||
    input.unitSize !== undefined ||
    input.approxWeight !== undefined ||
    input.defaultUnit !== undefined ||
    input.packCount !== undefined
  ) {
    requirePiecesOnSizedProduct(row, { itemId: row.id });
  }
}

/**
 * Refuse a product that would hold an approximate weight beside a size, or a
 * weight that is not above zero (plan 0244, section 3.2), with
 * `item_approx_weight_beside_size`. A product has a fixed size or a weight,
 * never both, whatever its unit.
 *
 * It reads the row as it will be saved, as {@link requireBaseUnit} does, so an
 * edit that sets a size on a piece is refused unless the same edit sends
 * `approxWeight: null`. `where` names the product or the position of the
 * entry in a batch. The column's check `item_approx_weight_beside_no_size`
 * restates the rule, and this is what answers a caller before the database
 * would.
 */
export function requireWeightBesideNoSize(
  row: Pick<Item, 'unitSize' | 'approxWeight' | 'defaultUnit'>,
  where: { itemId?: string; index?: number }
): void {
  const weight =
    row.approxWeight === null || row.approxWeight === undefined
      ? null
      : Number(row.approxWeight);
  if (weight === null) {
    return;
  }
  const unitSize = row.unitSize === null ? null : Number(row.unitSize);
  if (unitSize === null && Number.isFinite(weight) && weight > 0) {
    return;
  }
  throw new ItemApproxWeightBesideSizeException(
    unitSize === null
      ? `An approximate weight is above zero, and ${weight} is not.`
      : 'A product has a size or an approximate weight, never both: send ' +
          'a null size, or a null weight.',
    {
      details: {
        ...where,
        [ITEM_APPROX_WEIGHT_DETAIL]: weight,
        [ITEM_UNIT_SIZE_DETAIL]: unitSize,
        defaultUnit: row.defaultUnit,
      },
    }
  );
}

/**
 * Refuse a product that would hold a step off {@link QUANTITY_STEPS}, or a
 * step on a product that is not sold by the kilo (plan 0261, section 2.2 and
 * S3), with `item_quantity_step_not_allowed`. `carriesQuantityStep` says
 * why a legacy `LITER` row still passes.
 *
 * It reads the row as it will be saved, as {@link requireBaseUnit} does, so
 * an edit that gives a stepped product a size, a weight or another unit is
 * refused unless the same edit sends `quantityStep: null`. `where` names the
 * product or the position of the entry in a batch. The checks
 * `item_quantity_step_allowed` and `item_quantity_step_on_loose` restate the
 * rule, and this is what answers a caller before the database would.
 */
export function requireStepOnLooseProduct(
  row: Pick<Item, 'unitSize' | 'approxWeight' | 'defaultUnit' | 'quantityStep'>,
  where: { itemId?: string; index?: number }
): void {
  const step = row.quantityStep ?? null;
  if (step === null) {
    return;
  }
  const unitSize =
    row.unitSize === null || row.unitSize === undefined
      ? null
      : Number(row.unitSize);
  const weight =
    row.approxWeight === null || row.approxWeight === undefined
      ? null
      : Number(row.approxWeight);
  const listed = isQuantityStep(step);
  const loose = carriesQuantityStep({
    defaultUnit: row.defaultUnit,
    unitSize,
    approxWeight: weight,
  });
  if (listed && loose) {
    return;
  }
  throw new ItemQuantityStepNotAllowedException(
    !listed
      ? `A step is one of ${QUANTITY_STEPS.join(', ')}, and ${step} is not.`
      : 'Only a product sold by the kilo has a step: no size, no weight, ' +
          'and a KILOGRAM unit. Send a null step with an edit that makes it ' +
          'a pack or a piece.',
    {
      details: {
        ...where,
        [ITEM_QUANTITY_STEP_DETAIL]: step,
        [ITEM_QUANTITY_STEPS_ALLOWED_DETAIL]: [...QUANTITY_STEPS],
        defaultUnit: row.defaultUnit,
        [ITEM_UNIT_SIZE_DETAIL]: unitSize,
        [ITEM_APPROX_WEIGHT_DETAIL]: weight,
      },
    }
  );
}

/**
 * Refuse a product that would hold a piece count off its bounds, on a product
 * without a fixed size in `GRAM` or `MILLILITER` (a weight beside no size
 * included), or not above its pack count (plan 0278, section 2), with
 * `item_piece_count_not_allowed`.
 *
 * It reads the row as it will be saved, as {@link requireStepOnLooseProduct}
 * does, so an edit that clears the size, changes the unit or raises the pack
 * count to the piece count is refused unless the same edit sends
 * `pieceCount: null`. `where` names the product or the position of the entry
 * in a batch. The checks `item_piece_count_bounds` and
 * `item_piece_count_on_sized` restate the rules, and this is what answers a
 * caller before the database would.
 */
export function requirePiecesOnSizedProduct(
  row: Pick<
    Item,
    'unitSize' | 'approxWeight' | 'defaultUnit' | 'packCount' | 'pieceCount'
  >,
  where: { itemId?: string; index?: number }
): void {
  if (row.pieceCount === null || row.pieceCount === undefined) {
    return;
  }
  const pieces = Number(row.pieceCount);
  const unitSize =
    row.unitSize === null || row.unitSize === undefined
      ? null
      : Number(row.unitSize);
  const weight =
    row.approxWeight === null || row.approxWeight === undefined
      ? null
      : Number(row.approxWeight);
  const pack =
    row.packCount === null || row.packCount === undefined
      ? null
      : Number(row.packCount);
  let broken: string | null = null;
  if (
    !Number.isInteger(pieces) ||
    pieces < PIECE_COUNT_MIN ||
    pieces > PIECE_COUNT_MAX
  ) {
    broken =
      `A piece count is a whole number from ${PIECE_COUNT_MIN} to ` +
      `${PIECE_COUNT_MAX}, and ${row.pieceCount} is not.`;
  } else if (unitSize === null || weight !== null) {
    broken =
      'Only a product with a fixed size holds a piece count: no product ' +
      'sold by the kilo, and no piece with an approximate weight. Send a ' +
      'null piece count with an edit that clears the size.';
  } else if (
    row.defaultUnit !== UnitOfMeasure.GRAM &&
    row.defaultUnit !== UnitOfMeasure.MILLILITER
  ) {
    broken =
      `A piece count sits beside a size in ${UnitOfMeasure.GRAM} or ` +
      `${UnitOfMeasure.MILLILITER}, and a ${row.defaultUnit} size is ` +
      'already a count. Send a null piece count with an edit that changes ' +
      'the unit.';
  } else if (pack !== null && pieces <= pack) {
    broken =
      `A piece count is above the pack count, and ${pieces} is not above ` +
      `${pack}: a count equal to it says each unit is one piece, which the ` +
      'pack count already says. Send a null piece count, or a higher one.';
  }
  if (broken === null) {
    return;
  }
  throw new ItemPieceCountNotAllowedException(broken, {
    details: {
      ...where,
      [ITEM_PIECE_COUNT_DETAIL]: row.pieceCount,
      [ITEM_PACK_COUNT_DETAIL]: pack,
      [ITEM_UNIT_SIZE_DETAIL]: unitSize,
      defaultUnit: row.defaultUnit,
    },
  });
}

/**
 * The weight columns of a new product (plan 0244, section 3.1). A weight
 * names its writer, `ADMIN` unless the request states `SOURCE`, and no
 * weight names none, so the check `item_approx_weight_has_a_writer` always
 * holds. Only a service may state `SOURCE`.
 */
function approxWeightOf(
  input: Pick<CreateItemInput, 'approxWeight' | 'approxWeightSetBy'>,
  actor: CatalogActor
): Pick<Item, 'approxWeight' | 'approxWeightSetBy'> {
  requireSourceWeightFromService(input.approxWeightSetBy, actor);
  const approxWeight = input.approxWeight ?? null;
  return {
    approxWeight,
    approxWeightSetBy:
      approxWeight === null
        ? null
        : input.approxWeightSetBy === 'SOURCE'
          ? 'SOURCE'
          : 'ADMIN',
  };
}

/**
 * Refuse a weight stated as a run's by a caller that is not a service (plan
 * 0244, section 7). `SOURCE` is the weight the next run may move, so a
 * person who could state it could type a weight that does not stick. The
 * gate is the one every write passes ({@link PlatformAdminService}): a
 * configured `SERVICE_ACTOR_IDS` id is a service, a verified operator token
 * is a person. Refused whatever the weight, because the field says who
 * writes and a person is never a run.
 */
function requireSourceWeightFromService(
  setBy: ApproxWeightSetBy | undefined,
  actor: CatalogActor
): void {
  if (setBy === 'SOURCE' && actor.kind !== 'service') {
    throw new ForbiddenException(
      'approxWeightSetBy SOURCE is sent by a service, not by an operator. A ' +
        "person's weight is written as ADMIN: leave the field out."
    );
  }
}

/**
 * Refuse a `SOURCE` weight over a product whose weight a person wrote (plan
 * 0244, D2: a run never overwrites a person). `item.setApproxWeights` skips
 * such a product and counts it; an update names one product, so it is
 * refused, as a person who states `SOURCE` is. A person hands the weight back
 * to the source by sending `approxWeight: null` first. `row` is the product
 * before the edit.
 */
export function requireNoSourceOverAdmin(
  input: Pick<UpdateItemInput, 'approxWeight' | 'approxWeightSetBy'>,
  row: Pick<Item, 'id' | 'approxWeightSetBy'>
): void {
  if (
    input.approxWeight !== undefined &&
    input.approxWeightSetBy === 'SOURCE' &&
    row.approxWeightSetBy === 'ADMIN'
  ) {
    throw new ForbiddenException(
      `Item ${row.id} holds a weight a person wrote, which a SOURCE write ` +
        'never replaces. A person sends approxWeight: null to hand it back.'
    );
  }
}

/**
 * The queue row a product was created for, as the `after` of its `CREATE`
 * audit row holds it (plan 0244, section 7.4), or nothing.
 */
function createdFromAudit(input: Pick<CreateItemInput, 'createdFromEntry'>): {
  createdFromEntry?: string;
} {
  const entry = input.createdFromEntry?.trim();
  return entry ? { createdFromEntry: entry } : {};
}

/** A trimmed string, or null for an absent or blank one. */
function trimmedOrNull(value: string | null | undefined): string | null {
  const text = value?.trim();
  return text ? text : null;
}

/**
 * A product's barcodes in the order a view lists them (plan 0185): the first
 * barcode, then the rest, oldest first.
 *
 * `held` is the product's rows of `item_eans`. `items.ean` leads when it is
 * one of them, which it always is unless it is an old in-store or invalid
 * code. Such a code is in no row, so it is not in the list either.
 */
function orderedEans(first: string | null, held: readonly string[]): string[] {
  return first !== null && held.includes(first)
    ? [first, ...held.filter((ean) => ean !== first)]
    : [...held];
}

/** The barcodes of a product that was just created: its first one, or none. */
function firstEanOf(row: Pick<Item, 'ean'>): string[] {
  return row.ean ? [row.ean] : [];
}

/**
 * Whether the product aliased `i` carries the barcode `placeholder` names, as
 * its first barcode or as any other (plan 0185).
 *
 * The scalar subquery runs once for the statement and is one primary key
 * lookup. It answers NULL when no product holds the barcode, so the whole test
 * is NULL for every row whose own `ean` does not match, which the ranked
 * branch's `NULLS LAST` already expects.
 */
function barcodeMatchSql(placeholder: string): string {
  return `(i."ean" = ${placeholder} OR i."id" = (
          SELECT ie."itemId" FROM "item_eans" ie WHERE ie."ean" = ${placeholder}
        ))`;
}

/** The refusal of a barcode another product holds (plan 0185). */
function eanHeld(ean: string, heldBy: string): ItemEanHeldException {
  return new ItemEanHeldException(
    `Product ${heldBy} already holds the barcode ${ean}. A barcode names ` +
      'one product, so take it off that product first.',
    { details: { [ITEM_EAN_DETAIL]: ean, [ITEM_EAN_HOLDER_DETAIL]: heldBy } }
  );
}

const PG_UNIQUE_VIOLATION = '23505';
const PG_FOREIGN_KEY_VIOLATION = '23503';

/**
 * What a duplicate barcode means, in the words of the write that met it.
 *
 * Three sentences and not one, because what the operator can do about it
 * differs: a batch landed nothing at all, a create landed nothing, and an edit
 * left the product as it was. A single message would have to leave out which.
 */
function eanTakenInBatch(ean: string | null): string {
  // The barcode, because "one of these products" in a file of a thousand
  // leaves the operator to find which (plan 0158).
  const which = ean
    ? `A product of this batch carries EAN ${ean}, which the catalog ` +
      'already holds'
    : 'One of these products carries an EAN the catalog already holds';
  return (
    `${which}, so none of them were created. Bind that row onto the ` +
    'product that has the barcode instead of creating a second one.'
  );
}

/**
 * The barcode a unique violation on `uq_items_ean` names. Postgres writes it
 * into the error's detail as `Key (ean)=(8480000123456) already exists.`
 */
function takenEanOf(error: unknown): string | null {
  const detail = (error as { driverError?: { detail?: unknown } })?.driverError
    ?.detail;
  if (typeof detail !== 'string') {
    return null;
  }
  return /\(ean\)=\(([^)]+)\)/.exec(detail)?.[1] ?? null;
}

const EAN_TAKEN_ON_CREATE =
  'The catalog already holds a product with this EAN, so nothing was ' +
  'created. Bind onto the product that has the barcode instead of creating ' +
  'a second one.';

const EAN_TAKEN_ON_UPDATE =
  'Another product in the catalog already holds this EAN, so nothing was ' +
  'changed. A barcode names one product, so take it off that product first.';

const EAN_TAKEN_IN_UPDATE_BATCH =
  'One of these edits types an EAN another product already holds, so none ' +
  'of them were applied. A barcode names one product, so take it off that ' +
  'product first.';

/**
 * The one way writing a product fails that an operator can act on.
 *
 * EAN is unique when present, so a product the catalog already holds under the
 * same barcode refuses the write, and in a batch takes every other row with it.
 * The driver message names a constraint; this names the thing to do about it.
 *
 * **Every write that can reach `uq_items_ean` goes through here.** Unguarded,
 * the `QueryFailedError` reaches `GlobalExceptionFilter` as an unclassified
 * error and the operator is told 500 "Something went wrong on our side" for a
 * barcode they can see and fix. `create` and `update` were unguarded until the
 * curation toolchain met the 500 fifteen times in one run.
 */
function asEanConflict(error: unknown, message: string): unknown {
  if (
    error instanceof QueryFailedError &&
    (error as { driverError?: { code?: string } }).driverError?.code ===
      PG_UNIQUE_VIOLATION
  ) {
    return new ConflictException(message);
  }
  return error;
}

/**
 * Whether an edit moved a field the comparison pair is derived from (plan
 * 0245, section 3). Numerics are compared as numbers, because a row read back
 * holds them as text.
 */
function sizeMoved(before: Item, after: Item): boolean {
  const num = (value: number | string | null | undefined) =>
    value === null || value === undefined ? null : Number(value);
  return (
    num(before.unitSize) !== num(after.unitSize) ||
    before.defaultUnit !== after.defaultUnit ||
    num(before.packCount) !== num(after.packCount) ||
    num(before.approxWeight) !== num(after.approxWeight)
  );
}

/**
 * The one definition of "the best offer" for one product (plan 0157), applied
 * to a query over `supermarket_items` aliased `si`.
 *
 * **A row with a till price first, before any other key.** A leaflet row can
 * carry a unit price and no price, on purpose (plan 0081): a per kilo tile or
 * a conditional promotion is information, and it is not an offer anybody can
 * pay. Then the price, then the comparable figure (plan 0245) for two rows at
 * one price, then the
 * scope id, so that two equal rows cannot swap places between the search read
 * and the basket read of the same product.
 */
function orderOffers(
  query: SelectQueryBuilder<SupermarketItem>
): SelectQueryBuilder<SupermarketItem> {
  return query
    .orderBy('si."itemId"', 'ASC')
    .addOrderBy('si."price" IS NULL', 'ASC')
    .addOrderBy('si."price"', 'ASC', 'NULLS LAST')
    .addOrderBy('si."comparablePrice"', 'ASC', 'NULLS LAST')
    .addOrderBy('si."priceScopeId"', 'ASC');
}

/**
 * {@link orderOffers} with the comparable figure before the price, for the
 * listing ordered by unit price and for nothing else (plan 0196, section 1;
 * plan 0245, section 4). The rows of one product share its basis, so no
 * block is needed.
 *
 * A row with a till price still comes first, so the first row of a product
 * is the one whose comparable figure is the `min` that placed the product in
 * the page: both read the rows that are available and have a price. A
 * product whose priced rows have no figure gets its cheapest row, as under
 * every other order.
 */
function orderOffersByUnitPrice(
  query: SelectQueryBuilder<SupermarketItem>
): SelectQueryBuilder<SupermarketItem> {
  return query
    .orderBy('si."itemId"', 'ASC')
    .addOrderBy('si."price" IS NULL', 'ASC')
    .addOrderBy('si."comparablePrice"', 'ASC', 'NULLS LAST')
    .addOrderBy('si."price"', 'ASC', 'NULLS LAST')
    .addOrderBy('si."priceScopeId"', 'ASC');
}

/**
 * The entry of one product's offers that {@link orderOffersByUnitPrice} puts
 * first, for a read that already holds every offer (`offers: 'all'`). The
 * same keys in the same order, so the two ways of reading a page agree.
 */
function lowestUnitPriceOffer(
  offers: readonly ItemOfferView[]
): ItemOfferView | undefined {
  const nullsLast = (a: number | null, b: number | null): number =>
    a === null ? (b === null ? 0 : 1) : b === null ? -1 : a - b;
  return [...offers].sort(
    (a, b) =>
      Number(a.price === null) - Number(b.price === null) ||
      nullsLast(a.comparablePrice, b.comparablePrice) ||
      nullsLast(a.price, b.price) ||
      (a.priceScopeId < b.priceScopeId
        ? -1
        : a.priceScopeId > b.priceScopeId
          ? 1
          : 0)
  )[0];
}

/**
 * The offer columns a raw query aliases with an `offer` prefix, as Postgres
 * hands them back: numerics as strings.
 */
interface RawOfferColumns {
  offerPrice: string | null;
  offerCurrency: string | null;
  offerUnitPrice: string | null;
  offerUnitPriceLabel: string | null;
  offerObservedAt: string | Date | null;
  offerSourceKind: SupermarketItem['priceSourceKind'];
  offerCopiedFromScopeId: string | null;
  offerStale: boolean | null;
  /** Plan 0220, section 15.2. Absent on a query that does not select it. */
  offerOutOfStockAt?: string | Date | null;
  /** Plan 0245. Absent on a query that does not select it. */
  offerComparablePrice?: string | null;
  offerComparableBasis?: SupermarketItem['comparableBasis'];
}

/**
 * One offer out of a raw query's `offer` columns, for `item`, whose unit and
 * weight give the piece price (plan 0244).
 */
function rawOfferView(
  item: Item,
  priceScopeId: string,
  row: RawOfferColumns
): ItemOfferView {
  const price = row.offerPrice === null ? null : Number(row.offerPrice);
  return {
    itemId: item.id,
    priceScopeId,
    price,
    currency: row.offerCurrency,
    unitPrice: row.offerUnitPrice === null ? null : Number(row.offerUnitPrice),
    unitPriceLabel: row.offerUnitPriceLabel,
    unitBasis: unitBasisOf(row.offerUnitPriceLabel),
    ...rawComparablePair(row),
    observedAt: row.offerObservedAt
      ? new Date(row.offerObservedAt).toISOString()
      : null,
    sourceKind: row.offerSourceKind ?? null,
    priceCopiedFromScopeId: row.offerCopiedFromScopeId ?? null,
    stale: row.offerStale ?? false,
    outOfStockAt: row.offerOutOfStockAt
      ? new Date(row.offerOutOfStockAt).toISOString()
      : null,
    piecePrice: piecePriceOf(item, price),
  };
}

/** The comparison pair of a raw offer (plan 0245), both halves or neither. */
function rawComparablePair(row: RawOfferColumns): {
  comparablePrice: number | null;
  comparableBasis: SupermarketItem['comparableBasis'];
} {
  const value = row.offerComparablePrice ?? null;
  const basis = row.offerComparableBasis ?? null;
  return value === null || basis === null
    ? { comparablePrice: null, comparableBasis: null }
    : { comparablePrice: Number(value), comparableBasis: basis };
}

/** One member of a group, ranked for the card's reveal (plan 0161). */
interface RankedMemberRow extends RawOfferColumns {
  itemId: string;
  productGroupId: string;
  offerScopeId: string | null;
}

/** One row of the ranked group query, before it becomes a view. */
interface RankedGroupRow {
  id: string;
  name: ProductGroup['name'];
  slug: string;
  referenceUnit: ProductGroup['referenceUnit'];
  synonyms: ProductGroup['synonyms'];
  offerItemId: string | null;
  offerScopeId: string | null;
  offerPrice: string | null;
  offerCurrency: string | null;
  offerUnitPrice: string | null;
  offerUnitPriceLabel: string | null;
  offerObservedAt: string | null;
  offerSourceKind: SupermarketItem['priceSourceKind'];
  offerCopiedFromScopeId: string | null;
  offerStale: boolean | null;
  offerComparablePrice?: string | null;
  offerComparableBasis?: SupermarketItem['comparableBasis'];
}
