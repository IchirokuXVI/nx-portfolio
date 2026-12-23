import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A line can say what one piece of it weighs or holds (plan 0299, section 3.1).
 *
 * Two nullable columns on `list_lines`, the amount and its unit, and one check
 * that they are null together, that the amount is at least 1 and that the unit
 * is a weight or a volume. Every existing row gets null, which is the honest
 * answer: nobody was asked. No row is rewritten, and the enum type is the one
 * plan 0246 made.
 *
 * `down` drops the check and the two columns, which loses every estimate.
 */
export class LinePieceEstimate1756005200000 implements MigrationInterface {
  name = 'LinePieceEstimate1756005200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "list_lines" ADD COLUMN "pieceEstimate" integer NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "list_lines" ADD COLUMN "pieceEstimateUnit" "line_unit" NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "list_lines" ADD CONSTRAINT "CHK_list_lines_piece_estimate" CHECK (
        ("pieceEstimate" IS NULL AND "pieceEstimateUnit" IS NULL)
        OR (
          "pieceEstimate" IS NOT NULL AND "pieceEstimateUnit" IS NOT NULL
          AND "pieceEstimate" >= 1
          AND "pieceEstimateUnit" IN ('GRAM', 'MILLILITER')
        )
      )
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN "list_lines"."pieceEstimate" IS
        'What one piece weighs or holds, as the shopper estimates it, in "pieceEstimateUnit" (plan 0299). Read only where the catalog has no conversion.'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "list_lines" DROP CONSTRAINT "CHK_list_lines_piece_estimate"
    `);
    await queryRunner.query(`
      ALTER TABLE "list_lines"
        DROP COLUMN "pieceEstimateUnit",
        DROP COLUMN "pieceEstimate"
    `);
  }
}
