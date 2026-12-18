import type { Line } from './domain';

/**
 * The order of a zone list's lines (velista `0223`, backend `0296`).
 *
 * The facts a line is ordered by, so a row view model that carries them sorts too.
 */
export type OrderedLine = Pick<Line, 'id' | 'approvalStatus' | 'joinedAt'>;

/**
 * The list order: rejected lines last, then the line that joined most recently first,
 * then `id`, descending, as the server breaks a tie (backend `0296`, target 6).
 *
 * The one comparison every reader of the list's order uses: the page, the store and
 * `LineMemory`. A rejected line stays on the list and goes quiet at the end, the
 * argument `0010` made for a rejected membership.
 */
export function compareLineOrder(a: OrderedLine, b: OrderedLine): number {
  const rejected =
    Number(a.approvalStatus === 'REJECTED') -
    Number(b.approvalStatus === 'REJECTED');
  if (rejected !== 0) {
    return rejected;
  }
  const joined = b.joinedAt.getTime() - a.joinedAt.getTime();
  if (joined !== 0) {
    return joined;
  }
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** The lines in list order, as a new array. */
export function inLineOrder<T extends OrderedLine>(
  lines: readonly T[]
): readonly T[] {
  return [...lines].sort(compareLineOrder);
}

/**
 * The time a line that joins now is given before the server answers (velista `0223`,
 * target 4): `now`, or one millisecond past the newest line already on the list when
 * that is later. A phone whose clock is behind the server's still draws the line
 * first. The server's answer replaces it.
 */
export function joinedNow(
  lines: readonly Pick<Line, 'joinedAt'>[],
  now: Date = new Date()
): Date {
  const newest = lines.reduce(
    (top, line) => Math.max(top, line.joinedAt.getTime()),
    Number.NEGATIVE_INFINITY
  );
  return new Date(Math.max(now.getTime(), newest + 1));
}

/**
 * Whether a change of quantity makes a line join its list: from 0 or less to above 0
 * (backend `0296`, target 3). Only a write that asks for the line calls it, never a
 * buy or the undo of one.
 */
export function joinsList(before: number, after: number): boolean {
  return before <= 0 && after > 0;
}
