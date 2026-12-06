import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A group has invite links (backend plan 0287, sections 1 to 3).
 *
 * Two new tables, one new enum type, and one nullable column with a foreign
 * key on `zone_memberships`. It reads and writes no existing row.
 *
 * ## It names no value of `membership_status`
 *
 * `migrate.ts` runs every pending migration in one transaction, and backend
 * plan 0286 adds `REJECTED` to `membership_status` with `ALTER TYPE ... ADD
 * VALUE`, which Postgres refuses to use before that transaction commits. Both
 * may ship in one release, so no statement here names a value of that type.
 * The use outcome is a type of its own, created here, and a type created in a
 * transaction may be used in it.
 *
 * ## The checks are the plan's rules
 *
 * `ttlSeconds` and `expiresAt` are both null or both set, so a link with no end
 * cannot carry a stale end. Every count is positive or zero. Whether a link
 * works is not a column: it is read on the database clock by every read.
 *
 * `down` drops both tables, the type and the column, which loses every link
 * and every use. A join code still works without them until backend plan 0289.
 */
export class ZoneInviteLinks1756004500000 implements MigrationInterface {
  name = 'ZoneInviteLinks1756004500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "zone_invite_links" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "zoneId" uuid NOT NULL,
        "token" varchar(64) NOT NULL,
        "createdByUserId" uuid NOT NULL,
        "createdByUsername" varchar NOT NULL,
        "ttlSeconds" integer NULL,
        "expiresAt" timestamptz NULL,
        "maxUses" integer NULL,
        "useCount" integer NOT NULL DEFAULT 0,
        "requiresApproval" boolean NOT NULL DEFAULT false,
        "revokedAt" timestamptz NULL,
        "revokedByUserId" uuid NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_zone_invite_links" PRIMARY KEY ("id"),
        CONSTRAINT "fk_zone_invite_links_zone" FOREIGN KEY ("zoneId")
          REFERENCES "zones" ("id") ON DELETE CASCADE,
        CONSTRAINT "ck_zone_invite_links_end" CHECK (
          ("ttlSeconds" IS NULL) = ("expiresAt" IS NULL)
        ),
        CONSTRAINT "ck_zone_invite_links_ttl" CHECK (
          "ttlSeconds" IS NULL OR "ttlSeconds" > 0
        ),
        CONSTRAINT "ck_zone_invite_links_max_uses" CHECK (
          "maxUses" IS NULL OR "maxUses" > 0
        ),
        CONSTRAINT "ck_zone_invite_links_use_count" CHECK ("useCount" >= 0)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "uq_zone_invite_links_token"
        ON "zone_invite_links" ("token")
    `);
    // The caller's newest link of a group, which every create reads.
    await queryRunner.query(`
      CREATE INDEX "ix_zone_invite_links_zone_maker"
        ON "zone_invite_links" ("zoneId", "createdByUserId", "createdAt")
    `);
    // The history of a group, newest first, and the cascade from the zone.
    await queryRunner.query(`
      CREATE INDEX "ix_zone_invite_links_zone_created"
        ON "zone_invite_links" ("zoneId", "createdAt")
    `);
    await queryRunner.query(`
      COMMENT ON TABLE "zone_invite_links" IS
        'Invite links of a group (backend plan 0287). The token is stored plain because the admin copies it again. A link works while revokedAt is null, expiresAt is null or after now(), and maxUses is null or above useCount, always on the database clock.'
    `);

    await queryRunner.query(`
      CREATE TYPE "zone_invite_link_use_outcome" AS ENUM
        ('WAITING', 'JOINED', 'REJECTED', 'KICKED', 'BANNED', 'LEFT')
    `);
    await queryRunner.query(`
      CREATE TABLE "zone_invite_link_uses" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "linkId" uuid NOT NULL,
        "zoneId" uuid NOT NULL,
        "userId" uuid NOT NULL,
        "username" varchar NOT NULL,
        "usedAt" timestamptz NOT NULL DEFAULT now(),
        "joinedAt" timestamptz NULL,
        "outcome" "zone_invite_link_use_outcome" NOT NULL,
        CONSTRAINT "pk_zone_invite_link_uses" PRIMARY KEY ("id"),
        CONSTRAINT "fk_zone_invite_link_uses_link" FOREIGN KEY ("linkId")
          REFERENCES "zone_invite_links" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "uq_zone_invite_link_uses_link_user"
        ON "zone_invite_link_uses" ("linkId", "userId")
    `);
    // A person's uses in one group, which backend plan 0288 updates when their
    // membership moves.
    await queryRunner.query(`
      CREATE INDEX "ix_zone_invite_link_uses_zone_user"
        ON "zone_invite_link_uses" ("zoneId", "userId")
    `);
    await queryRunner.query(`
      COMMENT ON TABLE "zone_invite_link_uses" IS
        'One person who used one invite link (backend plan 0287, section 2), written by backend plan 0288. username is their name at that moment; joinedAt is null until they are in the group.'
    `);

    await queryRunner.query(`
      ALTER TABLE "zone_memberships"
        ADD COLUMN "inviteLinkId" uuid NULL,
        ADD CONSTRAINT "fk_membership_invite_link" FOREIGN KEY ("inviteLinkId")
          REFERENCES "zone_invite_links" ("id") ON DELETE SET NULL
    `);
    // The sweep deletes links, and each delete sets this column to null.
    await queryRunner.query(`
      CREATE INDEX "ix_memberships_invite_link"
        ON "zone_memberships" ("inviteLinkId")
        WHERE "inviteLinkId" IS NOT NULL
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN "zone_memberships"."inviteLinkId" IS
        'The invite link this membership last came through (backend plan 0287, section 3), null when the link is deleted.'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "ix_memberships_invite_link"`
    );
    await queryRunner.query(`
      ALTER TABLE "zone_memberships"
        DROP CONSTRAINT IF EXISTS "fk_membership_invite_link",
        DROP COLUMN IF EXISTS "inviteLinkId"
    `);
    await queryRunner.query(`DROP TABLE IF EXISTS "zone_invite_link_uses"`);
    await queryRunner.query(
      `DROP TYPE IF EXISTS "zone_invite_link_use_outcome"`
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "zone_invite_links"`);
  }
}
