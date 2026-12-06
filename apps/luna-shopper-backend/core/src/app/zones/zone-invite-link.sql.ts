import { InviteLinkState } from '@portfolio/luna-shopper/contracts';

/**
 * The raw SQL of a group's invite links (backend plan 0287). Every statement
 * here reads the database clock; nothing compares a date in TypeScript.
 */

/**
 * A link works when it is not revoked, its end is null or in the future, and
 * its limit is null or above `useCount` (section 4). The one fragment every
 * read and write of a link uses.
 */
export function inviteLinkWorks(alias: string): string {
  return (
    `(${alias}."revokedAt" IS NULL` +
    ` AND (${alias}."expiresAt" IS NULL OR ${alias}."expiresAt" > now())` +
    ` AND (${alias}."maxUses" IS NULL OR ${alias}."maxUses" > ${alias}."useCount"))`
  );
}

/**
 * The lock that makes `current` safe to call twice (section 8): one admin and
 * one group, held to the end of the transaction. `$1` is the zone, `$2` the
 * caller.
 */
export const LOCK_MAKER_SQL = `
  SELECT pg_advisory_xact_lock(
    hashtext('zone_invite_link:' || $1::text),
    hashtext($2::text)
  )`;

/** The caller's newest link of the group that works. `$1` zone, `$2` caller. */
export const NEWEST_WORKING_SQL = `
  SELECT l."id" FROM "zone_invite_links" l
   WHERE l."zoneId" = $1 AND l."createdByUserId" = $2
     AND ${inviteLinkWorks('l')}
   ORDER BY l."createdAt" DESC, l."id" DESC
   LIMIT 1`;

/** The options of the caller's newest link, working or not (section 7). */
export const NEWEST_OPTIONS_SQL = `
  SELECT l."ttlSeconds", l."maxUses", l."requiresApproval"
    FROM "zone_invite_links" l
   WHERE l."zoneId" = $1 AND l."createdByUserId" = $2
   ORDER BY l."createdAt" DESC, l."id" DESC
   LIMIT 1`;

/**
 * A new link. The end is `now() + ttlSeconds` on the database clock, or null.
 * `$1` zone, `$2` token, `$3` maker, `$4` maker's name, `$5` ttl, `$6` limit,
 * `$7` approval.
 */
export const INSERT_LINK_SQL = `
  INSERT INTO "zone_invite_links"
    ("zoneId", "token", "createdByUserId", "createdByUsername",
     "ttlSeconds", "expiresAt", "maxUses", "requiresApproval")
  VALUES ($1, $2, $3, $4, $5::int,
          CASE WHEN $5::int IS NULL THEN NULL
               ELSE now() + $5::int * interval '1 second' END,
          $6::int, $7::boolean)
  RETURNING "id"`;

/** One link of one group, locked, with whether it works. `$1` link, `$2` zone. */
export const LOCK_LINK_SQL = `
  SELECT l."id", l."createdByUserId", l."ttlSeconds", l."useCount",
         ${inviteLinkWorks('l')} AS "works"
    FROM "zone_invite_links" l
   WHERE l."id" = $1 AND l."zoneId" = $2
   FOR UPDATE`;

/**
 * A change of the options (section 9). The token never changes. `$2` says
 * whether the end moves; when it does, it moves to `now() + $3` from the moment
 * of the change. `$4` says whether the limit changes to `$5`. A null `$6`
 * leaves the approval alone.
 */
export const UPDATE_LINK_SQL = `
  UPDATE "zone_invite_links" SET
    "ttlSeconds" = CASE WHEN $2::boolean THEN $3::int ELSE "ttlSeconds" END,
    "expiresAt" = CASE
      WHEN NOT $2::boolean THEN "expiresAt"
      WHEN $3::int IS NULL THEN NULL
      ELSE now() + $3::int * interval '1 second' END,
    "maxUses" = CASE WHEN $4::boolean THEN $5::int ELSE "maxUses" END,
    "requiresApproval" = COALESCE($6::boolean, "requiresApproval"),
    "updatedAt" = now()
  WHERE "id" = $1`;

