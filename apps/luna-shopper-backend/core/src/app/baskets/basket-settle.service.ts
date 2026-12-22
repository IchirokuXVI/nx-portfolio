import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  isOpenBasket,
  LINE_QUANTITY_MAX,
  SettlementOutcome,
  type BasketAllocationEntry,
  type BasketRowResult,
  type SettleBasketRowRequest,
} from '@portfolio/luna-shopper/contracts';
import {
  BasketFinishedException,
  ConflictException,
  StaleQuantityException,
  ValidationException,
} from '@portfolio/luna-shopper/platform';
import { DataSource, IsNull, Repository } from 'typeorm';
import { LineClaimService } from '../baskets/line-claim.service';
import { Basket, LineSettlement, ListLine } from '../entities';
import { CoreEventsPublisher } from '../events/core-events.publisher';
import {
  actorOf,
  LineChangeRecorder,
} from '../lists/changes/line-change.recorder';
import { assertLineUnit, requireLineUnit } from '../lists/line-unit-rules';
import {
  itemSnapshotColumn,
  paidColumnsByLine,
  paidColumnsFor,
} from '../lists/settlement-paid';
import {
  buysOfFinishedRow,
  emitLineSettled,
  fillClaims,
  revertUnitsIn,
  zoneLineItemSet,
  type ZoneAnnouncement,
} from './basket-revert.step';
import { leftOf, lockEntries, type BasketRow } from './basket-row-resolver';
import { allocateOldestFirst, type BasketEntry } from './basket-rows';
import { BasketWriteContext } from './basket-write.context';
import { NO_PICKS, productOf } from './line-dedup';

/**
 * Recording what happened to a row at the shelf (plan 0136, section 5.1).
 *
 * The one write here that reaches a zone list, and the half plan 0047 was
 * shaped to receive: settling is an **append** rather than a contested update,
 * so there is no version reconciliation and no partial apply, only an allocation
 * and a write.
 *
 * ## The security property, stated where it is implemented
 *
 * **A settle is authorized by the owner's access, never the actor's** (plan
 * 0051, section 6.4). It used to be a check per origin, comparing the owner's
 * standing against a stored provenance row. It is now true **by construction**:
 * the entries come from a coverage computed for this request, and coverage is
 * defined as the lists the owner can write now. A list the owner has lost is not
 * in the row at all, so there is nothing to skip and nothing to report.
 *
 * So a guest can never cause a write anywhere the owner could not have written
 * themselves. The owner delegated shopping, not permission.
 *
 * ## Why the access reads run before the transaction
 *
 * Every repository the access service holds draws its own connection from the
 * pool, so asking it a question from inside a transaction means one request
 * holding two, which deadlocks the pool under load rather than failing honestly
 * (plan 0130, section 13).
 */
