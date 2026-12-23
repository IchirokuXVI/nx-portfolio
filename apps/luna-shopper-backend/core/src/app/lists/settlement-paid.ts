import {
  convertLineQuantity,
  linePaidOf,
  SettlementOutcome,
  wholeQuantityOf,
  type BasketLinePaid,
  type BuyForListOffer,
  type ItemSnapshot,
  type LineUnit,
  type PieceEstimate,
  type ProductSizing,
  type SettlementPaid,
} from '@portfolio/luna-shopper/contracts';
import { isUuid, ValidationException } from '@portfolio/luna-shopper/platform';

/** ISO 4217 as catalog stores it: three upper case letters. */
const CURRENCY_PATTERN = /^[A-Z]{3}$/;

/** The price columns a settle writes, on every row it writes. */
export interface SettlementPaidColumns {
  pricePaidCents: number | null;
  /**
   * The base units of the row's unit that one {@link pricePaidCents} buys
   * (plan 0259, section 1). The unit's default when no price is recorded.
   */
  paidFor: number;
  pricePaidCurrency: string | null;
  priceScopeId: string | null;
  supermarketLocationId: string | null;
  /** The shop's chain, set exactly when the shop is (plan 0163, section 5). */
  supermarketId: string | null;
  /**
   * Whether the price of one is itself an estimate (plan 0259 M3): a loose
   * product, or a piece the scale decides. False whenever no price is
   * recorded: there is no cost to estimate. A row adds the second half of M3
   * through {@link estimatedFor} before it is written.
   */
  estimated: boolean;
}

/**
 * What one of a unit is when nothing says otherwise (plan 0259 M6): a piece
 * for `UNIT`, a kilo or a litre for `GRAM` and `MILLILITER`. It is what a row
 * with no price stores, and what every row from before plan 0259 was given.
 */
export function defaultPaidFor(unit: LineUnit): number {
  return unit === 'UNIT' ? 1 : 1000;
}

/** Nothing was recorded, which is an ordinary settle. */
function nothingPaid(unit: LineUnit): SettlementPaidColumns {
  return {
    pricePaidCents: null,
    paidFor: defaultPaidFor(unit),
    pricePaidCurrency: null,
    priceScopeId: null,
    supermarketLocationId: null,
    supermarketId: null,
    estimated: false,
  };
}

/**
 * Whether a row of `quantity` at these columns is an estimate of what was
 * spent (plan 0259 M3 and O3): the price of one is an estimate, or the row
 * holds a part of what one price buys. No till charges a fraction of a pack,
 * so a weighed row that is not whole packs was weighed at the scale or came
 * out of a split. A `UNIT` row has `paidFor` 1 and the second half is always
 * false. A row with no price is never an estimate.
 */
export function estimatedFor(
  paid: Pick<SettlementPaidColumns, 'pricePaidCents' | 'paidFor' | 'estimated'>,
  quantity: number
): boolean {
  if (paid.pricePaidCents === null) {
    return false;
  }
  return paid.estimated || quantity % paid.paidFor !== 0;
}

/**
 * The columns a row of `quantity` writes: {@link paidColumns} with M3's second
 * half folded into `estimated` (plan 0259).
 */
export function paidColumnsFor(
  paid: SettlementPaidColumns,
  quantity: number
): SettlementPaidColumns {
  return { ...paid, estimated: estimatedFor(paid, quantity) };
}

/**
 * What the two settles write into the price columns (plan 0143, section 4.3;
 * plan 0259, section 3.1).
 *
 * **Core validates the shape and nothing else.** It never reads a price, never
 * asks catalog whether a scope is real, and never decides what a product costs:
 * the gateway did all three, as the basket's owner, before it sent the message
 * (section 4.2). The two ids are opaque here exactly as `itemId` is.
 *
 * ## `NOT_AVAILABLE` keeps the place and drops the price
 *
 * A close records the scope and the shop, because "which chain had none" is the
 * half of that outcome worth keeping, and it writes no price **even when the
 * message carried one**: the shopper bought nothing, so there is nothing that
 * was paid. `ck_line_settlements_price_bought` holds the same rule in the
 * database, so a caller that got here another way is refused rather than
 * stored.
 *
 * ## A price and its currency arrive together or not at all
 *
 * One without the other is refused rather than dropped. An amount with no
 * currency is a number, and a currency with no amount is a caller that meant
 * something this shape cannot say; both are a bug in whoever built the message,
 * and `ck_line_settlements_price` refuses them too.
 */
