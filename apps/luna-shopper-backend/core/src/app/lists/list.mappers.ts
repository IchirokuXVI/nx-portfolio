import {
  ListPermission,
  type CommentView,
  type LineClaim,
  type LineSettlementHistoryView,
  type LineSettlementSummary,
  type LineSettlementView,
  type LineView,
  type ListCounts,
  type ListView,
} from '@portfolio/luna-shopper/contracts';
import type {
  LineComment,
  LineSettlement,
  ListLine,
  ShoppingList,
} from '../entities';
import type { LineItemSet } from './line-item-set';
import { lineReminderOf } from './line-reminder';
import { pieceEstimateOf } from './piece-estimate';
import { defaultPaidFor } from './settlement-paid';

/** A list with no lines yet, which is every list at the moment it is created. */
export const EMPTY_LIST_COUNTS: ListCounts = { lineCount: 0, wantedCount: 0 };

/**
 * Maps a list entity to the client view. The counts are passed in rather than
 * looked up here: they ride the query that fetched the list (plan 0017, section
 * 4.2), so a mapper that fetched them itself would reintroduce the per row round
 * trip the whole design avoids.
 *
 * `myPermissions` arrives the same way and for the same reason (plan 0036,
 * section 7). It is per caller data, so a mapper that resolved it itself would be
 * one membership lookup and one `list_access` lookup **per row of a page**, which
 * is the exact N+1 the counts were designed out of. Every caller already knows
 * the answer: the single list paths resolved it to authorize the request at all,
 * and `ListService.list` resolves the caller's membership once for the whole page
 * and fetches its rows for the page's ids in one more query.
 *
 * Sorted into the enum's own order rather than whatever a `Set` or a Postgres
 * array happened to yield, so two responses describing the same access compare
 * equal and a client diffing them sees no change where there was none.
 */
export function toListView(
  list: ShoppingList,
  counts: ListCounts,
  myPermissions: ReadonlySet<ListPermission>
): ListView {
  return {
    id: list.id,
    zoneId: list.zoneId,
    name: list.name,
    createdByUserId: list.createdByUserId,
    counts,
    autoApproveLines: list.autoApproveLines,
    sharedWithZone: list.sharedWithZone,
    myPermissions: PERMISSION_ORDER.filter((p) => myPermissions.has(p)),
    createdAt: list.createdAt.toISOString(),
    updatedAt: list.updatedAt.toISOString(),
  };
}

/** The canonical order `myPermissions` is reported in. Weakest to strongest. */
const PERMISSION_ORDER: readonly ListPermission[] = [
  ListPermission.READ,
  ListPermission.WRITE,
  ListPermission.DECIDE,
  ListPermission.MANAGE,
];

/**
 * A line on the wire.
 *
 * The product set arrives as a **parameter** rather than through a loaded
 * relation (plan 0048, section 1.1). A relation would default to undefined
 * wherever it had not been joined, and this mapper would then quietly report a
 * line with two products as a free text line: a wrong answer that looks like a
 * right one. An argument the compiler insists on means every caller has to say
 * what the set is, and there is exactly one service that calls this.
 *
 * Since plan 0070 that argument is a {@link LineItemSet} rather than an array,
 * because the set has two halves now and both are read off the same rows. A
 * mapper that took the array and defaulted `groupItemIds` would report every
 * product on a subscribed line as one a person chose, which is the same class of
 * quiet wrong answer the paragraph above is about.
 *
 * The settlement summary arrives the same way and for the same reasons, plus one
 * of its own: it is what the two indicators in plan 0047 section 5 are drawn
 * from, and a mapper that computed it would be an aggregate **per row of a page**
 * over the largest table in core.
 *
 * It has **no default**, deliberately, and {@link NO_LINE_SETTLEMENTS} is written
 * out at the two call sites where it is the truth. A default of "no settlements"
 * is exactly the wrong shape here: every event carries a whole line and a client
 * reconciles off it, so a call site that forgot to pass one would take the bought
 * indicator off a settled line on every phone in the household, silently, over an
 * unrelated edit. Making the compiler ask is what turns that from a bug nobody
 * would look for into a line somebody has to write.
 *
 * The claim arrives on the same terms and for the same reason (plan 0052,
 * section 4). It is derived from the live baskets carrying the line, so a mapper
 * that resolved it would be a join per row of a page, and an edit that announced
 * an unclaimed line because a call site forgot it would take the indicator off a
 * line somebody is holding in a shop right now.
 *
 * The comment count is the one argument with a default (plan 0214, section 2),
 * and the default is the truth rather than a stand in: null means "this answer
 * does not say", which every event and every write answers so that none of
 * them pays for a count. Only the lines read knows the number, and it passes
 * it. A client keeps the count it holds when a line arrives with null, so a
 * forgotten argument here costs a badge nothing.
 */
