import { randomInt } from 'node:crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The join code goes (backend plan 0289).
 *
 * A person joins a group only through an invite link since this plan, so
 * `zones."joinCode"` and its unique constraint `uq_zones_join_code` are
 * dropped. The column held nothing a person wrote by hand, so this is a
 * migration and not a release task.
 *
 * `down` adds the column back and fills it with a fresh code for every zone,
 * then puts back `NOT NULL` and the unique constraint. The codes are new: the
 * old ones are gone with the column, and a link sent with one stays dead. They
 * are made here rather than imported, because the code that made them before
 * is deleted by the same plan. The alphabet and the length are the ones it used.
 */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;

function freshCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += ALPHABET[randomInt(ALPHABET.length)];
  }
  return code;
}

export class JoinCodeGoes1756004600000 implements MigrationInterface {
  name = 'JoinCodeGoes1756004600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "zones" DROP CONSTRAINT IF EXISTS "uq_zones_join_code"`
    );
    await queryRunner.query(`ALTER TABLE "zones" DROP COLUMN "joinCode"`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "zones" ADD COLUMN "joinCode" varchar`
    );
    const zones = (await queryRunner.query(`SELECT "id" FROM "zones"`)) as {
      id: string;
    }[];
    // One set, so two zones never draw the same code and the constraint
    // below cannot refuse the fill.
    const taken = new Set<string>();
    for (const { id } of zones) {
      let code = freshCode();
      while (taken.has(code)) {
        code = freshCode();
      }
      taken.add(code);
      await queryRunner.query(
        `UPDATE "zones" SET "joinCode" = $1 WHERE "id" = $2`,
        [code, id]
      );
    }
    await queryRunner.query(
      `ALTER TABLE "zones" ALTER COLUMN "joinCode" SET NOT NULL`
    );
    await queryRunner.query(
      `ALTER TABLE "zones" ADD CONSTRAINT "uq_zones_join_code" UNIQUE ("joinCode")`
    );
  }
}
