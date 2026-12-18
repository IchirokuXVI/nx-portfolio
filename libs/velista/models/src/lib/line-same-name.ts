import type { Line } from './domain';
import { foldName } from './line-name';

/** The most lines with the same name the line sheet offers to merge (velista `0221`). */
export const SAME_NAME_OFFER_MAX = 3;

/** The fields of a line the two answers below read. */
export type SameNameLine = Pick<
  Line,
  'id' | 'content' | 'unit' | 'approvalStatus' | 'joinedAt'
>;

/**
 * The other lines of a list that a line sheet offers to merge with (velista `0221`,
 * target 13 and 14), the earliest first and {@link SAME_NAME_OFFER_MAX} at most.
 *
 * Worked out from the lines the store holds and nothing else (decision D2), so the
 * offer follows a rename, an add or a delete of *another* line with no request.
 *
 * The names are compared as the app draws them, `textOf` (which is `lineName().text`),
 * folded with {@link foldName}: case, accents and spaces do not count. Left out are the
 * line itself, a rejected line, and a line that counts in another unit, which the server
 * refuses to merge (`line_unit_differs`). Two lines that only show the names of their
 * products do offer the merge (the owner's ruling of 2026-12-18, which reversed
 * decision D4 of the plan).
 */
export function linesWithSameName<T extends SameNameLine>(
  line: T,
  lines: readonly T[],
  textOf: (line: T) => string,
  max: number = SAME_NAME_OFFER_MAX
): readonly T[] {
  const name = foldName(textOf(line));
  if (name === '') {
    return [];
  }
  return lines
    .filter(
      (other) =>
        other.id !== line.id &&
        other.approvalStatus !== 'REJECTED' &&
        other.unit === line.unit &&
        foldName(textOf(other)) === name
    )
    .sort(
      (a, b) =>
        a.joinedAt.getTime() - b.joinedAt.getTime() ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    )
    .slice(0, Math.max(0, max));
}

/**
 * Whether a rename of `lineId` to `name` lands on a name another line of the list
 * holds, as the server counts it (velista `0221`): any line but a rejected one, in any
 * unit, whose stored `content` or drawn name folds to the same words.
 *
 * Asked before a rename is sent, so that `allowSameName` goes out only when it is
 * needed. A gateway one release older refuses that field, and an ordinary rename then
 * never carries it.
 */
export function nameTakenOnList<T extends SameNameLine>(
  lineId: string,
  name: string,
  lines: readonly T[],
  textOf: (line: T) => string
): boolean {
  const wanted = foldName(name);
  if (wanted === '') {
    return false;
  }
  return lines.some(
    (other) =>
      other.id !== lineId &&
      other.approvalStatus !== 'REJECTED' &&
      (foldName(other.content) === wanted || foldName(textOf(other)) === wanted)
  );
}
