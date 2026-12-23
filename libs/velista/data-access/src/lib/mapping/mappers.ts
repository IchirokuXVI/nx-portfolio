import {
  ACCOUNT_PERMISSIONS,
  AUTOMATIC_REMINDER,
  BASKET_KIND_FALLBACK,
  BASKET_KINDS,
  BASKET_STATUS_FALLBACK,
  BASKET_STATUSES,
  COMMENT_TRANSCRIPTION_FALLBACK,
  COMMENT_TRANSCRIPTIONS,
  COMPARABLE_BASES,
  defaultPaidFor,
  GENERATION_SCOPE_FALLBACK,
  GENERATION_SCOPES,
  LINE_APPROVAL_STATUS_FALLBACK,
  LINE_APPROVAL_STATUSES,
  LINE_UNIT_FALLBACK,
  LINE_UNITS,
  LIST_PERMISSIONS,
  MEMBERSHIP_STATUS_FALLBACK,
  MEMBERSHIP_STATUSES,
  PIECE_ESTIMATE_UNITS,
  POSTAL_CODE_SOURCE_FALLBACK,
  POSTAL_CODE_SOURCES,
  PRICE_SOURCE_KIND_FALLBACK,
  PRICE_SOURCE_KINDS,
  PRICE_UNIT_BASES,
  SETTLEMENT_OUTCOME_FALLBACK,
  SETTLEMENT_OUTCOMES,
  UNIT_OF_MEASURE_FALLBACK,
  UNITS_OF_MEASURE,
  USER_KIND_FALLBACK,
  USER_KINDS,
  ZONE_ROLE_FALLBACK,
  ZONE_ROLES,
  ZONE_STATUS_FALLBACK,
  ZONE_STATUSES,
  type AccountTerms,
  type AlsoOnPlaceVm,
  type AppState,
  type AssistantChoice,
  type AssistantListLink,
  type AssistantReply,
  type BasketKind,
  type BasketRun,
  type BasketStatus,
  type BasketSummary,
  type CatalogItem,
  type CatalogScope,
  type CatalogSuggestion,
  type CatalogSynonyms,
  type ChainPreference,
  type ChainPrice,
  type Comment,
  type CommentRecording,
  type CommentTranscription,
  type Contact,
  type HeldLine,
  type ItemList,
  type ItemLists,
  type Line,
  type LineReminderSetting,
  type LineSettlement,
  type LineUnit,
  type ListAccessEntry,
  type ListPermission,
  type ListPresence,
  type ListPreview,
  type ListResolution,
  type LocalizedName,
  type Membership,
  type MyZone,
  type Page,
  type PieceEstimate,
  type PostalCodeCoverage,
  type PresenceEditor,
  type PresenceUser,
  type ProductGroup,
  type ProductOffer,
  type ProfileGenerationScope,
  type ProfilePostalCode,
  type ResolvedPostalCode,
  type SessionTokens,
  type SharedBasketSummary,
  type ShoppingList,
  type ShoppingListSummary,
  type ShoppingProfile,
  type Supermarket,
  type TermsAcceptance,
  type UserProfile,
  type Zone,
  type ZoneCounts,
  type ZonePresence,
} from '@portfolio/velista/models';
import { toProductCategories } from './category-mappers';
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
  quantityStepOf,
  str,
  strOr,
} from './primitives';

/**
 * Every mapper in the app, and the **only** files that reference the wire shape.
 *
 * Rule D4 (plan 0004, section 4.1). Each function takes `unknown` and returns either
 * a model this app owns or `null`, and `null` means "this record is not renderable",
 * never "this record is empty".
 *
 * The contract types are deliberately **not** imported even as types here. They would
 * be documentation only, and importing them would put a second name for every field in
 * the file that exists to have exactly one. The gateway shapes these are built from
 * are cited per function instead, which stays accurate when a DTO is renamed and a
 * type import would not.
 *
 * The rule for what makes a record unrenderable: **an identifier that cannot be
 * defaulted**. A missing `name` can be an empty string and the card still works. A
 * missing `id` means nothing can be tapped, updated, or reconciled, so the record is
 * dropped.
 */

/** From `ZoneView` (`GET`/`PATCH /v1/zones/...`). */
export function toZone(raw: unknown): Zone | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  if (id === null) {
    return null;
  }

  return {
    id,
    name: strOr(raw['name'], ''),
    status: oneOf(raw['status'], ZONE_STATUSES, ZONE_STATUS_FALLBACK),
    ownerUserId: nullableStr(raw['ownerUserId']),
  };
}

/**
 * From `MyZoneView` (`GET /v1/zones`), which since backend plan 0017 carries the
 * counts and a preview of up to three lists.
 */
export function toMyZone(raw: unknown): MyZone | null {
  const zone = toZone(raw);
  if (zone === null || !isRecord(raw)) {
    return null;
  }

  return {
    ...zone,
    myRole: oneOf(raw['myRole'], ZONE_ROLES, ZONE_ROLE_FALLBACK),
    myStatus: oneOf(
      raw['myStatus'],
      MEMBERSHIP_STATUSES,
      MEMBERSHIP_STATUS_FALLBACK
    ),
    counts: toZoneCounts(raw['counts']),
    lists: mapArray(raw['lists'], toListPreview),
  };
}

/**
 * The counts block, which the gateway now always sends.
 *
 * Defaulted rather than required, because rule D4 does not stop applying once a field
 * is guaranteed: "always present" is a promise about the current deploy, and a phone
 * running a cached bundle against an older one would otherwise render a card with no
 * numbers at all instead of zeroes.
 *
 * The two governance fields keep their `null`, which is not a missing value: it means
 * the caller may not see who is waiting, and collapsing it to `0` would quietly turn
 * "you cannot see this" into "there is nothing to see".
 */
function toZoneCounts(raw: unknown): ZoneCounts {
  if (!isRecord(raw)) {
    return {
      memberCount: 0,
      listCount: 0,
      pendingRequestCount: null,
      firstPendingRequesterName: null,
    };
  }

  const pending = raw['pendingRequestCount'];

  return {
    memberCount: numOr(raw['memberCount'], 0),
    listCount: numOr(raw['listCount'], 0),
    pendingRequestCount:
      typeof pending === 'number' && Number.isFinite(pending) ? pending : null,
    firstPendingRequesterName: nullableStr(raw['firstPendingRequesterName']),
  };
}

/**
 * The line totals, from either of the two shapes that carry them.
 *
 * `ZoneListPreview` (inside `MyZoneView`) puts `lineCount` and `wantedCount` at the top
 * level; `ListView` (from `GET /v1/zones/:id/lists`) nests the same two names under
 * `counts`. The **names** match deliberately so that one client shape serves both
 * (backend plan 0017, section 3.4), and this is the one function that has to know where
 * they sit. Everything above it reads a list the same way whichever call it came from.
 *
 * The second number is `wantedCount` now, and the rename is a change of subject rather
 * than of wording (backend plan 0047, section 2.3). It used to be `readyCount`, counting
 * lines somebody had ticked on some trip; it counts lines the household currently wants.
 * Reading the old name off the current wire is what made every card in the app say zero,
 * which is why there is deliberately no fallback to it here: a card reporting a
 * confident zero is worse than one reporting a stale number, and there is no stale
 * number to report.
 */
function readListCounts(raw: Record<string, unknown>): {
  lineCount: number;
  wantedCount: number;
} {
  const nested = raw['counts'];
  const source = isRecord(nested) ? nested : raw;

  const lineCount = numOr(source['lineCount'], 0);
  const wantedCount = numOr(source['wantedCount'], 0);

  return {
    lineCount,
    // "7 of 5 needed" is worse than a slightly wrong number: it reads as a bug and
    // costs the user their trust in every other count on the page.
    wantedCount: Math.min(wantedCount, lineCount),
  };
}

