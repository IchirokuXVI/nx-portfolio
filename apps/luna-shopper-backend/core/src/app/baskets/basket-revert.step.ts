import {
  NO_LINE_CLAIM,
  RealtimeEvent,
  SettlementOutcome,
  type LineClaim,
  type LineSettlementSummary,
} from '@portfolio/luna-shopper/contracts';
import {
  BasketRowBoughtByOtherException,
  StaleQuantityException,
} from '@portfolio/luna-shopper/platform';
import { In, IsNull, MoreThanOrEqual, type EntityManager } from 'typeorm';
import { LineSettlement, ListLine, ListLineItem } from '../entities';
import type { CoreEventsPublisher } from '../events/core-events.publisher';
import {
  actorOf,
  type LineChangeRecorder,
} from '../lists/changes/line-change.recorder';
import { toLineItemSet, type LineItemSet } from '../lists/line-item-set';
import { toLineSettlementView, toLineView } from '../lists/list.mappers';
import { estimatedFor } from '../lists/settlement-paid';
import type { BasketRow } from './basket-row-resolver';
import type { OpenBasketWrite } from './basket-write.context';
import type { LineClaimService } from './line-claim.service';

/**
 * The revert's write, as a step a caller runs inside its own transaction
 * (plan 0282, item 1).
 *
 * {@link BasketRevertService.revert} opens a transaction and runs it. The skip
 * and the settle run it inside theirs, after their own lock, so "not today" and
 * "they had none" over the caller's own buy are one write and a reader never
 * sees the row wanted in between. It opens nothing, emits nothing and reads no
 * claim: the caller does each of those when its own write is done.
 */

/** What a revert takes back: the units somebody bought, or a close. */
export type RevertTarget =
  | { target: 'UNITS'; units: number }
  | { target: 'CLOSE' };

/** What the step leaves its caller. */
export interface RevertStep {
  /** The locked lines, as the revert leaves them: the same map, written. */
  locked: Map<string, ListLine>;
  /**
   * One per line whose settlement was marked, in the order the purchases were
   * made, with no claim yet: {@link fillClaims} reads it when the caller's
   * write is done.
   */
  announcements: ZoneAnnouncement[];
  /** The lines that got units back, each of which got a change row. */
  recorded: Set<string>;
  /** Lines deleted since whose settlements were marked and that got no units. */
  missing: number;
}

/**
 * This basket's standing settlements of one outcome on the row's lines, in
 * its trip, newest first: what a revert walks.
 *
 * The same scope the read counts in, so a `LIVE` basket cannot take back a
 * purchase from a session that is over and that its own rows never showed.
 * Scoped by the basket, so a buy made through another basket is never here.
 */
export function standingInTrip(
  manager: EntityManager,
  basketId: string,
  row: BasketRow,
  outcome: SettlementOutcome
): Promise<LineSettlement[]> {
  return manager.getRepository(LineSettlement).find({
    where: {
      basketId,
      lineId: In(row.entries.map((entry) => entry.lineId)),
      revertedAt: IsNull(),
      ...(row.scope.startedAt
        ? { settledAt: MoreThanOrEqual(row.scope.startedAt) }
        : {}),
      outcome,
    },
    // Newest first, which is the order a revert walks in: the last thing
    // somebody said is the first thing they take back.
    order: { settledAt: 'DESC', id: 'DESC' },
  });
}

/**
 * Take back `standing`, newest first, through the caller's manager.
 *
 * `standing` is {@link standingInTrip}'s answer, or a part of it the caller
 * chose. The checks the revert makes before its lock are not here: each caller
 * makes its own under the lock.
 */
