import {
  LINE_QUANTITY_MAX,
  LINE_REMINDER_DAYS_MAX,
  LINE_REMINDER_DAYS_MIN,
  type LineReminder,
} from '@portfolio/luna-shopper/contracts';
import { ValidationException } from '@portfolio/luna-shopper/platform';

/** The three columns of a reminder (plan 0301), as an entity has them. */
export interface LineReminderColumns {
  remindEnabled?: boolean;
  remindDays?: number | null;
  remindAmount?: number | null;
}

/** The reminder three columns hold. The defaults are the columns' own. */
export function lineReminderOf(columns: LineReminderColumns): LineReminder {
  return {
    enabled: columns.remindEnabled ?? true,
    days: columns.remindDays ?? null,
    amount: columns.remindAmount ?? null,
  };
}

/** Whether a chosen value is null or a whole number inside its bounds. */
function chosenWithin(
  value: number | null | undefined,
  min: number,
  max: number
): boolean {
  return (
    value === undefined ||
    value === null ||
    (Number.isInteger(value) && value >= min && value <= max)
  );
}

/**
 * Refuse a reminder out of bounds. Checked here because the gateway is one
 * caller of core and not a wall.
 */
function assertReminder(reminder: Partial<LineReminder>): void {
  const refuse = (message: string, field: string): never => {
    throw new ValidationException(message, { messageArgs: { field } });
  };
  // `typeof null` is an object too, and a null reminder states nothing.
  if (typeof reminder !== 'object' || reminder === null) {
    refuse('reminder must be an object', 'reminder');
  }
  if (reminder.enabled !== undefined && typeof reminder.enabled !== 'boolean') {
    refuse('reminder.enabled must be true or false', 'reminder.enabled');
  }
  if (
    !chosenWithin(reminder.days, LINE_REMINDER_DAYS_MIN, LINE_REMINDER_DAYS_MAX)
  ) {
    refuse(
      `reminder.days must be a whole number from ${LINE_REMINDER_DAYS_MIN} to ${LINE_REMINDER_DAYS_MAX}, or null`,
      'reminder.days'
    );
  }
  if (!chosenWithin(reminder.amount, 1, LINE_QUANTITY_MAX)) {
    refuse(
      `reminder.amount must be a whole number from 1 to ${LINE_QUANTITY_MAX}, or null`,
      'reminder.amount'
    );
  }
}

/**
 * Write the reminder an edit leaves onto the line object (plan 0301, section
 * 1). It saves nothing, and an absent key leaves its value alone.
 *
 * `unitMoved` clears the chosen amount, which counted in the unit before (F6).
 * It is asked first, so an amount stated with the new unit counts in that unit
 * and stays.
 */
export function applyLineReminder(
  line: LineReminderColumns,
  reminder: Partial<LineReminder> | undefined,
  unitMoved: boolean
): void {
  if (reminder !== undefined) {
    assertReminder(reminder);
  }
  if (unitMoved) {
    line.remindAmount = null;
  }
  if (reminder?.enabled !== undefined) {
    line.remindEnabled = reminder.enabled;
  }
  if (reminder?.days !== undefined) {
    line.remindDays = reminder.days;
  }
  if (reminder?.amount !== undefined) {
    line.remindAmount = reminder.amount;
  }
}
