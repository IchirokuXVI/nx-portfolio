import { Injectable } from '@nestjs/common';
import {
  LINE_ITEM_SET_MAX,
  LINE_QUANTITY_MAX,
  LineApprovalStatus,
  LineItemSource,
  type LineMergeTooManyProductsDetails,
} from '@portfolio/luna-shopper/contracts';
import {
  LineMergeTooManyProductsException,
  LineUnitDiffersException,
} from '@portfolio/luna-shopper/platform';
import { In, type EntityManager } from 'typeorm';
import {
  BasketLineSkip,
  BasketTripRow,
  LineComment,
  LineSettlement,
  ListLine,
  ListLineGroupRemoval,
  ListLineItem,
} from '../entities';
import {
  LineChangeRecorder,
  snapshotOf,
  type LineChangeActor,
  type LineSnapshot,
  type ListRef,
} from './changes/line-change.recorder';
import { itemSetHash } from './item-set-hash';
import { keptFavorite } from './line-item-set';
import { mergedNamed } from './line-named';

/**
 * The products two lines hold together, the survivor's first and in its own
 * order, then the absorbed line's that the survivor lacks (plan 0112, section 4).
 */
export function mergedItemIds(
  survivor: readonly string[],
  absorbed: readonly string[]
): string[] {
  return [...new Set([...survivor, ...absorbed])];
}

/**
 * What a person chose about a line, as a merge reads it: the two fields of plan
 * 0199 and the category of backend plan 0297.
 */
type LineChoices = Pick<
  ListLine,
  'favoriteItemId' | 'preferredSupermarketId' | 'categoryId'
>;

/**
 * The favourite product, the chain and the category of a merged line (plan
 * 0199, section 2, rule 6; backend plan 0297, target 10).
 *
 * The survivor keeps its own. Where it has none, it takes the field of the line
 * that goes away. Each field is decided by itself, so a survivor with a chain
 * and no favourite keeps its chain and takes the other favourite.
 *
 * A favourite is taken only when that product is in the merged set. The union
 * holds every product of both lines, so this refuses only a favourite that was
 * already outside the set of its own line. Such a row breaks the rule that a
 * favourite is one of the products, and a merge does not carry it over.
 */
export function mergedChoices(
  survivor: LineChoices,
  absorbed: LineChoices,
  union: readonly string[]
): LineChoices {
  return {
    favoriteItemId:
      keptFavorite(survivor.favoriteItemId, union) ??
      keptFavorite(absorbed.favoriteItemId, union),
    preferredSupermarketId:
      survivor.preferredSupermarketId ??
      absorbed.preferredSupermarketId ??
      null,
    categoryId: survivor.categoryId ?? absorbed.categoryId ?? null,
  };
}

/**
 * Refuse a merge whose product set would pass the bound (plan 0112, section 2).
 *
 * The bound is `max(LINE_ITEM_SET_MAX, the larger line's own count)`, which is
 * the rule an edit is held to (plan 0070, section 7) applied to two lines rather
 * than one. A line its group carried past the cap is allowed to stay that size,
 * and merging a smaller line into it that adds nothing new is not a request to
 * grow it. A union that grows past both is refused whole.
 */
export function assertMergeFits(
  survivorCount: number,
  absorbedCount: number,
  unionCount: number
): void {
  const max = Math.max(LINE_ITEM_SET_MAX, survivorCount, absorbedCount);
  if (unionCount > max) {
    const details: LineMergeTooManyProductsDetails = {
      max,
      offered: unionCount,
    };
    throw new LineMergeTooManyProductsException(
      `the merged line would hold ${unionCount} products, and a line can hold at most ${max}`,
      {
        details: { ...details },
        messageArgs: { max },
      }
    );
  }
}

/**
 * Whether `a` is above `b` on their list, the first of the two a reader draws:
 * the newer `joinedAt` first, then the greater `id` (backend plan 0296,
 * target 7). It was `position` then `id` ascending until that plan.
 *
 * The id comparison is a plain string one on purpose. Postgres orders a `uuid`
 * by its bytes, which is the order of the lowercase hex text, and a locale aware
 * comparison would disagree with the `ORDER BY "joinedAt" DESC, id DESC` every
 * other reader of the list uses.
 */
export function isAboveLine(
  a: Pick<ListLine, 'joinedAt' | 'id'>,
  b: Pick<ListLine, 'joinedAt' | 'id'>
): boolean {
  const at = a.joinedAt.getTime();
  const bt = b.joinedAt.getTime();
  if (at !== bt) {
    return at > bt;
  }
  return a.id > b.id;
}

