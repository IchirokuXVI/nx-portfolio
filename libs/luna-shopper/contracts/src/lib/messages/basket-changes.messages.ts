import type { BasketRowMark } from '../enums/basket.enums';
import type { LineApprovalStatus } from '../enums/list.enums';

/**
 * What changed on the lists a basket covers, and what one viewer has seen of it
 * (plan 0138).
 *
 * A basket follows its lists since plan 0136, so a shopper looks away and the
 * basket is different when they look back. These are the shapes that say how it
 * is different: one row per change of what a list asks for, a mark on the basket
 * rows the changes touched, and a count of the ones this viewer has not seen.
 *
 * ## Every time here is the server's, and none of them is compared to a clock
 *
 * `at` is for display. The acknowledgement carries the **id** of the newest
 * change the client drew, never a timestamp, and answers a **duration** rather
 * than a moment. A phone with a wrong clock therefore shows a mark for the right
 * length of time, and a phone that spent the change in a pocket still shows it.
 *
 * ## The record is keyed by list, never by basket
 *
 * One write to a list serves every basket that covers it, which is why nothing
 * here has a basket column behind it. What a **basket** contributes is the
 * coverage the changes are read through and the participant whose cursor decides
 * what is still marked.
 */

/**
 * What a change to a list line was.
 *
 * One row per line per write, and the kind names the most significant thing that
 * moved, in this order: `MERGED`, `DELETED`, `RENAMED`, `QUANTITY_CHANGED`,
 * `APPROVAL_CHANGED`, `CATEGORY_CHANGED`. The before and after columns carry
 * **everything** that moved, so an edit that renames a line, sets its quantity
 * and sends it back to `PENDING` is one `RENAMED` change with those three pairs filled.
 *
 * A purchase that lowers the quantity of a line, and a revert that raises it,
 * are changes since plan 0203, which reversed decision 12 of plan 0130. Each is
 * shown to every basket but the one it was made through. A skip, "they had
 * none" and a reorder move no quantity and are **not** changes.
 */
export enum LineChangeKind {
  /** A line the list did not hold before. Only the `after` values are filled. */
  ADDED = 'ADDED',
  /** How many the household asks for moved. */
  QUANTITY_CHANGED = 'QUANTITY_CHANGED',
  /** The text moved, as typed: a respelling is a rename too. */
  RENAMED = 'RENAMED',
  /** Two lines became one. The change names the line that went. */
  MERGED = 'MERGED',
  /** The line was taken off the list (plan 0132's soft delete). */
  DELETED = 'DELETED',
  /** Approved, rejected or put back to pending. */
  APPROVAL_CHANGED = 'APPROVAL_CHANGED',
  /** A buy lowered how many are left (plan 0203). Only the quantity pair is filled. */
  BOUGHT = 'BOUGHT',
  /** A buy was taken back, so more are left again (plan 0203). */
  BUY_REVERTED = 'BUY_REVERTED',
  /** The category moved and nothing else did (backend plan 0297, D3). */
  CATEGORY_CHANGED = 'CATEGORY_CHANGED',
}

/**
 * The two kinds that a buy writes (plan 0203, section 1).
 *
 * They share one rule that the other kinds do not have: a basket is shown the
 * change exactly when it was not made through that basket.
 */
export const BUY_CHANGE_KINDS: readonly LineChangeKind[] = [
  LineChangeKind.BOUGHT,
  LineChangeKind.BUY_REVERTED,
];

/** Where a buy that was not made through the reading basket came from. */
export enum BasketChangeOriginKind {
  /** Through another basket. Its id and its name are never served. */
  ANOTHER_BASKET = 'ANOTHER_BASKET',
  /** On the zone list page, through no basket. */
  LIST = 'LIST',
}

/**
 * Where an outside buy came from (plan 0203, section 5).
 *
 * `owner` is the owner of the other basket, served as `{ userId }` beside a
 * served `listId` alone. That is the rule an account follows everywhere in this
 * view. It is null for a guest, for a reader who cannot write the list, and
 * for a basket that was deleted since. A client then says "Someone".
 */
export type BasketChangeOrigin =
  | {
      kind: BasketChangeOriginKind.ANOTHER_BASKET;
      owner: BasketChangeActorView | null;
    }
  | { kind: BasketChangeOriginKind.LIST };

/**
 * The bounds the change reads hold themselves to.
 *
 * `countCap` is what a count answers at most, so somebody back from three weeks
 * away costs a bounded read rather than a count over everything. A count that
 * reaches the cap means "this many or more", which the client draws as "99+".
 */
export const BASKET_CHANGE_LIMITS = {
  /** The most `unseenChangeCount` ever says. At the cap it means "or more". */
  countCap: 99,
  /** Changes one read folds into marks. The newest, since the order is newest first. */
  marksCap: 100,
  /** The changes view's default page. */
  pageSize: 20,
  /** The changes view's largest page. */
  maxPageSize: 100,
} as const;

