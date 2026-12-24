import {
  continuesPurchaseSession,
  defaultQuantityOf,
  type LineUnit,
} from '@portfolio/luna-shopper/contracts';
import {
  DAY_MS,
  SUGGESTION_MIN_PURCHASES,
  SUGGESTION_STOP_FACTOR,
  SUGGESTION_STOP_FLOOR_DAYS,
  SUGGESTION_TWO_PURCHASE_MAX_GAP_DAYS,
  SUGGESTION_WINDOW_CAP_DAYS,
  SUGGESTION_WINDOW_SHARE,
} from './suggestions.constants';

/**
 * The rules that decide whether a line at zero is due again (plan 0123, section
 * 3, and plan 0301, section 2). Time alone decides.
 *
 * Pure functions over plain arrays and a `now` the caller passes. None reads a
 * clock, so a spec owns every instant it asserts about, and none names a
 * calendar day, so no server clock or time zone can change an answer.
 */

/** One standing `BOUGHT` settlement of a line: when, how many units, and where. */
export interface Purchase {
  at: Date;
  quantity: number;
  /**
   * {@link quantity} again when it counts in the unit the line has now, and
   * absent when it counts in another one. Read by {@link amountOf} alone.
   */
  inLineUnit?: number;
  /**
   * The basket it was bought through, or null off the list page.
   *
   * Carried for the quantity rule of plan 0142, section 8.2, and read by
   * nothing else here. No rule below looks at it: what a purchase came off does
   * not change the time of a line.
   */
  basketId: string | null;
}

/**
 * Several settlements folded into one purchase.
 *
 * `at` is the earliest of them, the one the rest were folded into. `quantity` is
 * their sum, which is what the trip bought. `basketId` is the **newest** folded
 * row's, because the question it answers is "where did this purchase end up",
 * and a shopper who started on the list page and finished through a basket
 * finished through the basket.
 *
 * `quantity` adds the rows whatever each one counts, so it is no amount for a
 * line whose unit changed. `inLineUnit` is the sum of the rows in the unit the
 * line has now, and it is absent when none of them is.
 */
export interface MergedPurchase {
  at: Date;
  quantity: number;
  inLineUnit?: number;
  basketId: string | null;
}

/** What the period rule says about one line (section 3). */
export interface LinePeriod {
  /** The median gap between merged purchases, in whole days, at least 1. */
  periodDays: number;
  /** How many days before the period ends the line is already due. */
  windowDays: number;
  /** Whole days since the last merged purchase. */
  elapsedDays: number;
  /** `elapsedDays - (periodDays - windowDays)`: at least 0 when due. */
  overdueDays: number;
  due: boolean;
}

/**
 * Step 1 of section 3: a trip is one purchase however many rows it wrote.
 *
 * Sorted by time, then every purchase that `continuesPurchaseSession` says is
 * still the same session as the one before it is folded into that one. "The one
 * before it" is the previous settlement and not the first of the group, so a slow
 * partial settle that writes a row every few hours stays one purchase.
 *
 * The session is the trips read's own session (plan 0134, section 7), so a line's
 * estimate counts the trips the list shows and not a different number of them.
 * Two shops nine hours apart on one day used to fold and now do not, which
 * shortens that line's median a little.
 */
export function mergePurchases(
  purchases: readonly Purchase[]
): MergedPurchase[] {
  const sorted = [...purchases].sort((a, b) => a.at.getTime() - b.at.getTime());
  const merged: MergedPurchase[] = [];
  let previous: Date | null = null;

  for (const purchase of sorted) {
    const last = merged[merged.length - 1];
    if (last && previous && continuesPurchaseSession(previous, purchase.at)) {
      last.quantity += purchase.quantity;
      if (purchase.inLineUnit !== undefined) {
        last.inLineUnit = (last.inLineUnit ?? 0) + purchase.inLineUnit;
      }
      last.basketId = purchase.basketId;
    } else {
      merged.push({
        at: new Date(purchase.at.getTime()),
        quantity: purchase.quantity,
        inLineUnit: purchase.inLineUnit,
        basketId: purchase.basketId,
      });
    }
    previous = purchase.at;
  }
  return merged;
}

/**
 * The amount a line was last bought in, in the unit it has now (plan 0301).
 *
 * The newest merged purchase that holds rows in that unit answers, with those
 * rows alone: two pieces and 500 g in one session are 500 on a line in grams.
 * A line with no purchase in its unit answers `lineQuantity`, what the line asks
 * for now, and the default of the unit when it asks for nothing. Nothing converts
 * between pieces and weight, and the estimate of one piece is not asked. Never
 * below 1.
 */
