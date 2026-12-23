import {
  BASKET_CHANGE_MARKS,
  BASKET_KIND_FALLBACK,
  BASKET_KINDS,
  BASKET_LISTS_EMPTY_REASONS,
  BASKET_ROW_NOTES,
  BASKET_ROW_STATE_FALLBACK,
  BASKET_ROW_STATES,
  BASKET_STATUS_FALLBACK,
  BASKET_STATUSES,
  BASKET_USUAL_STATES,
  LINE_UNIT_FALLBACK,
  LINE_UNITS,
  PARTICIPANT_KIND_FALLBACK,
  PARTICIPANT_KINDS,
  type Basket,
  type BasketChangeMark,
  type BasketCommentListRef,
  type BasketEntryAct,
  type BasketEntryPatch,
  type BasketLinkPreview,
  type BasketListRef,
  type BasketMarks,
  type BasketMergeRequired,
  type BasketMergeRequiredBasket,
  type BasketMergeRequiredList,
  type BasketParticipant,
  type BasketPresenceEntry,
  type BasketPriceScope,
  type BasketProduct,
  type BasketProductAtShop,
  type BasketProductList,
  type BasketProductLists,
  type BasketProgress,
  type BasketRow,
  type BasketRowEntry,
  type BasketRowResult,
  type BasketRowUsual,
  type BasketSession,
  type BasketShareLink,
  type BasketShop,
  type LineUnit,
  type LiveBasketSummary,
  type ScopeLocation,
} from '@portfolio/velista/models';
import { toAbsorbedExtra, toCounted } from './absorbed-extra-mapper';
import { toAddOutcome } from './add-choice-mappers';
import { toProductCategories } from './category-mappers';
import { toLocalizedName, toPieceEstimate, toProductOffer } from './mappers';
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
import { toSectionIds, toShopSectionNames } from './shop-section-mappers';

/**
 * The basket, from the wire (velista `0044`; backend `0050` and `0051`).
 *
 * A file of its own rather than more of `mappers.ts`, which is already long, and
 * because everything here shares one rule that applies nowhere else in the app.
 *
 * ## Redaction is a list the reader was served
 *
 * Backend `0051` redacted **by omission**, key by key, and these mappers kept the
 * difference between absent, empty and null with `in` checks. Backend `0136`
 * replaced the whole of that with one collection: {@link Basket.lists} holds the
 * covered lists this reader holds `WRITE` on, and an entry naming a list that is
 * not in it is one this reader may not place. So there is one question here and
 * one answer, and {@link toBasketRowEntry} drops an unserved list id to null
 * rather than leaving a name the rest of the client would have to gate again.
 *
 * `userAgent` is the one field still redacted by omission, on a participant, and
 * it keeps its `in` check.
 *
 * ## Nothing here counts
 *
 * `left`, `bought`, `asked`, the state, the note and the progress are all read
 * (backend `0130`, section 4). No mapper derives one from another, and a basket
 * whose `progress` will not map is **refused**: the alternative is to recount,
 * and recounting is what velista `0090` removed.
 *
 * Rule D4 applies as everywhere else: every parameter is `unknown`, nothing
 * throws, and a row that will not map is dropped rather than costing the page.
 */

/**
 * From `BasketParticipantView`.
 *
 * `userAgent` becomes `device`, which is what the sheet calls it, and stays
 * absent when the wire omits it. That is the difference between "guests do not
 * inspect each other" and "this person's device is unknown", and the sheet draws
 * no row for the first and an unknown row for the second.
 */
export function toBasketParticipant(raw: unknown): BasketParticipant | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  if (id === null) {
    return null;
  }

  const participant: BasketParticipant = {
    id,
    kind: oneOf(raw['kind'], PARTICIPANT_KINDS, PARTICIPANT_KIND_FALLBACK),
    displayName: nullableStr(raw['displayName']),
    // Absent on a basket served by a backend before luna `0054`, and absent for a
    // guest, who has no account. Both read as null and both fall through to the same
    // place, which is what lets the two sides ship in either order.
    username: nullableStr(raw['username']),
    guestNumber:
      typeof raw['guestNumber'] === 'number' ? raw['guestNumber'] : null,
    userId: nullableStr(raw['userId']),
    joinedAt: date(raw['joinedAt']),
    lastSeenAt: date(raw['lastSeenAt']),
    shareLinkId: nullableStr(raw['shareLinkId']),
    // When their visit ends (backend `0140`, section 8). Null for the owner and
    // for a named person, and null on a backend before that plan, which reads
    // as "this person does not expire" and is the safe way to be wrong: the
    // screens it feeds say a sentence and grant nothing, so the worst a missing
    // date costs is a warning nobody was shown.
    expiresAt: date(raw['expiresAt']),
  };

  return 'userAgent' in raw
    ? { ...participant, device: nullableStr(raw['userAgent']) }
    : participant;
}

/**
 * From `ParticipantPresenceEntry`: one person **connected right now**.
 *
 * Not {@link toBasketParticipant} with fewer fields, though it looks like it. The key
 * is `participantId` rather than `id`, and there is deliberately no device and no join
 * time on the wire at all: presence says somebody is here and never what they are
 * holding (backend `0051`, section 7).
 *
 * The id is the only thing required. A kind this build does not know falls back rather
 * than dropping the entry, because a face missing from a shop is a worse answer than a
 * face whose badge is wrong.
 */
