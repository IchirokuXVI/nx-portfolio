import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A category edit is a change of a line (backend plan 0297, D3, as the owner
 * changed it on 2026-12-22).
 *
 * Two nullable columns on `list_line_changes`, the category before and after,
 * and one more kind, `CATEGORY_CHANGED`. The kind is a `varchar` under a check
 * constraint and not a Postgres enum, so the check is replaced, as plan 0203
 * replaced it, and the single transaction of `migrate.ts` is no obstacle.
 *
 * `up` reads and writes no row. Every existing row has neither side, which is
 * the honest value: no write before this one recorded a category.
 *
 * `down` **deletes the rows of the new kind**, because the old check refuses
 * them, and drops both columns. The categories themselves are on `list_lines`
 * and stay.
 */
export class LineChangeCategory1756005000000 implements MigrationInterface {
  name = 'LineChangeCategory1756005000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "list_line_changes"
        ADD COLUMN "categoryIdBefore" uuid,
        ADD COLUMN "categoryIdAfter" uuid
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN "list_line_changes"."categoryIdBefore" IS
        'The root category of the catalog the line stored before (backend plan 0297). Null is also no category. Opaque catalog id, no foreign key.'
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN "list_line_changes"."categoryIdAfter" IS
        'The root category of the catalog the line stored after (backend plan 0297). Null is also no category. Opaque catalog id, no foreign key.'
    `);
    await queryRunner.query(`
      ALTER TABLE "list_line_changes"
        DROP CONSTRAINT "ck_list_line_changes_kind"
    `);
    await queryRunner.query(`
      ALTER TABLE "list_line_changes"
        ADD CONSTRAINT "ck_list_line_changes_kind" CHECK (
          "kind" IN (
            'ADDED','QUANTITY_CHANGED','RENAMED','MERGED','DELETED','APPROVAL_CHANGED',
            'BOUGHT','BUY_REVERTED','CATEGORY_CHANGED'
          )
        )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM "list_line_changes" WHERE "kind" = 'CATEGORY_CHANGED'
    `);
    await queryRunner.query(`
      ALTER TABLE "list_line_changes"
        DROP CONSTRAINT "ck_list_line_changes_kind"
    `);
    await queryRunner.query(`
      ALTER TABLE "list_line_changes"
        ADD CONSTRAINT "ck_list_line_changes_kind" CHECK (
          "kind" IN (
            'ADDED','QUANTITY_CHANGED','RENAMED','MERGED','DELETED','APPROVAL_CHANGED',
            'BOUGHT','BUY_REVERTED'
          )
        )
    `);
    await queryRunner.query(`
      ALTER TABLE "list_line_changes"
        DROP COLUMN "categoryIdAfter",
        DROP COLUMN "categoryIdBefore"
    `);
  }
}
