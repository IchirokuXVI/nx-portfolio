import {
  SettlementOutcome,
  TripKind,
  TripRowOutcome,
  type ItemSnapshot,
  type LineUnit,
  type TripAskChangeView,
  type TripBuyView,
  type TripRowView,
  type TripView,
} from '@portfolio/luna-shopper/contracts';
import { defaultPaidFor } from '../settlement-paid';
import type {
  TripBuyRow,
  TripLineChangeRow,
  TripLineRow,
  TripRow,
} from './trips.sql';

/** One raw trip head, with its date serialized and its kind typed. */
export function toTripView(row: TripRow): TripView {
  const fullyBoughtLineCount = Number(row.boughtLineCount);
  return {
    id: row.id,
    kind: row.kind === TripKind.BASKET ? TripKind.BASKET : TripKind.SESSION,
    name: row.name,
    live: row.live,
    startedAt: new Date(row.startedAt).toISOString(),
    lineCount: Number(row.lineCount),
    fullyBoughtLineCount,
    // The old name, for one release (plan 0159). A purchase entry's
    // `boughtLineCount` counts partly bought lines too, which is why it was
    // renamed.
    boughtLineCount: fullyBoughtLineCount,
  };
}

/**
 * What a trip did to one zone line (plan 0122, section 4).
 *
 * ## A basket row
 *
 * `left` is `max(0, asked - applied)`, where `applied` is the units of the
 * basket's buys that met the ask (plan 0274): buying more than was asked leaves
 * nothing, not a negative amount, and the units above the ask take nothing off
 * a raise of the line made after them. The outcome is read in this order:
 *
 * | Outcome         | When                                                     |
 * | --------------- | -------------------------------------------------------- |
 * | `NOT_AVAILABLE` | the latest standing settlement says so, and something is |
 * |                 | left or nothing was bought                               |
 * | `BOUGHT`        | something was bought and nothing is left                 |
 * | `PARTLY`        | something was bought and something is left               |
 * | `NOT_BOUGHT`    | nothing was bought                                       |
 *
 * So "they had none" after a partial purchase reads `NOT_AVAILABLE`, which is
 * the newer and the more useful of the two facts, and a line bought all the way
 * through reads `BOUGHT` whatever was said before the last unit went in.
 *
 * ## A session row
 *
 * No shopping list asked, but the line did (plan 0295, target 13). `left` is
 * what was left after the session's last buy, read off the line's changes,
 * and `asked` is that plus the units of the session's buys that met the ask:
 * the rule of an open basket. The outcome then follows the table above, so 1
 * bought of 3 is `PARTLY`.
 *
 * When the records cannot say (`sessionLeft` null, target 15), `asked` and
 * `left` are null, never 0, and the outcome is the latest settlement's own:
 * `BOUGHT` or `NOT_AVAILABLE`.
 *
 * `TRIPS_CTE` counts `boughtLineCount` by the same two rules. Change one and
 * change the other.
 */
export function toTripRowView(kind: TripKind, row: TripLineRow): TripRowView {
  const bought = Number(row.bought);
  const notAvailable = row.lastOutcome === SettlementOutcome.NOT_AVAILABLE;

  if (kind === TripKind.SESSION) {
    const known =
      row.sessionLeft !== null && row.sessionLeft !== undefined
        ? Number(row.sessionLeft)
        : null;
    if (known === null) {
      return {
        lineId: row.lineId,
        asked: null,
        bought,
        left: null,
        outcome: notAvailable
          ? TripRowOutcome.NOT_AVAILABLE
          : TripRowOutcome.BOUGHT,
        settledByUserId: row.settledByUserId ?? null,
      };
    }
    return {
      lineId: row.lineId,
      asked: known + Number(row.applied ?? 0),
      bought,
      left: known,
      outcome: basketOutcome(bought, known, notAvailable),
      settledByUserId: row.settledByUserId ?? null,
    };
  }

  const asked = Number(row.asked ?? 0);
  // What was asked less what the buys met of it (plan 0274), as the basket
  // read says: units bought above the ask are not owed back by a raise of the
  // line after them. Absent `applied` is every unit bought, the old rule.
  const left = Math.max(0, asked - Number(row.applied ?? bought));
  return {
    lineId: row.lineId,
    asked,
    bought,
    left,
    outcome: basketOutcome(bought, left, notAvailable),
    settledByUserId: null,
  };
}

function basketOutcome(
  bought: number,
  left: number,
  notAvailable: boolean
): TripRowOutcome {
  if (notAvailable && (left > 0 || bought === 0)) {
    return TripRowOutcome.NOT_AVAILABLE;
  }
  if (bought > 0) {
    return left === 0 ? TripRowOutcome.BOUGHT : TripRowOutcome.PARTLY;
  }
  return TripRowOutcome.NOT_BOUGHT;
}

/**
 * One standing buy of a line on a trip (plan 0295, target 4).
 *
 * The shop carries its id alone, with the names null: the gateway reads them
 * from catalog (target 6), and so the photo. Served as core gives it, the
 * body is still whole when catalog does not answer.
 */