export function toBasketPresenceEntry(
  raw: unknown
): BasketPresenceEntry | null {
  if (!isRecord(raw)) {
    return null;
  }

  const participantId = str(raw['participantId']);
  if (participantId === null) {
    return null;
  }

  return {
    participantId,
    kind: oneOf(raw['kind'], PARTICIPANT_KINDS, PARTICIPANT_KIND_FALLBACK),
    displayName: nullableStr(raw['displayName']),
    guestNumber:
      typeof raw['guestNumber'] === 'number' ? raw['guestNumber'] : null,
    userId: nullableStr(raw['userId']),
  };
}

/**
 * From `BasketRowEntryView`: one covered list line inside a row.
 *
 * `listId` is whatever the server sent. {@link restrictRowToServedLists} is what
 * drops one the basket served no ref for, and it is applied once per row by
 * whoever holds the refs: {@link toBasket} as it reads them, and the store as it
 * folds a write's answer.
 *
 * The numbers are clamped at zero. A negative `left` is a server defect this
 * client does not draw, and zero is the state that offers nothing rather than the
 * state that offers the wrong thing.
 */
function toBasketRowEntry(
  raw: unknown,
  rowUnit: LineUnit = LINE_UNIT_FALLBACK
): BasketRowEntry | null {
  if (!isRecord(raw)) {
    return null;
  }

  const lineId = str(raw['lineId']);
  if (lineId === null) {
    return null;
  }

  const bought = atLeastZero(raw['bought']);
  const left = atLeastZero(raw['left']);

  return {
    lineId,
    listId: str(raw['listId']),
    // The line's own words (backend `0201`, section 3). Empty when absent, which
    // is a gateway before that plan: the sheet then draws the list and its zone
    // with no line name, and the search has nothing more to match.
    content: strOr(raw['content'], ''),
    itemIds: mapArray(raw['itemIds'], str),
    favoriteItemId: str(raw['favoriteItemId']),
    // False on anything but an explicit true, for `demandEditable`'s reason: the
    // server owns the rule, and a value this build cannot read grants nothing.
    canWrite: raw['canWrite'] === true,
    tripItemId: str(raw['tripItemId']),
    skipped: raw['skipped'] === true,
    closed: raw['closed'] === true,
    act: toBasketEntryAct(raw['act']),
    // Zero when absent, which is a gateway before backend `0204`: every patch is
    // then at least as new as the entry, and the store applies it.
    version: atLeastZero(raw['version']),
    // The entry view names no unit: a row is one unit (backend `0246` M6), so
    // an entry counts in its row's. A write answer has no row, and the store
    // puts each entry back into the row that holds it.
    unit: oneOf(raw['unit'], LINE_UNITS, rowUnit),
    pieceEstimate: toPieceEstimate(raw['pieceEstimate']),
    left,
    bought,
    // Zero when absent, which is a gateway without backend `0188` behind it, and
    // zero when it is not a number (velista `0131`). Zero draws nothing.
    boughtElsewhere: atLeastZero(raw['boughtElsewhere']),
    // What the list asks for, from the wire since backend `0274`, which keeps it
    // still when a buy goes above it (velista `0201`, target state 10). The sum
    // is only the fallback for a gateway that does not send it, which meant
    // exactly that sum.
    asked: 'asked' in raw ? atLeastZero(raw['asked']) : bought + left,
    state: oneOf(raw['state'], BASKET_ROW_STATES, BASKET_ROW_STATE_FALLBACK),
    // `APPROVED` or `PENDING`, and never `REJECTED`: a rejected line is not
    // covered, so it is never an entry. Anything else reads as approved, which is
    // the quiet direction — an unreadable value costs a caption rather than
    // putting one under a row the household already agreed to.
    awaitingApproval: raw['approvalStatus'] === 'PENDING',
    // False on anything but an explicit true. The server owns this rule and asks
    // it of the basket's owner, so a value this client cannot read means it has
    // not been told the control is allowed, and velista `0092` draws none.
    demandEditable: raw['demandEditable'] === true,
    // Backend `0281`. A whole number from zero, else null, which is what the
    // server sends a reader who cannot read the list and what an older server
    // means by sending nothing: the comments part then draws no number.
    commentCount: wholeOrNull(raw['commentCount']),
    // Backend `0281`. Kept only when `commentLists` names it, which
    // `restrictRowToServedLists` checks as it checks `listId`.
    commentListId: str(raw['commentListId']),
    // Backend `0283`. Null for any chain, and for an older server.
    preferredSupermarketId: str(raw['preferredSupermarketId']),
    // Backend `0283`. Only an explicit true lets the reader choose, for
    // `demandEditable`'s reason.
    canChooseSupermarket: raw['canChooseSupermarket'] === true,
    // Backend `0298`. What the line stores; null for none and for an older server.
    categoryId: str(raw['categoryId']),
  };
}

/** A whole number from zero, or null for anything else. */
function wholeOrNull(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0
    ? raw
    : null;
}

/**
 * From `BasketEntryAct` (backend `0204`, section 2): the newest act of a basket on
 * one line. Null without an instant, because an act is only read to order it
 * against another, and an act with no time cannot be ordered.
 */
function toBasketEntryAct(raw: unknown): BasketEntryAct | null {
  if (!isRecord(raw)) {
    return null;
  }
  const at = str(raw['at']);
  const outcome = str(raw['outcome']);
  return at === null || outcome === null
    ? null
    : { participantId: str(raw['participantId']), at, outcome };
}

