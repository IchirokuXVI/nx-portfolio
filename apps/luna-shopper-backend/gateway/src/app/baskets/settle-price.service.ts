import { Injectable, Logger } from '@nestjs/common';
import {
  ITEM_PATTERNS,
  SUPERMARKET_LOCATION_PATTERNS,
  estimateIn,
  lineAmountOf,
  packBridgeOf,
  productKindOf,
  type BasketLineEstimate,
  type BasketLinePaid,
  type BasketScopePrice,
  type CatalogScopeView,
  type GetItemsRequest,
  type GetItemsResult,
  type ItemOfferView,
  type ItemSnapshot,
  type ItemView,
  type LineUnit,
  type PieceEstimate,
  type SettlePick,
  type SettlementPaid,
  type ShopAvailabilityRequest,
  type ShopAvailabilityView,
} from '@portfolio/luna-shopper/contracts';
import { ValidationException } from '@portfolio/luna-shopper/platform';
import { ScopeResolutionService } from '../catalog/scope-resolution.service';
import { NatsClient } from '../messaging/nats-client';
import { atShopOf, quotedScopeOf } from './basket-shop';

/**
 * Everything this service is allowed to spend, in milliseconds (plan 0143,
 * section 4.5).
 *
 * It is one budget for the whole lookup rather than one per round trip, because
 * what must not happen is a settle held up, and a settle does not care which of
 * three calls was slow. Nest's NATS client has **no timeout of its own** and
 * waits for ever, so this is a `Promise.race` against a timer and not a client
 * option.
 */
export const SETTLE_PRICE_BUDGET_MS = 750;

/** Nothing resolved, so the owner has no scope to find a cheapest price in. */
const NO_SCOPES: CatalogScopeView = {
  priceScopeIds: [],
  scopes: [],
  coverage: [],
  approximate: false,
  profileId: null,
  explicit: false,
};

/**
 * The product a settle is priced and named for (plan 0151; plan 0202).
 *
 * What the caller named, when it named one. Otherwise core's answer in `pick`,
 * which is the product core will record, so the price, the name and the
 * settlement are about the same thing. The gateway never works that answer out
 * itself: core owns the rule.
 *
 * **Several products and none named is no product, and never a refusal.** The
 * settle then records none, so there is nothing to price. Until plan 0202 that
 * case was refused when the caller also named a scope, on the ground that a
 * scope says the caller saw a price for one product. No caller's scope is read
 * any more, so nothing says that. A basket never reaches the case at all since
 * plan 0201: its lines agree on one product or record none.
 */
export function pricedItemId(
  named: string | undefined,
  pick: SettlePick | undefined
): string | undefined {
  if (named !== undefined) {
    return named;
  }
  if (pick === undefined || pick.optionCount > 1) {
    return undefined;
  }
  return pick.pickedItemId ?? undefined;
}

/** What the gateway needs in order to price one settle. */
export interface SettlePriceInput {
  /** Whose scopes. The basket's owner, or the caller on the list page. */
  userId: string;
  /** The profile the basket is priced with. Undefined on the list page. */
  profileId: string | undefined;
  itemId: string | undefined;
  /**
   * The settle's shop: the basket's own when it has one, else the one the
   * client named (plan 0163, section 5). A shop outside the owner's profile is
   * priced like one inside it.
   */
  supermarketLocationId: string | undefined;
  /** Plan 0136's one condition for serving `locations` to this reader. */
  servedLocations: boolean;
  /**
   * What the settle counts in, the line's (plan 0246 M7). The price recorded
   * is the price of one of it: a piece or pack, or a kilo or litre. Absent is
   * `UNIT`.
   */
  unit?: LineUnit;
  /**
   * What each line being settled says one piece weighs or holds, as core
   * answered it (plan 0299, section 4). The price of one piece of a product
   * sold by the kilo is read with it, so lines that state different numbers
   * record different prices (F7). Absent or empty is no estimate.
   */
  lineEstimates?: readonly BasketLineEstimate[];
}

