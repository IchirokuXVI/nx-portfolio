import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Which refresh row superseded which (plan 0292, section 3.3): one nullable
 * column on `refresh_tokens`.
 *
 * A reissue inside the grace revokes the successor that was never presented
 * and issues a new row in its place. `supersededById` on the revoked
 * successor names that new row. A later presentation of a row that has it is
 * the theft signal of the plan, and revokes the live head of its chain. Before
 * this column such a row read as revoked, the same as a row that a password
 * reset revoked.
 *
 * `ON DELETE SET NULL`, as `replacedById`, so a row that goes away (with its
 * user, by the existing cascade, or by the retention sweep) never blocks the
 * delete. The sweep of plan 0233 deletes tokens in bulk, and each delete then
 * looks up the rows that name the deleted one, so the column has the partial
 * index that `1773300000000-RetentionIndexes` gave `replacedById`. Not
 * `CONCURRENTLY`, for the reason that migration states.
 *
 * It only adds. No existing row changes, and every existing revoked row reads
 * as before. No release task: nothing that a person or a run wrote is read,
 * changed or deleted.
 */
export class RefreshTokenSupersededBy1773600000000 implements MigrationInterface {
  name = 'RefreshTokenSupersededBy1773600000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" ADD "supersededById" uuid`
    );
    await queryRunner.query(`
      ALTER TABLE "refresh_tokens" ADD CONSTRAINT "fk_refresh_tokens_superseded_by"
        FOREIGN KEY ("supersededById")
        REFERENCES "refresh_tokens" ("id") ON DELETE SET NULL
    `);
    await queryRunner.query(
      `CREATE INDEX "ix_refresh_tokens_superseded_by" ON "refresh_tokens" ("supersededById") WHERE "supersededById" IS NOT NULL`
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "ix_refresh_tokens_superseded_by"`);
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" DROP CONSTRAINT "fk_refresh_tokens_superseded_by"`
    );
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" DROP COLUMN "supersededById"`
    );
  }
}
