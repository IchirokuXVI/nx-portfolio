import type { LineUnit } from './line-unit';

/**
 * Every how long a list remembers a line, and with how much (velista `0231`, backend
 * `0301`).
 *
 * Two halves that never mix. {@link LineReminderSetting} is what a person chose, and it
 * is on the line, shared by everybody on the list. {@link LineReminder} is what the
 * server calculated from the purchases, and it is a read of its own.
 */

/** What a person chose for a line. A null value is the server's to calculate. */
export interface LineReminderSetting {
  /** False is "never": the list does not suggest the line. */
  readonly enabled: boolean;
  /** Every how many days, or null for automatic. */
  readonly days: number | null;
  /** With how much, in the line's unit, or null for automatic. */
  readonly amount: number | null;
}

/** A write of the setting: a key that is absent is left as it is. */
export type LineReminderChange = Partial<LineReminderSetting>;

/** A line nobody chose anything for, and every line of a server without the field. */
export const AUTOMATIC_REMINDER: LineReminderSetting = {
  enabled: true,
  days: null,
  amount: null,
};

/** What the server calculated for one line. */
export interface LineReminder {
  /** The days between purchases, or null with too few of them. */
  readonly calculatedDays: number | null;
  /** What a suggestion comes with, in the line's unit, or null when never bought. */
  readonly calculatedAmount: number | null;
  readonly purchases: number;
  /** Whole days since the last purchase, or null when never bought. */
  readonly daysSinceBought: number | null;
  /** The line is automatic and went unbought for too long, so it is not suggested. */
  readonly stopped: boolean;
}

/** The fewest and the most days a person can choose. */
export const REMINDER_DAYS_MIN = 1;
export const REMINDER_DAYS_MAX = 365;

/** What the first press on a time nobody can calculate gives. */
export const REMINDER_DAYS_FIRST = 7;

/**
 * The setting as the server leaves it after an edit of the line (backend `0301`): the
 * keys the edit names, over what the line has. A change of unit drops the amount,
 * which counted in the old one.
 */
export function reminderAfter(
  line: { readonly reminder?: LineReminderSetting; readonly unit?: LineUnit },
  changes: {
    readonly reminder?: LineReminderChange;
    readonly quantity?: number;
    readonly unit?: LineUnit;
  }
): LineReminderSetting {
  const turned =
    changes.quantity !== undefined &&
    changes.unit !== undefined &&
    changes.unit !== line.unit;
  return {
    ...AUTOMATIC_REMINDER,
    ...line.reminder,
    ...(turned ? { amount: null } : {}),
    ...changes.reminder,
  };
}

/** Whether two settings say the same. */
export function sameReminder(
  a: LineReminderSetting | undefined,
  b: LineReminderSetting | undefined
): boolean {
  const left = { ...AUTOMATIC_REMINDER, ...a };
  const right = { ...AUTOMATIC_REMINDER, ...b };
  return (
    left.enabled === right.enabled &&
    left.days === right.days &&
    left.amount === right.amount
  );
}

/** Words as a translation key and its arguments. */
export interface ReminderWords {
  readonly key: string;
  readonly args: Readonly<Record<string, string | number>>;
}

/** The row "Remind every" of the line sheet and the line page. */
export interface LineReminderRowVm {
  /** The time, "Never", "Choose", or null while it cannot be said. */
  readonly value: ReminderWords | null;
  /** The amount after the time, already formatted with its unit, or null. */
  readonly amount: string | null;
  /** The small sentence under it, or null. */
  readonly detail: ReminderWords | null;
}