/** A revoke keeps the row (section 6). `$1` link, `$2` who revoked it. */
export const REVOKE_LINK_SQL = `
  UPDATE "zone_invite_links"
     SET "revokedAt" = now(), "revokedByUserId" = $2::uuid, "updatedAt" = now()
   WHERE "id" = $1`;

/**
 * Links with their state, counts and end (section 10). `$1` is the zone, and
 * the caller appends one condition on `l` or `c` and the order.
 *
 * The state is the first way the link ended: a revoke, the clock passing its
 * end, or its limit reached. A used up link ended at its last use. `LEAST`
 * skips nulls, so a link with one way of ending reads that one.
 */
export function linksSelect(where: string): string {
  return `
  SELECT l."id", l."zoneId", l."token", l."createdByUserId",
         l."createdByUsername", l."ttlSeconds", l."expiresAt", l."maxUses",
         l."useCount", l."requiresApproval", l."createdAt",
         c."joinedCount", c."waitingCount",
         x."endedAt",
         CASE
           WHEN e."works" THEN '${InviteLinkState.WORKING}'
           WHEN l."revokedAt" = x."endedAt" THEN '${InviteLinkState.REVOKED}'
           WHEN e."usedUpAt" = x."endedAt" THEN '${InviteLinkState.USED_UP}'
           ELSE '${InviteLinkState.EXPIRED}'
         END AS "state"
    FROM "zone_invite_links" l
    CROSS JOIN LATERAL (
      SELECT count(*) FILTER (WHERE u."joinedAt" IS NOT NULL)::int AS "joinedCount",
             count(*) FILTER (WHERE u."outcome" = 'WAITING')::int AS "waitingCount",
             count(*)::int AS "useRows",
             max(u."usedAt") AS "lastUsedAt"
        FROM "zone_invite_link_uses" u
       WHERE u."linkId" = l."id"
    ) c
    CROSS JOIN LATERAL (
      SELECT ${inviteLinkWorks('l')} AS "works",
             CASE WHEN l."expiresAt" <= now() THEN l."expiresAt" END AS "expiredAt",
             CASE WHEN l."maxUses" IS NOT NULL AND l."useCount" >= l."maxUses"
                  THEN COALESCE(c."lastUsedAt", l."updatedAt") END AS "usedUpAt"
    ) e
    CROSS JOIN LATERAL (
      SELECT CASE WHEN e."works" THEN NULL
                  ELSE LEAST(l."revokedAt", e."expiredAt", e."usedUpAt") END AS "endedAt"
    ) x
   WHERE l."zoneId" = $1 AND ${where}
   ORDER BY l."createdAt" DESC, l."id" DESC`;
}

/**
 * The history: every link that works, and every other link through which one
 * person asked or joined (section 10). An ended link nobody used is not listed.
 */
export const HISTORY_SQL = linksSelect(
  `(e."works" OR l."useCount" > 0 OR c."useRows" > 0)`
);

/** One link of the group, whatever its state. `$2` is the link. */
export const ONE_LINK_SQL = linksSelect(`l."id" = $2`);

/** The people of some links, oldest use first. `$1` the link ids. */
export const PEOPLE_SQL = `
  SELECT u."linkId", u."username", u."outcome", u."joinedAt"
    FROM "zone_invite_link_uses" u
   WHERE u."linkId" = ANY($1::uuid[])
   ORDER BY u."usedAt", u."id"`;

/**
 * The daily sweep (section 13): links that ended more than 30 days ago and
 * that nobody used, a batch at a time. A link nobody used can only have ended
 * by a revoke or by its end, so the earlier of those two is when it ended.
 * `$1` is the batch size.
 */
export const SWEEP_SQL = `
  DELETE FROM "zone_invite_links" WHERE "id" IN (
    SELECT l."id" FROM "zone_invite_links" l
     WHERE NOT ${inviteLinkWorks('l')}
       AND l."useCount" = 0
       AND NOT EXISTS (
         SELECT 1 FROM "zone_invite_link_uses" u WHERE u."linkId" = l."id"
       )
       AND LEAST(l."revokedAt", l."expiresAt") < now() - interval '30 days'
     LIMIT $1
     FOR UPDATE SKIP LOCKED
  )`;