/**
 * From `BasketRowView`: one thing to buy, however many households asked for it.
 *
 * Refused without a `rowKey`, without a `content` and without an `entries` array,
 * because each of the three is something the screen cannot draw a row without: no
 * key means no sheet and no write, no content means a blank row, and no entries
 * array means the wire sent something this build does not understand.
 *
 * **A row with no entry is refused, unless its state is `REMOVED`.** Every entry
 * of such a row left the coverage, which is exactly what that state means, so an
 * empty `entries` there is the truth rather than a failure to read one.
 */
export function toBasketRow(raw: unknown): BasketRow | null {
  if (!isRecord(raw)) {
    return null;
  }

  const rowKey = str(raw['rowKey']);
  const content = str(raw['content']);
  if (rowKey === null || content === null || !Array.isArray(raw['entries'])) {
    return null;
  }

  const state = oneOf(
    raw['state'],
    BASKET_ROW_STATES,
    BASKET_ROW_STATE_FALLBACK
  );
  // What the row counts (velista `0182`), a count when absent or unknown.
  const unit = oneOf(raw['unit'], LINE_UNITS, LINE_UNIT_FALLBACK);
  const entries = mapArray(raw['entries'], (entry) =>
    toBasketRowEntry(entry, unit)
  );
  if (entries.length === 0 && state !== 'REMOVED') {
    return null;
  }

  const note = oneOfOrNull(raw['note'], BASKET_ROW_NOTES);
  const bought = atLeastZero(raw['bought']);
  const left = atLeastZero(raw['left']);

  return {
    rowKey,
    content,
    unit,
    left,
    bought,
    // Read where the wire states it, and the sum where it does not, which is the
    // same arithmetic backend `0130` section 4 defines it by. Never `bought`
    // plus something this client worked out.
    asked: 'asked' in raw ? atLeastZero(raw['asked']) : bought + left,
    // Read and never summed from the entries here (velista `0131`). Missing or
    // malformed is zero, which draws the row exactly as it was before.
    boughtElsewhere: atLeastZero(raw['boughtElsewhere']),
    state,
    note,
    // Null exactly when the note is, which the server promises and this enforces:
    // a time with no fact behind it is a caption with nothing to say.
    noteAt: note === null ? null : date(raw['noteAt']),
    // Null on every row until backend `0138` produces one, and null for a value
    // this build does not know. Velista `0093` draws it; nothing draws it yet.
    mark: oneOfOrNull(raw['mark'], BASKET_CHANGE_MARKS),
    awaitingApproval: raw['awaitingApproval'] === true,
    // The one product of the row, or null for a row whose lines hold none
    // (backend `0201`). A server before that plan sent `optionIds` instead, and
    // its rows read as rows with no product, which draw their own words.
    productId: str(raw['productId']),
    // Backend `0298`. Null for a row with a product, for a row nobody put in a
    // category, and for an older server.
    categoryId: str(raw['categoryId']),
    touchedBy: nullableStr(raw['touchedBy']),
    touchedAt: date(raw['touchedAt']),
    entries,
    usual: toBasketRowUsual(raw['usual']),
  };
}

/**
 * From `BasketRowUsualView`: how often a row was bought at the read's chain
 * (backend `0165`, section 2; velista `0104`).
 *
 * Null for anything but a record with a state this build knows. That covers the
 * wire's own null, which is every row of a read with no shop and the row every
 * write answers, and it covers a state added after this build: a row with no
 * `usual` is kept by the filter and carries no message, which is the safe way to
 * misunderstand one.
 *
 * The two numbers are **read, never worked out**. Floored at zero because a
 * negative count is a defect rather than a number; nothing else is done to them.
 */
function toBasketRowUsual(raw: unknown): BasketRowUsual | null {
  if (!isRecord(raw)) {
    return null;
  }
  const state = oneOfOrNull(raw['state'], BASKET_USUAL_STATES);
  if (state === null) {
    return null;
  }
  return {
    state,
    bought: atLeastZero(raw['bought']),
    of: atLeastZero(raw['of']),
  };
}

/**
 * From `BasketListRef`: a covered list this reader holds `WRITE` on.
 *
 * Every field is required. A ref exists to head a section and to caption an
 * entry, and half of one renders as a heading with no words in it.
 */
/**
 * Drop every entry's list id the reader was not served a ref for.
 *
 * **The whole of this scope's redaction rule, in one function.** A guest is served
 * no refs, so every entry they hold is unplaceable; a co shopper is served their
 * own. Doing it here rather than at each call site is what stops the filter, the
 * grouping and the entries pane from answering "may I name this list" three ways.
 *
 * By identity when nothing is dropped, which is the ordinary case: the server
 * redacts consistently per reader, so a row whose ids all have refs comes back as
 * the same object and nothing above it re-renders.
 */
export function restrictRowToServedLists(
  row: BasketRow,
  served: ReadonlySet<string>,
  readOnly?: ReadonlySet<string>
): BasketRow {
  // A list read and not written is named by `commentLists` (backend `0281`), so
  // an id it has no ref for is dropped by the same rule. Without the set, as on
  // a write's answer, the id is kept as the server sent it.
  const unread = (entry: BasketRowEntry): boolean =>
    readOnly !== undefined &&
    entry.commentListId !== null &&
    !readOnly.has(entry.commentListId);
  const unserved = row.entries.some(
    (entry) =>
      (entry.listId !== null && !served.has(entry.listId)) || unread(entry)
  );
  if (!unserved) {
    return row;
  }

  return {
    ...row,
    entries: row.entries.map((entry) => {
      const listId =
        entry.listId !== null && !served.has(entry.listId)
          ? null
          : entry.listId;
      const commentListId = unread(entry) ? null : entry.commentListId;
      return listId === entry.listId && commentListId === entry.commentListId
        ? entry
        : { ...entry, listId, commentListId };
    }),
  };
}

