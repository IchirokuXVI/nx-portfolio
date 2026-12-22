import type { Line } from './domain';
import { foldName } from './line-name';

/** The most lines with the same name the line sheet offers to merge (velista `0221`). */
export const SAME_NAME_OFFER_MAX = 3;

/** The fields of a line the two answers below read. */
export type SameNameLine = Pick<
  Line,
  | 'id'
  | 'content'
  | 'unit'
  | 'approvalStatus'
  | 'joinedAt'
  | 'itemIds'
  | 'productGroupId'
  | 'categoryId'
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
 * refuses to merge (`line_unit_differs`). Left out too is a line put in another category
 * than this one (velista `0225`, D5): the categories say they are different things. A
 * line with no category is offered against any, and so is a line with a product, whose
 * stored category says nothing and is drawn nowhere. Two lines that only show the names
 * of their products do offer the merge (the owner's ruling of 2026-12-18, which reversed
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
        !categoriesDiffer(line, other) &&
        foldName(textOf(other)) === name
    )
    .sort(
      (a, b) =>
        a.joinedAt.getTime() - b.joinedAt.getTime() ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    )
    .slice(0, Math.max(0, max));
}

/** Whether both lines say a category and it is not the same one. */
function categoriesDiffer(line: SameNameLine, other: SameNameLine): boolean {
  const mine = saidCategory(line);
  const theirs = saidCategory(other);
  return mine !== null && theirs !== null && mine !== theirs;
}

/**
 * The category a line says it is in, or null. A stored one counts only on a line with
 * no product: the server keeps it through a product add, and the product then decides.
 */
function saidCategory(line: SameNameLine): string | null {
  return line.itemIds.length === 0 ? line.categoryId : null;
}

/** What a line is besides its name, as a rename compares two of them. */
export type RenameSide = Pick<
  Line,
  'itemIds' | 'productGroupId' | 'categoryId'
>;

/**
 * Whether a renamed line meets a line that holds its new name: core's `renameMeets`
 * (backend `0297`, D7; the owner, 2026-12-22), for the memory fakes and for
 * {@link nameTakenOnList}.
 *
 * Two lines with no product meet only when they store the same category, and none is
 * the same as none. With a product or a product group on either side the name decides
 * alone. The renamed line is given as the edit leaves it.
 */
export function renameMeets(renamed: RenameSide, holder: RenameSide): boolean {
  return (
    holdsProduct(renamed) ||
    holdsProduct(holder) ||
    renamed.categoryId === holder.categoryId
  );
}

function holdsProduct(side: RenameSide): boolean {
  return side.itemIds.length > 0 || side.productGroupId !== null;
}

/**
 * The server's fold of a stored name, `normalizeContent` in core's `line-content.ts`,
 * copied character for character: the decision about the flag below has to be the
 * server's own. Not {@link foldName}, which strips every combining mark and not only
 * the block U+0300 to U+036F.
 */
export function serverFold(content: string): string {
  return content
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Whether a rename of `lineId` to `name` lands on a name another line of the list
 * holds, exactly as the server counts it (velista `0221`; core's `findMergeTarget`):
 * the stored `content` of any other line but a rejected one, in any unit, folded as
 * the server folds it. A rename onto the line's own stored name looks for nothing, and
 * a line of another category does not count ({@link renameMeets}).
 *
 * Never the name a line is drawn with: a line that only shows its product's name
 * holds other words in `content`, and the server would not count it. This decides
 * the `allowSameName` flag, and a gateway one release older refuses that field, so
 * a flag the server did not need would lose the rename on that gateway. Which lines
 * the sheet *offers* to merge is {@link linesWithSameName}, by drawn name.
 */
export function nameTakenOnList<T extends SameNameLine>(
  lineId: string,
  name: string,
  lines: readonly T[]
): boolean {
  const wanted = serverFold(name);
  if (wanted === '') {
    return false;
  }
  const own = lines.find((line) => line.id === lineId);
  if (own !== undefined && serverFold(own.content) === wanted) {
    return false;
  }
  return lines.some(
    (other) =>
      other.id !== lineId &&
      other.approvalStatus !== 'REJECTED' &&
      serverFold(other.content) === wanted &&
      (own === undefined || renameMeets(own, other))
  );
}