/**
 * The counts of a list off the wire, or null when the payload carries none.
 *
 * For a realtime list event (plan 0158, item 4), where an absent count is unknown
 * rather than zero (rule D4): a store holding the real number keeps it, and only a row
 * it hears about for the first time starts at zero.
 */
export function toListCounts(
  raw: unknown
): { lineCount: number; wantedCount: number } | null {
  if (!isRecord(raw)) {
    return null;
  }
  const nested = raw['counts'];
  if (!isRecord(nested) && typeof raw['lineCount'] !== 'number') {
    return null;
  }
  return readListCounts(raw);
}

/**
 * From `ZoneListPreview` **or** `ListView`.
 *
 * One mapper for both, which is what the contract's matching field names were for. The
 * group page's rows and the zone card's previews are the same row, so they are the same
 * model (plan 0010, section 5.1).
 */
export function toListPreview(raw: unknown): ListPreview | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  if (id === null) {
    return null;
  }

  return {
    id,
    name: strOr(raw['name'], ''),
    ...readListCounts(raw),
  };
}

/**
 * From `ListView`, with its counts.
 *
 * What `ListStore` holds. It is `toShoppingList` plus the two numbers rather than a
 * separate parse, so a rename of a field on the wire breaks one place.
 */
export function toShoppingListSummary(
  raw: unknown
): ShoppingListSummary | null {
  const list = toShoppingList(raw);
  if (list === null || !isRecord(raw)) {
    return null;
  }

  return {
    ...list,
    ...readListCounts(raw),
    myPermissions: toListPermissions(raw['myPermissions']),
  };
}

/**
 * A permission set off the wire, from `ListView.myPermissions` or an access entry.
 *
 * **Unrecognised members are dropped, and there is no fallback.** Rule D4 usually asks
 * for the least dangerous reading of a value this build has never heard of, and for a
 * single-valued enum something has to be picked. A set has a strictly correct answer
 * instead: keep the members it understood and ignore the rest (plan 0030, section 2).
 * That is also the safe direction twice over, since a client that does not know a
 * permission draws no control for it and the server would refuse what that control sent.
 *
 * An absent field, a `null`, a string, an object, anything that is not an array: the
 * **empty set**, which the page reads as read only. It is the one default here and it is
 * the conservative one. The old `canWrite` guessed the other way and found out from a
 * refused write, which was defensible with one control to be wrong about and is not with
 * nine.
 *
 * Duplicates are kept as they arrive rather than deduplicated: every reader asks
 * `includes`, so a repeated member costs nothing, and rewriting the server's answer to
 * tidy it would be the mapper deciding something.
 */
export function toListPermissions(raw: unknown): ListPermission[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  return raw.filter((member): member is ListPermission =>
    (LIST_PERMISSIONS as readonly string[]).includes(member as string)
  );
}

/** From `MembershipView`. Also arrives on every `member.*` realtime event. */
export function toMembership(raw: unknown): Membership | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  const zoneId = str(raw['zoneId']);
  const userId = str(raw['userId']);
  if (id === null || zoneId === null || userId === null) {
    return null;
  }

  return {
    id,
    zoneId,
    userId,
    username: strOr(raw['username'], ''),
    role: oneOf(raw['role'], ZONE_ROLES, ZONE_ROLE_FALLBACK),
    status: oneOf(
      raw['status'],
      MEMBERSHIP_STATUSES,
      MEMBERSHIP_STATUS_FALLBACK
    ),
  };
}

/** From `ListView`. Carries no timestamps, which is the API's shape, not an omission. */
export function toShoppingList(raw: unknown): ShoppingList | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  const zoneId = str(raw['zoneId']);
  if (id === null || zoneId === null) {
    return null;
  }

  return {
    id,
    zoneId,
    name: strOr(raw['name'], ''),
    createdByUserId: strOr(raw['createdByUserId'], ''),
    // False for anything that is not literally `true`, which is the safe reading: a
    // list that is assumed to auto-approve would have its optimistic rows drawn already
    // approved and corrected a frame later, which is the defect backend plan 0037 is
    // about, in the other direction.
    autoApproveLines: raw['autoApproveLines'] === true,
    // Same reading, opposite safe direction and the same conclusion: a list assumed
    // shared would draw the switch on for a list nobody opened, and turning a switch
    // off that was never on is the one gesture here that cannot be undone by turning
    // it back on, because turning it on grants.
    sharedWithZone: raw['sharedWithZone'] === true,
  };
}

/**
 * What one piece weighs or holds, as a line says it (velista `0227`; backend
 * `0299`), or null. Only a positive whole number in grams or millilitres is one:
 * a line with an estimate nobody can read is a line with none.
 */
export function toPieceEstimate(raw: unknown): PieceEstimate | null {
  if (!isRecord(raw)) {
    return null;
  }
  const amount = raw['amount'];
  const unit = PIECE_ESTIMATE_UNITS.find((known) => known === raw['unit']);
  return typeof amount === 'number' &&
    Number.isInteger(amount) &&
    amount > 0 &&
    unit !== undefined
    ? { amount, unit }
    : null;
}

/**
 * What a person chose about being reminded of a line (velista `0231`, backend `0301`).
 * A server from before that plan sends none, and a field nobody can read is one nobody
 * chose, so both draw the line as automatic. Only a literal `false` switches it off.
 */
export function toLineReminderSetting(raw: unknown): LineReminderSetting {
  if (!isRecord(raw)) {
    return AUTOMATIC_REMINDER;
  }
  return {
    enabled: raw['enabled'] !== false,
    days: positiveInt(raw['days']),
    amount: positiveInt(raw['amount']),
  };
}

function positiveInt(value: unknown): number | null {
  const number = positiveNum(value);
  return number !== null && Number.isInteger(number) ? number : null;
}

/** From `LineView`. `version` is what section 7.2's reconciliation compares. */
export function toLine(raw: unknown): Line | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  const listId = str(raw['listId']);
  if (id === null || listId === null) {
    return null;
  }

  return {
    id,
    listId,
    content: strOr(raw['content'], ''),
    // Whether a person named the line (backend `0207`). Anything but `false` is
    // named, which is the safe way: a named line draws what it says, and a server
    // that predates the flag named every line it made.
    named: raw['named'] !== false,
    quantity: numOr(raw['quantity'], 1),
    // What the quantity counts (velista `0182`). A unit this build does not know,
    // and a server before backend `0246`, read as a count.
    unit: oneOf(raw['unit'], LINE_UNITS, LINE_UNIT_FALLBACK),
    // A set now, where this read a single nullable `itemId` (backend plan 0048,
    // section 1.1). Ids that are not strings are dropped rather than kept as
    // holes: a product reference nobody can resolve is not a product.
    itemIds: mapArray(raw['itemIds'], str),
    // Which group the line follows, and which of its products the catalog put
    // there (backend plan 0070, section 9). **Both default to "no group"**, and
    // that is the one safe direction: a missing `groupItemIds` is `[]`, which is
    // the correct reading for a server that predates `0070` and for every line
    // that follows nothing, so the two need no distinction. Defaulting the other
    // way would offer a `Keep` control for a subscription that does not exist.
    productGroupId: nullableStr(raw['productGroupId']),
    groupItemIds: mapArray(raw['groupItemIds'], str),
    position: numOr(raw['position'], 0),
    // The list order (backend `0296`, velista `0223`). A server that predates it, or
    // a value nobody can read, gives the epoch: the line is kept and drawn last, and
    // dropping it would lose a line over an order.
    joinedAt: date(raw['joinedAt']) ?? new Date(0),
    approvalStatus: oneOf(
      raw['approvalStatus'],
      LINE_APPROVAL_STATUSES,
      LINE_APPROVAL_STATUS_FALLBACK
    ),
    reminder: toLineReminderSetting(raw['reminder']),
    // Both default to "nothing has ever happened to this line", which is the safe
    // direction in the one way that matters: it draws no indicator. Defaulting the
    // other way would put a bought mark on a line over an absent field.
    boughtCount: numOr(raw['boughtCount'], 0),
    lastSettlementOutcome:
      raw['lastSettlementOutcome'] === null ||
      raw['lastSettlementOutcome'] === undefined
        ? null
        : oneOf(
            raw['lastSettlementOutcome'],
            SETTLEMENT_OUTCOMES,
            SETTLEMENT_OUTCOME_FALLBACK
          ),
    // The third indicator (backend plan 0052, section 4), and it defaults the same
    // safe way: absent draws nothing. A row that claimed somebody was out buying
    // this over a missing field would read as the line having been dealt with.
    claimed: raw['claimed'] === true,
    claimedByUserId: nullableStr(raw['claimedByUserId']),
    // Both null on a server that predates backend `0199`, which is also what a
    // line with no favourite and no supermarket carries, so the two need no
    // distinction: the page draws no filled star and "Any".
    favoriteItemId: nullableStr(raw['favoriteItemId']),
    preferredSupermarketId: nullableStr(raw['preferredSupermarketId']),
    pieceEstimate: toPieceEstimate(raw['pieceEstimate']),
    // Null too on a server that predates backend `0297`, which is a line nobody put
    // in a category. The id is kept as it came: the tree says whether it has a name.
    categoryId: nullableStr(raw['categoryId']),
    // A count only from a whole number of zero or more (backend `0214`). Null and
    // absent are both unknown, which is what an event, a write answer and a server
    // that predates the field send. Reading unknown as zero would erase a count the
    // store knows.
    commentCount: toCommentCount(raw['commentCount']),
    createdByUserId: strOr(raw['createdByUserId'], ''),
    approvedByUserId: nullableStr(raw['approvedByUserId']),
    // A missing version defaults to 0, which loses every reconciliation race rather
    // than winning one it should not. Overwriting somebody else's edit because a
    // field was absent is the one outcome worth defaulting against.
    version: numOr(raw['version'], 0),
  };
}

