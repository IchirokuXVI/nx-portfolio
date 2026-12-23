import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  isOpenBasket,
  LINE_QUANTITY_MAX,
  LineApprovalStatus,
  NO_LINE_CLAIM,
  RealtimeEvent,
  SettlementOutcome,
  type BasketRowResult,
  type BuyForListBasketRequest,
} from '@portfolio/luna-shopper/contracts';
import {
  BasketFinishedException,
  BasketLineAlreadyInRowException,
  ConflictException,
  ForbiddenException,
  isUuid,
  NotFoundException,
  ValidationException,
} from '@portfolio/luna-shopper/platform';
import { DataSource, IsNull, Repository, type EntityManager } from 'typeorm';
import { Basket, LineSettlement, ListLine, ListLineItem } from '../entities';
import { CoreEventsPublisher } from '../events/core-events.publisher';
import {
  actorOf,
  LineChangeRecorder,
} from '../lists/changes/line-change.recorder';
import { normalizeContent } from '../lists/line-content';
import { assertLineUnit, requireLineUnit } from '../lists/line-unit-rules';
import {
  LineService,
  type PreparedLineAtZero,
  type PreparedTextLineAtZero,
} from '../lists/line.service';
import { toLineSettlementView, toLineView } from '../lists/list.mappers';
import { pieceEstimateOf } from '../lists/piece-estimate';
import {
  buyOnLine,
  itemSnapshotColumn,
  paidColumns,
  paidColumnsFor,
} from '../lists/settlement-paid';
import { basketScopeOf, type BasketScope } from './basket-line-facts';
import { elsewhereGapOf } from './basket-read.service';
import { COVERED_LINES_BY_ID_SQL } from './basket-read.sql';
import type { BasketRow } from './basket-row-resolver';
import {
  resolvePick,
  zoneLineItemSet,
  type ZoneAnnouncement,
} from './basket-settle.service';
import {
  BasketWriteContext,
  type OpenBasketWrite,
} from './basket-write.context';
import { LineClaimService } from './line-claim.service';

/**
 * A buy for a covered list that does not ask for the row's product (plan
 * 0273).
 *
 * The section "Add it to another list" of the basket's line sheet records a
 * buy for a list with no line of the product, or with one at zero and no buy
 * in this trip. Neither is an entry of the row, so the settle cannot reach it:
 * the resolver answers "Row not found". This write makes the list's line at
 * zero when it has none and records the buy on it, **in one transaction**, so
 * a failure leaves no line behind (the owner, 2026-11-22). From then on the
 * line is an entry of the row, and a plus or a minus on it is the plain settle
 * and revert.
 *
 * ## Who may
 *
 * A participant with an account who holds `WRITE` on the list themselves, as
 * for the basket's add: the buy can create a line on a household's list, and
 * that is never delegated. A guest is refused before anything is read. A list
 * the basket does not cover answers 404, and one the actor may not write 403
 * (plan 0273, section 1, spec 5).
 *
 * ## The line goes through the list's add
 *
 * {@link LineService.lineAtZeroWithin} finds the list's line of the product as
 * the list's add finds it and creates one through the add's own create, so its
 * position, its `ADDED` change row and its `line.added` are those of any added
 * line. Its access is read before the transaction, as every access read is
 * (plan 0130, section 13).
 *
 * ## The buy is a settle's
 *
 * One `line_settlements` row, `BOUGHT`, with the price columns and the snapshot
 * a settle writes, `applied` at 0, and the line's quantity left at zero. The `line.settled`
 * event and the patch to every covering basket are the settle's too, sent
 * after the commit.
 *
 * ## A row with no product (plan 0280)
 *
 * Is bought by name. Core reads the row's name and unit off its anchor, and
 * never from the body, and the category its anchor stores (plan 0298). The
 * target is the list's line with no product of that name, that unit and that
 * category, or a new one made of the three through
 * {@link LineService.textLineAtZeroWithin}. A line of the name that stores
 * another category, or none where the row has one, is another thing: the buy
 * leaves it alone and makes a line beside it. A buy never writes a category on
 * a line that exists (the owner, 2026-12-22). A list that has the name on a
 * product, or in another unit, answers 409 `conflict`. The settlement names no
 * product and carries no price and no snapshot: nothing was priced.
 */
