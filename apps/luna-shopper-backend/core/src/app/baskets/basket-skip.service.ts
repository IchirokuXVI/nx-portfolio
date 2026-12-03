import { Injectable } from '@nestjs/common';
import {
  BasketKind,
  isOpenBasket,
  type BasketRowResult,
  type SkipBasketRowRequest,
} from '@portfolio/luna-shopper/contracts';
import {
  BasketFinishedException,
  ConflictException,
} from '@portfolio/luna-shopper/platform';
import { DataSource, type EntityManager } from 'typeorm';
import { LineClaimService } from '../baskets/line-claim.service';
import type { ZoneLineClaimRef } from '../baskets/line-claim.sql';
import { BasketLineSkip } from '../entities';
import { CoreEventsPublisher } from '../events/core-events.publisher';
import { LineChangeRecorder } from '../lists/changes/line-change.recorder';
import {
  REVERT_SKIPS_SQL,
  STANDING_SKIP_LINES_SQL,
  UNREVERTED_SKIP_LINES_SQL,
  type BasketSkipLineRow,
} from './basket-read.sql';
import {
  emitLineSettled,
  fillClaims,
  ownBuysOfFinishedRow,
  revertUnitsIn,
  type ZoneAnnouncement,
} from './basket-revert.step';
import { lockEntries } from './basket-row-resolver';
import {
  BasketWriteContext,
  type OpenBasketWrite,
} from './basket-write.context';

/**
 * "Not today" on a row, and taking it back (plan 0137, section 5).
 *
 * A shopper can no longer take a line out of a basket, because a basket holds no
 * lines of its own to take one out of (plan 0130, section 5). What they say
 * instead is that they are not buying it on this trip: the row stays where it
 * is, reads `SKIPPED` for twelve hours, and then becomes an ordinary row again
 * carrying a note that it was skipped earlier.
 *
 * ## Both routes are open to any live participant
 *
 * A guest included. The permission is the owner's `WRITE`, and it holds **by
 * construction** rather than by a check: the row is resolved from a coverage
 * computed for this request, and coverage is defined as the lists the owner can
 * write now. That is the property {@link BasketSettleService} states at length,
 * and it is the same property here.
 *
 * ## Neither carries `from`
 *
 * The one exception to "every write on a row names the number it started from"
 * (plan 0130, section 8). That guard exists because a number's meaning depends
 * on where it started, and "not today" means the same thing whether the row says
 * two or three. Refusing a skip because a flatmate raised the milk a second
 * earlier is friction that protects nothing. What the state refuses instead is a
 * row with nothing left to skip.
 *
 * ## Nothing here writes a settlement
 *
 * The settle and the revert do not learn that skips exist. A purchase through
 * this basket ends a skip through one `WHERE` in `SKIP_STANDS`, and taking that
 * purchase back puts the skip back the same way, so neither of those services
 * needs a line of this one.
 */