function toBasketListRef(raw: unknown): BasketListRef | null {
  if (!isRecord(raw)) {
    return null;
  }

  const listId = str(raw['listId']);
  const name = str(raw['name']);
  const zoneId = str(raw['zoneId']);
  const zoneName = str(raw['zoneName']);

  if (
    listId === null ||
    name === null ||
    zoneId === null ||
    zoneName === null
  ) {
    return null;
  }

  return { listId, name, zoneId, zoneName };
}

/**
 * From `BasketCommentListRef` (backend `0281`): a covered list the reader reads
 * and does not write. Required as a list ref is, and `canComment` false unless
 * the server says true.
 */
function toBasketCommentListRef(raw: unknown): BasketCommentListRef | null {
  const ref = toBasketListRef(raw);
  return ref === null || !isRecord(raw)
    ? null
    : { ...ref, canComment: raw['canComment'] === true };
}

/**
 * From `BasketProgress`: what the basket comes to, by the server.
 *
 * Null rather than a zeroed default when it cannot be read, and the two callers
 * both refuse on that null. Counting the rows instead would be a second
 * arithmetic, and a second arithmetic is what velista `0090` exists to remove.
 *
 * `pending` is lifted out by the caller rather than kept here, because a
 * {@link BasketProgress} is also what `basketRowsProgress` answers for a section,
 * and a section has no honest pending to state.
 */
function toBasketProgress(raw: unknown): BasketProgress | null {
  if (!isRecord(raw)) {
    return null;
  }

  return {
    done: atLeastZero(raw['done']),
    unavailable: atLeastZero(raw['unavailable']),
    total: atLeastZero(raw['total']),
  };
}

/** A count off the wire, floored at zero. A negative is a defect, not a number. */
function atLeastZero(raw: unknown): number {
  return Math.max(0, numOr(raw, 0));
}

/**
 * From `BasketRowResult`: what every write on a row answers (backend `0201`,
 * section 4).
 *
 * The lines of the write as they now stand, and no row. Refused without an
 * `entries` array, because the store puts these lines back into its rows and an
 * answer it cannot read is one it must not half apply: the caller reads the basket
 * again instead. An entry that will not map is dropped, which reads as a line that
 * left the basket until the read that follows every write says otherwise.
 *
 * The answer's `progress` is not read. Core counts it with no prices, and it can
 * be one off the read's (backend `0201`, "What the build decided", point 1), so the
 * page counts its header over the rows it holds.
 *
 * The list ids are **not** gated here, because there are no refs in this answer
 * to gate them against. The store gates them as it folds.
 */
export function toBasketRowResult(raw: unknown): BasketRowResult | null {
  if (!isRecord(raw) || !Array.isArray(raw['entries'])) {
    return null;
  }

  // Only the line add names it (backend `0260`); every other write leaves it out.
  const addOutcome = toAddOutcome(raw['addOutcome']);
  // Only a demand or an add sent with `reportExtra` that raised the line names it
  // (backend `0276`), and only the count names `counted`. Either one this build
  // cannot read whole is left out, and a left out `extra` asks nothing.
  const extra = toAbsorbedExtra(raw['extra']);
  const counted = toCounted(raw['counted']);
  return {
    entries: mapArray(raw['entries'], (entry) => toBasketRowEntry(entry)),
    skippedCount: atLeastZero(raw['skippedCount']),
    ...(addOutcome === null ? {} : { addOutcome }),
    ...(extra === null ? {} : { extra }),
    ...(counted === null ? {} : { counted }),
  };
}

/**
 * From `BasketProductListsView` (`GET /v1/baskets/:id/products/:itemId/lists`,
 * backend `0201`, section 5, and `GET /v1/baskets/:id/rows/:rowKey/lists`,
 * backend `0280`): the covered lists that could take a row.
 *
 * Null for a body with no `lists` array, which the sheet draws as a read that
 * failed. A list without its ids or names is dropped, because a row naming no list
 * is a control that says nothing. The line fields go together: a line with no id
 * cannot be raised, so it reads as no line, and the list then adds one.
 *
 * `reason` is kept when it is one of the codes this build knows, and dropped
 * otherwise (velista `0210`, target state 4): the sheet reads an absent reason as
 * `ON_EVERY_LIST`.
 */
export function toBasketProductLists(raw: unknown): BasketProductLists | null {
  if (!isRecord(raw) || !Array.isArray(raw['lists'])) {
    return null;
  }
  const reason = oneOfOrNull(raw['reason'], BASKET_LISTS_EMPTY_REASONS);
  return {
    lists: mapArray(raw['lists'], toBasketProductList),
    ...(reason === null ? {} : { reason }),
  };
}