@Injectable()
export class BasketBuyForListService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Basket)
    private readonly baskets: Repository<Basket>,
    private readonly context: BasketWriteContext,
    private readonly lines: LineService,
    private readonly claims: LineClaimService,
    private readonly events: CoreEventsPublisher,
    private readonly changes: LineChangeRecorder
  ) {}

  async buyForList(req: BuyForListBasketRequest): Promise<BasketRowResult> {
    const opened = await this.context.open(req);
    if (!isOpenBasket(opened.basket.status)) {
      throw new BasketFinishedException(
        'This basket is finished, so nothing more can be settled in it'
      );
    }
    if (!opened.participant.userId) {
      // Refused before anything is read, with the add's refusal: a guest has
      // no account, so there is no `WRITE` to hold and no list to name.
      throw new ForbiddenException(
        'Only people with an account can add a line to a basket'
      );
    }
    if (!opened.coveredListIds.includes(req.targetListId)) {
      throw new NotFoundException('List not found');
    }
    if (!opened.servedListIds.has(req.targetListId)) {
      throw new ForbiddenException('That list cannot be added to from here');
    }

    const unit = requireLineUnit(req.unit);
    const quantity = validQuantity(req.quantity);
    if (
      req.lineId !== undefined &&
      (typeof req.lineId !== 'string' || !isUuid(req.lineId))
    ) {
      throw new ValidationException('lineId must name a line', {
        messageArgs: { field: 'lineId' },
      });
    }
    // The row the client drew, which must still be one: the answer is read
    // for it, beside the line this writes on.
    const row = await opened.row(req.rowKey, [req.rowKey]);
    // The product bought is the row's, by the settle's own rule, and never
    // one a client names (plan 0273, amended on 2026-11-22): this write can
    // make a line on another household's list. Read here, before the
    // transaction, by the resolver every write on a row reads with, as the
    // settle of a row that names no product reads it. Null for a row with no
    // product, which is bought by its name (plan 0280).
    const itemId = resolvePick(row, undefined);
    // The gateway priced and named the product it read a moment ago, or
    // read none. A row that holds another by now, or one where there was
    // none, would record that price and that name on the wrong thing, so
    // nothing is written and the client reads the row again.
    if (itemId !== (req.expectedItemId ?? null)) {
      throw new ConflictException(
        'Somebody else changed this while you were looking at it'
      );
    }

    // A row with no product was priced by nobody, so nothing a body says
    // about a price or a product reaches the settlement.
    const paid = paidColumns(
      itemId === null ? undefined : req.paid,
      SettlementOutcome.BOUGHT,
      unit
    );
    const itemSnapshot =
      itemId === null ? null : itemSnapshotColumn(req.itemSnapshot);
    // The offer carries the size fields of the product it was read from, so a
    // price is not lost when the gateway's separate read of them failed (plan
    // 0299, section 4). A named line keeps its unit and reads neither.
    const sizing =
      itemId === null || req.lineId !== undefined
        ? undefined
        : (req.offer?.sizing ?? req.sizing?.[itemId]);
    // Read before the transaction, on the pool, for the reason every read of
    // the context is (plan 0130, section 13).
    const scope = await basketScopeOf(this.baskets, opened.basket);
    const prepared: PreparedLineAtZero | PreparedTextLineAtZero | null =
      req.lineId !== undefined
        ? null
        : itemId === null
          ? await this.lines.prepareTextLineAtZero({
              userId: req.userId,
              listId: req.targetListId,
              // The row's name, unit and category, as its anchor holds them.
              // The anchor is a line of the row, so the three are its key.
              content: row.anchor.content,
              unit: row.anchor.unit,
              categoryId: row.anchor.categoryId,
              via: opened.via(),
            })
          : await this.lines.prepareLineAtZero({
              userId: req.userId,
              listId: req.targetListId,
              itemId,
              unit,
              content: nameOf(req),
              sizing: sizing && { [itemId]: sizing },
              catalogUnanswered: req.catalogUnanswered === true,
              via: opened.via(),
            });
    const actor = actorOf({ via: opened.via() });
    const zoneId = opened.zoneOf(req.targetListId);

    let created: ListLine | null = null;
    let recorded = false;
    let announcement: ZoneAnnouncement | undefined;

    await this.dataSource.transaction(async (manager) => {
      let line: ListLine;
      if (prepared === null) {
        line =
          itemId === null
            ? await this.lockNamedTextLine(manager, req, row)
            : await this.lockNamedLine(manager, req, itemId);
      } else {
        const found =
          'itemId' in prepared
            ? await this.lines.lineAtZeroWithin(manager, prepared)
            : await this.lines.textLineAtZeroWithin(manager, prepared);
        line = found.line;
        // The line as it was born, which its `line.added` carries: the bump
        // below belongs to the buy and to the `line.settled` after it.
        created = found.created ? { ...found.line } : null;
      }
      // A line that is already an entry is bought with the plain settle, so
      // the client is told to use it. Asked under the line's lock and through
      // this transaction's connection, by the statement the read draws with,
      // and before the unit, so the answer names the gesture to use.
      if (
        created === null &&
        (await isEntryOf(manager, opened, scope, line.id))
      ) {
        throw new BasketLineAlreadyInRowException(
          'That line is already on the row, so the buy is a settle'
        );
      }
      // The list's line of the product can count in another unit when a piece
      // of the product converts to it (plan 0299, section 5.2), and it can
      // state an estimate the gateway could not read. The buy is recorded in
      // the line's own unit, at the price section 4 gives on that line.
      const landed =
        sizing === undefined
          ? null
          : buyOnLine(
              { quantity, unit, paid },
              { unit: line.unit ?? 'UNIT', estimate: pieceEstimateOf(line) },
              sizing,
              req.offer
            );
      if (landed === null) {
        assertLineUnit(line, unit);
      }
      const bought = landed ?? { quantity, paid };

      // A buy is a change of the line, as a settle's is even on a line at
      // zero (`basket-settle.service.ts`), so every event after it carries a
      // newer version than the one a client holds. The quantity stays at 0.
      line.version += 1;
      await manager.getRepository(ListLine).save(line);

      // The change row a settle writes for a buy. The line asks for nothing
      // before and after, so the recorder writes none, as a settle's on a line
      // at zero (plan 0203).
      recorded = await this.changes.bought(
        manager,
        { id: line.listId, zoneId },
        line.id,
        line.quantity,
        line.quantity,
        actor,
        line.unit
      );

      const settlements = manager.getRepository(LineSettlement);
      const settlement = await settlements.save(
        settlements.create({
          lineId: line.id,
          listId: line.listId,
          itemId,
          outcome: SettlementOutcome.BOUGHT,
          quantity: bought.quantity,
          // The line asked for nothing, so none of the units met an ask
          // (backend 0274, section 2): the read keeps the ask at 0.
          applied: 0,
          unit: line.unit ?? 'UNIT',
          settledByUserId: null,
          settledByParticipantId: opened.participant.id,
          settledAt: new Date(),
          revertedAt: null,
          revertedByParticipantId: null,
          basketId: opened.basket.id,
          // `estimated` takes M3's second half for this row (plan 0259).
          ...paidColumnsFor(bought.paid, bought.quantity),
          itemSnapshot,
          replacesSettlementId: null,
        })
      );

      announcement = {
        zoneId,
        listId: line.listId,
        line,
        settlement,
        items: await zoneLineItemSet(manager, line.id),
        settlementSummary: {
          boughtCount: await settlements.count({
            where: {
              lineId: line.id,
              outcome: SettlementOutcome.BOUGHT,
              revertedAt: IsNull(),
            },
          }),
          lastOutcome: SettlementOutcome.BOUGHT,
        },
      };
      const claims = await this.claims.claimsOf([line.id], manager);
      announcement.claim = claims.get(line.id) ?? NO_LINE_CLAIM;
    });

    const done = announcement as ZoneAnnouncement | undefined;
    if (!done) {
      // Unreachable: the transaction either set it or threw.
      throw new NotFoundException('Line not found');
    }
    const made = created as ListLine | null;
    if (made !== null && prepared !== null) {
      // The `line.added` of any added line, first, so a client meets the line
      // before the buy on it.
      if ('itemId' in prepared) {
        await this.lines.announceLineAtZero(prepared, made);
      } else {
        await this.lines.announceTextLineAtZero(prepared, made);
      }
    }
    this.events.emit(
      RealtimeEvent.LineSettled,
      done.zoneId,
      {
        line: toLineView(
          done.line,
          done.items,
          done.settlementSummary,
          done.claim ?? NO_LINE_CLAIM
        ),
        settlement: toLineSettlementView(done.settlement),
      },
      done.listId
    );
    opened.announceLinesMoved([
      { listId: done.listId, lineId: done.line.id, recorded },
    ]);
    // The line asks for nothing, which is a line that has left the basket in
    // the sense a claim means (plan 0052, section 3.3), as after a settle.
    await this.claims.announceReleased([
      { zoneId: done.zoneId, listId: done.listId, lineId: done.line.id },
    ]);

    return opened.result([req.rowKey, done.line.id]);
  }

  /**
   * The line the request named, locked, on the target list and holding the
   * product. A deleted or rejected line, or one of another list, is the one
   * "Line not found", so the route says nothing about lines elsewhere.
   */
  private async lockNamedLine(
    manager: EntityManager,
    req: BuyForListBasketRequest,
    itemId: string
  ): Promise<ListLine> {
    const line = await manager.getRepository(ListLine).findOne({
      where: { id: req.lineId },
      lock: { mode: 'pessimistic_write' },
    });
    if (
      !line ||
      line.deletedAt !== null ||
      line.listId !== req.targetListId ||
      line.approvalStatus === LineApprovalStatus.REJECTED
    ) {
      throw new NotFoundException('Line not found');
    }
    const holds = await manager
      .getRepository(ListLineItem)
      .count({ where: { lineId: line.id, itemId } });
    if (holds === 0) {
      throw new ValidationException('lineId does not hold the row product', {
        messageArgs: { field: 'lineId' },
      });
    }
    return line;
  }

  /**
   * The line the request named for a row with no product, locked (plan 0280,
   * target 4): on the target list, not deleted, not rejected, holding no
   * product and no group, of the row's name and unit. Any other line is the
   * one "Line not found".
   *
   * A line that is all of that and stores another category than the row, none
   * against one included, answers 409 `conflict` (plan 0298): it is another
   * row of the name, so the client named it from a read that is no longer
   * true. A line that is an entry of the row is refused after this, by the
   * caller, with `basket_line_already_in_row`.
   */
  private async lockNamedTextLine(
    manager: EntityManager,
    req: BuyForListBasketRequest,
    row: BasketRow
  ): Promise<ListLine> {
    const line = await manager.getRepository(ListLine).findOne({
      where: { id: req.lineId },
      lock: { mode: 'pessimistic_write' },
    });
    if (
      !line ||
      line.deletedAt !== null ||
      line.listId !== req.targetListId ||
      line.approvalStatus === LineApprovalStatus.REJECTED ||
      line.itemSetHash !== null ||
      line.productGroupId !== null ||
      (line.unit ?? 'UNIT') !== row.anchor.unit ||
      normalizeContent(line.content) !== normalizeContent(row.anchor.content)
    ) {
      throw new NotFoundException('Line not found');
    }
    const holds = await manager
      .getRepository(ListLineItem)
      .count({ where: { lineId: line.id } });
    if (holds > 0) {
      throw new NotFoundException('Line not found');
    }
    if ((line.categoryId ?? null) !== row.anchor.categoryId) {
      throw new ConflictException(
        'Somebody else changed this while you were looking at it'
      );
    }
    return line;
  }
}

