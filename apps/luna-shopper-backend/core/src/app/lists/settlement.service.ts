import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  LINE_QUANTITY_MAX,
  RealtimeEvent,
  SettlementOutcome,
  type LineSettlementHistoryView,
  type LineSettlementPage,
  type LineSettlementResult,
  type LineSettlePickRequest,
  type ListItemSettlementsRequest,
  type ListLineSettlementsRequest,
  type SettleLineRequest,
  type SettlePick,
} from '@portfolio/luna-shopper/contracts';
import {
  clampPageSize,
  decodeCursor,
  encodeCursor,
  isUuid,
  NotFoundException,
  ValidationException,
} from '@portfolio/luna-shopper/platform';
import { DataSource, IsNull, Repository } from 'typeorm';
import { BasketAnnouncer } from '../baskets/basket-announcer.service';
import { LineClaimService } from '../baskets/line-claim.service';
import { LineSettlement, ListLine, ListLineItem } from '../entities';
import { CoreEventsPublisher } from '../events/core-events.publisher';
import { LineChangeRecorder } from './changes/line-change.recorder';
import { toLineItemSet, type LineItemSet } from './line-item-set';
import { assertLineUnit, requireLineUnit } from './line-unit-rules';
import { ListAccessService } from './list-access.service';
import {
  toLineSettlementHistoryView,
  toLineSettlementView,
  toLineView,
} from './list.mappers';
import { pieceEstimateOf } from './piece-estimate';
import {
  itemSnapshotColumn,
  paidColumns,
  paidColumnsFor,
} from './settlement-paid';
import { ITEM_SETTLEMENTS_SQL, NOT_REPLACED } from './settlement.sql';

/**
 * What a settlement cursor carries: the boundary row's id, and nothing else.
 *
 * Not its `settledAt`, which is the trap the other cursors in core still carry:
 * an ISO timestamp is milliseconds and a `timestamptz` is microseconds, so a
 * token holding the value sits just below the row it names and either repeats it
 * or skips it. Both reads here ask Postgres for the boundary row's own sort key
 * instead, which costs one primary key lookup and cannot drift.
 */
interface SettlementCursor extends Record<string, unknown> {
  id: string;
}

/**
 * Settling a line, and reading back what was settled (plan 0047).
 *
 * A zone list is a record of what a household keeps rather than a list you tick
 * off, so a line's quantity is the only thing that says whether it is wanted and
 * a trip's outcome lives in `line_settlements`. This service is both halves of
 * that: the write that moves a line and records why, and the two reads every
 * history, indicator and estimate on the line page is computed from.
 *
 * It is separate from `LineService` because the two answer different questions
 * about the same row. Everything there is an edit somebody made to the list;
 * everything here is a report of what happened in a shop, which is why it never
 * reopens an approval, never splits a line and never touches a product set.
 */