function toBasketProductList(raw: unknown): BasketProductList | null {
  if (!isRecord(raw)) {
    return null;
  }
  const listId = str(raw['listId']);
  const listName = str(raw['listName']);
  const zoneId = str(raw['zoneId']);
  const zoneName = str(raw['zoneName']);
  if (
    listId === null ||
    listName === null ||
    zoneId === null ||
    zoneName === null
  ) {
    return null;
  }
  const lineId = str(raw['lineId']);
  return {
    listId,
    listName,
    zoneId,
    zoneName,
    lineId,
    lineName: lineId === null ? null : strOr(raw['lineName'], ''),
    quantity: lineId === null ? null : atLeastZero(raw['quantity']),
  };
}

/**
 * Every place a rename's name is taken, from a `line_merge_required` refusal's
 * `details` (backend `0113`, section 4). Null when the details cannot be read.
 *
 * **All or nothing, unlike `mapArray`.** A row dropped here is a merge the reader
 * would confirm without being shown it, so one unreadable row refuses the whole
 * question, and the sheet says the save failed instead of asking half of it.
 */
export function toBasketMergeRequired(
  details: unknown
): BasketMergeRequired | null {
  if (!isRecord(details) || !Array.isArray(details['lists'])) {
    return null;
  }

  const lists: BasketMergeRequiredList[] = [];
  for (const raw of details['lists']) {
    const row = toMergeRequiredList(raw);
    if (row === null) {
      return null;
    }
    lists.push(row);
  }

  let basket: BasketMergeRequiredBasket | null = null;
  if (details['basket'] !== null && details['basket'] !== undefined) {
    basket = toMergeRequiredBasket(details['basket']);
    if (basket === null) {
      return null;
    }
  }

  // A refusal that names no place at all asks nothing, so it is not a question.
  return lists.length === 0 && basket === null ? null : { lists, basket };
}

function toMergeRequiredList(raw: unknown): BasketMergeRequiredList | null {
  if (!isRecord(raw)) {
    return null;
  }
  const listId = str(raw['listId']);
  const listName = str(raw['listName']);
  const otherQuantity = nullableNum(raw['otherQuantity']);
  return listId === null || listName === null || otherQuantity === null
    ? null
    : {
        listId,
        listName,
        // The zone is the second line of a row, so a missing one costs a line of
        // text rather than the whole question.
        zoneName: strOr(raw['zoneName'], ''),
        otherQuantity,
      };
}

function toMergeRequiredBasket(raw: unknown): BasketMergeRequiredBasket | null {
  if (!isRecord(raw)) {
    return null;
  }
  // The line id the refusal names is the other row's anchor, which is that row's
  // key: the refusal is about a line on a list, and a row is keyed by one.
  const otherRowKey = str(raw['otherLineId']);
  const otherQuantity = nullableNum(raw['otherQuantity']);
  return otherRowKey === null || otherQuantity === null
    ? null
    : { otherRowKey, otherQuantity };
}

/**
 * From catalog's `ItemView`, kept to what a row and the swap sheet draw.
 *
 * `bestOffer` is read since velista `0062`: the cheapest price at the run's
 * scopes, or null. What is still **not** read into anything is a claim about the
 * pick, which backend `0050` resolves to the first option added rather than the
 * cheapest; the sheet marks the cheapest option and leaves the pick alone.
 */
function toBasketProduct(raw: unknown): BasketProduct | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  return id === null
    ? null
    : {
        id,
        name: toLocalizedName(raw['name']),
        brand: nullableStr(raw['brand']),
        imageUrl: nullableStr(raw['imageUrl']),
        productGroupId: nullableStr(raw['productGroupId']),
        size: typeof raw['unitSize'] === 'number' ? raw['unitSize'] : null,
        unit: nullableStr(raw['defaultUnit']),
        approxWeight: positiveNum(raw['approxWeight']),
        quantityStep: quantityStepOf(raw['quantityStep']),
        packCount: countOf(raw['packCount']),
        pieceCount: countOf(raw['pieceCount']),
        // Each offer carries its own `unitBasis`, read by `toProductOffer`, so the
        // unit price line names the basis of the offer it draws, the shop's
        // included. A basket product has no basis of its own.
        offer: toProductOffer(raw['bestOffer']),
        // Every scope's offer (velista `0078`, section 2). Absent for every caller
        // but the basket read, which is the only one that asks backend `0109` for
        // `offers: 'all'`, and absent from an older gateway; both map to an empty
        // list, which draws as a basket nobody has priced rather than as a basket
        // nothing is listed in. An entry with no scope id is dropped by
        // `toProductOffer`, since a price nothing can be attributed to is a price no
        // shop charges.
        offers: mapArray(raw['offers'], toProductOffer),
        // What the read's shop says (velista `0102`). Null for a read at no shop,
        // and null from a gateway without backend `0163` behind it, which draws
        // exactly as "any of your shops" does.
        atShop: toBasketProductAtShop(raw['atShop']),
        // Rows of the catalog's tree, in its order (velista `0118`, backend
        // `0166`). An unreadable one is dropped rather than folded onto a
        // constant, and a product left with none goes under "No category": a line
        // whose aisle this build cannot name is still a line to buy.
        categories: toProductCategories(raw['categories']),
        // Which of the read's shop's sections hold it (velista `0120`, backend
        // `0167`). Absent on a read at no shop and when the server could not read
        // the shop's sections, both null; an empty list is kept, since it says no
        // section of this shop holds the product.
        sectionIds: toSectionIds(raw['sectionIds']),
      };
}

