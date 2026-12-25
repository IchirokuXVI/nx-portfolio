import {
  amountOf,
  daysBetween,
  mergePurchases,
  periodOf,
  timingOf,
  windowOf,
} from './suggestion-rules';
import { DAY_MS } from './suggestions.constants';

/**
 * The rules of plan 0123 (section 7) and of plan 0301 (section 7, tests 1 to 5).
 *
 * Every instant is built from a `now` this spec owns, never from a calendar date,
 * so nothing here can start failing on a particular day.
 */

const HOUR_MS = 60 * 60 * 1000;
const now = new Date();

/** An instant `days` before `now`, plus or minus some hours. */
function ago(days: number, hours = 0): Date {
  return new Date(now.getTime() - days * DAY_MS + hours * HOUR_MS);
}

/** One standing purchase, off the list page unless a basket is named. */
function buy(at: Date, quantity: number, basketId: string | null = null) {
  return { at, quantity, basketId };
}

describe('merging settlements into purchases (section 3, step 1)', () => {
  it('folds three settlements within an hour into one purchase with no period', () => {
    const times = [ago(3), ago(3, 0.25), ago(3, 0.9)];

    expect(mergePurchases(times.map((at) => buy(at, 2)))).toEqual([
      buy(ago(3), 6),
    ]);
    expect(periodOf(times, now)).toBeNull();
  });

  it('chains a fold to the previous settlement, not to the first of the group', () => {
    // A slow partial settle: five rows five hours apart over a day. Each is
    // within the session of the one before it, and the last is twenty hours
    // from the first, so a fold measured from the first would answer five
    // purchases (plan 0134, section 7).
    const merged = mergePurchases([
      buy(ago(2), 1),
      buy(ago(2, 5), 1),
      buy(ago(2, 10), 1),
      buy(ago(2, 15), 1),
      buy(ago(2, 20), 1),
    ]);

    expect(merged).toEqual([buy(ago(2), 5)]);
  });

  it('folds purchases exactly the session apart into one', () => {
    // The boundary, stated once in `continuesPurchaseSession` and asserted here
    // in both directions: exactly six hours continues, a millisecond more does
    // not (plan 0134, section 7).
    expect(mergePurchases([buy(ago(2), 1), buy(ago(2, 6), 1)])).toEqual([
      buy(ago(2), 2),
    ]);
  });

  it('keeps purchases a millisecond past the session as two', () => {
    expect(
      mergePurchases([
        buy(ago(2), 1),
        buy(new Date(ago(2, 6).getTime() + 1), 1),
      ])
    ).toHaveLength(2);
  });

  it('sorts before folding, whatever order the rows arrive in', () => {
    expect(
      mergePurchases([buy(ago(1), 1), buy(ago(8), 4)]).map((p) => p.quantity)
    ).toEqual([4, 1]);
  });

  // Plan 0142, section 8.2: the fold answers where the purchase ended up, so a
  // shopper who started on the list page and finished through a basket
  // finished through the basket. The quantity rule asks that question of the
  // last purchase alone, which is why it is the newest row that wins.
  it('carries the basket of the newest folded row', () => {
    expect(
      mergePurchases([
        buy(ago(2), 1, 'b-old'),
        buy(ago(2, 1), 1),
        buy(ago(2, 2), 1, 'b-new'),
      ])
    ).toEqual([buy(ago(2), 3, 'b-new')]);
  });

  it('keeps each purchase’s own basket when nothing folds', () => {
    expect(
      mergePurchases([buy(ago(9), 1, 'b-1'), buy(ago(2), 1, 'b-2')]).map(
        (p) => p.basketId
      )
    ).toEqual(['b-1', 'b-2']);
  });
});