/** A line's comment count: a whole number from 0, or null for unknown. */
function toCommentCount(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0
    ? raw
    : null;
}

/**
 * From `LineSettlementView` (backend plan 0047, section 3).
 *
 * One thing that happened on one trip, written once and never edited, which is
 * why there is no reconciliation anywhere near it: a history does not race.
 *
 * `settledByUserId` keeps its null rather than being defaulted to an empty
 * string, and that null is load bearing. It does not mean nobody: it means the
 * settle came off a shared basket, where the person holding it may be a guest
 * with no account at all (backend plan 0051, section 3.3). The row draws a
 * neutral phrase for it, exactly as it does for a name it could not resolve.
 *
 * A settlement with no readable `settledAt` is dropped. It is a point in a
 * history and an undated one cannot be ordered, which is the one thing every
 * screen that reads these does with them.
 */
/**
 * From `ListHoldingItemView` (backend plan 0053, section 3).
 *
 * A row missing either name is **dropped** rather than rendered with a blank half: the
 * indicator reads "Flat 3B · Weekly shop", and half of that is not a place. The server
 * has already filtered these to lists the caller may read, so a row it could not name
 * is a row the client has nothing to say about.
 *
 * `quantity` is deliberately not carried. The view model says *where* the product is
 * also wanted, not how many are wanted there, and a number nobody draws is a field that
 * goes stale unnoticed.
 */
export function toAlsoOnPlace(raw: unknown): AlsoOnPlaceVm | null {
  if (!isRecord(raw)) {
    return null;
  }

  const listId = str(raw['listId']);
  const listName = str(raw['name']);
  const zoneName = str(raw['zoneName']);
  if (listId === null || listName === null || zoneName === null) {
    return null;
  }

  return { listId, listName, zoneName };
}

/**
 * From `ListsWithItemLinesResult` (`GET /v1/items/:id/list-lines`, backend `0196`).
 *
 * The lists and their lines are flattened apart: the table reads the lists as a
 * directory and the lines out of the one place every write also lands in.
 * `itemId` is the product that was asked for, which is the one product each of
 * these lines is known to hold.
 *
 * A list this build cannot read is dropped with its lines. A permission it does
 * not know is dropped alone, so a newer server never grants more here than it
 * meant to.
 */
export function toItemLists(raw: unknown, itemId: string): ItemLists {
  const lists: ItemList[] = [];
  const lines: HeldLine[] = [];

  for (const entry of isRecord(raw) && Array.isArray(raw['lists'])
    ? raw['lists']
    : []) {
    if (!isRecord(entry)) {
      continue;
    }
    const listId = str(entry['listId']);
    const name = str(entry['name']);
    const zoneId = str(entry['zoneId']);
    const zoneName = str(entry['zoneName']);
    if (
      listId === null ||
      name === null ||
      zoneId === null ||
      zoneName === null
    ) {
      continue;
    }

    lists.push({
      listId,
      zoneId,
      name,
      zoneName,
      autoApproveLines: entry['autoApproveLines'] === true,
      permissions: mapArray(entry['myPermissions'], (value) =>
        oneOfOrNull(value, LIST_PERMISSIONS)
      ),
    });
    for (const line of mapArray(entry['lines'], (value) =>
      toHeldLine(value, listId, itemId)
    )) {
      lines.push(line);
    }
  }

  return {
    lists,
    lines,
    hasMore: isRecord(raw) && raw['hasMore'] === true,
  };
}

function toHeldLine(
  raw: unknown,
  listId: string,
  itemId: string
): HeldLine | null {
  if (!isRecord(raw)) {
    return null;
  }
  const lineId = str(raw['id']);
  const name = str(raw['content']);
  if (lineId === null || name === null) {
    return null;
  }
  return {
    lineId,
    listId,
    name,
    quantity: numOr(raw['quantity'], 0),
    unit: oneOf(raw['unit'], LINE_UNITS, LINE_UNIT_FALLBACK),
    pending: raw['approvalStatus'] === 'PENDING',
    itemIds: [itemId],
  };
}

export function toLineSettlement(raw: unknown): LineSettlement | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  const lineId = str(raw['lineId']);
  const settledAt = date(raw['settledAt']);
  if (id === null || lineId === null || settledAt === null) {
    return null;
  }

  const quantity = numOr(raw['quantity'], 0);
  const unit = oneOf(raw['unit'], LINE_UNITS, LINE_UNIT_FALLBACK);
  const applied = nullableNum(raw['applied']);
  return {
    id,
    lineId,
    listId: strOr(raw['listId'], ''),
    itemId: nullableStr(raw['itemId']),
    outcome: oneOf(
      raw['outcome'],
      SETTLEMENT_OUTCOMES,
      SETTLEMENT_OUTCOME_FALLBACK
    ),
    quantity,
    unit,
    // What met the ask (backend `0274`). Absent, the whole buy did: a server
    // before that plan has no over buy to report.
    applied: applied === null ? quantity : Math.min(quantity, applied),
    // Only a JSON `true` is an estimate: a server before backend `0246` priced
    // counts alone, and a count at its price is exact.
    estimated: raw['estimated'] === true,
    settledByUserId: nullableStr(raw['settledByUserId']),
    settledAt,
    // Absent against a backend before luna `0054`, which reads as null: a history
    // with nothing marked is exactly what a deployment that cannot revert produces.
    revertedAt: date(raw['revertedAt']),
    // Both or neither: an amount in no currency cannot be printed honestly.
    ...paidOf(raw['pricePaidCents'], raw['pricePaidCurrency']),
    // What one price buys (backend `0259`). Absent, the unit's default, so a
    // settlement from before that plan costs what it did.
    paidFor: paidForOf(raw['paidFor'], unit),
  };
}

/**
 * `paidFor` from the wire: a positive integer, or the unit's default (backend
 * `0259`, section 1). A zero or a fraction is not a figure a spend can divide by.
 */