/**
 * From `BasketProductAtShopView` (velista `0102`; backend `0163`, section 2).
 *
 * Each field degrades to null on its own, which is always the least claiming
 * reading. A price with no scope is dropped with the scope, because a settle sends
 * the scope and a number nothing can be attributed to is a price no shop charges.
 * An availability that is not a boolean is unknown, which is never drawn, and
 * never false, which is: a malformed field must not mark a row missing.
 */
function toBasketProductAtShop(raw: unknown): BasketProductAtShop | null {
  if (!isRecord(raw)) {
    return null;
  }

  const priceScopeId = str(raw['priceScopeId']);
  const price = priceScopeId === null ? null : nullableNum(raw['price']);
  const available = raw['available'];
  return {
    priceScopeId: price === null ? null : priceScopeId,
    price,
    currency: price === null ? null : nullableStr(raw['currency']),
    available: typeof available === 'boolean' ? available : null,
  };
}

/**
 * From `BasketShopView`: the shop a basket was started at (velista `0102`).
 *
 * Null without an id or a chain, because the fieldset draws both: a shop that
 * cannot be named cannot be drawn, and the lock is `lockedShopId` either way.
 * `inProfile` is read as a boolean or not at all, and not at all draws no note,
 * which is the reading that claims nothing.
 */
export function toBasketShop(raw: unknown): BasketShop | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  if (id === null || !isRecord(raw['supermarketName'])) {
    return null;
  }

  const inProfile = raw['inProfile'];
  return {
    id,
    supermarketId: str(raw['supermarketId']),
    chain: toLocalizedName(raw['supermarketName']),
    label: isRecord(raw['label']) ? toLocalizedName(raw['label']) : null,
    address: nullableStr(raw['address']),
    city: nullableStr(raw['city']),
    postalCode: nullableStr(raw['postalCode']),
    inProfile: typeof inProfile === 'boolean' ? inProfile : null,
    logoUrl: nullableStr(raw['supermarketLogoUrl']),
    sections: toShopSectionNames(raw['sections']),
  };
}

/** From `BasketScopeLocationView`: one shop, as much of it as the sheet draws. */
function toScopeLocation(raw: unknown): ScopeLocation | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['supermarketLocationId']);
  return id === null
    ? null
    : {
        id,
        label: isRecord(raw['label']) ? toLocalizedName(raw['label']) : null,
        address: nullableStr(raw['address']),
        city: nullableStr(raw['city']),
        postalCode: nullableStr(raw['postalCode']),
        sections: toShopSectionNames(raw['sections']),
      };
}

/**
 * From `BasketPriceScopeView` (velista `0062`, section 3).
 *
 * `locations` degrades to empty rather than absent, and that is the model's
 * own rule and not a mapper's shortcut: a reader the server withheld the shops
 * from and a scope catalog cannot place both draw the chain alone, and nothing
 * anywhere branches on which it was.
 */
function toBasketPriceScope(raw: unknown): BasketPriceScope | null {
  if (!isRecord(raw)) {
    return null;
  }

  const priceScopeId = str(raw['priceScopeId']);
  return priceScopeId === null
    ? null
    : {
        priceScopeId,
        supermarketId: str(raw['supermarketId']),
        logoUrl: nullableStr(raw['supermarketLogoUrl']),
        supermarketName: toLocalizedName(raw['supermarketName']),
        locations: mapArray(raw['locations'], toScopeLocation),
        // Only a JSON false says the scope prices nothing here (backend `0213`).
        // A server from before it named only the scopes that quote something,
        // so a missing field draws the chain as it always did.
        quotesBasket: raw['quotesBasket'] !== false,
      };
}

/**
 * From the gateway's `GET /v1/baskets/:id`.
 *
 * Null when there is no reader and null when there is no progress, and the two
 * refusals are the same kind of refusal. `me` is what every attribution on the
 * screen resolves against, so a basket that cannot say who is holding it cannot
 * be drawn. `progress` is what the sentence above the rows says, and the only
 * other way to answer it is to count the rows, which is the arithmetic backend
 * `0130` took over.
 *
 * Everything else degrades rather than failing, which is what a person standing
 * in an aisle needs: a row that will not map is dropped, and a catalog that was
 * unreachable costs the product captions and not the page.
 *
 * ## The lists are read first, and that is the order
 *
 * {@link toBasketRowEntry} drops a list id the basket served no ref for, so the
 * refs have to exist before a single row is read. That is the whole of this
 * scope's redaction, done once here rather than at every reader of an entry.
 */