describe('the amount, in the unit the line has now (plan 0301)', () => {
  /** A purchase whose units count in the line's present unit, or do not. */
  const inUnit = (at: Date, quantity: number) => ({
    ...buy(at, quantity),
    inLineUnit: quantity,
  });
  const other = buy;

  it('sums the rows of the newest purchase', () => {
    const merged = mergePurchases([
      inUnit(ago(9), 7),
      inUnit(ago(2), 2),
      inUnit(ago(2, 1), 1),
    ]);

    expect(amountOf(merged, 'UNIT', 0)).toBe(3);
  });

  it.each([
    ['first', [other(ago(2), 2), inUnit(ago(2, 1), 500)]],
    ['last', [inUnit(ago(2), 500), other(ago(2, 1), 2)]],
  ])(
    'leaves out a row in another unit that came %s in the session',
    (_, rows) => {
      const merged = mergePurchases(rows);

      expect(merged).toHaveLength(1);
      expect(amountOf(merged, 'GRAM', 0)).toBe(500);
    }
  );

  it('passes over a newer purchase that holds no row in the unit', () => {
    const merged = mergePurchases([
      inUnit(ago(16), 250),
      inUnit(ago(9), 500),
      other(ago(2), 2),
    ]);

    expect(merged).toHaveLength(3);
    // A purchase in the unit wins over what the line asks for now.
    expect(amountOf(merged, 'GRAM', 900)).toBe(500);
  });

  it('is what the line asks for now when nothing was bought in its unit', () => {
    expect(amountOf(mergePurchases([other(ago(2), 2)]), 'GRAM', 500)).toBe(500);
  });

  it.each([
    ['UNIT', 1],
    ['GRAM', 25],
    ['MILLILITER', 25],
  ] as const)(
    'is the default of %s when nothing was bought in it and the line is at zero',
    (unit, amount) => {
      expect(amountOf(mergePurchases([other(ago(2), 700)]), unit, 0)).toBe(
        amount
      );
    }
  );

  it('is never below 1', () => {
    expect(amountOf(mergePurchases([inUnit(ago(2), 0)]), 'GRAM', 0)).toBe(1);
  });
});

describe('the period (section 3)', () => {
  it('refuses a history of one purchase', () => {
    expect(periodOf([ago(7)], now)).toBeNull();
  });

  it('takes the one gap of two purchases less than thirty days apart', () => {
    expect(periodOf([ago(14), ago(4)], now)).toEqual({
      periodDays: 10,
      windowDays: 3,
      elapsedDays: 4,
      overdueDays: -3,
      due: false,
    });
  });

  it('refuses two purchases from thirty days apart on, before any rounding', () => {
    expect(periodOf([ago(34), ago(4)], now)).toBeNull();
    expect(periodOf([ago(49), ago(4)], now)).toBeNull();
    // An hour under thirty days still counts, and rounds to thirty.
    expect(periodOf([ago(34, 1), ago(4)], now)?.periodDays).toBe(30);
  });

  it('counts two purchases after the fold, not two settlements', () => {
    expect(periodOf([ago(49), ago(4), ago(4, 1)], now)).toBeNull();
  });

  it('takes a median of thirty days and more from three purchases on', () => {
    expect(periodOf([ago(94), ago(49), ago(4)], now)?.periodDays).toBe(45);
  });

  it('takes the median gap, so gaps of 7, 7 and 30 give 7', () => {
    const period = periodOf([ago(44), ago(37), ago(30), ago(0)], now);

    expect(period?.periodDays).toBe(7);
  });

  it('takes the mean of the middle two gaps when there is an even number', () => {
    // Gaps of 2, 4, 6 and 8: the median is 5.
    const period = periodOf([ago(20), ago(18), ago(14), ago(8), ago(0)], now);

    expect(period?.periodDays).toBe(5);
  });

  it('never answers a period below one day', () => {
    const period = periodOf([ago(0, -30), ago(0, -15), ago(0)], now);

    expect(period?.periodDays).toBe(1);
  });

  it.each([
    [10, 3],
    [7, 2],
    [2, 1],
    [1, 0],
    [20, 5],
    [22, 5],
    [365, 5],
  ])('gives a period of %i a window of %i', (period, window) => {
    expect(windowOf(period)).toBe(window);
  });

  it('is not due at 4 elapsed days on a period of 7, and is due at 5', () => {
    const history = (elapsed: number) => [
      ago(elapsed + 14),
      ago(elapsed + 7),
      ago(elapsed),
    ];

    expect(periodOf(history(4), now)).toEqual({
      periodDays: 7,
      windowDays: 2,
      elapsedDays: 4,
      overdueDays: -1,
      due: false,
    });
    expect(periodOf(history(5), now)).toMatchObject({
      elapsedDays: 5,
      overdueDays: 0,
      due: true,
    });
  });

  it('counts elapsed time from the first settlement of the last purchase', () => {
    const period = periodOf([ago(20), ago(10), ago(6), ago(6, 3)], now);

    expect(period?.elapsedDays).toBe(6);
  });

  it('puts 23:30 and 00:30 seven days later seven days apart', () => {
    const late = new Date(now.getTime());
    late.setUTCHours(23, 30, 0, 0);
    const early = new Date(late.getTime() + 7 * DAY_MS + HOUR_MS);

    expect(daysBetween(late, early)).toBe(7);
    // And the same pair read as a period: one day's shift never adds a day.
    const period = periodOf(
      [new Date(late.getTime() - 7 * DAY_MS), late, early],
      early
    );
    expect(period?.periodDays).toBe(7);
  });
});