export function amountOf(
  merged: readonly MergedPurchase[],
  lineUnit: LineUnit,
  lineQuantity: number
): number {
  for (let i = merged.length - 1; i >= 0; i -= 1) {
    const amount = merged[i].inLineUnit;
    if (amount !== undefined) {
      return Math.max(1, amount);
    }
  }
  return lineQuantity > 0 ? lineQuantity : defaultQuantityOf(lineUnit);
}

/** Whole days of elapsed time between two instants, rounded. */
export function daysBetween(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / DAY_MS);
}

/**
 * The share of a period that counts as already due, in whole days.
 *
 * `Math.round`, so a half rounds up: 10 gives 3, 7 gives 2, 2 gives 1 and 1
 * gives 0. Never more than {@link SUGGESTION_WINDOW_CAP_DAYS}, for chosen days
 * and calculated ones alike.
 */
export function windowOf(periodDays: number): number {
  return Math.min(
    Math.round(periodDays * SUGGESTION_WINDOW_SHARE),
    SUGGESTION_WINDOW_CAP_DAYS
  );
}

/**
 * The period rule (section 3), or null when the history is too thin to have one.
 *
 * The period is the **median** gap between neighbouring merged purchases and not
 * the mean, because one stock up trip moves a mean for ever.
 *
 * Two purchases have one gap, and it is the period only when it is under
 * {@link SUGGESTION_TWO_PURCHASE_MAX_GAP_DAYS}. The gap is compared before it is
 * rounded.
 */
export function periodOf(
  purchaseTimes: readonly Date[],
  now: Date
): LinePeriod | null {
  const merged = mergePurchases(
    // The period is a question about times alone, so the other two fields are
    // whatever `mergePurchases` needs to accept.
    purchaseTimes.map((at) => ({ at, quantity: 0, basketId: null }))
  );
  const gaps: number[] = [];
  for (let i = 1; i < merged.length; i += 1) {
    gaps.push((merged[i].at.getTime() - merged[i - 1].at.getTime()) / DAY_MS);
  }
  const twoCloseTogether =
    gaps.length === 1 && gaps[0] < SUGGESTION_TWO_PURCHASE_MAX_GAP_DAYS;
  if (merged.length < SUGGESTION_MIN_PURCHASES && !twoCloseTogether) {
    return null;
  }

  gaps.sort((a, b) => a - b);
  const middle = Math.floor(gaps.length / 2);
  const median =
    gaps.length % 2 === 0
      ? (gaps[middle - 1] + gaps[middle]) / 2
      : gaps[middle];

  const periodDays = Math.max(1, Math.round(median));
  const windowDays = windowOf(periodDays);
  const elapsedDays = daysBetween(merged[merged.length - 1].at, now);
  const overdueDays = elapsedDays - (periodDays - windowDays);

  return {
    periodDays,
    windowDays,
    elapsedDays,
    overdueDays,
    due: overdueDays >= 0,
  };
}

/** What the time of one line says about suggesting it (plan 0301, section 2). */
export interface LineTiming {
  /** The days the line goes by: the chosen ones, else the calculated period. */
  days: number;
  chosen: boolean;
  /** Whole days since the last merged purchase. */
  elapsedDays: number;
  /** `elapsedDays - (days - windowOf(days))`: at least 0 when its time came. */
  overdueDays: number;
  due: boolean;
  /** Calculated only: unbought for longer than the stop. Never true when chosen. */
  stopped: boolean;
}

/**
 * The time of one line, or null when it has none: a line never bought, and one
 * with no chosen days whose history is too thin for a period.
 *
 * A calculated line stops once it went unbought for
 * {@link SUGGESTION_STOP_FACTOR} times its period, and never before
 * {@link SUGGESTION_STOP_FLOOR_DAYS}. A purchase restarts it by itself, because
 * the elapsed days start again.
 */
export function timingOf(
  purchaseTimes: readonly Date[],
  chosenDays: number | null,
  now: Date
): LineTiming | null {
  if (chosenDays === null) {
    const period = periodOf(purchaseTimes, now);
    if (!period) {
      return null;
    }
    const { periodDays: days, elapsedDays, overdueDays } = period;
    const stopped =
      elapsedDays >
      Math.max(SUGGESTION_STOP_FACTOR * days, SUGGESTION_STOP_FLOOR_DAYS);
    return {
      days,
      chosen: false,
      elapsedDays,
      overdueDays,
      due: overdueDays >= 0 && !stopped,
      stopped,
    };
  }

  const merged = mergePurchases(
    purchaseTimes.map((at) => ({ at, quantity: 0, basketId: null }))
  );
  const last = merged[merged.length - 1];
  if (!last) {
    return null;
  }
  const elapsedDays = daysBetween(last.at, now);
  const overdueDays = elapsedDays - (chosenDays - windowOf(chosenDays));
  return {
    days: chosenDays,
    chosen: true,
    elapsedDays,
    overdueDays,
    due: overdueDays >= 0,
    stopped: false,
  };
}
