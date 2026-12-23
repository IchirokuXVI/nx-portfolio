import { Injectable } from '@nestjs/common';
import {
  LineApprovalStatus,
  LineChangeKind,
  type LineUnit,
  type LineWriteVia,
} from '@portfolio/luna-shopper/contracts';
import type { EntityManager } from 'typeorm';
import { ListLine, ListLineChange } from '../../entities';

/**
 * Writing down what a change to a list line was (plan 0138, sections 3 and 4).
 *
 * ## It holds no repository, on purpose
 *
 * Every insert goes through the `EntityManager` its caller hands it, so a change
 * row is written **inside the transaction of the write that caused it**. It
 * cannot draw a second connection from the pool while its caller holds one, which
 * is the deadlock `line.service.ts` explains at length, and it cannot commit
 * apart from its caller: a record that is sometimes written and sometimes not is
 * worse than no record, which is the rule `core_audit` states about itself.
 *
 * ## A caller never chooses a kind
 *
 * {@link edited} compares two snapshots and derives the kind from what actually
 * moved, in the order of section 2. That is what stops two of the eleven record
 * sites disagreeing about whether an edit that renamed a line and changed its
 * quantity is a rename or a quantity change.
 *
 * {@link bought} and {@link buyReverted} are the two kinds of plan 0203. A buy
 * is not an edit: it never reopens an approval and never moves a text, so each
 * has a method of its own that fills the quantity pair and nothing else.
 *
 * ## `createdAt` is left to the database
 *
 * The insert omits the column, so `DEFAULT now()` writes it: the transaction's
 * start time. Every row one act writes therefore shares one value, which is what
 * lets an acknowledgement of one row of a basket rename acknowledge all of them.
 */
@Injectable()
export class LineChangeRecorder {
  /** A line the list did not hold before. Only the `after` values are filled. */
  async added(
    manager: EntityManager,
    list: ListRef,
    line: Pick<ListLine, 'id' | 'content' | 'quantity' | 'approvalStatus'> &
      UnitOf &
      CategoryOfLine,
    actor: LineChangeActor
  ): Promise<void> {
    await this.write(manager, list, line.id, actor, {
      kind: LineChangeKind.ADDED,
      contentAfter: line.content,
      quantityAfter: line.quantity,
      unitAfter: unitOf(line),
      approvalAfter: line.approvalStatus,
      categoryIdAfter: line.categoryId,
    });
  }

  /**
   * Whatever an edit moved, as one row.
   *
   * **Nothing is written when the snapshots are equal.** An edit that names the
   * same values it found changed nothing, and a row saying so would put a mark on
   * a basket over a request that did nothing.
   */
  async edited(
    manager: EntityManager,
    list: ListRef,
    lineId: string,
    before: LineSnapshot,
    after: LineSnapshot,
    actor: LineChangeActor
  ): Promise<void> {
    const moved = movedBetween(before, after);
    if (!moved) {
      return;
    }
    await this.write(manager, list, lineId, actor, moved);
  }

  /**
   * Two lines became one (plan 0112).
   *
   * The change names the line that **went**, and `mergedIntoLineId` the one that
   * stayed. The `after` values are the survivor's as it now stands, so a rename
   * that produced the merge rides in this row's `contentAfter` and there is no
   * second row for it.
   *
   * `stood` is what the survivor was just before the write. It has columns of
   * its own, because the `before` values are those of the line that went.
   */
  async merged(
    manager: EntityManager,
    list: ListRef,
    absorbed: LineSnapshot & { id: string },
    survivor: Pick<ListLine, 'id' | 'content' | 'quantity' | 'approvalStatus'> &
      UnitOf &
      CategoryOfLine,
    stood: LineSnapshot,
    actor: LineChangeActor
  ): Promise<void> {
    await this.write(manager, list, absorbed.id, actor, {
      kind: LineChangeKind.MERGED,
      contentBefore: absorbed.content,
      contentAfter: survivor.content,
      quantityBefore: absorbed.quantity,
      quantityAfter: survivor.quantity,
      unitBefore: unitOf(absorbed),
      unitAfter: unitOf(survivor),
      approvalBefore: absorbed.approvalStatus,
      approvalAfter: survivor.approvalStatus,
      categoryIdBefore: absorbed.categoryId,
      categoryIdAfter: survivor.categoryId,
      mergedIntoLineId: survivor.id,
      survivorContentBefore: stood.content,
      survivorQuantityBefore: stood.quantity,
      survivorUnitBefore: unitOf(stood),
      survivorApprovalBefore: stood.approvalStatus,
      survivorCategoryIdBefore: stood.categoryId,
      survivorHeldProductBefore: stood.holdsProduct,
    });
  }

  /**
   * The line was taken off the list.
   *
   * Only the `before` values are filled: there is no state after, which is the
   * whole of what a removal says. The basket read draws the text from
   * `contentBefore` when it builds the disabled row.
   */
  async deleted(
    manager: EntityManager,
    list: ListRef,
    line: Pick<ListLine, 'id' | 'content' | 'quantity' | 'approvalStatus'> &
      UnitOf &
      CategoryOfLine,
    actor: LineChangeActor
  ): Promise<void> {
    await this.write(manager, list, line.id, actor, {
      kind: LineChangeKind.DELETED,
      contentBefore: line.content,
      quantityBefore: line.quantity,
      unitBefore: unitOf(line),
      approvalBefore: line.approvalStatus,
      categoryIdBefore: line.categoryId,
    });
  }