/**
 * The `joinedAt` a merge leaves on its survivor (backend plan 0296, target 5):
 * the newest among the two lines that were above 0 before the merge, or the
 * survivor's own when neither was. A merge keeps the place of the line a person
 * could see, and it is never a join, even onto a survivor at 0.
 */
export function mergedJoinedAt(
  survivor: Pick<ListLine, 'joinedAt' | 'quantity'>,
  absorbed: Pick<ListLine, 'joinedAt' | 'quantity'>
): Date {
  const visible = [survivor, absorbed].filter((line) => line.quantity > 0);
  if (visible.length === 0) {
    return survivor.joinedAt;
  }
  return visible.reduce((newest, line) =>
    line.joinedAt.getTime() > newest.joinedAt.getTime() ? line : newest
  ).joinedAt;
}

/** What a merge needs in order to record itself (plan 0138, section 4). */
export interface MergeRecord {
  list: ListRef;
  actor: LineChangeActor;
  /**
   * The absorbed line as it stood **before the edit that caused the merge**.
   *
   * Both callers rename a line and then merge, so by the time the two rows reach
   * {@link LineMergeService.merge} the renamed one already carries its new
   * spelling and, when the request named one, its new quantity. Only the caller
   * knows what it was, so only the caller can say.
   *
   * Absent for a merge that no edit preceded, where the object is the answer.
   */
  absorbedBefore?: LineSnapshot;
  /**
   * The surviving line as it stood before that edit, for the same reason: when
   * the renamed line is the one that stays, its old name is on no object here.
   *
   * Absent when no caller touched the survivor, where the object is the answer.
   */
  survivorBefore?: LineSnapshot;
}

/**
 * Two lines of one list become one (plan 0112).
 *
 * A service of its own rather than a private method on `LineService`, because a
 * basket rename merges list lines too (plan 0113) and has to write exactly this
 * and nothing else. It holds no repositories: every read and write goes through
 * the caller's manager, so the merge is inside the caller's transaction and
 * under the caller's list lock, and it draws no second connection from the pool
 * (`line.service.ts` explains why that deadlocks).
 *
 * It decides nothing about **whether** two lines may merge. Permissions, the
 * approval refusal and the confirmation are the caller's, because they are about
 * the request. What it does check is the product bound, because that is about
 * the rows and a caller cannot state it without reading them.
 */
@Injectable()
export class LineMergeService {
  constructor(private readonly changes: LineChangeRecorder) {}

