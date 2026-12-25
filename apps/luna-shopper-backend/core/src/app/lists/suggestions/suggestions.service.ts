import { Injectable } from '@nestjs/common';
import {
  LineSuggestionReason,
  type GetLineReminderRequest,
  type LineReminderView,
  type LineSuggestionPage,
  type LineSuggestionView,
  type ListSuggestionsRequest,
} from '@portfolio/luna-shopper/contracts';
import { NotFoundException } from '@portfolio/luna-shopper/platform';
import { DataSource } from 'typeorm';
import { LineClaimService } from '../../baskets/line-claim.service';
import { ListLine } from '../../entities';
import { ListAccessService } from '../list-access.service';
import {
  amountOf,
  daysBetween,
  mergePurchases,
  periodOf,
  timingOf,
  type MergedPurchase,
} from './suggestion-rules';
import {
  SUGGESTION_CANDIDATES_SQL,
  SUGGESTION_LAST_ASKED_SQL,
  SUGGESTION_PURCHASES_SQL,
  type CandidateRow,
  type LastAskedRow,
  type PurchaseRow,
} from './suggestions.sql';

/** A suggestion before it is ordered, with the keys the order reads. */
interface Ranked {
  view: LineSuggestionView;
  overdueDays: number;
  /** When the line joined its list, in milliseconds (backend plan 0296). */
  joinedAt: number;
}

/**
 * The lines a list suggests (plan 0123).
 *
 * A bought line stays on its list at zero, holding its history (plan 0047). This
 * read turns that history into an answer: which of those lines the household is
 * about to want again. A suggestion is never a new line. It is an existing line
 * offering to come back, so nothing is stored and nothing is dismissed.
 *
 * ## Time alone, and the rule is pure (plan 0301)
 *
 * `timingOf` says a line is due when its time has almost passed: the days a
 * person chose, else the median time between its purchases. It lives in
 * `suggestion-rules.ts` and takes a `now` from here, so it reads no clock and
 * knows no calendar day. What a household put on its recent trips does not
 * count any more.
 */
@Injectable()
export class SuggestionsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly listAccess: ListAccessService,
    // For `since()` alone: "held by a live basket" is the claim's own window.
    private readonly claims: LineClaimService
  ) {}

  /**
   * Every suggestion of one list, uncapped (plan 0125). `READ`.
   *
   * The rules already run over every candidate, so answering all of them costs
   * no query the capped answer did not already make.
   */
  async list(req: ListSuggestionsRequest): Promise<LineSuggestionPage> {
    await this.listAccess.requireRead(req.listId, req.userId);

    const now = new Date();

    // One after the other, never together: each query draws its own pooled
    // connection, and a request holding several is how the pool runs dry.
    const candidates = await this.dataSource.query<CandidateRow[]>(
      SUGGESTION_CANDIDATES_SQL,
      [req.listId, this.claims.since(), this.claims.skipWindow()]
    );
    if (candidates.length === 0) {
      return { items: [] };
    }

    const historyByLine = await this.historiesOf(
      req.listId,
      candidates.map((row) => row.lineId)
    );
    const ranked: Ranked[] = [];
    for (const candidate of candidates) {
      const suggestion = suggest(
        candidate,
        historyByLine.get(candidate.lineId) ?? null,
        now
      );
      if (suggestion) {
        ranked.push(suggestion);
      }
    }

    ranked.sort(bySuggestionOrder);
    return { items: ranked.map((entry) => entry.view) };
  }

  /**
   * What the app calculated for one standing line (plan 0301, section 4).
   * `READ`. It answers whatever the line's quantity, approval or switch, and
   * held by a basket or not. The statements and the rules are the ones
   * {@link list} runs, so the two cannot disagree about a line.
   */
  async reminder(req: GetLineReminderRequest): Promise<LineReminderView> {
    await this.listAccess.requireRead(req.listId, req.userId);
    const line = await this.dataSource.getRepository(ListLine).findOne({
      where: { id: req.lineId, listId: req.listId },
    });
    if (!line) {
      throw new NotFoundException('Line not found');
    }

    const now = new Date();
    const history = (await this.historiesOf(req.listId, [line.id])).get(
      line.id
    );
    if (!history) {
      return {
        lineId: line.id,
        calculatedDays: null,
        calculatedAmount: null,
        purchases: 0,
        daysSinceBought: null,
        stopped: false,
      };
    }
    return {
      lineId: line.id,
      calculatedDays: periodOf(history.times, now)?.periodDays ?? null,
      calculatedAmount: history.calculatedAmount,
      purchases: history.purchases,
      daysSinceBought: daysBetween(history.last.at, now),
      stopped: timingOf(history.times, line.remindDays, now)?.stopped ?? false,
    };
  }

  /**
   * The history of each line that was ever bought, by line id. Two statements,
   * one after the other for the reason {@link list} gives.
   */
  private async historiesOf(
    listId: string,
    lineIds: string[]
  ): Promise<Map<string, LineHistory>> {
    const purchaseRows = await this.dataSource.query<PurchaseRow[]>(
      SUGGESTION_PURCHASES_SQL,
      [lineIds]
    );
    const asked = await this.dataSource.query<LastAskedRow[]>(
      SUGGESTION_LAST_ASKED_SQL,
      [listId, lineIds]
    );
    // The whole row and not the number alone: `historyOf` asks which basket
    // asked and when, so it can tell a basket that is still the last word on
    // the line from one that a later session has overtaken.
    const askedOf = new Map(asked.map((row) => [row.lineId, row]));

    const histories = new Map<string, LineHistory>();
    for (const [lineId, purchases] of groupPurchases(purchaseRows)) {
      const history = historyOf(purchases, askedOf.get(lineId) ?? null);
      if (history) {
        histories.set(lineId, history);
      }
    }
    return histories;
  }
}