export function paidForOf(raw: unknown, unit: LineUnit): number {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1
    ? raw
    : defaultPaidFor(unit);
}

/** A unit price and its currency, or two nulls when either is missing. */
function paidOf(
  cents: unknown,
  currency: unknown
): { unitPriceCents: number | null; currency: string | null } {
  const code = str(currency);
  return typeof cents === 'number' &&
    Number.isFinite(cents) &&
    code !== null &&
    code.trim() !== ''
    ? { unitPriceCents: Math.round(cents), currency: code }
    : { unitPriceCents: null, currency: null };
}

/**
 * From catalog's `ItemOfferView` (velista `0062`, section 3).
 *
 * Null for anything that is not an offer, which is the ordinary case: absent
 * on a read that priced nothing, null on a product with no price at the
 * reader's scopes, and both draw the same nothing. The scope id is the one
 * thing required, because an offer that cannot say where it came from cannot be
 * resolved against `BasketView.scopes`; a price without one would still be a
 * number, and it is dropped rather than drawn unplaceable, so that the pick
 * sheet never says "cheapest" about a figure it cannot account for.
 *
 * It lives here rather than in `basket-mappers.ts`, which is where `0062` wrote
 * it, because the typeahead reads offers too and that file already imports from
 * this one (velista `0063`, section 5). One mapper and not two: a second, laxer
 * one for the suggestion row would be two functions disagreeing about what an
 * offer is. A caller with no scope map simply ignores a field it cannot resolve.
 */
export function toProductOffer(raw: unknown): ProductOffer | null {
  if (!isRecord(raw)) {
    return null;
  }

  const priceScopeId = str(raw['priceScopeId']);
  if (priceScopeId === null) {
    return null;
  }

  // The pair is read whole or not at all (backend `0245`): a figure with no
  // basis compares with nothing, and a basis with no figure says nothing.
  const comparablePrice = positiveNum(raw['comparablePrice']);
  const comparableBasis = oneOfOrNull(raw['comparableBasis'], COMPARABLE_BASES);
  const comparable = comparablePrice !== null && comparableBasis !== null;

  return {
    price: typeof raw['price'] === 'number' ? raw['price'] : null,
    currency: nullableStr(raw['currency']),
    unitPrice: typeof raw['unitPrice'] === 'number' ? raw['unitPrice'] : null,
    unitPriceLabel: nullableStr(raw['unitPriceLabel']),
    // Null without a unit price, so a basis never names a figure that is not
    // there; a basis this build cannot read is null too.
    unitBasis:
      typeof raw['unitPrice'] === 'number'
        ? oneOfOrNull(raw['unitBasis'], PRICE_UNIT_BASES)
        : null,
    comparablePrice: comparable ? comparablePrice : null,
    comparableBasis: comparable ? comparableBasis : null,
    // The server's figure for one piece of a kilo piece (backend `0244`), never
    // derived here.
    piecePrice: positiveNum(raw['piecePrice']),
    observedAt: date(raw['observedAt']),
    sourceKind: oneOf(
      raw['sourceKind'],
      PRICE_SOURCE_KINDS,
      PRICE_SOURCE_KIND_FALLBACK
    ),
    // Absent reads as fresh: a server that does not send the flag has not
    // judged the price stale, and a missing boolean must not become a badge.
    stale: raw['stale'] === true,
    priceScopeId,
  };
}

/**
 * From `catalog.ItemView` (backend plan 0048).
 *
 * Deliberately narrow: an id, a name, a brand, how big the packet is, the group
 * it belongs to and the one price a row draws. Narrower than `ItemView` on
 * purpose, rather than carrying every price field the wire has, which would be a
 * promise the screen cannot keep.
 *
 * `bestOffer` is read since velista `0063`: the cheapest price at the scopes the
 * caller was resolved to, or null. It is the price of **this packet**, since the
 * catalog holds one record per size, and nothing here divides it by anything.
 *
 * `unitSize` and `defaultUnit` are read because **the catalog holds one record
 * per size**, so a search for "leche" answers with the same name and the same
 * brand once per carton size. They were on the wire all along and dropped here,
 * which is what made those rows identical on screen.
 */
export function toCatalogItem(
  raw: unknown,
  chains: ReadonlyMap<string, Supermarket> = NO_CHAINS
): CatalogItem | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  if (id === null) {
    return null;
  }

  const bestOffer = raw['bestOffer'];
  const offer = toProductOffer(bestOffer);

  return {
    id,
    name: toLocalizedName(raw['name']),
    brand: nullableStr(raw['brand']),
    size: nullableNum(raw['unitSize']),
    unit: oneOf(raw['defaultUnit'], UNITS_OF_MEASURE, UNIT_OF_MEASURE_FALLBACK),
    approxWeight: positiveNum(raw['approxWeight']),
    quantityStep: quantityStepOf(raw['quantityStep']),
    productGroupId: nullableStr(raw['productGroupId']),
    // Read since velista `0082`, so the zone list page can show one category at a
    // time, and a list of the tree's rows since `0118`. The rule the basket mapper
    // uses for the same wire field.
    categories: toProductCategories(raw['categories']),
    offer,
    // Null with no offer, so a basis can never describe a price that is not
    // there. The browse mapper's rule for the same field.
    unitBasis:
      offer !== null && isRecord(bestOffer)
        ? oneOfOrNull(bestOffer['unitBasis'], PRICE_UNIT_BASES)
        : null,
    chainPrices: toChainPrices(raw['offers'], chains),
    imageUrl: nullableStr(raw['imageUrl']),
    packCount: countOf(raw['packCount']),
    pieceCount: countOf(raw['pieceCount']),
  };
}

/** The default for every read that carries no scope map: nothing can be named. */
const NO_CHAINS: ReadonlyMap<string, Supermarket> = new Map();

/**
 * Every chain's price, cheapest first, one per chain (velista `0101`).
 *
 * An offer whose scope the map does not name is dropped, never guessed: the
 * gateway leaves out a scope it cannot name (backend `0161`, section 3), and a
 * price the card cannot attribute is not a chain's price. A chain priced in two
 * scopes keeps its cheapest. An offer with no price sorts after every one that
 * has one, so the chain named first is the chain the card's price came from.
 */
function toChainPrices(
  raw: unknown,
  chains: ReadonlyMap<string, Supermarket>
): readonly ChainPrice[] {
  if (chains.size === 0) {
    return [];
  }

  const cheapest = new Map<string, ChainPrice>();
  for (const offer of mapArray(raw, toProductOffer)) {
    const chain = chains.get(offer.priceScopeId);
    if (chain === undefined) {
      continue;
    }
    const held = cheapest.get(chain.id);
    if (held === undefined || cheaper(offer, held.offer)) {
      cheapest.set(chain.id, { chain, offer });
    }
  }

  // A stable sort, so two chains at the same price keep the server's order.
  return [...cheapest.values()].sort((a, b) =>
    cheaper(a.offer, b.offer) ? -1 : cheaper(b.offer, a.offer) ? 1 : 0
  );
}

/** Whether `a` is the lower price. A null price is never lower than a number. */
function cheaper(a: ProductOffer, b: ProductOffer): boolean {
  if (a.price === null) {
    return false;
  }
  return b.price === null || a.price < b.price;
}

/**
 * The chain behind every scope a suggest response names (backend `0161`,
 * section 3), keyed by scope id. An entry that cannot name a chain is left
 * out, so the offers that quote it are left out of the card too.
 */
function toScopeChains(raw: unknown): ReadonlyMap<string, Supermarket> {
  const chains = new Map<string, Supermarket>();
  if (!Array.isArray(raw)) {
    return chains;
  }
  for (const entry of raw) {
    if (!isRecord(entry)) {
      continue;
    }
    const scopeId = str(entry['priceScopeId']);
    const chainId = str(entry['supermarketId']);
    if (scopeId === null || chainId === null) {
      continue;
    }
    chains.set(scopeId, {
      id: chainId,
      name: toLocalizedName(entry['supermarketName']),
    });
  }
  return chains;
}