export async function revertUnitsIn(
  manager: EntityManager,
  changes: LineChangeRecorder,
  opened: OpenBasketWrite,
  locked: Map<string, ListLine>,
  standing: readonly LineSettlement[],
  target: RevertTarget
): Promise<RevertStep> {
  const zoneLines = manager.getRepository(ListLine);
  const settlements = manager.getRepository(LineSettlement);
  const now = new Date();
  const actor = actorOf({ via: opened.via() });

  /**
   * How many units go back onto each zone line: the applied units taken,
   * never the ones above the ask (plan 0274, section 4).
   */
  const restored = new Map<string, number>();
  const touched = new Map<string, LineSettlement>();
  const mark = async (rowToMark: LineSettlement): Promise<void> => {
    rowToMark.revertedAt = now;
    rowToMark.revertedByParticipantId = opened.participant.id;
    await settlements.save(rowToMark);
    const lineId = rowToMark.lineId as string;
    if (!touched.has(lineId)) {
      touched.set(lineId, rowToMark);
    }
  };

  if (target.target === 'CLOSE') {
    // **The newest close act**, which is the rows sharing its `settledAt`:
    // one `NOT_AVAILABLE` settle writes a row per entry, so they were one
    // gesture and they go back as one. A close holds no units, so none of
    // the arithmetic plan 0104 section 3.3 needed exists any more.
    const newest = standing[0];
    if (newest) {
      const at = newest.settledAt.getTime();
      for (const candidate of standing) {
        if (candidate.settledAt.getTime() === at) {
          await mark(candidate);
        }
      }
    }
  } else {
    let need = target.units;
    for (const candidate of standing) {
      if (need <= 0) {
        break;
      }
      const take = Math.min(need, candidate.quantity);
      // Within one buy, its units above the ask go first (plan 0274,
      // section 4): they never lowered the line, so taking them back gives
      // the line nothing. Only the applied units taken after them go back
      // onto it.
      const aboveTheAsk = candidate.quantity - candidate.applied;
      const takenApplied = take - Math.min(take, aboveTheAsk);
      await mark(candidate);
      if (take < candidate.quantity) {
        // Plan 0104 section 3.2: the original is reverted in full and what
        // still stands is appended as an ordinary settlement, carrying the
        // buyer, the product, the line, the basket and the time of the
        // purchase it came out of.
        //
        // `settledAt` is **copied and not restamped**, because it is the
        // time the shopping happened and that has not changed.
        await settlements.save(
          settlements.create({
            lineId: candidate.lineId,
            listId: candidate.listId,
            itemId: candidate.itemId,
            outcome: candidate.outcome,
            quantity: candidate.quantity - take,
            // What still stands of the ask it met (plan 0274, section 4).
            applied: candidate.applied - takenApplied,
            // The units of the half that stands are the purchase's (plan
            // 0246, section 3.5). Left out, the column default would count
            // a weighed remainder in pieces.
            unit: candidate.unit,
            // M3 for the half that stands (plan 0259): a remainder that is
            // not whole packs is an estimate. The stored mark only grows:
            // the row does not say whether its price of one was an
            // estimate or only its amount, so an estimated row stays one.
            estimated: estimatedFor(candidate, candidate.quantity - take),
            settledByUserId: candidate.settledByUserId,
            settledByParticipantId: candidate.settledByParticipantId,
            settledAt: candidate.settledAt,
            revertedAt: null,
            revertedByParticipantId: null,
            basketId: candidate.basketId,
            // All four price columns, copied (plan 0143, section 4.3). A
            // reverted row keeps its price because it is history, and the
            // half that still stands keeps it because it is still the price
            // that was paid for those units. This is the second reason the
            // column is a price per unit: a total would have to be split
            // here, and a split total is a price nobody paid. `paidFor`
            // is copied with it (plan 0259 M1): spent is linear in the
            // units, so both halves read their own share and no number is
            // divided.
            pricePaidCents: candidate.pricePaidCents,
            paidFor: candidate.paidFor,
            pricePaidCurrency: candidate.pricePaidCurrency,
            priceScopeId: candidate.priceScopeId,
            supermarketLocationId: candidate.supermarketLocationId,
            // The chain goes with the shop it names (plan 0163).
            supermarketId: candidate.supermarketId,
            // What the product was called is copied with the product
            // (plan 0202): the units that still stand were bought under
            // that name.
            itemSnapshot: candidate.itemSnapshot,
            // Not a correction. The row above was given back in part, so
            // a history shows it marked, and this is what still stands.
            replacesSettlementId: null,
          })
        );
      }
      const lineId = candidate.lineId as string;
      restored.set(lineId, (restored.get(lineId) ?? 0) + takenApplied);
      need -= take;
    }
  }

  const announcements: ZoneAnnouncement[] = [];
  const recorded = new Set<string>();
  let missing = 0;
  // The walk ran newest first, so the households hear about the purchases
  // in the order they were **made**, which is the order a settle announces
  // in and is what keeps a revert and a settle indistinguishable from
  // outside.
  for (const [lineId, settlement] of [...touched].reverse()) {
    const zoneLine = locked.get(lineId);
    if (!zoneLine) {
      // The line was soft deleted since (plan 0132). Its settlements are
      // still marked, because the purchase was still taken back, and the
      // caller is told something did not land.
      missing += 1;
      continue;
    }
    const units = restored.get(lineId) ?? 0;
    if (units > 0) {
      const before = zoneLine.quantity;
      zoneLine.quantity += units;
      zoneLine.version += 1;
      await zoneLines.save(zoneLine);
      // One change row for each line that got units back, in this
      // transaction (plan 0203, section 1). Taking back "they had none"
      // moves no quantity and writes none.
      const wrote = await changes.buyReverted(
        manager,
        {
          id: zoneLine.listId,
          zoneId: opened.zoneOf(zoneLine.listId),
        },
        zoneLine.id,
        before,
        zoneLine.quantity,
        actor,
        zoneLine.unit
      );
      if (wrote) {
        recorded.add(zoneLine.id);
      }
    }
    announcements.push({
      zoneId: opened.zoneOf(zoneLine.listId),
      listId: zoneLine.listId,
      line: zoneLine,
      settlement,
      items: await zoneLineItemSet(manager, zoneLine.id),
      // Counted after the reverts are saved, so the rows just marked are
      // out of it, and the outcome is read rather than assumed: this call
      // removes settlements, so what stands afterwards may be nothing.
      settlementSummary: {
        boughtCount: await settlements.count({
          where: {
            lineId: zoneLine.id,
            outcome: SettlementOutcome.BOUGHT,
            revertedAt: IsNull(),
          },
        }),
        lastOutcome:
          (
            await settlements.findOne({
              where: { lineId: zoneLine.id, revertedAt: IsNull() },
              order: { settledAt: 'DESC', id: 'DESC' },
            })
          )?.outcome ?? null,
      },
    });
  }

  return { locked, announcements, recorded, missing };
}