  /**
   * Move everything `absorbed` owns onto `survivor`, delete `absorbed`, and
   * save `survivor` as the one line.
   *
   * Both rows must be locked by the caller and belong to one list. `survivor`
   * arrives carrying the content it keeps, which after a rename is the new
   * spelling when the renamed line is the survivor. Both arrive carrying their
   * approval **as it stood before the edit**, because section 3 decides the
   * merged approval from those.
   *
   * Returns the saved survivor. It is not a view: the caller reads the line again
   * before answering, since the product set, the settlements and the claim all
   * moved underneath it.
   *
   * ## It records the change itself (plan 0138, section 4)
   *
   * Both callers hand it the list and the actor, and it writes the one `MERGED`
   * row. Here rather than in either caller, because the absorbed line's state has
   * to be read while its row still exists and the survivor's after the sum, and
   * this is the only method that sees both moments. There is **no second row for
   * the survivor**: a rename that caused the merge rides in this row's
   * `contentAfter`.
   */
  async merge(
    manager: EntityManager,
    survivor: ListLine,
    absorbed: ListLine,
    record: MergeRecord
  ): Promise<ListLine> {
    // Two units never fold into one (plan 0246 M5): the quantities could not
    // be summed, and converting needs a product a merge has none to prefer.
    // First, so a refusal moves nothing. Both callers ask it earlier too, with
    // the words their client needs; this is the floor under them.
    if ((survivor.unit ?? 'UNIT') !== (absorbed.unit ?? 'UNIT')) {
      throw new LineUnitDiffersException(
        `"${survivor.content}" and "${absorbed.content}" count in different units`,
        { messageArgs: { content: survivor.content } }
      );
    }
    // What the line that went away was, which the change is about.
    //
    // `absorbedBefore` is why this is not simply read off the object: a rename
    // hands both lines over **already carrying the new spelling** (plan 0112,
    // section 3), so a merge of "Leche" into "Milk" would otherwise record that
    // Milk was folded into Milk and lose the name that disappeared.
    const went = {
      id: absorbed.id,
      ...(record.absorbedBefore ?? snapshotOf(absorbed)),
    };
    // And what the line that stays was, before anything below changes it: the
    // basket row it stood in is told from this alone (plan 0297, D9).
    const stood = record.survivorBefore ?? snapshotOf(survivor);
    const items = manager.getRepository(ListLineItem);
    const order = { position: 'ASC', id: 'ASC' } as const;
    const survivorRows = await items.find({
      where: { lineId: survivor.id },
      order,
    });
    const absorbedRows = await items.find({
      where: { lineId: absorbed.id },
      order,
    });
    const union = mergedItemIds(
      survivorRows.map((row) => row.itemId),
      absorbedRows.map((row) => row.itemId)
    );
    // Before anything is written, so a refusal moves nothing (section 9, 6).
    assertMergeFits(survivorRows.length, absorbedRows.length, union.length);

    await this.moveItems(
      manager,
      survivor,
      absorbed,
      survivorRows,
      absorbedRows
    );
    await this.moveGroupRemovals(manager, survivor, absorbed, union);

    // Comments and settlements keep their own `listId`: a line never moves
    // between lists, and both lines are on this one.
    await manager
      .getRepository(LineComment)
      .update({ lineId: absorbed.id }, { lineId: survivor.id });
    await manager
      .getRepository(LineSettlement)
      .update({ lineId: absorbed.id }, { lineId: survivor.id });

    const version = survivor.version + 1;
    // Before the delete below: `basket_trip_rows` names the line by a foreign
    // key, so a row still pointing at the absorbed line would go with it (plan
    // 0135, section 5). It used to be done beside the basket origins, and there
    // are none since plan 0136: an open basket reads the list, so a merged line
    // is one row on its next read with both lines' purchases, with nothing to
    // move.
    await this.moveTripRows(manager, survivor.id, absorbed.id);

    // Before the delete as well, and for the same reason (plan 0137, section
    // 6): `basket_line_skips` names the line by a foreign key that cascades, so
    // a skip still pointing at the absorbed line would go with it and a row the
    // shopper skipped would come back as wanted because somebody fixed a
    // spelling. There is no unique index to collide with, and two standing
    // skips on the survivor for one basket read as the newer one.
    await manager
      .getRepository(BasketLineSkip)
      .update({ lineId: absorbed.id }, { lineId: survivor.id });

    // Before the sum, so it reads which line was above 0 (backend plan 0296,
    // target 5).
    survivor.joinedAt = mergedJoinedAt(survivor, absorbed);
    survivor.quantity = Math.min(
      survivor.quantity + absorbed.quantity,
      LINE_QUANTITY_MAX
    );
    this.mergeApproval(survivor, absorbed);
    survivor.itemSetHash = itemSetHash(union);
    Object.assign(survivor, mergedChoices(survivor, absorbed, union));
    // Named when either line is (plan 0207, section 1.3).
    survivor.named = mergedNamed(survivor, absorbed);
    survivor.version = version;

    // After the survivor holds its merged quantity and approval, and before the
    // absorbed row goes: the change carries both sides as they finally stand, in
    // this transaction, so it commits with the merge or not at all.
    await this.changes.merged(
      manager,
      record.list,
      went,
      survivor,
      stood,
      record.actor
    );

    // Last, once nothing the absorbed line owned still points at it. Most of
    // those tables cascade on this delete, which is why the order matters.
    //
    // A **real** delete, on purpose, although plan 0132 made a line soft
    // deletable: `repo.delete` stays real on a soft deletable entity, and
    // everything the absorbed line owned has moved onto the survivor by this
    // point, its settlements included. There is nothing left for a row to keep,
    // and a tombstone per merge would leave a ghost behind every rename.
    await manager.getRepository(ListLine).delete({ id: absorbed.id });
    return manager.getRepository(ListLine).save(survivor);
  }

