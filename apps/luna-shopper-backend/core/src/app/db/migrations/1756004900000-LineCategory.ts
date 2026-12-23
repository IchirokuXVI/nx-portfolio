import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A line carries the id of a root category of the catalog (backend plan 0297,
 * target 1).
 *
 * One nullable column on `list_lines` and nothing else. **Every existing row is
 * null**, which is the honest value: nobody chose a category for a line before
 * this plan. There is thus no backfill, and the migration reads and writes no
 * row.
 *
 * No foreign key. A category is a catalog row and catalog is another database,
 * exactly as `"preferredSupermarketId"` names a row with none. The catalog can
 * delete a category that no product uses, and the stored id then stays.
 *
 * No index, because nothing reads lines by category.
 *
 * It adds no enum and extends none, so the single transaction `migrate.ts` runs
 * everything in is no obstacle.
 *
 * `down` drops the column, which loses every category that a person chose.
 */
export class LineCategory1756004900000 implements MigrationInterface {
  name = 'LineCategory1756004900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "list_lines" ADD COLUMN "categoryId" uuid
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "list_lines"."categoryId" IS
        'The id of a root category of the catalog, or null (backend plan 0297). Core never reads the catalog: the gateway checks the id before the write, and the category can be deleted later. It has an effect only on a line with no product. Opaque catalog id, no foreign key.'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "list_lines" DROP COLUMN "categoryId"
    `);
  }
}