@Injectable()
export class BasketSkipService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly context: BasketWriteContext,
    private readonly claims: LineClaimService,
    private readonly events: CoreEventsPublisher,
    // "Not today" over the caller's own buy takes the buy back through the
    // revert's step, which records a change row for each line it raises (plan
    // 0282). Last, so no positional construction has to shift.
    private readonly changes: LineChangeRecorder
  ) {}

  /**
   * Put every entry the row still asks for off for now (section 5.1).
   *
   * **Idempotent.** A second call inserts nothing and answers the same row. A
   * skip that is standing but no longer fresh is deliberately **not** refreshed
   * either: to skip again for another twelve hours the shopper takes it back and
   * skips again, which is two gestures for a rare wish and keeps the table
   * append only.
   *
   * **With `bought`, over the caller's own buy** (plan 0282, item 4). On a row
   * with nothing left whose buys in this trip are all the caller's, the buys
   * are taken back through the revert's step and a fresh skip is written, in
   * one transaction: an older skip the revert would leave standing is marked
   * taken back first, so the twelve hours of a `LIVE` basket start at the
   * press.
   */
  async skip(req: SkipBasketRowRequest): Promise<BasketRowResult> {
    const opened = await this.openOpen(req);
    // The lines the request names, and no others (plan 0201, section 4).
    const row = await opened.row(req.rowKey, req.lineIds);

    // The entries this call marked, which is what decides what to announce and
    // which claims to ask about. A second call marks none.
    const inserted: SkippedEntry[] = [];
    let touched: string[] = [];
    // The lines the buys were taken back from (plan 0282), announced first.
    let reverted: ZoneAnnouncement[] = [];
    let recorded: ReadonlySet<string> = new Set<string>();
    // Buys taken back on lines deleted since the resolve, which got no units
    // back: the caller is told, as a revert tells it.
    let missing = 0;

    await this.dataSource.transaction(async (manager) => {
      const locked = await lockEntries(manager, row);
      touched = [...locked.keys()];
      if (req.bought !== undefined) {
        const own = await ownBuysOfFinishedRow(
          manager,
          opened,
          row,
          locked,
          req.bought
        );
        const step = await revertUnitsIn(
          manager,
          this.changes,
          opened,
          locked,
          own,
          { target: 'UNITS', units: req.bought }
        );
        reverted = step.announcements;
        recorded = step.recorded;
        missing = step.missing;
      }
      const held = [...locked.values()].reduce(
        (sum, line) => sum + line.quantity,
        0
      );
      if (held === 0) {
        // A conflict rather than a validation failure (plan 0054, section 4):
        // the request is well formed and the state refuses it. It was bought
        // while the sheet was open, and the client reads the basket again.
        throw new ConflictException('This row has nothing left to skip');
      }

      // Asked through the transaction's manager, so it sees whatever this
      // transaction has already written and holds the lock while it decides.
      const asking = row.entries.filter(
        (entry) => (locked.get(entry.lineId)?.quantity ?? 0) > 0
      );
      if (req.bought !== undefined) {
        // A fresh skip (plan 0282, item 4). Taking the buy back put back any
        // skip it had ended, so every skip of this basket on these lines is
        // marked taken back first, standing or not, as the `DELETE` marks
        // them, and the loop below then inserts one for each.
        await manager.query(REVERT_SKIPS_SQL, [
          opened.basket.id,
          asking.map((entry) => entry.lineId),
          opened.participant.id,
        ]);
      }
      const standing = await standingSkipsAmong(
        manager,
        opened.basket.id,
        asking.map((entry) => entry.lineId)
      );

      const skips = manager.getRepository(BasketLineSkip);
      const now = new Date();
      for (const entry of asking) {
        if (standing.has(entry.lineId)) {
          // Already off for now. Left exactly as it is, stale or fresh, which
          // is what makes a second call change nothing.
          continue;
        }
        await skips.save(
          skips.create({
            basketId: opened.basket.id,
            lineId: entry.lineId,
            // The participant, always, including for the owner, as every act
            // on a basket is attributed (plan 0051, section 3.2).
            skippedByParticipantId: opened.participant.id,
            skippedAt: now,
            revertedAt: null,
            revertedByParticipantId: null,
          })
        );
        inserted.push({ lineId: entry.lineId, listId: entry.listId });
      }
      // After the skip is written, so a claim reads the line as this write
      // leaves it.
      await fillClaims(this.claims, manager, reverted);
    });

    // The buys taken back, as the revert announces them, and only after the
    // commit (plan 0282, item 9): the households hear the line is asked for
    // again, and every basket that covers it reads it again.
    emitLineSettled(this.events, reverted);
    this.announceLinesMovedBack(opened, reverted, recorded);

    // This basket alone (plan 0139, section 3). A skip is one trip's "not today"
    // on a line the trip still covers, so the line did not move and no other
    // basket's rows changed.
    opened.announceBasketMoved(inserted);
    // A household is told "Marta is buying this" so that nobody buys it twice,
    // and Marta has said she is not buying it today, so the line is free while
    // the skip is fresh (section 5.4). Asked of the derivation rather than
    // assumed, because another open basket may still be carrying it.
    await this.claims.announceReleased(this.refs(opened, inserted));

    const result = await opened.result(touched);
    return missing > 0 ? { ...result, skippedCount: missing } : result;
  }

  /**
   * Take back every skip this basket holds on the row (section 5.2).
   *
   * Every unreverted row is marked, **standing or not**: marking one that a
   * purchase already ended costs nothing and leaves no stray row that a later
   * revert of that purchase could bring back to life. Finding none is not an
   * error, so this is idempotent in the same way the `PUT` is.
   */
  async unskip(req: SkipBasketRowRequest): Promise<BasketRowResult> {
    const opened = await this.openOpen(req);
    const row = await opened.row(req.rowKey, req.lineIds);

    let reverted: SkippedEntry[] = [];
    let touched: string[] = [];

    await this.dataSource.transaction(async (manager) => {
      const locked = await lockEntries(manager, row);
      touched = [...locked.keys()];
      // Which entries this call is about to change, read under the lock and
      // before the update, so the announce names those and no others.
      const rows = (await manager.query(UNREVERTED_SKIP_LINES_SQL, [
        opened.basket.id,
        touched,
      ])) as BasketSkipLineRow[];
      const marked = new Set(rows.map((entry) => entry.lineId));
      reverted = row.entries.filter((entry) => marked.has(entry.lineId));
      if (marked.size > 0) {
        await manager.query(REVERT_SKIPS_SQL, [
          opened.basket.id,
          touched,
          opened.participant.id,
        ]);
      }
    });

    // This basket alone, as the skip itself was.
    opened.announceBasketMoved(
      reverted.map((entry) => ({ listId: entry.listId, lineId: entry.lineId }))
    );
    await this.announceClaimed(opened, reverted);

    return opened.result(touched);
  }

  /**
   * Every basket that covers a line the skip took a buy back from reads it
   * again, as after a revert: the line moved, which a skip alone never does.
   */
  private announceLinesMovedBack(
    opened: OpenBasketWrite,
    reverted: readonly ZoneAnnouncement[],
    recorded: ReadonlySet<string>
  ): void {
    if (reverted.length === 0) {
      return;
    }
    opened.announceLinesMoved(
      reverted.map((entry) => ({
        listId: entry.listId,
        lineId: entry.line.id,
        recorded: recorded.has(entry.line.id),
      }))
    );
  }

  /**
   * Load the write and refuse a basket that is over.
   *
   * Its own code rather than a validation failure (plan 0059, section 3.1): a
   * finished trip that still took skips would let a link shared with somebody
   * who is no longer shopping change what the basket says days later.
   */
  private async openOpen(req: SkipBasketRowRequest): Promise<OpenBasketWrite> {
    const opened = await this.context.open(req);
    if (!isOpenBasket(opened.basket.status)) {
      throw new BasketFinishedException(
        'This basket is finished, so nothing more can be skipped in it'
      );
    }
    return opened;
  }

  /**
   * Tell the zone that these lines are claimed again, after a skip was taken
   * back (section 5.4).
   *
   * A `LIVE` basket claims nothing, so its skips release nothing and there is
   * nothing to claim back: no query at all rather than a query whose answer is
   * discarded.
   *
   * The claim is read rather than assumed, for {@link
   * LineClaimService.announceReleased}'s reason in the other direction: the
   * basket that now carries a line may be a different one, and its owner is the
   * name the household has to be told.
   */
  private async announceClaimed(
    opened: OpenBasketWrite,
    entries: readonly SkippedEntry[]
  ): Promise<void> {
    if (entries.length === 0 || opened.basket.kind !== BasketKind.GENERATED) {
      return;
    }
    const refs = this.refs(opened, entries);
    const claims = await this.claims.claimsOf(refs.map((ref) => ref.lineId));
    // Grouped by whoever the derivation names, so a line two baskets cover is
    // announced under the owner that actually holds it.
    const byOwner = new Map<string, ZoneLineClaimRef[]>();
    for (const ref of refs) {
      const claim = claims.get(ref.lineId);
      if (!claim?.claimed || !claim.claimedByUserId) {
        continue;
      }
      const held = byOwner.get(claim.claimedByUserId);
      if (held) {
        held.push(ref);
      } else {
        byOwner.set(claim.claimedByUserId, [ref]);
      }
    }
    for (const [ownerUserId, held] of byOwner) {
      this.claims.announce(true, ownerUserId, held);
    }
  }

  /** The entries as the claim addresses them: a zone, a list and a line. */
  private refs(
    opened: OpenBasketWrite,
    entries: readonly SkippedEntry[]
  ): ZoneLineClaimRef[] {
    return entries.map((entry) => ({
      zoneId: opened.zoneOf(entry.listId),
      listId: entry.listId,
      lineId: entry.lineId,
    }));
  }
}

/** One entry a skip was written on or taken back from. */
interface SkippedEntry {
  lineId: string;
  listId: string;
}

/**
 * Which of these lines this basket already holds a standing skip on.
 *
 * A free function taking the caller's manager, for the reason
 * `readLineSettlementSummaries` gives: the same statement is asked from inside a
 * transaction, where the manager is the only route that can see what the
 * transaction has written.
 */
async function standingSkipsAmong(
  manager: EntityManager,
  basketId: string,
  lineIds: readonly string[]
): Promise<Set<string>> {
  if (lineIds.length === 0) {
    return new Set();
  }
  const rows = (await manager.query(STANDING_SKIP_LINES_SQL, [
    basketId,
    [...lineIds],
  ])) as BasketSkipLineRow[];
  return new Set(rows.map((row) => row.lineId));
}
