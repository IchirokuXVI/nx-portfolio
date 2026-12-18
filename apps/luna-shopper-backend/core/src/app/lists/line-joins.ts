import type { ListLine } from '../entities/list-line.entity';

/**
 * Whether a write that asks for a line makes it join its list again (backend
 * plan 0296, target 3): its quantity goes from 0 or less to above 0.
 *
 * Only a write that **asks** calls this: the line update, a row step, an add
 * that lands on a line, a rename that merges, the basket's set ask and a
 * basket add onto a list. A buy that empties a line and the undo of a buy
 * never do, so an undone buy brings the line back to the place it had (the
 * owner, 2026-12-18).
 */
export function joinsList(before: number, after: number): boolean {
  return before <= 0 && after > 0;
}

/**
 * Sets {@link ListLine.joinedAt} to `now` when {@link joinsList} says the
 * write joins, and leaves it alone otherwise. The caller saves the line in the
 * same write as the quantity.
 */
export function markJoin(
  line: Pick<ListLine, 'joinedAt'>,
  before: number,
  after: number,
  now: Date
): void {
  if (joinsList(before, after)) {
    line.joinedAt = now;
  }
}

/**
 * The time each line of a batch of `count` created lines joins (backend plan
 * 0296, target 2): the line given at `index` joins at `now` plus
 * `count - 1 - index` milliseconds, so the first given line is newest and the
 * batch reads in the order it was given, above every line that was there.
 */
export function batchJoinedAt(now: Date, index: number, count: number): Date {
  return new Date(now.getTime() + (count - 1 - index));
}

/**
 * The order of a list's lines for a repository `find` (target 7): the order
 * `isAboveLine` in `line-merge.service.ts` compares by.
 */
export const LIST_LINE_ORDER = { joinedAt: 'DESC', id: 'DESC' } as const;