/**
 * From `catalog.CatalogSuggestResponse`, the answer both suggest routes give:
 * the suggestions, with every offer's chain resolved against the response's
 * own scope map (velista `0101`). Empty for a body that is not one.
 *
 * The order is the server's and is never re-sorted, for the reason
 * {@link toCatalogSuggestion} gives.
 */
export function toCatalogSuggestions(
  body: unknown
): readonly CatalogSuggestion[] {
  if (!isRecord(body)) {
    return [];
  }
  const chains = toScopeChains(body['scopes']);
  return mapArray(body['suggestions'], (raw) =>
    toCatalogSuggestion(raw, chains)
  );
}

/**
 * From `catalog.ItemLookupResponse` (`POST /v1/catalog/items/lookup`), or null
 * for a body that is not one.
 *
 * Asked with `prices: true` (backend `0207`), the answer names the chain of each
 * scope its offers quote in `scopes`, the map the suggest answer carries, so each
 * item's offers become its `chainPrices` here (velista `0145`, section 7). Without
 * it there is no map and `chainPrices` is empty.
 */
export function toItemLookup(body: unknown): readonly CatalogItem[] | null {
  if (!isRecord(body)) {
    return null;
  }
  const chains = toScopeChains(body['scopes']);
  return mapArray(body['items'], (raw) => toCatalogItem(raw, chains));
}

/**
 * From `catalog.CatalogSuggestion` (backend plan 0048, section 3).
 *
 * The wire shape is `{ kind, group, item }` with both halves nullable, which
 * makes "a group suggestion carrying no group" representable. This is where that
 * stops being representable: a suggestion whose own half is missing is **dropped**
 * rather than rendered as an empty row, so nothing downstream has to consider it.
 *
 * The order is the server's and is never re-sorted here. A group ranks above an
 * item for a bare word, and that ranking is `item.searchOffers`'s to make: a
 * client that re-sorted would be a second opinion about relevance formed without
 * the prices, the scopes or the synonyms that produced the first one (velista
 * plan 0043, section 6).
 */
export function toCatalogSuggestion(
  raw: unknown,
  chains: ReadonlyMap<string, Supermarket> = NO_CHAINS
): CatalogSuggestion | null {
  if (!isRecord(raw)) {
    return null;
  }

  if (raw['kind'] === 'group') {
    // The whole `ProductGroupOfferView`, named for what it is: the price on it
    // is under `offer`, so a variable called `offer` here would have to be read
    // as `offer['offer']` one line down (velista `0063`, section 5).
    const groupOffer = raw['group'];
    if (!isRecord(groupOffer)) {
      return null;
    }
    const group = toProductGroup(groupOffer['group']);
    return group === null
      ? null
      : {
          kind: 'group',
          group,
          // The products choosing it attaches, whole (section 6). An offer that
          // names none is still a legitimate suggestion: it adds a line with the
          // group's name and no set, which the line page can fill in later.
          itemIds: mapArray(groupOffer['itemIds'], str),
          // `offer`, and never `bestOffer`: the wire calls a group's price one
          // and an item's the other, and they are the same shape, so the wrong
          // key here reads as a catalog with no prices in it rather than as a
          // mistake.
          offer: toProductOffer(groupOffer['offer']),
          // The reveal's products (backend `0161`), each with its one best
          // price. Absent on an older gateway, which draws a reveal of none.
          members: mapArray(groupOffer['members'], (member) =>
            toCatalogItem(member, chains)
          ),
          // What the card names when a synonym and not the name matched
          // (velista `0108`). Read off the same `ProductGroupView` the name is.
          synonyms: toCatalogSynonyms(
            isRecord(groupOffer['group'])
              ? groupOffer['group']['synonyms']
              : undefined
          ),
        };
  }

  const item = toCatalogItem(raw['item'], chains);
  return item === null ? null : { kind: 'item', item };
}

/**
 * From `catalog.LocalizedSynonyms`: each language's list, with anything that is
 * not a word left out. Both lists empty for a body that is not one.
 */
export function toCatalogSynonyms(raw: unknown): CatalogSynonyms {
  if (!isRecord(raw)) {
    return { en: [], es: [] };
  }
  const words = (list: unknown): readonly string[] =>
    mapArray(list, (word) => {
      const text = str(word)?.trim() ?? '';
      return text === '' ? null : text;
    });
  return { en: words(raw['en']), es: words(raw['es']) };
}

/** From `catalog.ProductGroupView`. What "milk" means before it means a brand. */
export function toProductGroup(raw: unknown): ProductGroup | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  if (id === null) {
    return null;
  }

  return {
    id,
    name: toLocalizedName(raw['name']),
  };
}

/** From `CommentView`. The only view the API gives a timestamp. */
export function toComment(raw: unknown): Comment | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  const lineId = str(raw['lineId']);
  const createdAt = date(raw['createdAt']);
  if (id === null || lineId === null || createdAt === null) {
    return null;
  }

  const recording = toCommentRecording(raw['recording']);

  return {
    id,
    lineId,
    authorUserId: strOr(raw['authorUserId'], ''),
    // Empty is not a missing field here since backend plan 0045: a voice comment
    // whose transcription failed carries no body and is still a real comment.
    body: strOr(raw['body'], ''),
    recording,
    // Only meaningful beside a recording. A typed comment from an older gateway
    // carries neither, and reading a transcription state onto one would have the
    // row waiting for a transcript that was never coming.
    transcription: recording === null ? null : toTranscription(raw),
    createdAt,
  };
}

/**
 * The recording metadata on a `CommentView`, or null for a typed comment.
 *
 * A missing or unreadable `contentType` is the single test for "no recording":
 * without it nothing can be played and the row must draw as an ordinary comment,
 * whatever else the object claimed.
 */
function toCommentRecording(raw: unknown): CommentRecording | null {
  if (!isRecord(raw)) {
    return null;
  }

  const contentType = str(raw['contentType']);
  if (contentType === null) {
    return null;
  }

  const durationSeconds = raw['durationSeconds'];

  return {
    contentType,
    byteLength: numOr(raw['byteLength'], 0),
    // Null rather than zero when the server has no figure, because zero is a
    // length the player would draw and "unknown" is not (plan 0039, section 4).
    durationSeconds:
      typeof durationSeconds === 'number' &&
      Number.isFinite(durationSeconds) &&
      durationSeconds > 0
        ? durationSeconds
        : null,
  };
}

function toTranscription(raw: Record<string, unknown>): CommentTranscription {
  return oneOf(
    raw['transcription'],
    COMMENT_TRANSCRIPTIONS,
    COMMENT_TRANSCRIPTION_FALLBACK
  );
}

export function toPresenceUser(raw: unknown): PresenceUser | null {
  if (!isRecord(raw)) {
    return null;
  }

  const userId = str(raw['userId']);
  if (userId === null) {
    return null;
  }

  return { userId, username: strOr(raw['username'], '') };
}

function toPresenceEditor(raw: unknown): PresenceEditor | null {
  const user = toPresenceUser(raw);
  if (user === null || !isRecord(raw)) {
    return null;
  }

  const lineId = str(raw['lineId']);
  return lineId === null ? null : { ...user, lineId };
}

/** From `ZonePresence`. Advisory only, see plan 0004 section 6.7. */
export function toZonePresence(raw: unknown): ZonePresence | null {
  if (!isRecord(raw)) {
    return null;
  }

  const zoneId = str(raw['zoneId']);
  if (zoneId === null) {
    return null;
  }

  return { zoneId, online: mapArray(raw['online'], toPresenceUser) };
}

