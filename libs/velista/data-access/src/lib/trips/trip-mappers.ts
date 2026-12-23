import {
  LINE_UNIT_FALLBACK,
  LINE_UNITS,
  SETTLEMENT_OUTCOMES,
  TRIP_KIND_FALLBACK,
  TRIP_KINDS,
  TRIP_ROW_OUTCOME_FALLBACK,
  TRIP_ROW_OUTCOMES,
  UNITS_OF_MEASURE,
  type Trip,
  type TripAskChange,
  type TripBuy,
  type TripBuyItem,
  type TripBuyShop,
  type TripLine,
  type TripPage,
  type TripRow,
} from '@portfolio/velista/models';
import { paidForOf, toLocalizedName } from '../mapping/mappers';
import {
  countOf,
  date,
  isRecord,
  mapArray,
  nullableNum,
  nullableStr,
  numOr,
  oneOf,
  oneOfOrNull,
  positiveNum,
  str,
} from '../mapping/primitives';

/**
 * From `TripView` (backend `0122`, section 3). Rule D4: from `unknown`.
 *
 * The id and the date are required, because a trip without an id cannot open and one
 * without a date cannot be labelled or ordered. A missing count reads as zero.
 */
export function toTrip(raw: unknown): Trip | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  const startedAt = date(raw['startedAt']);
  if (id === null || id === '' || startedAt === null) {
    return null;
  }

  return {
    id,
    kind: oneOf(raw['kind'], TRIP_KINDS, TRIP_KIND_FALLBACK),
    name: nullableStr(raw['name']),
    live: raw['live'] === true,
    startedAt,
    lineCount: Math.max(0, numOr(raw['lineCount'], 0)),
    // `fullyBoughtLineCount` since backend 0159, which renamed it from
    // `boughtLineCount` because a purchase entry counts something else under
    // that name.
    boughtLineCount: Math.max(0, numOr(raw['fullyBoughtLineCount'], 0)),
  };
}

/** From `TripPage`. A malformed trip is dropped, not the page. */
export function toTripPage(raw: unknown): TripPage {
  if (!isRecord(raw)) {
    return { live: [], items: [], nextCursor: null };
  }

  return {
    live: mapArray(raw['live'], toTrip),
    items: mapArray(raw['items'], toTrip),
    nextCursor: nullableStr(raw['nextCursor']),
  };
}

/**
 * From `TripRowView` (backend `0122`, section 4).
 *
 * The line id is required, because the row draws nothing of its own and is joined to a
 * line on it. The two nullable numbers stay null when absent: a session row asked for
 * nothing, which is not the same as asking for zero.
 */
export function toTripRow(raw: unknown): TripRow | null {
  if (!isRecord(raw)) {
    return null;
  }

  const lineId = str(raw['lineId']);
  if (lineId === null || lineId === '') {
    return null;
  }

  return {
    lineId,
    asked: nullableNum(raw['asked']),
    bought: Math.max(0, numOr(raw['bought'], 0)),
    left: nullableNum(raw['left']),
    outcome: oneOf(
      raw['outcome'],
      TRIP_ROW_OUTCOMES,
      TRIP_ROW_OUTCOME_FALLBACK
    ),
    settledByUserId: nullableStr(raw['settledByUserId']),
  };
}

/**
 * From `TripLineView` (backend `0295`): everything one trip did to one line.
 *
 * The trip's id, its date and the row are required, because a sheet with no date and
 * no amounts has nothing to say that the page does not already say. Null for such a
 * body, which the sheet draws as a read that failed. A malformed buy or change is
 * dropped, not the body.
 */
export function toTripLine(raw: unknown): TripLine | null {
  if (!isRecord(raw)) {
    return null;
  }

  const tripId = str(raw['tripId']);
  const startedAt = date(raw['startedAt']);
  const row = toTripRow(raw['row']);
  if (tripId === null || tripId === '' || startedAt === null || row === null) {
    return null;
  }

  return {
    tripId,
    kind: oneOf(raw['kind'], TRIP_KINDS, TRIP_KIND_FALLBACK),
    startedAt,
    live: raw['live'] === true,
    row,
    unit: oneOf(raw['unit'], LINE_UNITS, LINE_UNIT_FALLBACK),
    // Newest first, as the server sends them; the sheet orders its own story.
    buys: mapArray(raw['buys'], toTripBuy),
    askChanges: mapArray(raw['askChanges'], toTripAskChange),
    askChangesTruncated: raw['askChangesTruncated'] === true,
  };
}