@Injectable()
export class BasketSettleService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Basket)
    private readonly baskets: Repository<Basket>,
    private readonly context: BasketWriteContext,
    private readonly claims: LineClaimService,
    private readonly events: CoreEventsPublisher,
    // A buy that lowers a line is a change of it (plan 0203, section 1). Last,
    // so no positional construction in a spec has to shift an argument.
    private readonly changes: LineChangeRecorder
  ) {}

  async settle(req: SettleBasketRowRequest): Promise<BasketRowResult> {
    const opened = await this.context.open(req);
    if (!isOpenBasket(opened.basket.status)) {
      // Its own code rather than a validation failure (plan 0059, section 3.1):
      // a finished trip that still took settlements could write into a
      // household's zone lines days after the shopper went home, from a link
      // shared with somebody who is no longer shopping.
      throw new BasketFinishedException(
        'This basket is finished, so nothing more can be settled in it'
      );
    }

    // The lines the request names, and no others (plan 0201, section 4). A
    // settle never rebuilds a row from a key.
    // Required (plan 0246, section 3.5), before anything is read.
    requireLineUnit(req.unit);
    const row = await opened.row(req.rowKey, req.lineIds);
    const itemId = resolvePick(row, req.itemId);
    const units = this.resolveUnits(req, row);
    // The same four values on every row this settle writes, one per entry
    // (plan 0143, section 4.3). Checked here, before the transaction opens,
    // because a malformed message must be refused with nothing locked. The
    // price alone can differ by line, with the line's estimate of one piece
    // (plan 0299 F7).
    const paidOn = paidColumnsByLine(req, req.outcome, req.unit);
    // What the product was called, as the gateway read it (plan 0202). Stored
    // only beside a product, and the same copy on every row of this settle.
    const snapshot = itemSnapshotColumn(req.itemSnapshot);
    const itemSnapshot = itemId === null ? null : snapshot;

    const announcements: ZoneAnnouncement[] = [];
    // The lines "they had none" took the buys back from (plan 0282),
    // announced before the close.
    let reverted: ZoneAnnouncement[] = [];
    // The entries this call took to zero or closed, which is what decides
    // between a claim that moved and one that ended (plan 0052, section 3.3).
    const released: BasketEntry[] = [];
    // The lines this buy lowered, each of which got a change row (plan 0203).
    const recorded = new Set<string>();
    // Buys taken back on lines deleted since the resolve, which got no units
    // back: the caller is told, as a revert tells it.
    let missing = 0;
    const actor = actorOf({ via: opened.via() });

    await this.dataSource.transaction(async (manager) => {
      const zoneLines = manager.getRepository(ListLine);
      const settlements = manager.getRepository(LineSettlement);
      const now = new Date();

      const locked = await lockEntries(manager, row);
      // Every named line counts in the unit the request says, the row's (plan
      // 0246 M6), as the lock read them: a row is one unit, and `from` and
      // the units bought mean nothing summed across two.
      for (const line of locked.values()) {
        assertLineUnit(line, req.unit);
      }
      // The `from` bargain, checked against **this** read and never against the
      // one before the transaction opened: a gesture whose meaning depends on
      // where it started must be refused rather than reinterpreted when the
      // number moved underneath it.
      let held = [...locked.values()].reduce(
        (sum, line) => sum + line.quantity,
        0
      );
      if (held !== req.from) {
        throw new StaleQuantityException(
          'Somebody else changed this while you were looking at it',
          { messageArgs: { current: held } }
        );
      }
      if (
        req.outcome === SettlementOutcome.NOT_AVAILABLE &&
        req.bought !== undefined
      ) {
        // "They had none" over a buy, whoever made it (plan 0282, item 5): the
        // buys go back through the revert's own step, in this transaction,
        // and the close below is written on the lines as it leaves them.
        const buys = await buysOfFinishedRow(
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
          buys,
          { target: 'UNITS', units: req.bought }
        );
        reverted = step.announcements;
        missing = step.missing;
        for (const lineId of step.recorded) {
          recorded.add(lineId);
        }
        held = [...locked.values()].reduce(
          (sum, line) => sum + line.quantity,
          0
        );
      }
      if (req.outcome === SettlementOutcome.NOT_AVAILABLE && held === 0) {
        // A conflict rather than a validation failure (plan 0054, section 4):
        // the request is well formed and the state refuses it.
        throw new ConflictException('This row is already finished');
      }

      // Only the entries that survived the lock, in the resolver's own order,
      // so the allocation is still oldest first.
      const live = row.entries.filter((entry) => locked.has(entry.lineId));
      const plan = req.allocations?.length
        ? this.allocateByHand(req.allocations, live, locked, units, opened)
        : allocateOldestFirst(
            live.map((entry) => ({
              ...entry,
              // The locked value, not the one read before the transaction.
              quantity: locked.get(entry.lineId)?.quantity ?? 0,
            })),
            units
          );

      for (const [entry, allocated] of plan) {
        const zoneLine = locked.get(entry.lineId);
        if (!zoneLine) {
          continue;
        }
        // `NOT_AVAILABLE` writes a row per entry with no units, which is what
        // makes the indicator of plan 0047 section 5 derivable. `BOUGHT` with a
        // zero allocation writes nothing, because nothing happened to that
        // household.
        if (allocated === 0 && req.outcome === SettlementOutcome.BOUGHT) {
          continue;
        }

        // How many of the units met what the line asked (plan 0274, section
        // 2): never more than the line held before the buy. The rest are above
        // the ask, and the read keeps the ask by counting these alone.
        let applied = 0;
        if (req.outcome === SettlementOutcome.BOUGHT && allocated > 0) {
          // Floored at zero, and the settlement keeps what was actually bought
          // (plan 0047, section 4.2). The line goes down by what was applied,
          // which is the same number the floor gave.
          const before = zoneLine.quantity;
          applied = Math.min(allocated, before);
          zoneLine.quantity = before - applied;
          zoneLine.version += 1;
          await zoneLines.save(zoneLine);
          // One change row for each line the buy lowered, in this transaction
          // (plan 0203, section 1). A line that was already at zero moved
          // nothing, and the recorder writes nothing for it.
          const wrote = await this.changes.bought(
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

        const settlement = await settlements.save(
          settlements.create({
            // Both always set now (plan 0136, section 9): a purchase with no
            // line was a waiting settlement, and there is no line without a
            // list any more for one to wait for.
            lineId: zoneLine.id,
            listId: zoneLine.listId,
            itemId,
            outcome: req.outcome,
            quantity: req.outcome === SettlementOutcome.BOUGHT ? allocated : 0,
            // 0 for a close, which holds no units.
            applied,
            // What `quantity` counts, the line's (plan 0246, section 3.5).
            unit: zoneLine.unit ?? 'UNIT',
            // The participant, always, including for the owner
            // (`ck_line_settlements_actor`).
            settledByUserId: null,
            settledByParticipantId: opened.participant.id,
            settledAt: now,
            revertedAt: null,
            revertedByParticipantId: null,
            // What every read asking "which trip was this bought on" uses
            // (plan 0134, section 3).
            basketId: opened.basket.id,
            // What the screen said one of them costs, and where, as the
            // gateway read it as this basket's **owner** (plan 0143). Every
            // entry of the row gets the same four values: it is a price per
            // unit, so it needs no dividing between the households. `paidFor`
            // makes it linear in the units (plan 0259 M1), and `estimated`
            // takes M3's second half for this entry's own units.
            ...paidColumnsFor(
              paidOn(entry.lineId),
              req.outcome === SettlementOutcome.BOUGHT ? allocated : 0
            ),
            itemSnapshot,
            // A settle replaces nothing. Only a change of product does.
            replacesSettlementId: null,
          })
        );

        if (
          zoneLine.quantity === 0 ||
          req.outcome === SettlementOutcome.NOT_AVAILABLE
        ) {
          released.push(entry);
        }

        announcements.push({
          zoneId: opened.zoneOf(zoneLine.listId),
          listId: zoneLine.listId,
          line: zoneLine,
          settlement,
          // Read rather than assumed empty: `toLineView` takes the set as an
          // argument precisely so a line with two products is never reported as
          // a free text line.
          items: await zoneLineItemSet(manager, zoneLine.id),
          // Counted inside the transaction, after the insert, so it includes
          // the row just written. Announcing a zero summary here would take the
          // bought indicator off the household's line at the exact moment
          // somebody bought it (plan 0047, section 5).
          settlementSummary: {
            boughtCount: await settlements.count({
              where: {
                lineId: zoneLine.id,
                outcome: SettlementOutcome.BOUGHT,
                // A settlement somebody took back is excluded from every
                // consumption total (plan 0054, section 3.3).
                revertedAt: IsNull(),
              },
            }),
            lastOutcome: req.outcome,
          },
        });
      }

      // After the lines are saved and still inside the transaction, so the
      // derivation sees the settle that has just happened (plan 0052, section
      // 3.3).
      await fillClaims(this.claims, manager, [...reverted, ...announcements]);
    });

    // The buys taken back first, as the revert announces them, then the close
    // (plan 0282, item 9). Each zone list hears the ordinary plan 0047 event,
    // so the household sees the bread was got without learning which basket
    // got it: the payload carries no participant and no basket.
    emitLineSettled(this.events, reverted);
    emitLineSettled(this.events, announcements);

    opened.announceLinesMoved(
      announcements.map((entry) => ({
        listId: entry.listId,
        lineId: entry.line.id,
        recorded: recorded.has(entry.line.id),
      }))
    );

    // A line taken to zero, or closed, has left this basket in every sense that
    // matters to a zone (plan 0052, section 3.3), so the claim on it goes.
    // Asked of the derivation rather than assumed, because another basket may
    // still be carrying it.
    await this.claims.announceReleased(
      released.map((entry) => ({
        zoneId: opened.zoneOf(entry.listId),
        listId: entry.listId,
        lineId: entry.lineId,
      }))
    );

    // Every named line, and not only the ones this settle wrote on: a buy of
    // one unit over two lines writes on one of them, and the client holds both.
    const result = await opened.result(
      row.entries.map((entry) => entry.lineId)
    );
    return missing > 0 ? { ...result, skippedCount: missing } : result;
  }

  /**
   * How many units this act settles.
   *
   * `NOT_AVAILABLE` ignores any number it was given, because it is an outcome
   * rather than a quantity, and a caller who sends both has said two things and
   * meant the first.
   *
   * **It is not capped at what the row asks for.** Plan 0047 section 4.2 stands:
   * buying three of a row that says two records three, because the extra unit is
   * real and belongs in the consumption history even though it had no demand to
   * satisfy. The double tap the old cap existed for is caught by `from` instead,
   * since the second tap still names the `left` the first one changed.
   */
  private resolveUnits(req: SettleBasketRowRequest, row: BasketRow): number {
    if (req.outcome === SettlementOutcome.NOT_AVAILABLE) {
      return 0;
    }
    if (req.quantity === undefined) {
      return leftOf(row);
    }
    if (
      !Number.isInteger(req.quantity) ||
      req.quantity <= 0 ||
      req.quantity > LINE_QUANTITY_MAX
    ) {
      throw new ValidationException(
        'quantity must be a positive whole number',
        { messageArgs: { field: 'quantity' } }
      );
    }
    return req.quantity;
  }

  /**
   * The allocation sheet: the same operation with the allocation supplied
   * instead of derived, so it writes the same settlements.
   *
   * **Every `lineId` it names must belong to a list served to the actor.** A
   * reader who was not told which list an entry belongs to cannot be allowed to
   * address one by id, or the sheet would be a way to learn the shape of a
   * household the redaction withheld.
   */
  private allocateByHand(
    allocations: readonly BasketAllocationEntry[],
    entries: readonly BasketEntry[],
    locked: ReadonlyMap<string, ListLine>,
    units: number,
    opened: { servedListIds: ReadonlySet<string> }
  ): Map<BasketEntry, number> {
    const asked = new Map<string, number>();
    for (const entry of allocations) {
      if (!Number.isInteger(entry.quantity) || entry.quantity < 0) {
        throw new ValidationException(
          'each allocation must be a whole number of units',
          { messageArgs: { field: 'allocations' } }
        );
      }
      asked.set(entry.lineId, (asked.get(entry.lineId) ?? 0) + entry.quantity);
    }

    const total = [...asked.values()].reduce((sum, n) => sum + n, 0);
    if (total > units) {
      throw new ValidationException(
        'the allocation adds up to more than was settled',
        { messageArgs: { field: 'allocations' } }
      );
    }

    const plan = new Map<BasketEntry, number>();
    for (const entry of entries) {
      const want = asked.get(entry.lineId);
      if (want === undefined) {
        plan.set(entry, 0);
        continue;
      }
      if (!opened.servedListIds.has(entry.listId)) {
        // Refused whole rather than dropped, and with the same message as a
        // line the row does not hold: the refusal must not distinguish "you may
        // not address this" from "this is not here".
        throw new ValidationException(
          'the allocation names a list this row does not come from',
          { messageArgs: { field: 'allocations' } }
        );
      }
      plan.set(entry, Math.min(want, locked.get(entry.lineId)?.quantity ?? 0));
      asked.delete(entry.lineId);
    }
    if (asked.size > 0) {
      throw new ValidationException(
        'the allocation names a list this row does not come from',
        { messageArgs: { field: 'allocations' } }
      );
    }
    return plan;
  }
}

/**
 * The product this settle records (plan 0047, section 3.2; plan 0201, section
 * 4).
 *
 * ## A named product is taken as named
 *
 * `itemId` is the product of the row as the client drew it. It can be a product
 * that is on none of the named lines, which is a change "for this trip only":
 * the line then counts as that product until the trip ends (plan 0201, section
 * 1, step 1). Before plan 0201 a swap was only allowed to one of the row's own
 * options. Core cannot hold that line any more, and it cannot ask the catalog
 * whether an id names a product, so **the gateway refuses an id the catalog
 * does not know** before this is called.
 *
 * ## With none named
 *
 * The settle records the product the named lines count as when they agree on
 * one, and null otherwise. Core decides "count as" alone, with no picks, so a
 * line with several products and no favourite records its first. A client that
 * drew a product sends it. Lines with no product record none.
 */
export function resolvePick(
  row: BasketRow,
  itemId: string | undefined
): string | null {
  if (itemId !== undefined) {
    return itemId;
  }
  const products = new Set(
    row.entries.map((entry) => productOf(entry, NO_PICKS))
  );
  if (products.size !== 1) {
    return null;
  }
  const [only] = products;
  return only;
}

// Moved beside the revert's step (plan 0282), which needs them and which this
// service runs. Re-exported so their importers did not move.
export { zoneLineItemSet, type ZoneAnnouncement } from './basket-revert.step';