/** Purchase rows by line. */
function groupPurchases(
  rows: readonly PurchaseRow[]
): Map<string, PurchaseRow[]> {
  const byLine = new Map<string, PurchaseRow[]>();
  for (const row of rows) {
    const list = byLine.get(row.lineId) ?? [];
    list.push(row);
    byLine.set(row.lineId, list);
  }
  return byLine;
}

/** The merged purchases of one line, and what a suggestion of it comes with. */
interface LineHistory {
  times: Date[];
  /** How many merged purchases the line has. */
  purchases: number;
  /** The newest merged purchase. */
  last: MergedPurchase;
  /** The amount when no person chose one. */
  calculatedAmount: number;
}

/**
 * The history of one line, or null when nobody ever bought it.
 *
 * ## The amount (plan 0123 section 5, as plan 0142 section 8.2 narrowed it)
 *
 * What the newest ended **basket** trip asked for the line, but only while that
 * trip is still the last word on it: either it is where the line was last
 * bought, or it is newer than the last purchase. Otherwise what was last bought
 * in the unit the line has now, else what the line asks for now, by
 * {@link amountOf}. Never below 1.
 *
 * The ask needs no such care: a change of unit rewrites the trip rows of the
 * line, so what a basket asked is always in the unit of the line.
 *
 * Without the second half a basket from last spring would decide the quantity
 * for a household that has shopped from the permanent basket every week since,
 * because a session asks for nothing and so can never replace the number.
 */
function historyOf(
  rows: readonly PurchaseRow[],
  lastAsked: LastAskedRow | null
): LineHistory | null {
  const purchases = rows.map((row) => ({
    at: new Date(row.settledAt),
    quantity: Number(row.quantity),
    inLineUnit: row.unit === row.lineUnit ? Number(row.quantity) : undefined,
    basketId: row.basketId,
  }));
  const merged = mergePurchases(purchases);
  const last = merged[merged.length - 1];
  if (!last) {
    return null;
  }
  const askStillStands =
    lastAsked !== null &&
    (lastAsked.tripId === last.basketId ||
      new Date(lastAsked.startedAt).getTime() > last.at.getTime());
  return {
    times: purchases.map((purchase) => purchase.at),
    purchases: merged.length,
    last,
    calculatedAmount:
      askStillStands && lastAsked
        ? Math.max(1, Number(lastAsked.asked))
        : amountOf(merged, rows[0].lineUnit, Number(rows[0].lineQuantity)),
  };
}

/** One candidate through the time rule, or null when it is not due. */
function suggest(
  candidate: CandidateRow,
  history: LineHistory | null,
  now: Date
): Ranked | null {
  if (!history) {
    return null;
  }
  const timing = timingOf(history.times, candidate.remindDays, now);
  if (!timing?.due) {
    return null;
  }
  return {
    view: {
      lineId: candidate.lineId,
      reason: LineSuggestionReason.PERIOD,
      periodDays: timing.days,
      chosen: timing.chosen,
      daysSinceBought: timing.elapsedDays,
      // For clients older than plan 0301 (section 6).
      tripsWith: null,
      tripsSeen: null,
      quantity: candidate.remindAmount ?? history.calculatedAmount,
    },
    overdueDays: timing.overdueDays,
    joinedAt: new Date(candidate.joinedAt).getTime(),
  };
}

/**
 * Most overdue first (plan 0301, section 3), then the line's place on the list
 * (newest join first, backend plan 0296), then its id descending as the list
 * orders it, so equal rows still have one answer.
 */
function bySuggestionOrder(a: Ranked, b: Ranked): number {
  if (a.overdueDays !== b.overdueDays) {
    return b.overdueDays - a.overdueDays;
  }
  if (a.joinedAt !== b.joinedAt) {
    return b.joinedAt - a.joinedAt;
  }
  return a.view.lineId > b.view.lineId
    ? -1
    : a.view.lineId < b.view.lineId
      ? 1
      : 0;
}