  /**
   * The absorbed line's products the survivor lacks, appended after the
   * survivor's own (section 4).
   *
   * A product keeps `GROUP` only when both lines follow the same group, since
   * only then is that group still responsible for it. Otherwise it arrives as
   * `USER`: the survivor's group, or the absence of one, never claimed it, and a
   * sync that believed it had would take it off again (section 3).
   *
   * A product both lines hold keeps the survivor's row and its provenance.
   */
  private async moveItems(
    manager: EntityManager,
    survivor: ListLine,
    absorbed: ListLine,
    survivorRows: readonly ListLineItem[],
    absorbedRows: readonly ListLineItem[]
  ): Promise<void> {
    const held = new Set(survivorRows.map((row) => row.itemId));
    const sameGroup = this.followSameGroup(survivor, absorbed);
    let position = survivorRows.reduce(
      (max, row) => Math.max(max, row.position),
      -1
    );
    const added = absorbedRows
      .filter((row) => !held.has(row.itemId))
      .map((row) => ({
        lineId: survivor.id,
        itemId: row.itemId,
        position: (position += 1),
        source:
          sameGroup && row.source === LineItemSource.GROUP
            ? LineItemSource.GROUP
            : LineItemSource.USER,
      }));
    if (added.length > 0) {
      await manager.getRepository(ListLineItem).insert(added);
    }
  }

  /**
   * The group's products a person took off either line, as one set (section 4).
   *
   * Carried only when both lines follow the same group, because a tombstone is a
   * refusal of one group's product and means nothing on a line bound to another
   * group or to none. Then every tombstone for a product the survivor now holds
   * is cleared, which is the rule a hand edit already follows (plan 0070,
   * section 3): the product is on the line, so the refusal no longer stands.
   */
  private async moveGroupRemovals(
    manager: EntityManager,
    survivor: ListLine,
    absorbed: ListLine,
    union: readonly string[]
  ): Promise<void> {
    const removals = manager.getRepository(ListLineGroupRemoval);
    if (this.followSameGroup(survivor, absorbed)) {
      const carried = await removals.find({ where: { lineId: absorbed.id } });
      if (carried.length > 0) {
        await removals
          .createQueryBuilder()
          .insert()
          .values(
            carried.map((row) => ({ lineId: survivor.id, itemId: row.itemId }))
          )
          .orIgnore()
          .execute();
      }
    }
    if (union.length > 0) {
      await removals.delete({ lineId: survivor.id, itemId: In([...union]) });
    }
  }

  /**
   * The trip rows that point at the absorbed line (plan 0135, section 5).
   *
   * A finished basket that asked for both lines ends with one row, the
   * survivor's, holding both asks, because `uq_basket_trip_rows_line` allows one
   * row per basket and zone line. The two lines are one line now, and the trip
   * asked for it.
   *
   * It carries no version, because a trip row has none: it is written once and
   * this is the one edit it ever takes. `listId` does not move either, since
   * both lines are on one list.
   *
   * It does not make a finished trip follow its list. A merge changes which line
   * the household calls milk, not how much milk the trip asked for.
   */
  private async moveTripRows(
    manager: EntityManager,
    survivorId: string,
    absorbedId: string
  ): Promise<void> {
    const rows = manager.getRepository(BasketTripRow);
    const moving = await rows.find({
      where: { lineId: absorbedId },
      order: { id: 'ASC' },
    });
    if (moving.length === 0) {
      return;
    }
    const staying = await rows.find({ where: { lineId: survivorId } });
    const byBasket = new Map(staying.map((row) => [row.basketId, row]));
    for (const row of moving) {
      const shared = byBasket.get(row.basketId);
      if (shared) {
        // Deleted first, so the pair never exists twice under the unique key.
        await rows.delete({ id: row.id });
        await rows.update(
          { id: shared.id },
          { asked: shared.asked + row.asked }
        );
      } else {
        await rows.update({ id: row.id }, { lineId: survivorId });
      }
    }
  }

  /**
   * Approved if either line was, otherwise pending (section 3).
   *
   * The survivor's approver stands when it was the approved one, and the
   * absorbed line's otherwise. "Pending" is what the survivor's own status comes
   * to after an edit when neither line was approved: the other line of a
   * collision is never `REJECTED`, and a rejected renamed line reopens on the
   * edit that renamed it.
   */
  private mergeApproval(survivor: ListLine, absorbed: ListLine): void {
    if (survivor.approvalStatus === LineApprovalStatus.APPROVED) {
      return;
    }
    if (absorbed.approvalStatus === LineApprovalStatus.APPROVED) {
      survivor.approvalStatus = LineApprovalStatus.APPROVED;
      survivor.approvedByUserId = absorbed.approvedByUserId;
      return;
    }
    survivor.approvalStatus = LineApprovalStatus.PENDING;
    survivor.approvedByUserId = null;
  }

  private followSameGroup(survivor: ListLine, absorbed: ListLine): boolean {
    return (
      survivor.productGroupId !== null &&
      survivor.productGroupId === absorbed.productGroupId
    );
  }
}