/** What one settle records beyond what the client said (plan 0202). */
export interface SettleChoice {
  /** The price and where it was read, or null when nothing was chosen. */
  paid: SettlementPaid | null;
  /**
   * The price each line records, when their estimates of one piece make them
   * differ (plan 0299 F7). {@link paid} is null beside it.
   */
  paidByLine?: BasketLinePaid[];
  /** What the product is called, or null when catalog did not say. */
  itemSnapshot: ItemSnapshot | null;
  /**
   * True when a product was asked for and catalog gave no answer about it:
   * the budget ran out, or the read of the product failed (plan 0273,
   * amended on 2026-11-22). Absent when catalog answered, and when nothing
   * was asked. A settle reads it as nothing known; a buy that must make a
   * line reads it as "try again", since a name is what it needs.
   */
  unanswered?: true;
  /**
   * True when {@link paid} is the price of something that comes whole, a pack
   * or a piece on a weighed line, so the settle rounds its quantity up to whole
   * `paidFor` (plan 0259 M4; {@link settleQuantityOf}). Absent otherwise.
   */
  whole?: true;
}

/** Nothing known, which is an ordinary settle. */
const NOTHING: SettleChoice = { paid: null, itemSnapshot: null };

/** Catalog was asked about the product and gave no answer. */
const UNANSWERED: SettleChoice = { ...NOTHING, unanswered: true };

/** What {@link SettlePriceService.productAt} answers when catalog did not. */
const NO_ANSWER = Symbol('no answer');

/** What a change of product needs priced (plan 0202, section 3). */
export interface RewritePriceInput extends SettlePriceInput {
  itemId: string;
  /** The scopes the buys of the trip were priced at, as core answered them. */
  priceScopeIds: readonly string[];
  /** At least one of those buys recorded no scope. */
  unscoped: boolean;
}

/** What a change of product hands core beside the product. */
export interface RewriteChoice extends SettleChoice {
  /** What one unit of the product costs at each scope that prices it. */
  prices: BasketScopePrice[];
}

/** No buy to rewrite, or a catalog that did not answer. */
const NOTHING_TO_REWRITE: RewriteChoice = { ...NOTHING, prices: [] };

/**
 * What a settle cost and what its product was called, read by the gateway and
 * never sent by a client (plan 0143, section 4.2; plan 0202, sections 1 and 2).
 *
 * ## Why the gateway reads it
 *
 * The actor at the shelf can be a guest, and a guest writing money into a
 * household's history is exactly the write plan 0130 section 5 exists to
 * refuse. So the client names a **shop or none**, and this chooses the
 * **price**, as the basket's owner. "The scope is the run's and never the
 * reader's."
 *
 * ## The price it chooses (plan 0202, section 2)
 *
 * - **With a shop**: the price at the quoted scope of that shop, which is the
 *   price the basket shows there. The settle records that scope, the shop and
 *   its chain. A shop that has no price for the product records nothing, as
 *   before that plan: a shop is never stored without the scope a price was read
 *   at.
 * - **With no shop**: the cheapest offer across the owner's resolved scopes.
 *   The settle records that price and its scope, and **no shop and no chain**.
 *   The scope of the cheapest price is not where the person stood.
 *
 * Until plan 0202 the client sent the scope of the price it had drawn, and a
 * client that drew none recorded none. The scope a client sends is no longer
 * read.
 *
 * ## The name
 *
 * The same catalog read answers what the product is called. It is handed to
 * core beside the price, and it is there also when the product has no price
 * anywhere.
 *
 * ## It never fails a settle, and never delays one past its budget
 *
 * Every way of not knowing ends in nulls and a settlement that was written. No
 * read here throws or returns a rejected promise, and no path can outlast
 * {@link SETTLE_PRICE_BUDGET_MS}. The one refusal is {@link refuseUnknownItem},
 * which is about the product and not its price.
 *
 * Slowness is logged at `debug` and never at `warn`. A slow catalog is
 * catalog's alarm to raise, and a settle that quietly recorded no price is
 * working exactly as designed.
 */
