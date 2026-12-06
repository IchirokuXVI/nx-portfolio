import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * When an account was last used (plan 0290): one nullable column on `users`.
 *
 * The orphan reaper judges a guest by it, and by `createdAt` while it is null,
 * so every existing row keeps the rule it had until its next sign in or
 * refresh.
 *
 * It only adds. No release task: nothing a person or a run wrote is read,
 * changed or deleted.
 */
export class UserLastSeen1773500000000 implements MigrationInterface {
  name = 'UserLastSeen1773500000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN "lastSeenAt" timestamptz`
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "lastSeenAt"`);
  }
}