  /**
   * A buy lowered how many are left of a line (plan 0203, section 1).
   *
   * Only the quantity pair is filled. **Nothing is written when the two
   * quantities are equal**: a buy of a line that was already at zero moved
   * nothing that another basket reads, and "they had none" moves no quantity at
   * all.
   *
   * It answers whether a row was written, because the caller tells the other
   * baskets to read their marks only when one was.
   */
  async bought(
    manager: EntityManager,
    list: ListRef,
    lineId: string,
    quantityBefore: number,
    quantityAfter: number,
    actor: LineChangeActor,
    unit?: LineUnit
  ): Promise<boolean> {
    return this.quantityMoved(
      manager,
      list,
      lineId,
      LineChangeKind.BOUGHT,
      quantityBefore,
      quantityAfter,
      actor,
      unit
    );
  }

  /**
   * A buy was taken back, so more are left of a line again (plan 0203, section
   * 1). The same shape and the same rule as {@link bought}.
   */
  async buyReverted(
    manager: EntityManager,
    list: ListRef,
    lineId: string,
    quantityBefore: number,
    quantityAfter: number,
    actor: LineChangeActor,
    unit?: LineUnit
  ): Promise<boolean> {
    return this.quantityMoved(
      manager,
      list,
      lineId,
      LineChangeKind.BUY_REVERTED,
      quantityBefore,
      quantityAfter,
      actor,
      unit
    );
  }

  /**
   * The row of a buy or of a taken back buy, unless nothing moved. A buy does
   * not change the unit, so both halves of the unit pair are the line's (plan
   * 0246, section 3.4).
   */
  private async quantityMoved(
    manager: EntityManager,
    list: ListRef,
    lineId: string,
    kind: LineChangeKind,
    quantityBefore: number,
    quantityAfter: number,
    actor: LineChangeActor,
    unit?: LineUnit
  ): Promise<boolean> {
    if (quantityBefore === quantityAfter) {
      return false;
    }
    await this.write(manager, list, lineId, actor, {
      kind,
      quantityBefore,
      quantityAfter,
      unitBefore: unit ?? null,
      unitAfter: unit ?? null,
    });
    return true;
  }

  /** One insert, through the caller's manager, with the columns it was given. */
  private async write(
    manager: EntityManager,
    list: ListRef,
    lineId: string,
    actor: LineChangeActor,
    moved: MovedColumns
  ): Promise<void> {
    await manager.insert(ListLineChange, {
      zoneId: list.zoneId,
      listId: list.id,
      lineId,
      kind: moved.kind,
      contentBefore: moved.contentBefore ?? null,
      contentAfter: moved.contentAfter ?? null,
      quantityBefore: moved.quantityBefore ?? null,
      quantityAfter: moved.quantityAfter ?? null,
      unitBefore: moved.unitBefore ?? null,
      unitAfter: moved.unitAfter ?? null,
      approvalBefore: moved.approvalBefore ?? null,
      approvalAfter: moved.approvalAfter ?? null,
      categoryIdBefore: moved.categoryIdBefore ?? null,
      categoryIdAfter: moved.categoryIdAfter ?? null,
      mergedIntoLineId: moved.mergedIntoLineId ?? null,
      survivorContentBefore: moved.survivorContentBefore ?? null,
      survivorQuantityBefore: moved.survivorQuantityBefore ?? null,
      survivorUnitBefore: moved.survivorUnitBefore ?? null,
      survivorApprovalBefore: moved.survivorApprovalBefore ?? null,
      survivorCategoryIdBefore: moved.survivorCategoryIdBefore ?? null,
      survivorHeldProductBefore: moved.survivorHeldProductBefore ?? null,
      actorUserId: actor.userId,
      actorParticipantId: actor.participantId,
      basketId: actor.basketId,
    });
  }
}

/** The list a change happened on, with the zone it copies onto the row. */
export interface ListRef {
  id: string;
  zoneId: string;
}

/**
 * Who made a change, as much of them as core knows.
 *
 * All three may be null at once, which is what an operator's write looked like
 * before plan 0077 gave it an actor id, and what a background write would look
 * like if one ever made a change.
 */
export interface LineChangeActor {
  userId: string | null;
  participantId: string | null;
  basketId: string | null;
}

/**
 * The things about a line a change is ever about. The unit since plan 0246,
 * optional so that a snapshot built by hand reads as `UNIT`, and the category
 * since backend plan 0297, optional so that one reads as none.
 */
export interface LineSnapshot {
  content: string;
  quantity: number;
  unit?: LineUnit;
  approvalStatus: LineApprovalStatus;
  categoryId?: string | null;
  /**
   * Whether it held a product. No edit records this, and only a merge writes it
   * down, for the line that stays (backend plan 0297, D9).
   */
  holdsProduct?: boolean;
}