@Injectable()
export class SettlePriceService {
  private readonly log = new Logger(SettlePriceService.name);

  constructor(
    private readonly nats: NatsClient,
    private readonly scopes: ScopeResolutionService
  ) {}

  /**
   * The price and the name one settle records.
   *
   * With no product there is nothing to price and nothing to name, so catalog
   * is not asked: that is a free text line, and a line with several products
   * of which the caller named none.
   */
  async choose(input: SettlePriceInput): Promise<SettleChoice> {
    const { itemId } = input;
    if (!itemId) {
      return NOTHING;
    }
    const timer = new Budget(SETTLE_PRICE_BUDGET_MS);
    try {
      return await timer.race(this.lookup({ ...input, itemId }), () => {
        this.log.debug(
          `Settle price lookup gave up after ${SETTLE_PRICE_BUDGET_MS}ms`
        );
        // The lookup that lost the race is left to finish and its result is
        // dropped. The buy is written with no price and no name.
        return UNANSWERED;
      });
    } finally {
      timer.stop();
    }
  }

  /**
   * What a change of product records on the buys it rewrites (plan 0202,
   * section 3).
   *
   * A rewritten buy keeps the place of the buy it replaces, so the product is
   * priced at each scope those buys recorded: one catalog read for all of
   * them. A buy that recorded no scope is priced as a settle is, by
   * {@link choose}'s own rule, at the basket's shop or at the cheapest.
   *
   * With no buy to rewrite catalog is not asked. One budget covers everything,
   * and a catalog that does not answer inside it rewrites the buys with no
   * price and no name: the product of a buy is still corrected.
   */
  async chooseForRewrite(input: RewritePriceInput): Promise<RewriteChoice> {
    const scopes = [...new Set(input.priceScopeIds)];
    if (scopes.length === 0 && !input.unscoped) {
      return NOTHING_TO_REWRITE;
    }
    const timer = new Budget(SETTLE_PRICE_BUDGET_MS);
    try {
      return await timer.race(this.lookupForRewrite(input, scopes), () => {
        this.log.debug(
          `Rewrite price lookup gave up after ${SETTLE_PRICE_BUDGET_MS}ms`
        );
        return NOTHING_TO_REWRITE;
      });
    } finally {
      timer.stop();
    }
  }

  /**
   * Refuse a settle whose `itemId` catalog does not know (plan 0201, section
   * 4, and point 3 of its review).
   *
   * The product of a settle can be one that is on none of its lines, so core
   * cannot check the id, and catalog is the one service that can. This is the
   * one method here that throws, and it throws for one answer alone:
   * **catalog answered, and the product is not in the answer.** That is a
   * `validation_failed` on `itemId`.
   *
   * A catalog that fails, or that does not answer inside {@link
   * SETTLE_PRICE_BUDGET_MS}, refuses nothing and the settle proceeds. Unknown
   * and slow must not look the same: somebody at a shelf with a slow catalog
   * still bought the thing.
   *
   * The change of product of plan 0202 asks the same question of its `itemId`,
   * with the same answer.
   *
   * No scopes are asked for, so catalog reads no price for it.
   */
  async refuseUnknownItem(itemId: string): Promise<void> {
    const timer = new Budget(SETTLE_PRICE_BUDGET_MS);
    let known: boolean | null;
    try {
      known = await timer.race(this.knows(itemId), () => {
        this.log.debug(
          `Settle product check gave up after ${SETTLE_PRICE_BUDGET_MS}ms`
        );
        return null;
      });
    } finally {
      timer.stop();
    }
    if (known === false) {
      throw new ValidationException('itemId names no product', {
        messageArgs: { field: 'itemId' },
      });
    }
  }