/** From `ListPresence`. Advisory only. */
export function toListPresence(raw: unknown): ListPresence | null {
  if (!isRecord(raw)) {
    return null;
  }

  const listId = str(raw['listId']);
  if (listId === null) {
    return null;
  }

  return {
    listId,
    viewers: mapArray(raw['viewers'], toPresenceUser),
    editors: mapArray(raw['editors'], toPresenceEditor),
  };
}

/**
 * From `AuthTokens`.
 *
 * Every field is required: a token pair missing any part of itself is not a partially
 * usable session, it is a failed sign in, and treating it as anything else strands the
 * user in a state no screen is written for.
 */
export function toSessionTokens(raw: unknown): SessionTokens | null {
  if (!isRecord(raw)) {
    return null;
  }

  const userId = str(raw['userId']);
  const accessToken = str(raw['accessToken']);
  const refreshToken = str(raw['refreshToken']);
  if (userId === null || accessToken === null || refreshToken === null) {
    return null;
  }

  return {
    userId,
    kind: oneOf(raw['kind'], USER_KINDS, USER_KIND_FALLBACK),
    // Required on the wire since backend plan 0018, but defaulted rather than
    // required here: a pair written to storage before that landed has no username,
    // and rejecting it would sign out every existing session on deploy.
    username: strOr(raw['username'], ''),
    accessToken,
    refreshToken,
  };
}

/** From `UserProfileView` (`GET /v1/account/me`). */
export function toUserProfile(raw: unknown): UserProfile | null {
  if (!isRecord(raw)) {
    return null;
  }

  const userId = str(raw['userId']);
  if (userId === null) {
    return null;
  }

  return {
    userId,
    kind: oneOf(raw['kind'], USER_KINDS, USER_KIND_FALLBACK),
    username: strOr(raw['username'], ''),
    email: nullableStr(raw['email']),
    emailVerified: raw['emailVerified'] === true,
    displayName: nullableStr(raw['displayName']),
    // Left off entirely when the body carries none, rather than set to two nulls. The
    // rename's answer has no `appState`, and two nulls there would read as a new
    // account and send the setup guard after somebody who finished it an hour ago.
    ...(isRecord(raw['appState'])
      ? { appState: toAppState(raw['appState']) }
      : {}),
    // Left off when the body carries no list, for `appState`'s reason: a rename's
    // answer has none, and an empty list there would take the Walks button away from
    // a mapper who only changed their name. A permission this build does not know is
    // dropped, which is the safe direction: no control is drawn for it.
    ...(Array.isArray(raw['permissions'])
      ? {
          permissions: raw['permissions'].filter(
            (one): one is (typeof ACCOUNT_PERMISSIONS)[number] =>
              typeof one === 'string' &&
              (ACCOUNT_PERMISSIONS as readonly string[]).includes(one)
          ),
        }
      : {}),
    // Left off when the body carries no block, for `appState`'s reason: a rename's
    // answer has none, and `ProfileStore` keeps the one it held (velista `0173`).
    ...(isRecord(raw['terms']) ? { terms: toAccountTerms(raw['terms']) } : {}),
  };
}

/**
 * From `AccountMeView.terms` (backend `0231`, section 4.4).
 *
 * Only `acceptanceRequired: true` asks anything of the person, so every unreadable
 * value reads as not required: a prompt nobody can satisfy is worse than one that
 * does not appear, and the server still refuses whatever it must.
 */
export function toAccountTerms(raw: unknown): AccountTerms {
  const record = isRecord(raw) ? raw : {};

  return {
    currentVersion: strOr(record['currentVersion'], ''),
    acceptedVersion: nullableStr(record['acceptedVersion']),
    acceptanceRequired: record['acceptanceRequired'] === true,
  };
}

/**
 * From `TermsAcceptanceView` (`POST /v1/account/terms-acceptances`). Null when the
 * answer names no version.
 */
export function toTermsAcceptance(raw: unknown): TermsAcceptance | null {
  if (!isRecord(raw)) {
    return null;
  }

  const version = str(raw['version']);
  if (version === null) {
    return null;
  }

  return { version, acceptedAt: strOr(raw['acceptedAt'], '') };
}

/**
 * From `UserAppStateView`, on `me` and as the answer of `PATCH /v1/account/app-state`.
 *
 * A timestamp that is not a string reads as null, "not yet". Of the two ways to be
 * wrong that is the cheap one: the setup is offered once more, where the other way
 * would hide it from an account that never saw it.
 */
export function toAppState(raw: unknown): AppState {
  const record = isRecord(raw) ? raw : {};

  return {
    setupCompletedAt: nullableStr(record['setupCompletedAt']),
    tourSeenAt: nullableStr(record['tourSeenAt']),
  };
}

/**
 * From `Paginated<T>`.
 *
 * A body that is not a page at all yields an empty page with no cursor, which reads to
 * a caller as "no more data" and stops a pagination loop rather than spinning it.
 */
export function toPage<T>(
  raw: unknown,
  mapItem: (item: unknown) => T | null
): Page<T> {
  if (!isRecord(raw)) {
    return { items: [], nextCursor: null };
  }

  return {
    items: mapArray(raw['items'], mapItem),
    nextCursor: nullableStr(raw['nextCursor']),
  };
}

/** From the `{ id }` acknowledgement several delete endpoints return. */
export function toDeletedId(raw: unknown): string | null {
  return isRecord(raw) ? str(raw['id']) : null;
}

/** From `ListIdResult`, which is all `PUT /v1/lists/:id/access` answers. */
export function toListIdResult(raw: unknown): string | null {
  return isRecord(raw) ? str(raw['listId']) : null;
}

/**
 * From `ListAccessView` (`GET /v1/lists/:id/access`), which lands with backend plan
 * 0036 section 6 gated on `MANAGE`.
 *
 * It answers `{ listId, entries }`, and only the entries are read: the list id is the
 * one the caller asked about, so carrying it up would be handing the sheet back the
 * argument it passed in. A bare array is still accepted, because it is the same fact in
 * the same shape the `PUT` takes and refusing a payload this function could plainly read
 * would cost the caller the whole sheet.
 *
 * Group staff are absent from it by construction and that is not a gap: they hold all
 * four permissions on every list in the zone by derivation, and the sheet builds their
 * rows from `MembershipStore`, which is the fresher copy.
 *
 * An entry with no membership id is dropped, per the rule at the top of this file: it
 * names nobody, so no row can be drawn for it. An entry whose permissions are missing or
 * unreadable is **kept, with an empty set**, because a row with no access is a real row
 * in this sheet and dropping it would hide a member the caller can grant access to.
 */
export function toListAccessEntries(raw: unknown): readonly ListAccessEntry[] {
  const items = Array.isArray(raw)
    ? raw
    : isRecord(raw)
      ? raw['entries']
      : null;

  return mapArray(items, toListAccessEntry);
}

function toListAccessEntry(raw: unknown): ListAccessEntry | null {
  if (!isRecord(raw)) {
    return null;
  }

  const membershipId = str(raw['membershipId']);
  if (membershipId === null) {
    return null;
  }

  return {
    membershipId,
    permissions: toListPermissions(raw['permissions']),
  };
}

/**
 * `POST /v1/assistant` (backend `0039`, rule A3).
 *
 * The text is what the model wrote, and it is rendered as **text**: nothing here
 * parses it, and nothing downstream renders it as markdown. A reply with no readable
 * text is unrenderable, so this returns `null` and the panel says the turn failed,
 * which is honest — an empty bubble is not.
 *
 * `link` is the half rule A3 exists for. The list the panel offers to open came out of
 * a tool result in the same turn, so it exists and the caller can see it. That
 * guarantee is only worth anything if a malformed link is **dropped** rather than
 * defaulted: a link missing its `listId` cannot address a list, and inventing one
 * would produce exactly the 404 the rule is written to prevent. So it requires both
 * ids and nothing is filled in.
 *
 * Both `link` and `choices` default when absent, which is what makes an older backend
 * readable (plan 0042, section 8): no link and no chips, which is the whole answer
 * anyway. A stray `references` array from that backend is ignored rather than read.
 */
