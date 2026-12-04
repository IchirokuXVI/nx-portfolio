import { Injectable } from '@nestjs/common';
import {
  isOpenBasket,
  SettlementOutcome,
  type BasketRowResult,
  type RevertBasketRowRequest,
} from '@portfolio/luna-shopper/contracts';
import {
  BasketFinishedException,
  StaleQuantityException,
  ValidationException,
} from '@portfolio/luna-shopper/platform';
import { DataSource } from 'typeorm';
import { LineClaimService } from '../baskets/line-claim.service';
import { CoreEventsPublisher } from '../events/core-events.publisher';
import { LineChangeRecorder } from '../lists/changes/line-change.recorder';
import {
  emitLineSettled,
  fillClaims,
  revertUnitsIn,
  standingInTrip,
  type ZoneAnnouncement,
} from './basket-revert.step';
import { boughtOfRow, lockEntries } from './basket-row-resolver';
import {
  BasketWriteContext,
  type OpenBasketWrite,
} from './basket-write.context';

/**
 * Taking part of a row back (plan 0136, section 5.2).
 *
 * It replaces three gestures at once: the reopen of a whole basket line, the
 * raise half of `setOutstanding`, and the lowering of what one list got. All
 * three were the same operation aimed at different things, and the two targets
 * here are what is left once the basket line they were aimed through is gone.
 *
 * ## A settlement is an append, and a revert does not delete one
 *
 * The row stays, marked, because "somebody said they got this and then took it
 * back" is a truer history than a gap (plan 0054, section 3.3).
 *
 * ## The units go back by addition
 *
 * Never by restoring a remembered number. The line's current value is whatever
 * else has happened to it since, so an edit or another basket's settle in
 * between is not this call's to undo.
 *
 * ## The owner's `WRITE` holds by construction
 *
 * The entries come from a coverage computed for this request, which closes the
 * hole the audit found in `basket-reopen.service.ts` and which plan 0131
 * patched with a check: a list the owner has lost is not in the row, so no walk
 * can put units on it.
 */
@Injectable()
export class BasketRevertService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly context: BasketWriteContext,
    private readonly claims: LineClaimService,
    private readonly events: CoreEventsPublisher,
    // A taken back buy that gives units back is a change of its line (plan
    // 0203, section 1). Last, so no positional construction has to shift.
    private readonly changes: LineChangeRecorder
  ) {}

  async revert(req: RevertBasketRowRequest): Promise<BasketRowResult> {
    const opened = await this.context.open(req);
    if (!isOpenBasket(opened.basket.status)) {
      throw new BasketFinishedException(
        'This basket is finished, so nothing in it can be taken back'
      );
    }

    // The lines the request names, and no others (plan 0201, section 4).
    const row = await opened.row(req.rowKey, req.lineIds);
    if (req.target === 'UNITS') {
      if (!Number.isInteger(req.units) || req.units <= 0) {
        throw new ValidationException('units must be a positive whole number', {
          messageArgs: { field: 'units' },
        });
      }
      const held = boughtOfRow(row);
      if (held !== req.from) {
        throw new StaleQuantityException(
          'Somebody else changed this while you were looking at it',
          { messageArgs: { current: held } }
        );
      }
    }

    let announcements: ZoneAnnouncement[] = [];
    // The lines this call gave units back to, each of which got a change row.
    let recorded: ReadonlySet<string> = new Set<string>();
    /** Entries whose line was deleted since, so no units went back. */
    let skippedCount = 0;

    await this.dataSource.transaction(async (manager) => {
      const locked = await lockEntries(manager, row);
      skippedCount = row.entries.length - locked.size;
      const standing = await standingInTrip(
        manager,
        opened.basket.id,
        row,
        req.target === 'UNITS'
          ? SettlementOutcome.BOUGHT
          : SettlementOutcome.NOT_AVAILABLE
      );
      const step = await revertUnitsIn(
        manager,
        this.changes,
        opened,
        locked,
        standing,
        req.target === 'UNITS'
          ? { target: 'UNITS', units: req.units }
          : { target: 'CLOSE' }
      );
      skippedCount += step.missing;
      await fillClaims(this.claims, manager, step.announcements);
      announcements = step.announcements;
      recorded = step.recorded;
    });

    emitLineSettled(this.events, announcements);

    return this.answer(
      opened,
      row.entries.map((entry) => entry.lineId),
      announcements,
      skippedCount,
      recorded
    );
  }

  /**
   * The event, the claim and the row.
   *
   * A revert puts units back, so a line that was released may be claimed again.
   * `announceReleased` answers that from the derivation rather than from the
   * transition, so it says nothing when nothing changed and it is the right call
   * in both directions.
   */
  private async answer(
    opened: OpenBasketWrite,
    /** Every line the request named, which is what the answer states. */
    lineIds: readonly string[],
    announcements: readonly ZoneAnnouncement[],
    skippedCount: number,
    recorded: ReadonlySet<string>
  ): Promise<BasketRowResult> {
    opened.announceLinesMoved(
      announcements.map((entry) => ({
        listId: entry.listId,
        lineId: entry.line.id,
        recorded: recorded.has(entry.line.id),
      }))
    );
    await this.claims.announceReleased(
      announcements.map((entry) => ({
        zoneId: entry.zoneId,
        listId: entry.listId,
        lineId: entry.line.id,
      }))
    );
    const result = await opened.result(lineIds);
    return skippedCount > 0 ? { ...result, skippedCount } : result;
  }
}