  /** Whether catalog names this product, or null when it could not say. */
  private async knows(itemId: string): Promise<boolean | null> {
    const req: GetItemsRequest = { ids: [itemId] };
    try {
      const found = await this.nats.send<GetItemsResult>(
        ITEM_PATTERNS.getMany,
        req
      );
      return found.items.some((item) => item.id === itemId);
    } catch {
      return null;
    }
  }

  /** {@link choose}'s lookup, under its budget. */
  private lookup(
    input: SettlePriceInput & { itemId: string }
  ): Promise<SettleChoice> {
    return input.supermarketLocationId
      ? this.lookupAtShop(input)
      : this.lookupCheapest(input);
  }

  /**
   * A buy at a shop: the price the basket shows there.
   *
   * The shop is read first, because its quoted scope is what the product is
   * priced at. {@link atShopOf} is the rule of the basket read, so the price a
   * settle records is the price the row drew.
   *
   * A shop catalog cannot name, a reader who is not served shops, and a shop
   * that has no price for the product all record **no price and no shop**.
   * The cheapest price of the owner's scopes is not used in its place: it is
   * not the price of that shop (plan 0201, decision 21, for the same reason).
   * The name of the product is still read.
   */
  private async lookupAtShop(
    input: SettlePriceInput & { itemId: string }
  ): Promise<SettleChoice> {
    const shop = await this.shopOf(input);
    const quoted = shop === null ? null : quotedScopeOf(shop);
    const product = await this.productAt(
      input.itemId,
      quoted === null ? [] : [quoted],
      'all'
    );
    if (product === NO_ANSWER) {
      return UNANSWERED;
    }
    if (!product) {
      return NOTHING;
    }
    const itemSnapshot = snapshotOf(product);
    const at = shop === null ? null : atShopOf(product, shop);
    // What one of the settle's unit cost at that scope (plan 0244, section
    // 4; plan 0246 M7): the piece price of a kilo piece counted, the price of
    // a kilo of anything weighed, and the price of anything else.
    const choice =
      shop === null ||
      at === null ||
      at.priceScopeId === null ||
      at.currency === null
        ? { paid: null }
        : recorded(
            paidOnLines(product, offerAtScope(product, at.priceScopeId), input),
            {
              priceScopeId: at.priceScopeId,
              supermarketLocationId: shop.location.id,
              supermarketId: shop.supermarket.id,
              pricePaidCurrency: at.currency,
            }
          );
    if (choice.paid === null && choice.paidByLine === undefined) {
      this.log.debug(
        'Settle shop not recorded: no price for the product there'
      );
    }
    return { ...choice, itemSnapshot };
  }

  /**
   * A buy with no shop: the cheapest offer across the owner's scopes (plan
   * 0202, section 2).
   *
   * `offers: 'best'` is catalog's own answer to "the cheapest across these
   * scopes", so no price is compared here. **A `stale` offer is recorded**: it
   * is the number the screen showed, and the column records what was paid as
   * far as anybody knew at the shelf.
   *
   * The shop and the chain are null. A buy with no shop names no place, so it
   * counts for no chain in "usual" (plan 0165).
   */
  private async lookupCheapest(
    input: SettlePriceInput & { itemId: string }
  ): Promise<SettleChoice> {
    const resolved = await this.resolvedScopes(input);
    const product = await this.productAt(
      input.itemId,
      resolved.priceScopeIds,
      'best'
    );
    if (product === NO_ANSWER) {
      return UNANSWERED;
    }
    if (!product) {
      return NOTHING;
    }
    const best = product.bestOffer ?? null;
    // The price of one of the unit, as at a shop (plan 0244, section 4; plan
    // 0246 M7). The cheapest offer is still catalog's, chosen by the price of
    // a kilo.
    return {
      ...(best && best.currency !== null
        ? recorded(paidOnLines(product, best, input), {
            priceScopeId: best.priceScopeId,
            supermarketLocationId: null,
            supermarketId: null,
            pricePaidCurrency: best.currency,
          })
        : { paid: null }),
      itemSnapshot: snapshotOf(product),
    };
  }