export function toAssistantReply(raw: unknown): AssistantReply | null {
  if (!isRecord(raw)) {
    return null;
  }

  // `reply` on the wire, `text` in this app. The rename is here and nowhere else.
  const text = str(raw['reply']);
  if (text === null) {
    return null;
  }

  const resolution = LIST_RESOLUTIONS[strOr(raw['listResolution'], '')];

  // What the service heard, on a spoken turn (backend `0041`). Carried only when it
  // is genuinely a string: an absent `heard` and one that arrived as some other type
  // both mean the panel does not know the words, and the bubble shows a placeholder
  // rather than a guess. An **empty** string is a real answer and is kept — it means
  // the recording had nothing recognisable in it.
  const heard = raw['heard'];

  return {
    text,
    link: toAssistantListLink(raw['link']),
    choices: mapArray(raw['choices'], toAssistantChoice),
    ...(resolution === undefined ? {} : { listResolution: resolution }),
    ...(typeof heard === 'string' ? { heard } : {}),
  };
}

/**
 * `ListResolutionBranch` on the wire, this app's own words here.
 *
 * A lookup rather than `oneOf`, because the two vocabularies genuinely differ and the
 * map is the translation. An unrecognised branch, or an absent one, comes out
 * `undefined`: the field is optional by contract and nothing here behaves differently
 * for a value it does not know.
 */
const LIST_RESOLUTIONS: Readonly<Record<string, ListResolution | undefined>> = {
  NAMED: 'named',
  CONVERSATION: 'conversation',
  ONLY_LIST: 'onlyList',
  ASKED: 'asked',
};

/**
 * The one link a reply may carry (luna `0046`, section 2).
 *
 * Null in, null out, and null for anything that cannot address a list. The ids are
 * required and neither is defaulted, which is what makes rule A3 hold: a link this app
 * cannot address is dropped rather than half built, and a link that would 404 is never
 * drawn.
 *
 * `zoneLabel` is genuinely nullable on the wire. The server sends the zone's name only
 * when it has decided naming it is worth the words, and this side neither composes it
 * nor counts the zones that would decide it.
 */
function toAssistantListLink(raw: unknown): AssistantListLink | null {
  if (!isRecord(raw)) {
    return null;
  }

  const zoneId = str(raw['zoneId']);
  const listId = str(raw['listId']);

  if (zoneId === null || listId === null) {
    return null;
  }

  return {
    zoneId,
    listId,
    label: strOr(raw['label'], ''),
    zoneLabel: str(raw['zoneLabel']),
  };
}

/**
 * One answer to the question a turn ended with (luna `0046`, section 4).
 *
 * Both halves are required and neither is defaulted. A chip with no `message` sends
 * nothing when it is tapped, and a chip with no `label` is an unreadable target: both
 * are worse than one chip fewer under a question that is still there in words.
 */
function toAssistantChoice(raw: unknown): AssistantChoice | null {
  if (!isRecord(raw)) {
    return null;
  }

  const label = str(raw['label']);
  const message = str(raw['message']);

  return label === null || message === null ? null : { label, message };
}

// --- Shopping profiles (plan 0046; backend 0049) -----------------------------

/**
 * From `LocalizedText`, which the catalog holds for every chain.
 *
 * Neither half is required, because a chain named in one language and not the other is
 * a curation gap rather than an unrenderable record: `inLocale` already falls back to
 * English, and an empty English name renders as an empty row rather than as no row,
 * which is the honest report of what the catalog holds.
 */
export function toLocalizedName(raw: unknown): LocalizedName {
  return isRecord(raw)
    ? { en: strOr(raw['en'], ''), es: strOr(raw['es'], '') }
    : { en: '', es: '' };
}

/** From `SupermarketView` (`GET /v1/catalog/supermarkets`). */
export function toSupermarket(raw: unknown): Supermarket | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  return id === null ? null : { id, name: toLocalizedName(raw['name']) };
}

/**
 * From `ResolvedPostalCodeView` (`POST /v1/account/postal-code-lookups`).
 *
 * A **null `postalCode` is renderable**, unlike a missing id elsewhere in this file:
 * "we could not place you" is what the sheet draws when the point is too far from
 * anything the server ships, and dropping the record would turn an answer into a
 * failure. What is not renderable is a body with no country at all, which is a
 * response this app cannot reason about.
 */
export function toResolvedPostalCode(raw: unknown): ResolvedPostalCode | null {
  if (!isRecord(raw)) {
    return null;
  }

  const country = str(raw['country']);
  return country === null
    ? null
    : { country, postalCode: nullableStr(raw['postalCode']) };
}

/** From `ProfilePostalCodeView`. */
function toProfilePostalCode(raw: unknown): ProfilePostalCode | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  const postalCode = str(raw['postalCode']);

  // The code itself is required and is not defaulted to the empty string: a chip with
  // no code is a chip nobody can act on, and every write names a code, so an invented
  // empty one would become a request the server refuses.
  return id === null || postalCode === null
    ? null
    : {
        id,
        postalCode,
        label: nullableStr(raw['label']),
        position: numOr(raw['position'], 0),
        // Whose code this is (plan 0058, section 4). An unrecognised source reads as
        // the user's own, for the reason on `POSTAL_CODE_SOURCE_FALLBACK`.
        source: oneOf(
          raw['source'],
          POSTAL_CODE_SOURCES,
          POSTAL_CODE_SOURCE_FALLBACK
        ),
      };
}

/** From `ProfileSupermarketPreferenceView`. */
function toChainPreference(raw: unknown): ChainPreference | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  const supermarketId = str(raw['supermarketId']);

  return id === null || supermarketId === null
    ? null
    : { id, supermarketId, excluded: raw['excluded'] === true };
}

/**
 * From `ShoppingProfileView`.
 *
 * `name` is `nullableStr` and **not** `strOr(..., '')`: null is the profile nobody has
 * named, which the page renders as the localized default, and collapsing it to an
 * empty string would erase the difference between unnamed and named nothing.
 */
export function toShoppingProfile(raw: unknown): ShoppingProfile | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  if (id === null) {
    return null;
  }

  return {
    id,
    name: nullableStr(raw['name']),
    isDefault: raw['isDefault'] === true,
    position: numOr(raw['position'], 0),
    minSavingCents: numOr(raw['minSavingCents'], 0),
    postalCodes: mapArray(raw['postalCodes'], toProfilePostalCode),
    // `supermarkets` on the wire, `chains` here, because the preference names the
    // franchise and never one of its shops and the app's own word should say so.
    chains: mapArray(raw['supermarkets'], toChainPreference),
  };
}

/**
 * From the same `ShoppingProfileView`, reading **only** the two generation fields
 * (plan 0049, section 3).
 *
 * A second mapper over one response rather than two fields added to
 * {@link toShoppingProfile}, and the split is the whole safety property: what the
 * profiles page holds is what the profiles page saves, and it cannot hold this. A
 * `PATCH` built from a `ShoppingProfile` therefore has no `generationSources` to send
 * empty, whatever a later editor of that page does.
 */
export function toProfileGenerationScope(
  raw: unknown
): ProfileGenerationScope | null {
  if (!isRecord(raw)) {
    return null;
  }

  const profileId = str(raw['id']);
  if (profileId === null) {
    return null;
  }

  return {
    profileId,
    scope: oneOf(
      raw['generationScope'],
      GENERATION_SCOPES,
      GENERATION_SCOPE_FALLBACK
    ),
    sources: mapArray(raw['generationSources'], (entry) => {
      if (!isRecord(entry)) {
        return null;
      }
      const zoneId = str(entry['zoneId']);
      // A source with no zone is not a narrower scope, it is an entry this build
      // cannot act on, and keeping it would tick nothing while counting as something.
      return zoneId === null
        ? null
        : { zoneId, listId: nullableStr(entry['listId']) };
    }),
  };
}