/**
 * The link behind a token, locked, for a join (backend plan 0288, section 3).
 * A link of a zone that is not active is no link. `$1` is the token.
 *
 * Under `FOR UPDATE`, a second join that waited on the lock reads the row as
 * the first one left it, `works` included, so the limit holds under two joins
 * at once.
 */
export const LOCK_LINK_BY_TOKEN_SQL = `
  SELECT l."id", l."zoneId", l."createdByUserId", l."requiresApproval",
         ${inviteLinkWorks('l')} AS "works"
    FROM "zone_invite_links" l
    JOIN "zones" z ON z."id" = l."zoneId" AND z."status" = 'ACTIVE'
   WHERE l."token" = $1
   FOR UPDATE OF l`;

/**
 * The preview of a token (backend plan 0288, section 1), in one statement
 * whatever the token is, so a dead link and an invented one cost the same.
 * `onlyUsedUp` is a link whose one reason to stop working is its limit. `$1`
 * the token, `$2` the caller or null.
 */
export const PREVIEW_SQL = `
  SELECT l."zoneId", z."name" AS "zoneName",
         l."createdByUsername", l."requiresApproval",
         ${inviteLinkWorks('l')} AS "works",
         (l."revokedAt" IS NULL
          AND (l."expiresAt" IS NULL OR l."expiresAt" > now())
          AND l."maxUses" IS NOT NULL
          AND l."useCount" >= l."maxUses") AS "onlyUsedUp",
         m."status" AS "membershipStatus"
    FROM "zone_invite_links" l
    JOIN "zones" z ON z."id" = l."zoneId" AND z."status" = 'ACTIVE'
    LEFT JOIN "zone_memberships" m
      ON m."zoneId" = l."zoneId" AND m."userId" = $2::uuid
   WHERE l."token" = $1`;

/**
 * One use of a link, unless the person has one already: a person is counted
 * once per link (backend plan 0288, section 3.3). Answers the row when it was
 * made. `$1` link, `$2` zone, `$3` person, `$4` their name, `$5` outcome.
 */
export const INSERT_USE_SQL = `
  INSERT INTO "zone_invite_link_uses"
    ("linkId", "zoneId", "userId", "username", "outcome")
  VALUES ($1, $2, $3, $4, $5)
  ON CONFLICT ("linkId", "userId") DO NOTHING
  RETURNING "id"`;

/**
 * A use the person already has on the link: its name and outcome move, its
 * count does not. `$1` link, `$2` person, `$3` name, `$4` outcome.
 */
export const RENEW_USE_SQL = `
  UPDATE "zone_invite_link_uses"
     SET "username" = $3, "outcome" = $4
   WHERE "linkId" = $1 AND "userId" = $2`;

/**
 * Count one use (section 3.3), under the row lock the join holds. `updatedAt`
 * moves too: a used up link whose uses are gone reads as ended at it. `$1` the
 * link.
 */
export const COUNT_USE_SQL = `
  UPDATE "zone_invite_links"
     SET "useCount" = "useCount" + 1, "updatedAt" = now()
   WHERE "id" = $1`;

/**
 * The use of the link a membership last came through takes the outcome of a
 * change to the membership (backend plan 0288, section 6). An approval also
 * sets `joinedAt`. A use on an older link is not this one, so it keeps what it
 * had. Answers the rows it changed. `$1` the membership, `$2` the outcome,
 * `$3` whether the person is now in.
 */
export const FOLLOW_USE_SQL = `
  UPDATE "zone_invite_link_uses" u
     SET "outcome" = $2,
         "joinedAt" = CASE WHEN $3::boolean THEN now() ELSE u."joinedAt" END
    FROM "zone_memberships" m
   WHERE m."id" = $1
     AND u."linkId" = m."inviteLinkId"
     AND u."userId" = m."userId"
  RETURNING u."id"`;