  /** {@link chooseForRewrite}'s lookup, under its budget. */
  private async lookupForRewrite(
    input: RewritePriceInput,
    scopes: readonly string[]
  ): Promise<RewriteChoice> {
    // Beside each other, because neither needs the other.
    const [read, unscoped] = await Promise.all([
      scopes.length > 0 ? this.productAt(input.itemId, scopes, 'all') : null,
      input.unscoped ? this.lookup(input) : null,
    ]);
    // A rewrite reads no answer as nothing known, as it always has.
    const product = read === NO_ANSWER ? null : read;
    const asked = new Set(scopes);
    const prices: BasketScopePrice[] = [];
    for (const offer of product?.offers ?? []) {
      if (!product || !asked.has(offer.priceScopeId) || !offer.currency) {
        continue;
      }
      // A rewritten buy records the price of one of its unit too (plan 0244;
      // plan 0246 M7), and the one of its own line when the lines differ
      // (plan 0299 F7).
      const on = paidOnLines(product, offer, input);
      const lines =
        'one' in on ? [{ lineId: undefined, one: on.one }] : on.lines;
      for (const { lineId, one } of lines) {
        if (one !== null) {
          prices.push({
            priceScopeId: offer.priceScopeId,
            ...(lineId === undefined ? {} : { lineId }),
            pricePaidCents: Math.round(one.price * 100),
            paidFor: one.paidFor,
            pricePaidCurrency: offer.currency,
            estimated: one.estimated,
          });
        }
      }
    }
    return {
      prices,
      paid: unscoped?.paid ?? null,
      ...(unscoped?.paidByLine ? { paidByLine: unscoped.paidByLine } : {}),
      itemSnapshot: product
        ? snapshotOf(product)
        : (unscoped?.itemSnapshot ?? null),
    };
  }

  /**
   * The scopes this basket is priced at, as its **owner**.
   *
   * `describe` and not `forRead`, which is the same cached pair of round trips:
   * it is the call the basket read makes, so a settle a moment after a read
   * costs a Redis hit rather than two NATS calls.
   */
  private async resolvedScopes(
    input: SettlePriceInput
  ): Promise<CatalogScopeView> {
    try {
      return await this.scopes.describe(input.userId, {
        profileId: input.profileId,
      });
    } catch {
      // A profile emptied or deleted since, or a catalog that did not answer.
      // No scope resolves, so no price is found and the name still is.
      return NO_SCOPES;
    }
  }

  /**
   * One product, priced at these scopes, null when catalog answered and does
   * not know it, or {@link NO_ANSWER} when the read failed.
   *
   * With no scope the product is read with no price: the read is then for its
   * name alone.
   */
  private async productAt(
    itemId: string,
    priceScopeIds: readonly string[],
    offers: 'best' | 'all'
  ): Promise<ItemView | null | typeof NO_ANSWER> {
    const req: GetItemsRequest = {
      ids: [itemId],
      ...(priceScopeIds.length > 0
        ? { priceScopeIds: [...priceScopeIds], offers }
        : {}),
    };
    try {
      const found = await this.nats.send<GetItemsResult>(
        ITEM_PATTERNS.getMany,
        req
      );
      return found.items.find((item) => item.id === itemId) ?? null;
    } catch {
      return NO_ANSWER;
    }
  }

