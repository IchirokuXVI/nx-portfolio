import type { LineReminder } from '@portfolio/velista/models';
import { isRecord, numOr, positiveNum } from '../mapping/primitives';

/**
 * From `LineReminderView` (backend `0301`, section 4). Rule D4: from `unknown`.
 *
 * Nothing in it is required but the record: a number nobody can read is one the server
 * could not calculate, which every screen already has words for.
 */
export function toLineReminder(raw: unknown): LineReminder | null {
  if (!isRecord(raw)) {
    return null;
  }
  const since = numOr(raw['daysSinceBought'], -1);
  return {
    calculatedDays: whole(raw['calculatedDays']),
    calculatedAmount: whole(raw['calculatedAmount']),
    purchases: Math.max(0, Math.round(numOr(raw['purchases'], 0))),
    daysSinceBought: since < 0 ? null : Math.round(since),
    stopped: raw['stopped'] === true,
  };
}

/** A whole number of at least 1, or null. */
function whole(value: unknown): number | null {
  const number = positiveNum(value);
  return number === null ? null : Math.max(1, Math.round(number));
}