/**
 * The caller's own buys on a row with nothing left, which "not today" and
 * "they had none" take back when the request names `bought` (plan 0282, items
 * 2 and 3). Asked under the caller's lock, before anything is written.
 *
 * Counted as the row counts `bought`: this basket's standing `BOUGHT`
 * settlements on the named lines in the trip, in each entry's unit. A buy in
 * another unit is not part of what the row drew, so it is neither counted nor
 * taken back.
 *
 * Refuses, writing nothing:
 *
 * - `stale_quantity` when the row has units left, when `bought` is not those
 *   units, or when none of them met the ask (item 6): taking back units that
 *   only stood above the ask gives the line nothing, so the row would still
 *   have nothing left to skip or close.
 * - `basket_row_bought_by_other` when any of them is another participant's.
 */
export async function ownBuysOfFinishedRow(
  manager: EntityManager,
  opened: OpenBasketWrite,
  row: BasketRow,
  locked: ReadonlyMap<string, ListLine>,
  bought: number
): Promise<LineSettlement[]> {
  const held = [...locked.values()].reduce(
    (sum, line) => sum + line.quantity,
    0
  );
  const stale = (counted?: number) =>
    new StaleQuantityException(
      'Somebody else changed this while you were looking at it',
      {
        messageArgs:
          counted === undefined
            ? { current: held }
            : { current: held, bought: counted },
      }
    );
  if (held !== 0) {
    // A `bought` on a row that still has units left is stale (item 2): the
    // client drew a row with nothing left.
    throw stale();
  }

  // Each entry's unit as the lock read it, else as the row resolved it for a
  // line deleted since.
  const unitOf = new Map(
    row.entries.map((entry) => [
      entry.lineId,
      locked.get(entry.lineId)?.unit ?? entry.unit,
    ])
  );
  const standing = await standingInTrip(
    manager,
    opened.basket.id,
    row,
    SettlementOutcome.BOUGHT
  );
  const own = standing.filter(
    (settlement) => settlement.unit === unitOf.get(settlement.lineId as string)
  );
  const units = own.reduce((sum, settlement) => sum + settlement.quantity, 0);
  const applied = own.reduce((sum, settlement) => sum + settlement.applied, 0);
  if (units !== bought || applied === 0) {
    // The current numbers (item 2): what the row has left, and the units this
    // basket bought on it in the trip. The catalog text names only `current`.
    throw stale(units);
  }
  // From the row a person only takes back their own buy (velista 0151). The
  // participant, always, including for the owner, is who bought.
  if (
    own.some(
      (settlement) =>
        settlement.settledByParticipantId !== opened.participant.id
    )
  ) {
    throw new BasketRowBoughtByOtherException(
      'Somebody else bought this, so it can only be taken back from the row sheet.'
    );
  }
  return own;
}

/**
 * Read each announced line's claim through the caller's manager, after the
 * caller's own write, so the derivation sees all of it (plan 0052, section
 * 3.3).
 */
export async function fillClaims(
  claims: LineClaimService,
  manager: EntityManager,
  announcements: readonly ZoneAnnouncement[]
): Promise<void> {
  const read = await claims.claimsOf(
    announcements.map((entry) => entry.line.id),
    manager
  );
  for (const entry of announcements) {
    entry.claim = read.get(entry.line.id) ?? NO_LINE_CLAIM;
  }
}

/**
 * Each zone list hears the ordinary plan 0047 event, so the household sees
 * what happened to the line without learning which basket did it: the payload
 * carries no participant and no basket. After the commit only.
 */
export function emitLineSettled(
  events: CoreEventsPublisher,
  announcements: readonly ZoneAnnouncement[]
): void {
  for (const announcement of announcements) {
    events.emit(
      RealtimeEvent.LineSettled,
      announcement.zoneId,
      {
        line: toLineView(
          announcement.line,
          announcement.items,
          announcement.settlementSummary,
          announcement.claim ?? NO_LINE_CLAIM
        ),
        settlement: toLineSettlementView(announcement.settlement),
      },
      announcement.listId
    );
  }
}

/** A zone line's product set, in attachment order (plan 0048, section 1.1). */
export async function zoneLineItemSet(
  manager: EntityManager,
  lineId: string
): Promise<LineItemSet> {
  const rows = await manager.getRepository(ListLineItem).find({
    where: { lineId },
    order: { position: 'ASC', createdAt: 'ASC' },
  });
  return toLineItemSet(rows);
}

/** One zone list's news, held until the transaction commits. */
export interface ZoneAnnouncement {
  zoneId: string;
  listId: string;
  line: ListLine;
  settlement: LineSettlement;
  items: LineItemSet;
  settlementSummary: LineSettlementSummary;
  claim?: LineClaim;
}