/**
 * What a line made here is called: the product's name in the actor's
 * language, else in any language catalog holds, as the gateway read it.
 * Never the text of the row's line or of another list's line (plan 0273,
 * amended on 2026-11-22): one household may have typed it, and it must not
 * reach another household's list. Null when catalog named the product in no
 * language, and then a line that has to be made answers
 * `basket_product_has_no_name`; null too when catalog did not answer, and
 * then it answers `catalog_unavailable` (amended again on 2026-11-22).
 */
function nameOf(req: BuyForListBasketRequest): string | null {
  const sent = typeof req.content === 'string' ? req.content.trim() : '';
  return sent || null;
}

/** A whole number of units from 1 to {@link LINE_QUANTITY_MAX}. */
function validQuantity(quantity: unknown): number {
  if (
    typeof quantity !== 'number' ||
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > LINE_QUANTITY_MAX
  ) {
    throw new ValidationException('quantity must be a positive whole number', {
      messageArgs: { field: 'quantity' },
    });
  }
  return quantity;
}

/**
 * Whether the basket draws this line now, by the statement the resolver and
 * the read draw with, run on the caller's connection (plan 0201, section 4).
 */
async function isEntryOf(
  manager: EntityManager,
  opened: OpenBasketWrite,
  scope: BasketScope,
  lineId: string
): Promise<boolean> {
  const rows = await manager.query<unknown[]>(COVERED_LINES_BY_ID_SQL, [
    [...opened.coveredListIds],
    opened.basket.id,
    scope.startedAt,
    scope.enabled,
    elsewhereGapOf(opened.basket),
    [lineId],
  ]);
  return rows.length > 0;
}