/** A line's category, absent on a line built by hand. */
type CategoryOfLine = { categoryId?: string | null };

/** A line's unit, as a line written before plan 0246 may lack it. */
type UnitOf = { unit?: LineUnit | null };

function unitOf(line: UnitOf): LineUnit {
  return line.unit ?? 'UNIT';
}

/**
 * The values, read **before** the line object is mutated.
 *
 * Called at the top of every edit path, which is the move `updateAsOperator`
 * already makes with `const before = { ...line }` for the audit trail.
 */
export function snapshotOf(
  line: Pick<ListLine, 'content' | 'quantity' | 'approvalStatus'> &
    UnitOf &
    CategoryOfLine & { itemSetHash?: string | null }
): LineSnapshot {
  return {
    content: line.content,
    quantity: line.quantity,
    unit: unitOf(line),
    approvalStatus: line.approvalStatus,
    categoryId: line.categoryId ?? null,
    holdsProduct: (line.itemSetHash ?? null) !== null,
  };
}

/** The columns a change row carries beyond the line, the list and the actor. */
interface MovedColumns {
  kind: LineChangeKind;
  contentBefore?: string | null;
  contentAfter?: string | null;
  quantityBefore?: number | null;
  quantityAfter?: number | null;
  /** What the quantity pair counts, written beside it (plan 0246). */
  unitBefore?: LineUnit | null;
  unitAfter?: LineUnit | null;
  approvalBefore?: LineApprovalStatus | null;
  approvalAfter?: LineApprovalStatus | null;
  categoryIdBefore?: string | null;
  categoryIdAfter?: string | null;
  mergedIntoLineId?: string | null;
  /** The survivor of a merge just before it (plan 0297, D9). */
  survivorContentBefore?: string | null;
  survivorQuantityBefore?: number | null;
  survivorUnitBefore?: LineUnit | null;
  survivorApprovalBefore?: LineApprovalStatus | null;
  survivorCategoryIdBefore?: string | null;
  survivorHeldProductBefore?: boolean | null;
}

/**
 * What moved between two snapshots, or null when nothing did.
 *
 * The kind is the most significant of them, `RENAMED` then `QUANTITY_CHANGED`
 * then `APPROVAL_CHANGED` then `CATEGORY_CHANGED`, and every pair that moved is
 * filled whichever kind won: the columns describe the write and the kind only
 * names it.
 *
 * The text is compared **as typed** rather than through `normalizeContent`. A
 * respelling is a change a person sees, because a basket row draws the anchor's
 * own text, so "jamon" becoming "Jamón" is a rename here even though the list's
 * fold calls them one name.
 *
 * Exported for the spec, which states the order as a table rather than reaching
 * it through eleven call sites.
 */
export function movedBetween(
  before: LineSnapshot,
  after: LineSnapshot
): MovedColumns | null {
  const content = before.content !== after.content;
  // A unit change is an edit of the amount (plan 0246, section 3.4): both
  // pairs are filled, and the unit pair differs.
  const quantity =
    before.quantity !== after.quantity || unitOf(before) !== unitOf(after);
  const approval = before.approvalStatus !== after.approvalStatus;
  const categoryBefore = before.categoryId ?? null;
  const categoryAfter = after.categoryId ?? null;
  const category = categoryBefore !== categoryAfter;
  if (!content && !quantity && !approval && !category) {
    return null;
  }
  return {
    kind: content
      ? LineChangeKind.RENAMED
      : quantity
        ? LineChangeKind.QUANTITY_CHANGED
        : approval
          ? LineChangeKind.APPROVAL_CHANGED
          : LineChangeKind.CATEGORY_CHANGED,
    ...(content
      ? { contentBefore: before.content, contentAfter: after.content }
      : {}),
    ...(quantity
      ? {
          quantityBefore: before.quantity,
          quantityAfter: after.quantity,
          unitBefore: unitOf(before),
          unitAfter: unitOf(after),
        }
      : {}),
    ...(approval
      ? {
          approvalBefore: before.approvalStatus,
          approvalAfter: after.approvalStatus,
        }
      : {}),
    ...(category
      ? { categoryIdBefore: categoryBefore, categoryIdAfter: categoryAfter }
      : {}),
  };
}

/**
 * The actor behind a write that arrived as a request.
 *
 * `via` is set by a basket write alone and carries the **actor's** identity,
 * which on a delegated write is not `req.userId`: changing what a household asks
 * for is authorized against the basket's owner (plan 0131), and the person doing
 * it may be a guest with no account at all.
 */
export function actorOf(req: {
  userId?: string | null;
  via?: LineWriteVia;
}): LineChangeActor {
  if (req.via) {
    return {
      userId: req.via.userId,
      participantId: req.via.participantId,
      basketId: req.via.basketId,
    };
  }
  return { userId: req.userId ?? null, participantId: null, basketId: null };
}

/** The actor behind an operator's write, whose account is the only thing known. */
export function operatorActor(actorId: string): LineChangeActor {
  return { userId: actorId, participantId: null, basketId: null };
}