export function toBasket(raw: unknown): Basket | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  const me = toBasketParticipant(raw['me']);
  const progress = toBasketProgress(raw['progress']);
  if (id === null || me === null || progress === null) {
    return null;
  }

  const lists = mapArray(raw['lists'], toBasketListRef);
  const served = new Set(lists.map((list) => list.listId));
  // Empty when absent, which is a server before backend `0281`.
  const commentLists = mapArray(raw['commentLists'], toBasketCommentListRef);
  const readOnly = new Set(commentLists.map((list) => list.listId));
  // The lock is core's fact and arrives even when catalog could not name the
  // shop, which is why it is read apart from `shop` (velista `0102`).
  const lockedShopId = str(raw['supermarketLocationId']);

  return {
    id,
    kind: oneOf(raw['kind'], BASKET_KINDS, BASKET_KIND_FALLBACK),
    name: nullableStr(raw['name']),
    status: oneOf(raw['status'], BASKET_STATUSES, BASKET_STATUS_FALLBACK),
    createdAt: date(raw['createdAt']),
    rows: mapArray(raw['rows'], (row) => {
      const mapped = toBasketRow(row);
      return mapped === null
        ? null
        : restrictRowToServedLists(mapped, served, readOnly);
    }),
    lists,
    commentLists,
    // Empty when absent, which is a server before backend `0298`. An entry with no
    // id or no name is dropped: it names nothing.
    categories: new Map(
      mapArray(raw['categories'], toBasketCategoryName).map((category) => [
        category.id,
        category.name,
      ])
    ),
    participants: mapArray(raw['participants'], toBasketParticipant),
    me,
    products: new Map(
      mapArray(raw['products'], toBasketProduct).map((product) => [
        product.id,
        product,
      ])
    ),
    // Empty when the key is missing, which is a gateway that priced the read and
    // could not name the scopes. An offer whose scope is not in here resolves to
    // no place and is still a price.
    scopes: new Map(
      mapArray(raw['scopes'], toBasketPriceScope).map((scope) => [
        scope.priceScopeId,
        scope,
      ])
    ),
    // Only a JSON true says the list may be short (backend `0213`). A server
    // from before it never said so, which draws the picker as it always did.
    scopesIncomplete: raw['scopesIncomplete'] === true,
    // A shop named without the lock that makes it the basket's is not the
    // basket's shop, so it is dropped rather than drawn locked or unlocked.
    shop: lockedShopId === null ? null : toBasketShop(raw['shop']),
    lockedShopId,
    // A basket started at a shop is always read at it (backend `0163`, section
    // 2). A device's choice is stamped on by the store, which made the request.
    readAt: lockedShopId,
    progress,
    // Lifted out of the wire's progress because the finish sheet and the home
    // card read it on its own, and the alternative is for one of them to
    // subtract three numbers the server already subtracted.
    pending: isRecord(raw['progress'])
      ? atLeastZero(raw['progress']['pending'])
      : 0,
    // Zero when absent, which is a gateway without backend `0138` behind it
    // and draws no banner (velista `0093`, section 2). Never negative: the
    // banner's whole content is this number in a sentence.
    unseenChangeCount: atLeastZero(raw['unseenChangeCount']),
    // The id an acknowledgement sends as `through`, and null whenever there
    // is nothing unseen. An id and never a time (velista `0093`, section 7).
    newestUnseenChangeId: nullableStr(raw['newestUnseenChangeId']),
  };
}

/** From `BasketCategoryRef` (backend `0298`): one category and its name. */
function toBasketCategoryName(
  raw: unknown
): { readonly id: string; readonly name: string } | null {
  if (!isRecord(raw)) {
    return null;
  }
  const id = str(raw['id']);
  const name = str(raw['name']);
  return id === null || name === null || name === '' ? null : { id, name };
}

/**
 * From the gateway's `GET /v1/baskets/live/summary` (velista `0091`).
 *
 * Null when there is no id and null when there is no progress, for
 * {@link toBasket}'s reason: the card's whole content is the sentence those
 * numbers make, and a card drawn from defaults would say "0 to buy" to somebody
 * with a full basket. The dashboard draws the card with its title and no
 * sentence instead, which is what a failed read already produces.
 *
 * `pending` is lifted out of the wire's `progress` exactly as {@link Basket}'s
 * is, so the two reads of one number cannot drift.
 */
export function toLiveBasketSummary(raw: unknown): LiveBasketSummary | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = str(raw['id']);
  const progress = toBasketProgress(raw['progress']);
  if (id === null || progress === null) {
    return null;
  }

  return {
    id,
    progress,
    pending: isRecord(raw['progress'])
      ? atLeastZero(raw['progress']['pending'])
      : 0,
  };
}

/**
 * From `BasketLinkPreview` (`GET /v1/share-links/:secret`).
 *
 * **Never null**, because the route never fails by design: a link that never
 * existed, one revoked, one expired and one whose basket is finished all answer
 * the same way, which is what keeps the four indistinguishable (plan 0051,
 * section 3.1).
 *
 * A body this build cannot read is therefore also "not joinable". The one thing
 * this screen must never do is offer a Continue button it cannot honour, and
 * defaulting the other way would do exactly that on a malformed response.
 */
export function toBasketLinkPreview(raw: unknown): BasketLinkPreview {
  if (!isRecord(raw) || raw['joinable'] !== true) {
    return { joinable: false };
  }

  return {
    joinable: true,
    name: nullableStr(raw['name']),
    participantCount: numOr(raw['participantCount'], 0),
  };
}

/**
 * From `BasketJoinResult` (`POST /v1/share-links/:secret/join`).
 *
 * All three of the basket id, the participant and the socket token are required.
 * Without the first there is nowhere to store the credential, without the second
 * there is nobody to attribute an edit to, and without the third the basket is
 * not live, which is most of what sharing one is for.
 */
export function toBasketSession(raw: unknown): BasketSession | null {
  if (!isRecord(raw)) {
    return null;
  }

  const basketId = str(raw['basketId']);
  const participant = toBasketParticipant(raw['participant']);
  const socketToken = str(raw['socketToken']);

  if (basketId === null || participant === null || socketToken === null) {
    return null;
  }

  return {
    basketId,
    participantId: participant.id,
    // Null for a registered participant and for the owner, who authenticate with
    // their account token and are given no second credential.
    secret: nullableStr(raw['sessionSecret']),
    socketToken,
    socketTokenExpiresAt: date(raw['socketTokenExpiresAt']),
  };
}

