import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Who asked for an amount is kept (backend plan 0294).
 *
 * Indexes and a table comment, nothing else. **It reads, deletes and changes no
 * row.** What keeps a row is the sweep's statement, which from this release on
 * deletes a change past the retention only when its `quantityAfter` is null.
 *
 * - `ix_list_line_changes_created` gives way to `ix_list_line_changes_sweep`,
 *   partial on that same condition. Without it the sweep's batch would walk past
 *   every kept row on each tick, and the kept rows only grow.
 * - `ix_list_line_changes_line` serves the changes of one line in order, the
 *   read of plan 0295.
 * - `ix_list_line_changes_merged_into` finds the lines merged into a line, a
 *   partial index because almost every row has no such line.
 *
 * Plain `CREATE INDEX`, not `CONCURRENTLY`: `core/src/migrate.ts` runs every
 * pending migration in one transaction, where `CONCURRENTLY` is refused, and
 * the table holds thirty days of changes at the moment this runs.
 *
 * `down` puts the full index back and drops the three. The rows the sweep kept
 * in between stay; the old statement deletes them on its next tick.
 */
export class LineChangesKept1756004700000 implements MigrationInterface {
  name = 'LineChangesKept1756004700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX "ix_list_line_changes_sweep"
        ON "list_line_changes" ("createdAt")
        WHERE "quantityAfter" IS NULL
    `);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "ix_list_line_changes_created"`
    );
    await queryRunner.query(`
      CREATE INDEX "ix_list_line_changes_line"
        ON "list_line_changes" ("lineId", "createdAt", "id")
    `);
    await queryRunner.query(`
      CREATE INDEX "ix_list_line_changes_merged_into"
        ON "list_line_changes" ("mergedIntoLineId")
        WHERE "mergedIntoLineId" IS NOT NULL
    `);
    await queryRunner.query(`
      COMMENT ON TABLE "list_line_changes" IS
        'One change to what a list asks for (plan 0138). Keyed by the list, so one row serves every basket that covers it. A row with no quantityAfter is swept after LIST_LINE_CHANGE_RETENTION; a row that set an amount is kept for as long as its list (plan 0294).'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      COMMENT ON TABLE "list_line_changes" IS
        'One change to what a list asks for (plan 0138). Keyed by the list, so one row serves every basket that covers it. Swept after LIST_LINE_CHANGE_RETENTION.'
    `);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "ix_list_line_changes_merged_into"`
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "ix_list_line_changes_line"`);
    await queryRunner.query(`
      CREATE INDEX "ix_list_line_changes_created"
        ON "list_line_changes" ("createdAt")
    `);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "ix_list_line_changes_sweep"`
    );
  }
}