@Injectable()
export class SettlementService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(LineSettlement)
    private readonly settlements: Repository<LineSettlement>,
    private readonly listAccess: ListAccessService,
    private readonly claims: LineClaimService,
    private readonly events: CoreEventsPublisher,
    // Every basket covering the list hears that this line moved (plan 0139,
    // section 3). Buying from the list page is the case this fixes: it changes
    // what is left on a row somebody else is standing in a shop looking at.
    private readonly baskets: BasketAnnouncer,
    // A buy that lowers the line is a change of it (plan 0203, section 1).
    // Last, so no positional construction in a spec has to shift an argument.
    private readonly changes: LineChangeRecorder
  ) {}

  /**
   * Say what happened to one line on a trip (plan 0047, section 4). `WRITE`.
   *
   * | Outcome | Writes a settlement | Moves the quantity |
   * | --- | --- | --- |
   * | `BOUGHT` | yes, for the units bought | down by that many, floored at 0 |
   * | `NOT_AVAILABLE` | yes, of quantity 0 | no |
   * | skipped | no | no |
   *
   * **Skipping is not a value here.** "I decided not to buy this today" has to
   * leave the line exactly as it was and must not look like it was dealt with, so
   * it is the absence of a call rather than a third outcome.
   *
   * ## `WRITE`, which this asked `DECIDE` for until plan 0131
   *
   * {@link canSettle} is the rule and this is one of its two callers, the other
   * being the basket. They used to disagree: this asked `DECIDE` on the ground
   * that the flatmate who walks the aisle is exactly the person plan 0036
   * section 1.2 separated that permission out for, while plan 0051 section 2 let
   * anybody holding `WRITE` take a line into a basket and settle it there. So a
   * `WRITE` holder already recorded purchases on every list they can write, from
   * the other screen, and the basket that is always there (plan 0136) makes that
   * screen the default one. The reversal is for the settle and for nothing else:
   * `setApproval` and an approved line's quantity keep `DECIDE`.
   *
   * What a settle does to the line is unchanged, which is why the looser
   * permission costs nothing: it decrements, it never reopens an approval and it
   * never splits, so a `WRITE` holder who settles an approved line does not put
   * it back to `PENDING`.
   *
   * ## Nothing about it is terminal
   *
   * Asking for three and buying two decrements to one and leaves the line wanted;
   * a second settle later takes it the rest of the way (section 4.1). That is
   * what lets a basket be worked through two shops in one afternoon, and it is
   * the property plan 0051 depends on.
   *
   * ## It never reopens an approval, and it never splits
   *
   * Both are true of an edit and neither is true of this. Approval answers
   * whether the thing belongs on the list, and buying it is not an opinion about
   * that; a quantity a shopper reports is not a request somebody withdrew, so
   * there is no shortfall to preserve as a second line.
   *
   * ## The read is inside the write
   *
   * The row is locked and re-read inside the transaction for the reason
   * `addQuantity` does it: the new quantity is computed from what the row says,
   * so a concurrent settle between the read and the write would vanish with
   * nothing logged and nothing errored. The caller's access is resolved
   * **before** the transaction, because every repository the access service holds
   * draws its own connection from the pool and asking it a question from inside a
   * transaction means one request holding two.
   */
  /**
   * The product a settle on this line records when it names none (plan 0151,
   * section 3).
   *
   * The gateway asks before it reads a price, so the price it reads is the
   * price of the product {@link settle} writes. Both answer through
   * `resolveItemId`, and the access check is the settle's own, so a caller who
   * could not settle the line learns nothing about its products here either.
   */
  async settlePick(req: LineSettlePickRequest): Promise<SettlePick> {
    const found = await this.listAccess.getLine(req.lineId);
    await this.listAccess.requireSettle(found.listId, req.userId);
    const { itemIds } = await this.itemSetOf(
      this.dataSource.getRepository(ListLineItem),
      req.lineId
    );
    return {
      pickedItemId: this.resolveItemId(undefined, itemIds),
      optionCount: itemIds.length,
      // The price of one piece of a product sold by weight is read with it
      // (plan 0299, section 4).
      pieceEstimate: pieceEstimateOf(found),
    };
  }

  async settle(req: SettleLineRequest): Promise<LineSettlementResult> {
    const quantity = this.validateSettleQuantity(req);
    // Required, and in the line's unit (plan 0246, section 3.5).
    requireLineUnit(req.unit);
    this.validateItemId(req.itemId);
    // Before the transaction, beside the other two shape checks: a malformed
    // message must be refused without a row locked (plan 0143, section 4.3).
    const paid = paidColumns(req.paid, req.outcome, req.unit);
    const itemSnapshot = itemSnapshotColumn(req.itemSnapshot);

    const found = await this.listAccess.getLine(req.lineId);
    const list = await this.listAccess.requireSettle(found.listId, req.userId);
    // Whether the buy lowered the line, and so recorded a change (plan 0203).
    let recorded = false;

    const result = await this.dataSource.transaction(async (manager) => {
      const lines = manager.getRepository(ListLine);
      const line = await lines.findOne({
        where: { id: req.lineId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!line) {
        throw new NotFoundException('Line not found');
      }
      // Against the row the lock read, before anything moves (plan 0246,
      // section 3.5): the outstanding demand stays in the line's unit.
      assertLineUnit(line, req.unit);

      const items = await this.itemSetOf(
        manager.getRepository(ListLineItem),
        line.id
      );
      const itemId = this.resolveItemId(req.itemId, items.itemIds);

      // Floored at zero, and the settlement keeps what was actually bought
      // (section 4.2): buying three of a line that says two decrements to zero
      // and records three, because the extra unit is real and belongs in the
      // consumption history even though it has no demand to satisfy. A
      // settlement clamped to the outstanding demand would quietly under report
      // what the household goes through.
      const remaining =
        req.outcome === SettlementOutcome.BOUGHT
          ? Math.max(0, line.quantity - quantity)
          : line.quantity;
      // The units that lowered the line (plan 0274, section 2), read before
      // the line moves. A buy made here names no basket, so no basket's ask
      // reads it, and it is recorded the same way a basket's buy is.
      const applied = line.quantity - remaining;

      if (remaining !== line.quantity) {
        const before = line.quantity;
        line.quantity = remaining;
        line.version += 1;
        await lines.save(line);
        // A buy on the list page is a change in every basket that covers the
        // list, the buyer's own basket too (plan 0203, section 2): it names an
        // account and no basket. No route takes such a buy back, so nothing
        // here writes `BUY_REVERTED`.
        recorded = await this.changes.bought(
          manager,
          { id: list.id, zoneId: list.zoneId },
          line.id,
          before,
          remaining,
          { userId: req.userId, participantId: null, basketId: null },
          line.unit
        );
      }

      const repo = manager.getRepository(LineSettlement);
      const settlement = await repo.save(
        repo.create({
          lineId: line.id,
          listId: line.listId,
          itemId,
          outcome: req.outcome,
          quantity,
          applied,
          // What `quantity` counts, the line's (plan 0246, section 3.5).
          unit: line.unit ?? 'UNIT',
          settledByUserId: req.userId,
          // Explicitly none: a settle straight from the list page is attributed
          // to an account holder, and the check constraint plan 0051 adds allows
          // exactly one of the two (plan 0047, section 3.3).
          settledByParticipantId: null,
          settledAt: new Date(),
          // Standing. Only a basket reopen writes these, and this settle came
          // off the list page (plan 0054, section 7).
          revertedAt: null,
          revertedByParticipantId: null,
          // Null is the list page (plan 0134, section 2): this settle came off
          // the list and through no basket, which is what the trips read calls
          // a session purchase.
          basketId: null,
          // What the screen said one of it costs, and where, as the gateway
          // read it (plan 0143). Core stores it and never reads a price: it has
          // no catalog client and this plan does not give it one.
          // `estimated` takes M3's second half for this row (plan 0259).
          ...paidColumnsFor(paid, quantity),
          // What the product was called, as the gateway read it (plan 0202).
          // Stored only beside a product.
          itemSnapshot: itemId === null ? null : itemSnapshot,
          replacesSettlementId: null,
        })
      );

      // The two indicators, as they now stand (plan 0047, section 5). This is the
      // one path that moves either of them, and the event below is what moves
      // them on every other phone looking at the list; announcing the summary as
      // it stood a moment ago would leave a line that has just been bought
      // looking untouched until the next cold load.
      //
      // Only the count is read, and it is read **after** the insert so it
      // includes it. The most recent outcome needs no query at all: the row just
      // written is the newest settlement this line has, by construction.
      const boughtCount = await repo.count({
        where: {
          lineId: line.id,
          outcome: SettlementOutcome.BOUGHT,
          // Excluding anything somebody has taken back (plan 0054,
          // section 3.3), so a line reopened on a basket and then bought from
          // the list page counts the purchase once.
          revertedAt: IsNull(),
        },
      });

      // The third indicator, read through the caller's manager (plan 0052,
      // section 4). Settling from the list page does not touch a basket, so the
      // claim rarely moves here, but a line somebody else is out buying is
      // exactly the line two people settle at once and an event announcing it
      // unclaimed would clear the mark that was warning them.
      const claim = await this.claims.claimOf(line.id, manager);

      return {
        line: toLineView(
          line,
          items,
          { boughtCount, lastOutcome: req.outcome },
          claim
        ),
        settlement: toLineSettlementView(settlement),
      };
    });

    // After the commit, as everywhere else in core. It carries both halves so a
    // phone in the shop and a phone at home agree without a refetch (section 8).
    this.events.emit(RealtimeEvent.LineSettled, list.zoneId, result, list.id);
    // A buy only moves numbers, so each covering basket is sent what the line
    // reads now and need not read again (plan 0204, section 3). It was made
    // through no basket, so every basket is shown the change and reads its
    // marks (plan 0203, section 2).
    void this.baskets.linesMoved(list.id, [req.lineId], recorded);
    return result;
  }

  /**
   * One line's own settlements, newest first (plan 0047, section 6.1). `READ`.
   *
   * A settlement is a **zone fact**: what the flat bought and when is exactly the
   * shared knowledge a shared list exists to hold, and a history visible only to
   * whoever happened to do the shopping is useless in the household this product
   * is for (section 3.1). What it never says is which basket a purchase came out
   * of, which {@link toLineSettlementView} is what enforces.
   */
  async listForLine(
    req: ListLineSettlementsRequest
  ): Promise<LineSettlementPage> {
    const line = await this.listAccess.getLine(req.lineId);
    await this.listAccess.requireRead(line.listId, req.userId);

    const limit = clampPageSize(req.limit);
    const cursor = decodeCursor<SettlementCursor>(req.cursor);

    const qb = this.settlements
      .createQueryBuilder('s')
      .where('s."lineId" = :lineId', { lineId: req.lineId })
      // A row that a change of product replaced is left out (plan 0202,
      // section 4). It was not given back: the row that replaced it stands at
      // the same moment with the product that was really bought.
      .andWhere(NOT_REPLACED)
      .orderBy('s.settledAt', 'DESC')
      .addOrderBy('s.id', 'DESC')
      .take(limit + 1);

    if (cursor?.id) {
      // The boundary row's own sort key, read back by id rather than carried in
      // the token: an ISO timestamp in a cursor is milliseconds and a
      // `timestamptz` is microseconds, so a token carrying the value would skip
      // the boundary row on this descending order.
      qb.andWhere(
        `(s."settledAt", s."id") < (SELECT b."settledAt", b."id" FROM "line_settlements" b WHERE b."id" = :cid)`,
        { cid: cursor.id }
      );
    }

    const rows = await qb.getMany();
    return this.page(rows, limit);
  }

  /**
   * One product's settlements across every list the caller can read (plan 0047,
   * section 6.2).
   *
   * Filtered by that access **at request time**, which is the same rule
   * everything else here uses: a zone you have since left takes its history with
   * it. It is keyed on the settlement's own copied `itemId` and never on a join
   * through lines, because a line's product set can change and its past purchases
   * do not move with it (section 3.2).
   *
   * This is what makes "you buy this about every eleven days" a number about a
   * household's consumption rather than a per list fragment. It is deliberately
   * one read beside the line's own rather than merged into it: one is the
   * household's consumption and the other is yours, and a single merged number
   * would be neither.
   */
  async listForItem(
    req: ListItemSettlementsRequest
  ): Promise<LineSettlementPage> {
    if (!isUuid(req.itemId)) {
      throw new ValidationException('itemId must be a valid item reference', {
        messageArgs: { field: 'itemId' },
      });
    }

    const limit = clampPageSize(req.limit);
    const cursor = decodeCursor<SettlementCursor>(req.cursor);

    const rows = await this.settlements.query<SettlementRow[]>(
      ITEM_SETTLEMENTS_SQL,
      [req.itemId, req.userId, cursor?.id ?? null, limit + 1]
    );

    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((row) => ({
        ...row,
        settledAt: new Date(row.settledAt).toISOString(),
      })),
      nextCursor: hasMore && last ? encodeCursor({ id: last.id }) : null,
    };
  }

  /** A page of entities, trimmed and cursored the one way both reads do it. */
  private page(rows: LineSettlement[], limit: number): LineSettlementPage {
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map(toLineSettlementHistoryView),
      nextCursor: hasMore && last ? encodeCursor({ id: last.id }) : null,
    };
  }

  /**
   * What the settlement records, checked against the outcome it belongs to.
   *
   * `BOUGHT` needs a whole number of units, defaulting to one, because "we got
   * the milk" with no number is one of them. `NOT_AVAILABLE` is always zero and
   * **refuses** a quantity rather than ignoring one: a caller sending "they had
   * none, quantity 3" has misunderstood the call badly enough that silently
   * writing a zero would hide it.
   */
  private validateSettleQuantity(req: SettleLineRequest): number {
    if (req.outcome === SettlementOutcome.NOT_AVAILABLE) {
      if (req.quantity !== undefined && req.quantity !== 0) {
        throw new ValidationException(
          'a line that was not available carries no quantity',
          { messageArgs: { field: 'quantity' } }
        );
      }
      return 0;
    }

    const quantity = req.quantity ?? 1;
    if (
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > LINE_QUANTITY_MAX
    ) {
      throw new ValidationException(
        `quantity must be a whole number between 1 and ${LINE_QUANTITY_MAX}`,
        { messageArgs: { field: 'quantity' } }
      );
    }
    return quantity;
  }

  /** The catalog reference is cross service, so only its shape is checked here. */
  private validateItemId(itemId?: string): void {
    if (itemId !== undefined && !isUuid(itemId)) {
      throw new ValidationException('itemId must be a valid item reference', {
        messageArgs: { field: 'itemId' },
      });
    }
  }

  /**
   * The product this settlement records, copied at settle time (section 3.2).
   *
   * It has to be one of the line's own, because a settlement naming a product the
   * line never stood for would put a purchase into the cross list history of
   * something nobody bought. A line carrying exactly one product needs no
   * argument: there is only one answer and asking every caller to repeat it would
   * make the ordinary settle two round trips. A line carrying several and a
   * caller that did not say records null, which is honest: something was bought
   * and the record does not claim to know which.
   */
  private resolveItemId(
    requested: string | undefined,
    itemIds: readonly string[]
  ): string | null {
    if (requested === undefined) {
      return itemIds.length === 1 ? itemIds[0] : null;
    }
    if (!itemIds.includes(requested)) {
      throw new ValidationException(
        'that product is not one this line stands for',
        { messageArgs: { field: 'itemId' } }
      );
    }
    return requested;
  }

  /**
   * A line's products, in the order they were attached, and which of them its
   * group is still responsible for (plan 0048, section 1.1; plan 0070, section 9).
   *
   * Both halves, because the `line.settled` event carries a whole `LineView`: one
   * that reported only the products would take velista `0065`'s marks off a
   * subscribed line the moment somebody said they had bought it.
   */
  private async itemSetOf(
    repo: Repository<ListLineItem>,
    lineId: string
  ): Promise<LineItemSet> {
    const rows = await repo.find({
      where: { lineId },
      order: { position: 'ASC', id: 'ASC' },
    });
    return toLineItemSet(rows);
  }
}

/** One raw row of {@link ITEM_SETTLEMENTS_SQL}, before its date is serialized. */
interface SettlementRow extends Omit<LineSettlementHistoryView, 'settledAt'> {
  settledAt: string | Date;
}