export function paidColumns(
  paid: SettlementPaid | undefined,
  outcome: SettlementOutcome,
  unit: LineUnit
): SettlementPaidColumns {
  if (!paid) {
    return nothingPaid(unit);
  }

  if (!isUuid(paid.priceScopeId)) {
    throw new ValidationException('priceScopeId must be a valid scope', {
      messageArgs: { field: 'priceScopeId' },
    });
  }
  if (
    paid.supermarketLocationId !== null &&
    !isUuid(paid.supermarketLocationId)
  ) {
    throw new ValidationException(
      'supermarketLocationId must be a valid shop reference',
      { messageArgs: { field: 'supermarketLocationId' } }
    );
  }
  // The chain travels with the shop and never without it (plan 0163, section
  // 5), which `ck_line_settlements_location_scope` also holds. A chain with no
  // shop is a caller that built the message wrong, so it is refused rather
  // than dropped.
  const supermarketId = paid.supermarketId ?? null;
  if (supermarketId !== null && !isUuid(supermarketId)) {
    throw new ValidationException('supermarketId must be a valid chain', {
      messageArgs: { field: 'supermarketId' },
    });
  }
  if (supermarketId !== null && paid.supermarketLocationId === null) {
    throw new ValidationException(
      'a chain is recorded with its shop or not at all',
      { messageArgs: { field: 'supermarketId' } }
    );
  }

  const hasAmount = paid.pricePaidCents !== null;
  const hasCurrency = paid.pricePaidCurrency !== null;
  if (hasAmount !== hasCurrency) {
    throw new ValidationException(
      'a price is recorded with its currency or not at all',
      { messageArgs: { field: 'pricePaidCents' } }
    );
  }
  if (
    paid.pricePaidCents !== null &&
    (!Number.isInteger(paid.pricePaidCents) || paid.pricePaidCents < 0)
  ) {
    throw new ValidationException(
      'pricePaidCents must be a whole number of minor units, and not negative',
      { messageArgs: { field: 'pricePaidCents' } }
    );
  }
  if (
    paid.pricePaidCurrency !== null &&
    !CURRENCY_PATTERN.test(paid.pricePaidCurrency)
  ) {
    throw new ValidationException(
      'pricePaidCurrency must be an ISO 4217 code',
      { messageArgs: { field: 'pricePaidCurrency' } }
    );
  }

  // What one price buys (plan 0259, section 3.1): required beside a price,
  // as its currency is, because a price that does not say what it is the
  // price of cannot say what was spent. With no price it is the unit's
  // default, whatever was sent.
  if (
    paid.pricePaidCents !== null &&
    (paid.paidFor === undefined ||
      paid.paidFor === null ||
      !Number.isInteger(paid.paidFor) ||
      paid.paidFor <= 0)
  ) {
    throw new ValidationException(
      'paidFor must be a positive whole number beside a price',
      { messageArgs: { field: 'paidFor' } }
    );
  }

  // The close case, stated after the validation rather than before it: a
  // malformed message is a bug wherever it lands, and dropping the price
  // silently first would hide it on exactly the outcome nobody looks at.
  const bought = outcome === SettlementOutcome.BOUGHT;
  if (paid.estimated !== undefined && typeof paid.estimated !== 'boolean') {
    throw new ValidationException('estimated must be a boolean', {
      messageArgs: { field: 'estimated' },
    });
  }
  const priced = bought && paid.pricePaidCents !== null;
  return {
    pricePaidCents: bought ? paid.pricePaidCents : null,
    paidFor: priced ? paid.paidFor : defaultPaidFor(unit),
    pricePaidCurrency: bought ? paid.pricePaidCurrency : null,
    priceScopeId: paid.priceScopeId,
    supermarketLocationId: paid.supermarketLocationId,
    supermarketId,
    // The price's own half of M3 (plan 0259), kept only beside a price:
    // absent reads as exact. The row's half is `estimatedFor`.
    estimated: priced && paid.estimated === true,
  };
}

/**
 * The price columns of one line of a row (plan 0299 F7).
 *
 * The lines of a row can state different estimates of one piece, and one piece
 * then costs something else on each. The gateway sends `paidByLine` in that
 * case and names every line, and a line it does not name records no price: the
 * row's `paid` is never a guess for it. Without `paidByLine`, every line gets
 * the row's `paid`.
 */
export function paidColumnsByLine(
  sent: { paid?: SettlementPaid; paidByLine?: readonly BasketLinePaid[] },
  outcome: SettlementOutcome,
  unit: LineUnit
): (lineId: string) => SettlementPaidColumns {
  if (sent.paidByLine === undefined) {
    const paid = paidColumns(sent.paid, outcome, unit);
    return () => paid;
  }
  const byLine = new Map(
    sent.paidByLine.map((line) => [
      line.lineId,
      paidColumns(line.paid ?? undefined, outcome, unit),
    ])
  );
  return (lineId) => byLine.get(lineId) ?? nothingPaid(unit);
}

/**
 * A buy said in one unit, recorded on a line that counts in another (plan
 * 0299, section 5.2), or null when nothing converts it.
 *
 * The quantity converts as an add's does. The price of a piece becomes the
 * price of what a piece weighs or holds. A weight becomes pieces rounded up,
 * and **the total stays what the till charged**: 500 g at 9,95 the kilo on
 * pieces of 300 g are two at 2,49, not two whole pieces at 2,99. Packs were
 * rounded to whole packs before, so theirs is the price of one pack.
 */