/**
 * One buy. The id and the date are required: a step with no time cannot be placed in
 * the story. An outcome this build does not know drops the buy: any step drawn for it
 * would claim what the record does not say (target 7, rule D4).
 */
function toTripBuy(raw: unknown): TripBuy | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  const settledAt = date(raw['settledAt']);
  if (id === null || id === '' || settledAt === null) {
    return null;
  }

  const outcome = oneOfOrNull(raw['outcome'], SETTLEMENT_OUTCOMES);
  if (outcome === null) {
    return null;
  }
  const unit = oneOf(raw['unit'], LINE_UNITS, LINE_UNIT_FALLBACK);
  const cents = raw['pricePaidCents'];
  const currency = str(raw['pricePaidCurrency']);
  // Both or neither: an amount in no currency cannot be printed honestly.
  const priced =
    typeof cents === 'number' &&
    Number.isFinite(cents) &&
    currency !== null &&
    currency.trim() !== '';

  return {
    id,
    outcome,
    quantity: outcome === 'BOUGHT' ? Math.max(0, numOr(raw['quantity'], 0)) : 0,
    unit,
    settledAt,
    buyerUserId: nullableStr(raw['buyerUserId']),
    itemId: nullableStr(raw['itemId']),
    item: toTripBuyItem(raw['itemSnapshot']),
    imageUrl: nonBlank(raw['imageUrl']),
    unitPriceCents: priced ? Math.round(cents) : null,
    currency: priced ? currency : null,
    paidFor: paidForOf(raw['paidFor'], unit),
    // Only a JSON `true` is an estimate.
    estimated: raw['estimated'] === true,
    shop: toTripBuyShop(raw['shop']),
  };
}

/** What the product was called that day, or null with no name to draw. */
function toTripBuyItem(raw: unknown): TripBuyItem | null {
  if (!isRecord(raw)) {
    return null;
  }
  const name = toLocalizedName(raw['name']);
  if (name.en.trim() === '' && name.es.trim() === '') {
    return null;
  }
  return {
    name,
    brand: nonBlank(raw['brand']),
    size: positiveNum(raw['unitSize']),
    unit: oneOfOrNull(raw['defaultUnit'], UNITS_OF_MEASURE),
    packCount: countOf(raw['packCount']),
    approxWeight: positiveNum(raw['approxWeight']),
  };
}

/** The shop, by id, with whatever names the catalog gave. */
function toTripBuyShop(raw: unknown): TripBuyShop | null {
  if (!isRecord(raw)) {
    return null;
  }
  const id = str(raw['id']);
  if (id === null || id === '') {
    return null;
  }
  return {
    id,
    name: isRecord(raw['name']) ? toLocalizedName(raw['name']) : null,
    address: nonBlank(raw['address']),
    chainName: isRecord(raw['supermarketName'])
      ? toLocalizedName(raw['supermarketName'])
      : null,
    logoUrl: nonBlank(raw['supermarketLogoUrl']),
  };
}

/** One change of the amount asked for. The time and the new amount are required. */
function toTripAskChange(raw: unknown): TripAskChange | null {
  if (!isRecord(raw)) {
    return null;
  }
  const at = date(raw['at']);
  const after = nullableNum(raw['after']);
  if (at === null || after === null) {
    return null;
  }
  const before = nullableNum(raw['before']);
  return {
    at,
    byUserId: nullableStr(raw['byUserId']),
    before,
    // Optional: a server older than backend 0295 D7 does not send it. A unit this
    // build does not know is not guessed either.
    unitBefore:
      before === null ? null : oneOfOrNull(raw['unitBefore'], LINE_UNITS),
    after,
    unit: oneOf(raw['unit'], LINE_UNITS, LINE_UNIT_FALLBACK),
    merged: raw['merged'] === true,
    absorbed: raw['absorbed'] === true,
  };
}

function nonBlank(value: unknown): string | null {
  const text = str(value);
  return text === null || text.trim() === '' ? null : text;
}
