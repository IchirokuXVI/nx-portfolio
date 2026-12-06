import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A rejected request keeps its row (backend plan 0286, section 5).
 *
 * One value, `REJECTED`, added to the enum type `membership_status`. Nothing
 * else: no row is written, and no statement of this migration names the new
 * value, because Postgres refuses a value added by `ALTER TYPE ... ADD VALUE`
 * until its transaction commits. The rows that carry it are written by
 * `MembershipService.reject` from the next rejection on. A request rejected
 * before this release has no row, and stays that way.
 *
 * `down` cannot drop one value from an enum type, so it rebuilds the type
 * without it. A `REJECTED` row is deleted first, which is what a rejection did
 * before this plan, and the column is moved onto the rebuilt type with its
 * default and its partial index on `PENDING` put back.
 */
export class MembershipRejected1756004400000 implements MigrationInterface {
  name = 'MembershipRejected1756004400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "membership_status" ADD VALUE IF NOT EXISTS 'REJECTED'`
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "zone_memberships" WHERE "status" = 'REJECTED'`
    );
    // The partial index names a value of the type in its predicate, so it
    // cannot move with the column and is built again on the new type.
    await queryRunner.query(`DROP INDEX "ix_memberships_zone_pending_created"`);
    await queryRunner.query(
      `ALTER TYPE "membership_status" RENAME TO "membership_status_old"`
    );
    await queryRunner.query(
      `CREATE TYPE "membership_status" AS ENUM ('PENDING', 'APPROVED', 'KICKED', 'BANNED')`
    );
    await queryRunner.query(`
      ALTER TABLE "zone_memberships"
        ALTER COLUMN "status" DROP DEFAULT,
        ALTER COLUMN "status" TYPE "membership_status"
          USING "status"::text::"membership_status",
        ALTER COLUMN "status" SET DEFAULT 'PENDING'
    `);
    await queryRunner.query(`DROP TYPE "membership_status_old"`);
    await queryRunner.query(
      `CREATE INDEX "ix_memberships_zone_pending_created" ON "zone_memberships" ("zoneId", "createdAt", "id") WHERE "status" = 'PENDING'`
    );
  }
}