export function toLineView(
  line: ListLine,
  items: LineItemSet,
  settlements: LineSettlementSummary,
  claim: LineClaim,
  commentCount: number | null = null
): LineView {
  return {
    id: line.id,
    listId: line.listId,
    content: line.content,
    quantity: line.quantity,
    // `UNIT` and never absent (plan 0246, section 3.1), which is what the column
    // defaults to. The `??` is for a line that was built by hand.
    unit: line.unit ?? 'UNIT',
    pieceEstimate: pieceEstimateOf(line),
    reminder: lineReminderOf(line),
    itemIds: [...items.itemIds],
    itemSetHash: line.itemSetHash,
    // The subscription and the part of the set it still accounts for (plan 0070,
    // section 9). Null and empty on every line 0048 created, which is the honest
    // answer for a hand made set rather than a stand in for an unread value.
    productGroupId: line.productGroupId,
    groupItemIds: [...items.groupItemIds],
    // Null and never absent (plan 0199, section 1). The `??` is for a line that
    // was built by hand and not read from the table, which has no such property.
    favoriteItemId: line.favoriteItemId ?? null,
    preferredSupermarketId: line.preferredSupermarketId ?? null,
    // As it is stored, also when the catalog deleted the category since (backend
    // plan 0297, D5).
    categoryId: line.categoryId ?? null,
    // True and never absent (plan 0207, section 1.5), which is what the column
    // defaults to. The `??` is for a line that was built by hand.
    named: line.named ?? true,
    position: line.position,
    approvalStatus: line.approvalStatus,
    createdByUserId: line.createdByUserId,
    approvedByUserId: line.approvedByUserId,
    version: line.version,
    boughtCount: settlements.boughtCount,
    lastSettlementOutcome: settlements.lastOutcome,
    claimed: claim.claimed,
    claimedByUserId: claim.claimedByUserId,
    commentCount,
    // When the line last joined its list (backend plan 0296, target 8). The
    // `??` is for a line that was built by hand: it joined when it was made.
    joinedAt: (line.joinedAt ?? line.createdAt).toISOString(),
    createdAt: line.createdAt.toISOString(),
    updatedAt: line.updatedAt.toISOString(),
  };
}

/**
 * A settlement on the wire (plan 0047, section 3).
 *
 * Two stored columns do not appear, and their absence is the point.
 *
 * `basketId` is the basket the purchase came out of, which is private where the
 * purchase itself is a zone fact (section 3.1).
 *
 * `supermarketLocationId` is the shop (plan 0143, section 6). A reader of a
 * list is served what one unit cost and the chain catchment it was read at,
 * because plan 0066 section 5 already calls a chain's price a product fact and
 * it is the fact a household asks about. **A shop is different**: a shop and a
 * time say where a named member of the household was standing at 18:40, which
 * is not a fact about the milk. It is served in one place only, a person's own
 * history, where the reader is the person it is about.
 */
export function toLineSettlementView(
  settlement: LineSettlement
): LineSettlementView {
  if (settlement.lineId === null || settlement.listId === null) {
    // A **waiting settlement** (plan 0093, section 2) is a purchase made before
    // the basket line reached any list, so it has no zone line to be a fact
    // about and no list to be served on. Every read that reaches this mapper
    // selects by one or the other, so getting here means a row escaped section
    // 2.2, and that is the one way a guest's purchase could be named to a
    // household that never received the line. It throws rather than inventing an
    // id, because a wrong id here is a purchase attributed to the wrong home.
    throw new Error('A settlement with no zone line cannot be served');
  }
  return {
    id: settlement.id,
    lineId: settlement.lineId,
    listId: settlement.listId,
    itemId: settlement.itemId,
    outcome: settlement.outcome,
    quantity: settlement.quantity,
    // Plan 0246, section 3.5. The `??` is for a settlement built by hand.
    unit: settlement.unit ?? 'UNIT',
    // How many of the units met the ask (plan 0274), served since plan 0259
    // so a history can say what was bought above it.
    applied: settlement.applied ?? settlement.quantity,
    estimated: settlement.estimated ?? false,
    settledByUserId: settlement.settledByUserId,
    // Who settled a basket row, where `settledByUserId` is null by the actor
    // check (plan 0151, section 5).
    settledByParticipantId: settlement.settledByParticipantId,
    settledAt: settlement.settledAt.toISOString(),
    // Served, and marked, rather than filtered out (plan 0054, section 3.3):
    // somebody said they got this and then took it back, which is a truer
    // history than a gap. `revertedByParticipantId` stays unserved.
    revertedAt: settlement.revertedAt?.toISOString() ?? null,
    pricePaidCents: settlement.pricePaidCents,
    // What one price buys (plan 0259). The `??` is for a settlement built by
    // hand, read as the unit's default the migration gave every older row.
    paidFor: settlement.paidFor ?? defaultPaidFor(settlement.unit ?? 'UNIT'),
    pricePaidCurrency: settlement.pricePaidCurrency,
    priceScopeId: settlement.priceScopeId,
    supermarketLocationId: settlement.supermarketLocationId,
  };
}

/**
 * A settlement as a history serves it (plan 0202, section 4): the view above,
 * with what the product was called when it was bought.
 *
 * Its own mapper because the view above is also half of the `line.settled`
 * event, which that plan does not change.
 */
export function toLineSettlementHistoryView(
  settlement: LineSettlement
): LineSettlementHistoryView {
  return {
    ...toLineSettlementView(settlement),
    itemSnapshot: settlement.itemSnapshot ?? null,
  };
}

/**
 * A comment on the wire.
 *
 * `recording` is built from the comment's own columns and never from
 * `comment_audio`, which is the whole reason those columns exist: a listing draws
 * a player, a length and a transcription state without the bytes ever entering the
 * query (plan 0045, section 2).
 *
 * `audioContentType` is the single test for "this is a voice comment". A typed
 * comment answers null for both `recording` and `transcription`, which is what
 * tells a client there is nothing to play and no transcript to wait for.
 */
export function toCommentView(comment: LineComment): CommentView {
  return {
    id: comment.id,
    lineId: comment.lineId,
    authorUserId: comment.authorUserId,
    body: comment.body,
    recording:
      comment.audioContentType === null
        ? null
        : {
            contentType: comment.audioContentType,
            byteLength: comment.audioByteLength ?? 0,
            durationSeconds: comment.audioDurationSeconds ?? null,
          },
    transcription: comment.transcription,
    createdAt: comment.createdAt.toISOString(),
  };
}