  /**
   * The settle's shop, with its scope stack and its chain, or null.
   *
   * A reader who is not served shops never records one, because what they may
   * not be told they may not write into a household's history either, so
   * catalog is not asked. Since plan 0163 that is nobody on a basket, and the
   * list page is always its own caller's.
   *
   * **It never throws.** A shop catalog cannot answer for is a shop the settle
   * does not record, and the settle still stands.
   */
  private async shopOf(
    input: SettlePriceInput
  ): Promise<ShopAvailabilityView | null> {
    if (!input.supermarketLocationId || !input.servedLocations) {
      return null;
    }
    const req: ShopAvailabilityRequest = {
      supermarketLocationId: input.supermarketLocationId,
    };
    try {
      return await this.nats.send<ShopAvailabilityView>(
        SUPERMARKET_LOCATION_PATTERNS.shopAvailability,
        req
      );
    } catch {
      return null;
    }
  }
}

/**
 * What a product is called, as a buy copies it (plan 0202, section 1).
 *
 * Six fields of the view, under the names the view uses, and the whole
 * localized name: a buy has no reader yet, and whoever reads the history later
 * chooses the locale. Nothing else of the product is copied. `approxWeight`
 * (plan 0244, section 4) keeps the weight of the piece on the buy after the
 * product moves.
 */
export function snapshotOf(product: ItemView): ItemSnapshot {
  return {
    name: { ...product.name },
    brand: product.brand ?? null,
    unitSize: product.unitSize ?? null,
    packCount: product.packCount ?? null,
    defaultUnit: product.defaultUnit,
    approxWeight: product.approxWeight ?? null,
  };
}

/**
 * What a settle records as paid under this offer (plan 0259, section 2.1):
 * the price of one, in currency units; `paidFor`, the base units of the
 * settle's unit that one buys; `whole`, whether that one comes whole, so the
 * quantity is rounded up to it ({@link wholeQuantityOf}); and `estimated`,
 * whether the price of one is itself an estimate. Null when nothing can be
 * recorded.
 *
 * - `UNIT`: one piece or pack, `paidFor` 1, never whole. A kilo piece records
 *   its `piecePrice` and is estimated; a pack records its `price` and is
 *   exact. A product sold by the kilo or the litre records what the line says
 *   one piece weighs or holds of it, rounded to the cent and estimated, and
 *   nothing when the line says nothing or says it in the other unit (plan 0299,
 *   section 4). **The price of a kilo is never written as the price of a
 *   piece**, so a kilo piece with no piece price records nothing either.
 * - A loose product on its own unit (`GRAM` by the kilo, `MILLILITER` by the
 *   litre): the price of a kilo or a litre, `paidFor` 1000, not whole,
 *   estimated, because the scale decides.
 * - A kilo piece on a `GRAM` line: its `piecePrice`, `paidFor` its weight,
 *   whole, estimated. With no piece price it is read as loose, at the price of
 *   a kilo.
 * - A pack that serves the unit: its `price`, `paidFor` the pack's size,
 *   whole and exact, because the till charged whole packs (O3). A piece priced
 *   as one with a weight is whole too, and estimated, because the weight is
 *   approximate.
 * - A pack that says nothing in the unit, on a line that says what one holds:
 *   its `price`, `paidFor` that estimate, whole and estimated (plan 0299).
 * - Anything else: null.
 *
 * Spent is then `price × quantity / paidFor` for every row, so 1 kg of 750 g
 * packs at 1,39 €, rounded to 1500 g, reads 2,78 €: what the till charged.
 */