export function buyInUnit(
  buy: { quantity: number; unit: LineUnit; paid: SettlementPaidColumns },
  to: LineUnit,
  product: ProductSizing,
  estimate: PieceEstimate | null
): { quantity: number; paid: SettlementPaidColumns } | null {
  const converted = convertLineQuantity(
    buy.quantity,
    buy.unit,
    to,
    product,
    estimate
  );
  if (converted === null) {
    return null;
  }
  const quantity = Math.max(1, converted.quantity);
  const { pricePaidCents, paidFor } = buy.paid;
  if (to === buy.unit) {
    return { quantity, paid: buy.paid };
  }
  if (pricePaidCents === null) {
    return { quantity, paid: { ...buy.paid, paidFor: defaultPaidFor(to) } };
  }
  const estimated = buy.paid.estimated || converted.estimated;
  if (to === 'UNIT') {
    const total = (pricePaidCents * buy.quantity) / paidFor;
    return {
      quantity,
      paid: {
        ...buy.paid,
        pricePaidCents: Math.round(total / quantity),
        paidFor: 1,
        estimated,
      },
    };
  }
  // What converted the quantity converts one piece too.
  const piece = convertLineQuantity(1, buy.unit, to, product, estimate);
  return {
    quantity,
    paid: {
      ...buy.paid,
      paidFor: Math.max(1, piece?.quantity ?? 1),
      estimated,
    },
  };
}

/**
 * A buy recorded on the line core named for it (plan 0299, section 4), or null
 * when nothing converts it to the line's unit.
 *
 * The gateway priced it in the row's unit, before anybody knew the line. A
 * price it found converts ({@link buyInUnit}). Where it found none, `offer` is
 * what the catalog asks for the product, and the unit and the estimate of the
 * line give the price, by the rule a settle of that line is priced with.
 */
export function buyOnLine(
  buy: { quantity: number; unit: LineUnit; paid: SettlementPaidColumns },
  line: { unit: LineUnit; estimate: PieceEstimate | null },
  product: ProductSizing,
  offer: BuyForListOffer | undefined
): { quantity: number; paid: SettlementPaidColumns } | null {
  const landed = buyInUnit(buy, line.unit, product, line.estimate);
  if (landed === null || landed.paid.pricePaidCents !== null || !offer) {
    return landed;
  }
  const one = linePaidOf(
    product,
    { price: offer.price, piecePrice: offer.piecePrice },
    line.unit,
    line.estimate
  );
  if (one === null) {
    return landed;
  }
  return {
    // Whole packs, as the gateway rounds a settle it can price (plan 0259 M4).
    quantity: wholeQuantityOf(landed.quantity, one),
    paid: paidColumns(
      {
        priceScopeId: offer.priceScopeId,
        supermarketLocationId: offer.supermarketLocationId,
        supermarketId: offer.supermarketId,
        pricePaidCurrency: offer.pricePaidCurrency,
        pricePaidCents: Math.round(one.price * 100),
        paidFor: one.paidFor,
        // Pieces counted out of a weight are a guess too, as in `buyInUnit`.
        estimated:
          one.estimated || (line.unit === 'UNIT' && buy.unit !== 'UNIT'),
      },
      SettlementOutcome.BOUGHT,
      line.unit
    ),
  };
}

/**
 * What a settlement stores in `itemSnapshot` (plan 0202, section 1).
 *
 * The gateway read the product and sends what it was called. **Core checks the
 * shape and copies the six fields it knows**, as {@link paidColumns} does for
 * the price: it has no catalog client, so it cannot say whether the name is
 * right, and a field it does not know is not written into a household's
 * history.
 *
 * The sixth is `approxWeight` (plan 0244, section 4), the weight in grams of
 * the piece that was bought, so the purchase still reads "about 1.56 kg" after
 * the product moves. A gateway older than that plan sends none, and it is
 * stored as null. A buy recorded before the plan has no such key at all, and
 * every reader passes the stored JSON through, so it reads as absent.
 *
 * **The caller writes it only on a settlement that records a product.** A name
 * with no product would be a name of nothing.
 *
 * A message whose snapshot has the wrong shape is refused and not dropped, for
 * the reason a malformed price is: it is a bug in whoever built the message.
 */
export function itemSnapshotColumn(
  snapshot: ItemSnapshot | null | undefined
): ItemSnapshot | null {
  if (snapshot === undefined || snapshot === null) {
    return null;
  }
  const malformed = (): ValidationException =>
    new ValidationException('itemSnapshot must be a product snapshot', {
      messageArgs: { field: 'itemSnapshot' },
    });
  if (typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw malformed();
  }
  const { name, brand, unitSize, packCount, defaultUnit } = snapshot;
  const approxWeight = snapshot.approxWeight ?? null;
  if (
    typeof name !== 'object' ||
    name === null ||
    Array.isArray(name) ||
    Object.values(name).some((text) => typeof text !== 'string') ||
    (brand !== null && typeof brand !== 'string') ||
    (unitSize !== null && typeof unitSize !== 'number') ||
    (packCount !== null && !Number.isInteger(packCount)) ||
    typeof defaultUnit !== 'string' ||
    (approxWeight !== null && typeof approxWeight !== 'number')
  ) {
    throw malformed();
  }
  return {
    name: { ...name },
    brand,
    unitSize,
    packCount,
    defaultUnit,
    approxWeight,
  };
}
