import {
  DUE_LINE_REASONS,
  type DueLine,
  type DueLineReason,
} from '@portfolio/velista/models';
import { isRecord, mapArray, nullableNum, str } from '../mapping/primitives';

/**
 * From `LineSuggestionView` (backend `0123`, amended by `0301`). Rule D4: from
 * `unknown`.
 *
 * ## What is required
 *
 * The line id, because a due line draws nothing of its own and is joined to a line on
 * it. A reason this build knows and its period, because the row's one sentence is made
 * of them, and a suggestion without a reason is one nobody asked for. A server from
 * before `0301` can still send its second reason, which this build no longer says, so
 * that row is dropped.
 *
 * `quantity` below 1 reads as 1, the server's own floor, because an add of nothing
 * is not an add.
 */
export function toDueLine(raw: unknown): DueLine | null {
  if (!isRecord(raw)) {
    return null;
  }

  const lineId = str(raw['lineId']);
  const reason = reasonOf(raw['reason']);
  const periodDays = positive(raw['periodDays']);
  if (
    lineId === null ||
    lineId === '' ||
    reason === null ||
    periodDays === null
  ) {
    return null;
  }

  return {
    lineId,
    reason,
    periodDays,
    chosen: raw['chosen'] === true,
    daysSinceBought: Math.max(
      0,
      Math.round(nullableNum(raw['daysSinceBought']) ?? 0)
    ),
    quantity: Math.max(1, Math.round(nullableNum(raw['quantity']) ?? 1)),
  };
}

/** From `{ items }`. A malformed row is dropped, not the answer. */
export function toDueLines(raw: unknown): readonly DueLine[] {
  return isRecord(raw) ? mapArray(raw['items'], toDueLine) : [];
}

function reasonOf(value: unknown): DueLineReason | null {
  return DUE_LINE_REASONS.find((known) => known === value) ?? null;
}

/** A whole number of at least 1, or null. */
function positive(value: unknown): number | null {
  const number = nullableNum(value);
  return number === null || number < 1 ? null : Math.round(number);
}
