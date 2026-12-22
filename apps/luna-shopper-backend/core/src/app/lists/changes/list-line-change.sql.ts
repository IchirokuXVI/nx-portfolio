/**
 * The one statement the retention sweep runs (plan 0138, section 10, and plan
 * 0294).
 *
 * Raw SQL rather than a query builder, for the reason every other statement in
 * core is raw: every camelCase column is quoted by hand, because TypeORM does not
 * rewrite `alias.property` inside a raw expression, and an unquoted `"createdAt"`
 * reaches Postgres as `createdat` and fails at runtime where no mocked repository
 * could catch it.
 *
 * `$1` is the retention in milliseconds and `$2` the batch size.
 *
 * ## A row that set an amount is kept (plan 0294)
 *
 * Only a row with no `quantityAfter` is deleted: `DELETED`, `APPROVAL_CHANGED`,
 * `CATEGORY_CHANGED` and a `RENAMED` that moved no amount. A row that set or moved the amount of a
 * line (`ADDED`, `QUANTITY_CHANGED`, a `RENAMED` with an amount, `MERGED`,
 * `BOUGHT`, `BUY_REVERTED`) is kept with no end date, because it is the only
 * record of who asked for an amount and when. An increase and a decrease are
 * kept alike.
 *
 * A kept row is kept **whole**. Its name pair is the text of a line of the
 * same list, so nothing in it is cleared when the sweep passes it.
 *
 * No basket read trusts this statement: each filters on the retention itself,
 * so a kept row is shown in no basket.
 *
 * The inner `SELECT` is what makes the batch a batch: a bare `DELETE ... LIMIT`
 * is not valid Postgres. The inner `SELECT` finds the batch through
 * `ix_list_line_changes_sweep`, and the outer `DELETE` reaches those ids through
 * the primary key. The index is partial on the same `"quantityAfter" IS
 * NULL`, so the batch never walks past the kept rows, however many years of
 * them the table holds. `ORDER BY "createdAt"` takes the oldest first, so a
 * backlog drains in the order it was written rather than leaving the same old
 * rows at the back for ever.
 *
 * The cutoff is `now()`, the **database's** clock. An application server that
 * computed it would decide what is still readable, which is the one thing a
 * background task must not do here.
 */
export const DELETE_STALE_CHANGES_SQL = `
  DELETE FROM "list_line_changes"
  WHERE id IN (
    SELECT c.id
    FROM "list_line_changes" c
    WHERE c."createdAt" < now() - ($1::double precision * interval '1 millisecond')
      AND c."quantityAfter" IS NULL
    ORDER BY c."createdAt"
    LIMIT $2
  )
  RETURNING "id"
`;