export function paidOf(
  product: ItemView,
  offer: ItemOfferView | null | undefined,
  unit: LineUnit,
  estimate: PieceEstimate | null = null
): PaidOne | null {
  if (!offer) {
    return null;
  }
  const sizing = {
    defaultUnit: product.defaultUnit,
    unitSize: product.unitSize ?? null,
    approxWeight: product.approxWeight ?? null,
  };
  const kind = productKindOf(sizing);
  if (unit === 'UNIT') {
    if (kind === 'KILO_PIECE') {
      return paidOne(offer.piecePrice ?? null, 1, false, true);
    }
    if (kind === 'PACK') {
      return paidOne(offer.price, 1, false, false);
    }
    // The amount of one piece, by the one rule the page draws with, so the
    // price recorded is the price shown to the cent.
    const piece = lineAmountOf(
      1,
      'UNIT',
      { kind, ...sizing },
      { price: offer.price, piecePrice: offer.piecePrice ?? null },
      estimate
    );
    return piece === null ? null : paidOne(piece.cents / 100, 1, false, true);
  }
  if (unit === 'GRAM' && kind === 'KILO_PIECE') {
    const weight = wholeAmountOf(sizing.approxWeight);
    const piecePrice = offer.piecePrice ?? null;
    if (weight !== null && piecePrice !== null) {
      return paidOne(piecePrice, weight, true, true);
    }
    return paidOne(offer.price, 1000, false, true);
  }
  if (
    (unit === 'GRAM' && kind === 'BY_THE_KILO') ||
    (unit === 'MILLILITER' && kind === 'BY_THE_LITRE')
  ) {
    return paidOne(offer.price, 1000, false, true);
  }
  if (kind === 'PACK') {
    const bridge = packBridgeOf(sizing);
    const size = bridge === null ? null : wholeAmountOf(bridge.amount);
    if (bridge !== null && bridge.unit === unit && size !== null) {
      // A sized pack is exact. A piece priced as one is served by its weight,
      // which is approximate.
      return paidOne(offer.price, size, true, sizing.unitSize === null);
    }
    const each = estimateIn(estimate, unit);
    if (each !== null) {
      return paidOne(offer.price, each, true, true);
    }
  }
  return null;
}

/** What {@link paidOf} answers. */
export interface PaidOne {
  /** The price of one, in currency units. */
  price: number;
  /** The base units of the settle's unit that one buys (plan 0259). */
  paidFor: number;
  /** Whether one comes whole, so the quantity is rounded up to it (M4). */
  whole: boolean;
  /** Whether the price of one is itself an estimate (M3). */
  estimated: boolean;
}

/**
 * What one costs on the lines of a settle: `one` for all of them, or one each
 * when their estimates of a piece make them differ (plan 0299 F7).
 */
type PaidOnLines =
  | { one: PaidOne | null }
  | { lines: { lineId: string; one: PaidOne | null }[] };

/** {@link paidOf} for every line of a settle, said once when they agree. */
function paidOnLines(
  product: ItemView,
  offer: ItemOfferView | null,
  input: Pick<SettlePriceInput, 'unit' | 'lineEstimates'>
): PaidOnLines {
  const unit = input.unit ?? 'UNIT';
  const lines = (input.lineEstimates ?? []).map((line) => ({
    lineId: line.lineId,
    one: paidOf(product, offer, unit, line.pieceEstimate),
  }));
  if (lines.length === 0) {
    return { one: paidOf(product, offer, unit) };
  }
  const [{ one: first }] = lines;
  return lines.every(({ one }) => samePaid(one, first))
    ? { one: first }
    : { lines };
}

function samePaid(a: PaidOne | null, b: PaidOne | null): boolean {
  return a === null || b === null
    ? a === b
    : a.price === b.price && a.paidFor === b.paidFor;
}

/**
 * The price half of a {@link SettleChoice}. Lines that differ record a price
 * each, and nothing is rounded to whole packs for them: they do not agree on
 * what one pack is.
 */