/**
 * One change, as a reader of a basket is served it (plan 0138, section 8).
 *
 * `lineId` and `mergedIntoLineId` are never on the wire. A client acts on rows,
 * so {@link rowKey} is the address it is given, and a line it cannot reach is
 * not a line it should be told the id of.
 */
export interface BasketChangeView {
  id: string;
  kind: LineChangeKind;
  /** For display, on the server's clock. Never compared to anything. */
  at: string;
  /** This viewer has not acknowledged it. */
  unseen: boolean;
  /**
   * A covered line of the basket row this change is about, or null when the
   * line is in no row now.
   *
   * **A client finds the row that holds this line among its entries.** Before
   * plan 0201 this was the anchor of the row. A row is now the lines that
   * count as one product, which the picks of a read can regroup, so the
   * history names the line itself and never a row.
   *
   * A merge resolves through the surviving line, because that is the row the
   * change is about now. A deleted line whose product, or whose name when it
   * holds none, a covered line still carries resolves to that line.
   */
  rowKey: string | null;
  contentBefore: string | null;
  contentAfter: string | null;
  quantityBefore: number | null;
  quantityAfter: number | null;
  approvalBefore: LineApprovalStatus | null;
  approvalAfter: LineApprovalStatus | null;
  /**
   * The root category of the catalog the line stored before and after (backend
   * plan 0297, D3). Null is "no category" on the side of a move that had none,
   * and both are null when the change moved no category. Core serves no name.
   */
  categoryIdBefore: string | null;
  categoryIdAfter: string | null;
  /**
   * The list, served only where the reader holds `WRITE` on it (plan 0130,
   * section 6). Absent rather than null, so a reader cannot tell "a list you may
   * not see" from "no list", and a guest never receives one.
   */
  listId?: string;
  /**
   * Who made it, as much of them as this reader may know.
   *
   * A participant of this basket is served as `{ participantId }`, because
   * everybody on a basket already sees its people. An account that is not on the
   * basket is served as `{ userId }` beside a served `listId` alone, since a
   * reader who can write the list is in its zone and already resolves that
   * person. Otherwise null. Core serves no name, as everywhere else.
   */
  actor: BasketChangeActorView | null;
  /**
   * Set for a `BOUGHT` and a `BUY_REVERTED` that was not made through this
   * basket, and null for every other change (plan 0203, section 5).
   */
  origin: BasketChangeOrigin | null;
}

/** Whoever made a change, named the one way this reader is allowed to see them. */
export type BasketChangeActorView =
  | { participantId: string; userId?: undefined }
  | { userId: string; participantId?: undefined };

/** A page of changes, newest first. */
export interface BasketChangePage {
  items: BasketChangeView[];
  nextCursor: string | null;
}

/** Read what changed on the lists this basket covers, newest first. */
export interface ListBasketChangesRequest {
  basketId: string;
  participantId: string;
  cursor?: string;
  limit?: number;
}

/** Read the marks of a basket alone (plan 0204, section 6). */
export interface GetBasketMarksRequest {
  basketId: string;
  participantId: string;
}

/**
 * What changed since this viewer last looked, with no rows (plan 0204, section
 * 6).
 *
 * The two numbers are the ones `BasketView` carries, and `lines` is the `mark`
 * of each row before it is folded: a client folds the marks of the lines of a
 * row with the rule of the read, which is that `ADDED` wins over `CHANGED`.
 *
 * **A line that was removed is not here.** A removal sends a
 * `basket.linesChanged` with ids alone, and a client reads the basket for it.
 */
export interface BasketMarksView {
  /** Capped at {@link BASKET_CHANGE_LIMITS.countCap}. */
  unseenChangeCount: number;
  /** What an acknowledgement sends as `through`. */
  newestUnseenChangeId: string | null;
  /** One for each covered line that carries a mark for this viewer. */
  lines: BasketLineMark[];
}

/** The mark of one covered line. */
export interface BasketLineMark {
  lineId: string;
  mark: BasketRowMark;
}

/**
 * Say which changes this viewer has drawn (plan 0138, section 6).
 *
 * `through` is the id of the **newest change the client drew**, not "everything
 * up to now": a change that arrives between the read and this call stays unseen.
 *
 * The client sends it only while the marked rows, or the changes view, were on
 * screen with the document visible. A background refetch acknowledges nothing.
 * This route cannot tell the difference and does not try to: the rule is the
 * client's to keep.
 */
export interface AcknowledgeBasketChangesRequest {
  basketId: string;
  participantId: string;
  through: string;
}

/** What an acknowledgement answers. */
export interface BasketChangesAcknowledged {
  /** The count as it now stands, capped at {@link BASKET_CHANGE_LIMITS.countCap}. */
  unseenChangeCount: number;
  /**
   * How long the marks just acknowledged stay drawn.
   *
   * A duration, never a time. The client may run a timer for it and read the
   * basket again when it fires; it never compares its own clock to a moment the
   * server sent.
   */
  marksLapseInMs: number;
}