/**
 * From `BasketShareLinkResult` or `BasketShareLinkView`.
 *
 * The `GET` wraps an optional link and the `PUT` answers the view itself, so the
 * wrapper is unwrapped here rather than at both call sites. Null means the basket
 * is not shared right now, which is an ordinary state and not a failure: a basket
 * has zero links or one.
 *
 * ## A link with no end is refused
 *
 * `expiresAt` joins the id and the secret as required (backend `0140`, section
 * 4). The server mints none without one, so a link that arrives without it is
 * malformed rather than open ended, and the two readings are not equally safe:
 * the share sheet draws "works until" beside the URL and chooses between
 * showing the URL and offering a new link, and a date invented here would make
 * both of those sentences lies. Null is the one answer that draws neither.
 */
export function toBasketShareLink(raw: unknown): BasketShareLink | null {
  if (!isRecord(raw)) {
    return null;
  }

  const link = isRecord(raw['link']) ? raw['link'] : raw;

  const id = str(link['id']);
  const secret = str(link['secret']);
  const expiresAt = date(link['expiresAt']);
  return id === null || secret === null || expiresAt === null
    ? null
    : {
        id,
        secret,
        createdAt: date(link['createdAt']),
        expiresAt,
        participantCount: numOr(link['participantCount'], 0),
      };
}

/**
 * From `BasketEntryPatch` (backend `0204`, section 2): the state of one line as
 * the addressed basket reads it, on `basket.linesChanged` (velista `0143`).
 *
 * **Strict, unlike {@link toBasketRowEntry}.** An entry of a read degrades,
 * because a row drawn with a zero is better than no row. A patch that is half
 * read would put a state on screen that the server never answered, so a missing
 * or malformed field makes it no patch, and the store reads the basket instead.
 */
export function toBasketEntryPatch(raw: unknown): BasketEntryPatch | null {
  if (!isRecord(raw)) {
    return null;
  }
  const lineId = str(raw['lineId']);
  const version = wholeCount(raw['version']);
  const unit = oneOfOrNull(raw['unit'], LINE_UNITS);
  const left = wholeCount(raw['left']);
  const bought = wholeCount(raw['bought']);
  const boughtElsewhere = wholeCount(raw['boughtElsewhere']);
  // A missing `asked` is a server before backend `0274`, which meant the sum
  // (velista `0201`, target state 10), so it does not refuse the patch. One that
  // is there and unreadable does, as every other field.
  const asked = !('asked' in raw)
    ? left === null || bought === null
      ? null
      : left + bought
    : wholeCount(raw['asked']);
  const state = oneOfOrNull(raw['state'], BASKET_ROW_STATES);
  const approval = raw['approvalStatus'];
  const skipped = raw['skipped'];
  const closed = raw['closed'];
  const tripItemId = raw['tripItemId'];
  const act = raw['act'] === null ? null : toBasketEntryAct(raw['act']);
  // Missing is a server before backend `0299`, which knew no estimate. One that is
  // there and unreadable refuses the patch, as every other field.
  const pieceEstimate = toPieceEstimate(raw['pieceEstimate']);
  if (
    lineId === null ||
    version === null ||
    // Required since backend `0246`: a patch that does not say what it counts
    // cannot be put on a row, and the store reads instead.
    unit === null ||
    left === null ||
    bought === null ||
    asked === null ||
    boughtElsewhere === null ||
    // An entry is never `REMOVED` (backend `0136`).
    state === null ||
    state === 'REMOVED' ||
    (approval !== 'APPROVED' && approval !== 'PENDING') ||
    typeof skipped !== 'boolean' ||
    typeof closed !== 'boolean' ||
    (tripItemId !== null && typeof tripItemId !== 'string') ||
    (raw['act'] !== null && act === null) ||
    ((raw['pieceEstimate'] ?? null) !== null && pieceEstimate === null)
  ) {
    return null;
  }
  return {
    lineId,
    version,
    unit,
    pieceEstimate,
    left,
    bought,
    asked,
    boughtElsewhere,
    state,
    awaitingApproval: approval === 'PENDING',
    skipped,
    closed,
    act,
    tripItemId,
  };
}

/**
 * From `BasketMarksView` (`GET /v1/baskets/:id/changes/marks`, backend `0204`,
 * section 6; velista `0143`, section 4).
 *
 * Null without the two numbers or the `lines` array. A line with a mark this
 * build does not know is dropped, which draws its row with no tag.
 */
export function toBasketMarks(raw: unknown): BasketMarks | null {
  if (!isRecord(raw) || !Array.isArray(raw['lines'])) {
    return null;
  }
  const unseen = wholeCount(raw['unseenChangeCount']);
  const newest = raw['newestUnseenChangeId'];
  if (unseen === null || (newest !== null && typeof newest !== 'string')) {
    return null;
  }
  const lines = new Map<string, BasketChangeMark>();
  for (const line of raw['lines']) {
    if (!isRecord(line)) {
      continue;
    }
    const lineId = str(line['lineId']);
    const mark = oneOfOrNull(line['mark'], BASKET_CHANGE_MARKS);
    if (lineId !== null && mark !== null) {
      lines.set(lineId, mark);
    }
  }
  return { unseenChangeCount: unseen, newestUnseenChangeId: newest, lines };
}

/** A whole number at zero or above, or null. */
function wholeCount(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0
    ? raw
    : null;
}
