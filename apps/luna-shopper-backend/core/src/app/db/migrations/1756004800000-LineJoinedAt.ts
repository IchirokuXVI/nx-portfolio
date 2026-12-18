import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A line records when it last joined its list (backend plan 0296, targets 1
 * and 10).
 *
 * `up` adds `list_lines."joinedAt"`, `timestamptz(3)`, fills every row from its
 * own `createdAt` truncated to milliseconds, then sets `NOT NULL` and the
 * default. Every existing list thus reads newest line first. The hand order
 * that lists had before velista `0189` is not kept (the owner, 2026-12-18), and
 * the history of when a line last went from 0 to more is kept for only 30 days,
 * so it cannot order an older list (D6).
 *
 * The fill is truncated rather than rounded, so a line never reads as joined
 * after the moment it was created.
 *
 * One index serves the list's order and its cursor: `("listId", "joinedAt"
 * DESC, id DESC)`.
 *
 * It reads no other table and names no enum value, so it may share the one
 * transaction with every migration before it.
 *
 * `down` drops the index and the column. `position` was never touched, so the
 * order of a bundle older than velista `0223` is the same after it.
 */
export class LineJoinedAt1756004800000 implements MigrationInterface {
  name = 'LineJoinedAt1756004800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "list_lines" ADD COLUMN "joinedAt" timestamptz(3)`
    );
    await queryRunner.query(
      `UPDATE "list_lines" SET "joinedAt" = date_trunc('milliseconds', "createdAt")`
    );
    await queryRunner.query(
      `ALTER TABLE "list_lines" ALTER COLUMN "joinedAt" SET NOT NULL`
    );
    await queryRunner.query(
      `ALTER TABLE "list_lines" ALTER COLUMN "joinedAt" SET DEFAULT now()`
    );
    await queryRunner.query(
      `CREATE INDEX "ix_lines_list_joined" ON "list_lines" ("listId", "joinedAt" DESC, "id" DESC)`
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "ix_lines_list_joined"`);
    await queryRunner.query(`ALTER TABLE "list_lines" DROP COLUMN "joinedAt"`);
  }
}
