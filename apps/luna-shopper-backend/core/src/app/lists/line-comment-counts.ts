/**
 * How many comments each line has, in one query over `ix_comments_line` (plan
 * 0214, section 2; plan 0281).
 *
 * One reader for the lines read and the basket read, so the two cannot count
 * differently. A plain count is right because a comment is never deleted on
 * its own: it goes with its line, by the cascade.
 */
export const LINE_COMMENT_COUNTS_SQL = `
  SELECT c."lineId" AS "lineId", count(*)::int AS "count"
    FROM "line_comments" c
   WHERE c."lineId" = ANY($1::uuid[])
   GROUP BY 1
`;

/**
 * The comment count of each line that has any. A line with no comment has no
 * entry, and the caller's default of 0 is the answer for it. No query for no
 * lines.
 *
 * `query` is whatever the caller reads through: a data source, a repository or
 * a transaction's manager.
 */
export async function readLineCommentCounts(
  query: (sql: string, parameters: unknown[]) => Promise<unknown>,
  lineIds: readonly string[]
): Promise<Map<string, number>> {
  if (lineIds.length === 0) {
    return new Map();
  }
  const rows = (await query(LINE_COMMENT_COUNTS_SQL, [[...lineIds]])) as {
    lineId: string;
    count: number;
  }[];
  return new Map(rows.map((row) => [row.lineId, row.count]));
}
