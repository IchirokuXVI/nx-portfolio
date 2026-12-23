import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A merge records what the line that stayed was before it (backend plan 0297,
 * D9, as the owner asked on 2026-12-23).
 *
 * Six nullable columns on `list_line_changes`. A `MERGED` row held the values
 * of the line that went and the values of the survivor after the merge, so the
 * row of a basket that the survivor left could not be told.
 *
 * `up` reads and writes no row, and nothing is filled in for an old merge: what
 * its survivor was is recorded nowhere. The marks read such a row as before.
 *
 * `down` drops the columns, which loses what they recorded and deletes no row.
 *
 * The timestamp is above `1756005000000`, which `LineChangeCategory` and
 * `LinePieceEstimate` of plan 0299 both have, so the order holds whichever of
 * the two plans is merged first.
 */
export class LineChangeSurvivor1756005100000 implements MigrationInterface {
  name = 'LineChangeSurvivor1756005100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "list_line_changes"
        ADD COLUMN "survivorContentBefore" character varying,
        ADD COLUMN "survivorQuantityBefore" integer,
        ADD COLUMN "survivorUnitBefore" "line_unit",
        ADD COLUMN "survivorApprovalBefore" character varying,
        ADD COLUMN "survivorCategoryIdBefore" uuid,
        ADD COLUMN "survivorHeldProductBefore" boolean
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN "list_line_changes"."survivorContentBefore" IS
        'On a MERGED row, the name of the line that stayed as it was just before the merge (backend plan 0297). Null on every other kind and on a merge written before this column.'
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN "list_line_changes"."survivorCategoryIdBefore" IS
        'The category the line that stayed stored just before the merge (backend plan 0297). Null is also no category; survivorContentBefore says if the merge recorded it. Opaque catalog id, no foreign key.'
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN "list_line_changes"."survivorHeldProductBefore" IS
        'Whether the line that stayed held a product just before the merge (backend plan 0297). It says if the line stood in the row of its name or in the row of a product.'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "list_line_changes"
        DROP COLUMN "survivorHeldProductBefore",
        DROP COLUMN "survivorCategoryIdBefore",
        DROP COLUMN "survivorApprovalBefore",
        DROP COLUMN "survivorUnitBefore",
        DROP COLUMN "survivorQuantityBefore",
        DROP COLUMN "survivorContentBefore"
    `);
  }
}
