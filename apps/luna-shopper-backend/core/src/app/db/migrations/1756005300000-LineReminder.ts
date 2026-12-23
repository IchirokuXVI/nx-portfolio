import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * What a person chose about being reminded of a line (plan 0301, section 1).
 *
 * Three columns on `list_lines`: the switch, the chosen days and the chosen
 * amount. Every existing row is switched on with both values null, which is
 * automatic, so no row is rewritten and nothing is filled. There is no index:
 * `ix_lines_list_quantity` has narrowed to the list before the switch is asked.
 *
 * `down` drops the three columns, which loses every choice.
 */
export class LineReminder1756005300000 implements MigrationInterface {
  name = 'LineReminder1756005300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "list_lines"
        ADD COLUMN "remindEnabled" boolean NOT NULL DEFAULT true,
        ADD COLUMN "remindDays" integer NULL,
        ADD COLUMN "remindAmount" integer NULL
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN "list_lines"."remindDays" IS
        'The days a person chose between two suggestions of the line, or null for the calculated ones (plan 0301).'
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN "list_lines"."remindAmount" IS
        'The amount a person chose for a suggestion of the line, in "unit", or null for the calculated one (plan 0301).'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "list_lines"
        DROP COLUMN "remindAmount",
        DROP COLUMN "remindDays",
        DROP COLUMN "remindEnabled"
    `);
  }
}