/** From `PostalCodeCoverageView`. */
export function toPostalCodeCoverage(raw: unknown): PostalCodeCoverage | null {
  if (!isRecord(raw)) {
    return null;
  }

  const postalCode = str(raw['postalCode']);

  // `served` defaults to true rather than false, because the one thing the app does
  // with a false is tell somebody that no chain we know reaches their address. A body
  // this build cannot read must not be what says that.
  return postalCode === null
    ? null
    : { postalCode, served: raw['served'] !== false };
}

/** From `CatalogScopeView` (`GET /v1/catalog/scope`). */
export function toCatalogScope(raw: unknown): CatalogScope | null {
  if (!isRecord(raw)) {
    return null;
  }

  return {
    profileId: nullableStr(raw['profileId']),
    coverage: mapArray(raw['coverage'], toPostalCodeCoverage),
    approximate: raw['approximate'] === true,
  };
}

/**
 * From `BasketHistoryView` (backend `0050` section 7).
 *
 * `name` is `nullableStr` for `toShoppingProfile`'s reason: null is a basket nobody
 * named, which this client displays as its localized generation date, and collapsing it
 * to an empty string would erase the difference between unnamed and named nothing.
 *
 * A summary with no readable `generatedAt` is **dropped**, and that is the one strict
 * field here. The date is not decoration on this object: the history is ordered by it
 * and an unnamed basket's whole display name is built from it, so a row that kept a
 * fabricated `new Date()` would sort itself to the top of somebody's history and title
 * itself today. Dropping it costs one row and is counted, per rule D4.
 */
export function toBasketSummary(raw: unknown): BasketSummary | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  const generatedAt = date(raw['generatedAt']);
  if (id === null || generatedAt === null) {
    return null;
  }

  return {
    id,
    kind: oneOf(raw['kind'], BASKET_KINDS, BASKET_KIND_FALLBACK),
    name: nullableStr(raw['name']),
    status: oneOf(raw['status'], BASKET_STATUSES, BASKET_STATUS_FALLBACK),
    generatedAt,
    lineCount: numOr(raw['lineCount'], 0),
    settledLineCount: numOr(raw['settledLineCount'], 0),
    // Zero where the field is missing, which is a server older than backend `0053`.
    // That is the right fallback rather than a lucky one: the screens draw the
    // breakdown only when the two add up to the finished count, so a pair of zeroes
    // reads as "no breakdown" and the copy falls back to "finished" on its own.
    boughtLineCount: numOr(raw['boughtLineCount'], 0),
    notAvailableLineCount: numOr(raw['notAvailableLineCount'], 0),
    presentCount: numOr(raw['presentCount'], 0),
  };
}

/**
 * From `SharedBasketHeaderView` (backend `0114`, section 8): a summary plus who
 * shared it and when.
 *
 * The owner and the date are required. A row with no owner could not say whose basket
 * it is, which is the one thing the Shared lists tab adds to a row.
 */
export function toSharedBasketSummary(
  raw: unknown
): SharedBasketSummary | null {
  const summary = toBasketSummary(raw);
  if (summary === null || !isRecord(raw)) {
    return null;
  }

  const owner = raw['owner'];
  const sharedAt = date(raw['sharedAt']);
  if (!isRecord(owner) || sharedAt === null) {
    return null;
  }

  const userId = str(owner['userId']);
  if (userId === null) {
    return null;
  }

  return {
    ...summary,
    owner: { userId, name: strOr(owner['name'], '') },
    sharedAt,
  };
}

/**
 * From `ContactView` (backend `0114`, section 2): one membership in a group the reader
 * shares. All three fields are required, because a person with no group has no section
 * to be drawn in and a person with no id cannot be chosen.
 */
export function toContact(raw: unknown): Contact | null {
  if (!isRecord(raw)) {
    return null;
  }

  const userId = str(raw['userId']);
  const zoneId = str(raw['zoneId']);
  const username = str(raw['username']);
  return userId === null || zoneId === null || username === null
    ? null
    : { userId, zoneId, username };
}

/**
 * From `BasketRunResult` (backend `0050` section 4), keeping the summary alone.
 *
 * The create answers the whole basket, lines and origins and options included, and this
 * client reads a summary out of it. That is deliberate: the sheet's next act is to
 * navigate to the basket screen, which fetches what it needs for itself, so holding the
 * lines here would be caching a copy that the basket screen immediately supersedes.
 *
 * The response carries no `lineCount`, having sent the lines themselves, so the counts
 * are taken from the array. `settledLineCount` is zero on a basket composed a moment
 * ago, and is read rather than assumed for the idempotent replay: the same key returns
 * the **first** run, which by then may have been half shopped.
 */
export function toBasketRun(raw: unknown): BasketRun | null {
  if (!isRecord(raw)) {
    return null;
  }

  // Under `basket` since backend 0159. The old `list` key rides beside it for
  // one release and is not read.
  const list = toBasketFromView(raw['basket']);
  return list === null ? null : { list };
}

/**
 * From `BasketHeaderView`, the **whole** basket, keeping only what a summary holds.
 *
 * The create answers one of these and so do the two owner realtime events, none of
 * which carry the two counts the summary listing serves, having sent the lines
 * themselves. So the counts are derived here, in one place, rather than at each of the
 * three call sites where they would eventually disagree.
 *
 * A line counts as settled when its settled quantity has caught up with what was asked
 * for. That is the same arithmetic the row draws, and it is why a `NOT_AVAILABLE`
 * outcome counts too: it closes the outstanding amount without claiming anything was
 * bought (backend `0051` section 6), so the line is done and the card should say so.
 *
 * A line asking for nothing is not counted as settled, because zero is not an amount
 * somebody worked through, and counting it would let an empty basket report itself
 * finished.
 */
export function toBasketFromView(raw: unknown): BasketSummary | null {
  const summary = toBasketSummary(raw);
  if (summary === null || !isRecord(raw)) {
    return null;
  }

  const lines = Array.isArray(raw['lines']) ? raw['lines'] : [];
  const settled = lines.filter((line) => {
    if (!isRecord(line)) {
      return false;
    }
    const wanted = numOr(line['quantity'], 0);
    return wanted > 0 && numOr(line['settledQuantity'], 0) >= wanted;
  }).length;

  return { ...summary, lineCount: lines.length, settledLineCount: settled };
}

/**
 * What a `basket.updated` frame says moved (velista `0155`): the header of one
 * basket, and nothing that a summary counts.
 *
 * Its own shape rather than a `BasketSummary` with holes. A summary carries counts and
 * a date that other code trusts, and the event carries neither.
 */
export interface BasketHeaderUpdate {
  readonly basketId: string;
  readonly kind: BasketKind;
  readonly name: string | null;
  readonly status: BasketStatus;
}

/**
 * From the payload of `basket.updated` (backend `0139`, section 4), which is
 * `{ basketId, kind, name, status }` and not the basket view `basket.created` sends.
 *
 * All four are required on the wire, so a payload missing one is dropped. `name` has
 * to be present as a string or null, because an absent name and a basket with its
 * name cleared would otherwise read the same. An unknown kind or status reads as the
 * fallback, as it does on every other basket read.
 */
export function toBasketUpdated(raw: unknown): BasketHeaderUpdate | null {
  if (!isRecord(raw)) {
    return null;
  }

  const basketId = str(raw['basketId']);
  const name = raw['name'];
  if (
    basketId === null ||
    basketId === '' ||
    typeof raw['kind'] !== 'string' ||
    typeof raw['status'] !== 'string' ||
    (name !== null && typeof name !== 'string')
  ) {
    return null;
  }

  return {
    basketId,
    kind: oneOf(raw['kind'], BASKET_KINDS, BASKET_KIND_FALLBACK),
    name,
    status: oneOf(raw['status'], BASKET_STATUSES, BASKET_STATUS_FALLBACK),
  };
}
