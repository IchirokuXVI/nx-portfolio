import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A settlement records what the till charged (plan 0259, section 3.7).
 *
 * One column and one check on `line_settlements`, `paidFor`: the base units of
 * the row's `unit` that one `pricePaidCents` buys. What was spent is
 * `pricePaidCents × quantity / paidFor` everywhere, so a weighed line served
 * by packs records the price of the pack and the pack's size, and two 750 g
 * packs at 1,39 € read 2,78 € and not the 1,85 € a price per kilo gave.
 *
 * **The backfill keeps every spend at its value (M6).** `paidFor` is 1 for a
 * `UNIT` row and 1000 for the others, which is exactly the divisor of plan
 * 0246 M7 that the readers used until now. No row's money changes, so no
 * release task is needed.
 *
 * Plan 0259 also named a second column, `wanted`. It is not added: backend
 * plan 0274 already stores how much of a buy met the ask as `applied`, which
 * the settles write, the revert reads first for the units above the ask, and
 * the change of product copies (the reconciliation in the plan's PR).
 *
 * The column keeps its default of 1 that section 3.7 gives it. Every settle
 * writes it through `paidColumns`, which sets the unit's default when no price
 * was recorded, and a row with no price reads no money from it.
 *
 * `down` drops the check and the column and puts back the comment of plan
 * 0246. The readers then divide by the unit again, which is right for every
 * row except a weighed row served by packs.
 */
export class SettlementPaidFor1756004300000 implements MigrationInterface {
  name = 'SettlementPaidFor1756004300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "line_settlements"
        ADD COLUMN "paidFor" integer NOT NULL DEFAULT 1
    `);
    await queryRunner.query(`
      UPDATE "line_settlements" SET "paidFor" = 1000 WHERE "unit" <> 'UNIT'
    `);
    await queryRunner.query(`
      ALTER TABLE "line_settlements"
        ADD CONSTRAINT "ck_line_settlements_paid_for" CHECK ("paidFor" > 0)
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN "line_settlements"."paidFor" IS
        'Base units of "unit" that one "pricePaidCents" buys (plan 0259): 1 for a piece or pack, 1000 for a kilo or litre of a loose product, a pack''s size for a pack. Spent is pricePaidCents × quantity / paidFor.'
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN "line_settlements"."pricePaidCents" IS
        'The price of one, where "paidFor" says what one is (plan 0259). Never the row total.'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      COMMENT ON COLUMN "line_settlements"."pricePaidCents" IS
        'The price of one of "unit": one piece or pack, or one kilo or litre (plan 0246 M7). Never the row total.'
    `);
    await queryRunner.query(`
      ALTER TABLE "line_settlements"
        DROP CONSTRAINT "ck_line_settlements_paid_for"
    `);
    await queryRunner.query(`
      ALTER TABLE "line_settlements" DROP COLUMN "paidFor"
    `);
  }
}