function recorded(
  on: PaidOnLines,
  place: Pick<
    SettlementPaid,
    | 'priceScopeId'
    | 'supermarketLocationId'
    | 'supermarketId'
    | 'pricePaidCurrency'
  >
): Pick<SettleChoice, 'paid' | 'paidByLine' | 'whole'> {
  const paid = (one: PaidOne | null): SettlementPaid | null =>
    one === null
      ? null
      : {
          ...place,
          // Catalog holds the price in currency units with two decimals
          // (`numeric(12,2)`), and this column is the minor unit.
          pricePaidCents: Math.round(one.price * 100),
          // What one price buys (plan 0259).
          paidFor: one.paidFor,
          estimated: one.estimated,
        };
  return 'one' in on
    ? {
        paid: paid(on.one),
        ...(on.one?.whole ? { whole: true as const } : {}),
      }
    : {
        paid: null,
        paidByLine: on.lines.map(({ lineId, one }) => ({
          lineId,
          paid: paid(one),
        })),
      };
}

/**
 * The whole packs a quantity needs when what served it comes whole (plan 0259
 * O2 and M4). No paid, or one that is not whole: the quantity as sent. Whole:
 * rounded up to the next multiple of `paidFor`, so a 1000 g ask of 750 g
 * packs is 1500 g. The small tolerance keeps an exact multiple from being
 * pushed one pack up by floating point.
 */
export function wholeQuantityOf(
  quantity: number,
  paid: Pick<PaidOne, 'paidFor' | 'whole'> | null | undefined
): number {
  if (!paid || !paid.whole || paid.paidFor <= 0) {
    return quantity;
  }
  return Math.ceil(quantity / paid.paidFor - 1e-9) * paid.paidFor;
}

/**
 * The quantity a settle hands core (plan 0259, section 2.2): whole packs when
 * the price chosen is of something that comes whole, and what was sent
 * otherwise. A settle with no price is not rounded: nothing says what a pack
 * is (M4).
 */
export function settleQuantityOf(
  quantity: number,
  choice: Pick<SettleChoice, 'paid' | 'whole'>
): number {
  return choice.paid && choice.whole
    ? wholeQuantityOf(quantity, { paidFor: choice.paid.paidFor, whole: true })
    : quantity;
}

/** A size or weight as a whole number of base units, or null when it has none. */
function wholeAmountOf(amount: number | null): number | null {
  if (amount === null || !Number.isFinite(amount)) {
    return null;
  }
  const whole = Math.round(amount);
  return whole > 0 ? whole : null;
}

/**
 * What one piece or pack of the product cost under this offer, as a count
 * line records it (plan 0244, section 4). {@link paidOf} with `UNIT`.
 */
export function paidPriceOf(
  product: ItemView,
  offer: ItemOfferView | null | undefined
): number | null {
  return paidOf(product, offer, 'UNIT')?.price ?? null;
}

function paidOne(
  price: number | null,
  paidFor: number,
  whole: boolean,
  estimated: boolean
): PaidOne | null {
  return price === null || !Number.isFinite(price)
    ? null
    : { price, paidFor, whole, estimated };
}

/**
 * The offer of the product at one scope, read as `atShopOf` reads it: the
 * scope's entry of `offers`, else `bestOffer` when it is that scope's.
 */
function offerAtScope(
  product: ItemView,
  priceScopeId: string
): ItemOfferView | null {
  return (
    product.offers?.find((offer) => offer.priceScopeId === priceScopeId) ??
    (product.bestOffer?.priceScopeId === priceScopeId
      ? product.bestOffer
      : null)
  );
}

/**
 * One deadline, shared by every call under it.
 *
 * A class rather than a bare `Promise.race`, so the timer is **cleared** on the
 * ordinary path. An uncleared `setTimeout` keeps the event loop alive, which
 * turns a fast settle into a process that will not exit and a test suite that
 * hangs after its last assertion.
 */
class Budget {
  private handle: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly ms: number) {}

  race<T>(work: Promise<T>, onTimeout: () => T): Promise<T> {
    return Promise.race([
      work,
      new Promise<T>((resolve) => {
        this.handle = setTimeout(() => resolve(onTimeout()), this.ms);
      }),
    ]);
  }

  stop(): void {
    if (this.handle !== undefined) {
      clearTimeout(this.handle);
      this.handle = undefined;
    }
  }
}