describe('the time of a line (plan 0301, section 2)', () => {
  /** Three purchases `gap` days apart, the last one `elapsed` days ago. */
  const history = (gap: number, elapsed: number) => [
    ago(elapsed + 2 * gap),
    ago(elapsed + gap),
    ago(elapsed),
  ];

  it('is due from the period less its window when no person chose the days', () => {
    expect(timingOf(history(10, 6), null, now)).toEqual({
      days: 10,
      chosen: false,
      elapsedDays: 6,
      overdueDays: -1,
      due: false,
      stopped: false,
    });
    expect(timingOf(history(10, 7), null, now)).toMatchObject({
      overdueDays: 0,
      due: true,
    });
  });

  it('is due at most five days early when the period is long', () => {
    expect(timingOf(history(40, 34), null, now)).toMatchObject({ due: false });
    expect(timingOf(history(40, 35), null, now)).toMatchObject({
      days: 40,
      overdueDays: 0,
      due: true,
    });
  });

  it.each([
    [14, 10],
    [30, 25],
    [90, 85],
    [365, 360],
  ])('is due with %i chosen days from day %i on', (days, from) => {
    expect(timingOf([ago(from - 1)], days, now)).toMatchObject({ due: false });
    expect(timingOf([ago(from)], days, now)).toMatchObject({
      days,
      overdueDays: 0,
      due: true,
    });
  });

  it('stops a calculated line past four times its period', () => {
    expect(timingOf(history(10, 40), null, now)).toMatchObject({
      due: true,
      stopped: false,
    });
    expect(timingOf(history(10, 41), null, now)).toMatchObject({
      due: false,
      stopped: true,
    });
  });

  it('never stops before thirty days, however short the period', () => {
    for (const elapsed of [9, 30]) {
      expect(timingOf(history(2, elapsed), null, now)).toMatchObject({
        days: 2,
        due: true,
        stopped: false,
      });
    }
    expect(timingOf(history(2, 31), null, now)).toMatchObject({
      due: false,
      stopped: true,
    });
  });

  it('goes by the chosen days from one purchase on, and never stops', () => {
    expect(timingOf([ago(9)], 14, now)).toMatchObject({ due: false });
    expect(timingOf([ago(10)], 14, now)).toEqual({
      days: 14,
      chosen: true,
      elapsedDays: 10,
      overdueDays: 0,
      due: true,
      stopped: false,
    });
    expect(timingOf([ago(400)], 14, now)).toMatchObject({
      due: true,
      stopped: false,
    });
  });

  it('lets the chosen days win over a calculated period', () => {
    expect(timingOf(history(7, 6), 30, now)).toMatchObject({
      days: 30,
      chosen: true,
      due: false,
    });
  });

  it('counts chosen days from the first settlement of the last purchase', () => {
    expect(timingOf([ago(6), ago(6, 3)], 14, now)?.elapsedDays).toBe(6);
  });

  it('goes by the gap of two close purchases', () => {
    expect(timingOf([ago(16), ago(6)], null, now)).toMatchObject({
      days: 10,
      chosen: false,
      due: false,
    });
    expect(timingOf([ago(17), ago(7)], null, now)).toMatchObject({
      days: 10,
      due: true,
    });
  });

  it('has none for two purchases far apart, nor for a line never bought', () => {
    expect(timingOf([ago(52), ago(7)], null, now)).toBeNull();
    expect(timingOf([], null, now)).toBeNull();
    expect(timingOf([], 14, now)).toBeNull();
  });
});