export function toTripBuyView(row: TripBuyRow): TripBuyView {
  const unit = (row.unit ?? 'UNIT') as LineUnit;
  return {
    id: row.id,
    outcome:
      row.outcome === SettlementOutcome.NOT_AVAILABLE
        ? SettlementOutcome.NOT_AVAILABLE
        : SettlementOutcome.BOUGHT,
    quantity: Number(row.quantity),
    unit,
    settledAt: new Date(row.settledAt).toISOString(),
    buyerUserId: row.buyerUserId ?? null,
    itemId: row.itemId ?? null,
    itemSnapshot: (row.itemSnapshot as ItemSnapshot | null) ?? null,
    imageUrl: null,
    pricePaidCents:
      row.pricePaidCents === null ? null : Number(row.pricePaidCents),
    paidFor: row.paidFor === null ? defaultPaidFor(unit) : Number(row.paidFor),
    pricePaidCurrency: row.pricePaidCurrency ?? null,
    priceScopeId: row.priceScopeId ?? null,
    estimated: row.estimated ?? false,
    shop: row.supermarketLocationId
      ? {
          id: row.supermarketLocationId,
          name: null,
          address: null,
          supermarketName: null,
          supermarketLogoUrl: null,
        }
      : null,
  };
}

/** How far apart two changes by one person can be and still be one (target 11). */
export const ASK_CHANGE_FOLD_MS = 10 * 60 * 1000;

/** One change on its way to the wire, with what folding needs to know. */
interface PendingChange {
  view: TripAskChangeView;
  firstAt: number;
  /** As the view's `unitBefore`, but never null, for the filter. */
  unitBefore: LineUnit;
  /** Who folds with whom: one line and one actor, or null for none. */
  key: string | null;
}

/**
 * The changes that led to the amount asked for, as the read serves them
 * (plan 0295, targets 9, 11 and 12).
 *
 * `rows` are oldest first, and already only the changes that set an amount.
 *
 * - **A merge** is a change of this line: its amount before is what the line
 *   held without the absorbed one, `after - absorbed`, and `merged` says so.
 * - **A change of the absorbed line**, made on it before the merge, carries
 *   that line's own amounts, and `absorbed` says so, so a client never reads
 *   it as a change of this line.
 * - **A run by one person** on one line, each change within
 *   {@link ASK_CHANGE_FOLD_MS} of the run's first, is one change from the first
 *   `before` (in its `unitBefore`) to the last `after` (in its `unit`). The
 *   run can cross a change of unit. A stepper writes one row for each run of
 *   presses, so three presses a minute apart are three rows and one change.
 *   Somebody else's change in between ends the run. A change with no actor
 *   never folds.
 * - **A change that ends where it started** is left out, a folded run too.
 * - The newest `limit` are kept, and `truncated` says whether any was left
 *   out. `readLimitHit` is whether the read itself stopped at its limit.
 */
export function foldAskChanges(
  rows: readonly TripLineChangeRow[],
  limit: number,
  readLimitHit = false
): { changes: TripAskChangeView[]; truncated: boolean } {
  const folded: PendingChange[] = [];
  for (const row of rows) {
    const next = pendingOf(row);
    if (!next) {
      continue;
    }
    const last = folded[folded.length - 1];
    if (
      last &&
      next.key !== null &&
      last.key === next.key &&
      next.firstAt - last.firstAt <= ASK_CHANGE_FOLD_MS
    ) {
      last.view = {
        ...next.view,
        before: last.view.before,
        unitBefore: last.view.unitBefore,
      };
      continue;
    }
    folded.push(next);
  }

  const served = folded
    .filter(
      (change) =>
        change.view.before !== change.view.after ||
        change.unitBefore !== change.view.unit
    )
    .map((change) => change.view);
  const kept = served.slice(Math.max(0, served.length - limit));
  return {
    changes: kept,
    truncated: readLimitHit || kept.length < served.length,
  };
}

function pendingOf(row: TripLineChangeRow): PendingChange | null {
  if (row.quantityAfter === null || row.quantityAfter === undefined) {
    return null;
  }
  const after = Number(row.quantityAfter);
  const unit = (row.unit ?? 'UNIT') as LineUnit;
  const unitBefore = (row.unitBefore ?? row.unit ?? 'UNIT') as LineUnit;
  const at = new Date(row.at);
  if (row.merged) {
    const absorbed = Number(row.quantityBefore ?? 0);
    return {
      view: {
        at: at.toISOString(),
        byUserId: row.byUserId ?? null,
        before: Math.max(0, after - absorbed),
        // Two units never merge (plan 0246 M5), so this line counted in its
        // unit before the merge too.
        unitBefore: unit,
        after,
        unit,
        merged: true,
        absorbed: false,
      },
      firstAt: at.getTime(),
      unitBefore: unit,
      key: null,
    };
  }
  const actor = row.actorUserId ?? row.actorParticipantId ?? null;
  const before =
    row.quantityBefore === null || row.quantityBefore === undefined
      ? null
      : Number(row.quantityBefore);
  return {
    view: {
      at: at.toISOString(),
      byUserId: row.byUserId ?? null,
      before,
      unitBefore: before === null ? null : unitBefore,
      after,
      unit,
      merged: false,
      absorbed: row.absorbed === true,
    },
    firstAt: at.getTime(),
    unitBefore,
    key: actor ? `${row.lineId}:${actor}` : null,
  };
}
