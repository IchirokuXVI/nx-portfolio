import { WRITABLE_LIST } from '../../baskets/basket.sql';
import {
  GENERATED_BASKET,
  OPEN_GENERATED_BASKET,
} from '../../baskets/open-basket.sql';
import { basketAskedCte, basketLineBuys } from './basket-asked.sql';

/**
 * The reads behind the trips of a zone list (plan 0122, sections 3 and 4).
 *
 * Raw SQL rather than a query builder, for the reason `line-claim.sql.ts` gives:
 * every camelCase column is quoted by hand, because TypeORM does not rewrite
 * `alias.property` inside a raw select expression, and every rule here is a
 * `WHERE`, a `GROUP BY` or a window that no mocked repository could prove.
 *
 * A trip is derived on every read from what each basket asked of each zone line
 * and from `line_settlements`, which says what was bought and when. Since plan
 * 0135 the first of those has two sources rather than one: a finished basket's
 * ask was written into `basket_trip_rows` by its finish, and an open basket's is
 * recomputed from the lines it covers (plan 0136, section 7.2).
 * `basketAskedCte` is the one place that chooses between them, and nothing here
 * needs to know which half answered.
 *
 * Plan 0122 section 4 is reversed in one sentence. A finished trip's rows no
 * longer freeze because nothing writes a copy of the list; they freeze because
 * the finish wrote them down. Everything else that section says still holds: one row
 * per zone line and no name and no current quantity on the row. `left` is
 * `max(0, asked - applied)` since plan 0274: what was asked less the units of
 * the basket's buys that met it, so units bought above the ask leave nothing
 * owed and take nothing off a raise of the line after them.
 *
 * ## Which purchase belongs to which kind of trip
 *
 * One test, asked the same way in every query below (plan 0134, section 4.1):
 * **does `basketId` name a row of `baskets` whose kind is `GENERATED`?**
 * The column has no foreign key, so after a basket is deleted it names a row that
 * is gone. A purchase whose basket exists and is `GENERATED` is that basket's.
 * Every other standing purchase of the list is a session purchase: the ones made
 * on the list page, the ones made through the permanent basket, and the ones a
 * deleted basket left behind. So every standing purchase is in exactly one trip.
 *
 * It used to ask the basket **line**, and plan 0136 deletes basket lines. Asking
 * the basket also keeps a purchase in the trip it was made on when the line it
 * came off is taken out of a basket that still exists, where the old test dropped
 * it into a session.
 *
 * `revertedAt IS NULL` is the definition of a purchase that counts, as everywhere
 * else in core.
 */

/**
 * One row per (basket, zone line) of the list: what the basket asked of the
 * line, and what its standing settlements bought of it.
 *
 * `$1` is the list. `basketParam` is the parameter naming one basket, for the
 * rows read, and null for the heads.
 *
 * **It is the parameter and not a ready made fragment** (plan 0134,
 * section 4.2). The two halves reach the basket by different columns, the
 * `asked` half through {@link basketAskedCte} and the `bought` half through the
 * settlement's own `basketId`, so one spliced predicate cannot serve both.
 *
 * The `asked` half is a plain read of that relation (plan 0135, section 4.1),
 * which already chose between a finished basket's frozen rows and an open
 * basket's coverage.
 *
 * **One row per zone line** (plan 0094): a basket has no lines of its own to
 * group away any more, and both halves are keyed on the basket and the zone
 * line.
 *
 * **Both halves ask `GENERATED_BASKET`** (plan 0133, section 6). A trip is
 * something somebody composed, and the permanent basket is not one: it holds
 * every line its owner can write, so counting it would give every list one
 * endless trip that never leaves the head. The `asked` half asks it inside
 * `basketAskedCte`, which every reader of that relation needs it to.
 *
 * A `FULL JOIN`, because either half can stand alone. Asked and never bought is
 * the ordinary unfinished line. Bought and no longer asked is a purchase on a
 * line the basket stopped covering afterwards, and dropping it would make a
 * standing purchase belong to no trip at all.
 *
 * The join to `list_lines` is what skips a line that was deleted or merged away,
 * and what drops one the household deleted (plan 0132): a settlement's `lineId`
 * has no foreign key and may name no row at all.
 */
function basketRowsCte(basketParam: string | null): string {
  const boughtFilter = basketParam
    ? `AND s."basketId" = ${basketParam}::uuid`
    : '';
  return `
  ${basketAskedCte(basketParam)},
  "asked" AS (
    SELECT a."basketId" AS "tripId",
           a."lineId" AS "lineId",
           a."asked" AS "asked"
    FROM "basket_asked" a
  ),
  -- Within one line, and its sum in the line's unit (plan 0246, section 3.5),
  -- which is the unit of its trip row too: a unit change rewrites the row.
  "bought" AS (
    SELECT s."basketId" AS "tripId",
           s."lineId" AS "lineId",
           COALESCE(
             SUM(s."quantity")
               FILTER (WHERE s."outcome" = 'BOUGHT' AND s."unit" = bl."unit"), 0
           )::int AS "bought",
           (ARRAY_AGG(s."outcome"::text ORDER BY s."settledAt" DESC, s.id DESC))[1]
             AS "lastOutcome"
    FROM "line_settlements" s
    JOIN "baskets" gl ON gl.id = s."basketId" AND ${GENERATED_BASKET}
    JOIN "list_lines" bl ON bl.id = s."lineId"
    WHERE s."listId" = $1::uuid
      AND s."revertedAt" IS NULL ${boughtFilter}
    GROUP BY s."basketId", s."lineId"
  ),
  "basket_rows" AS (
    SELECT COALESCE(a."tripId", b."tripId") AS "tripId",
           ll.id AS "lineId",
           ll."position" AS "position",
           COALESCE(a."asked", 0) AS "asked",
           COALESCE(b."bought", 0) AS "bought",
           -- The units of those buys that met the ask (plan 0274), read through
           -- the fragment every ask is read through. What is left is
           -- \`asked - applied\`, never \`asked - bought\`: the units bought above
           -- the ask are no part of it, so a line raised after a buy above its
           -- ask is left what it was raised to, as the basket read says.
           ab."applied" AS "applied",
           b."lastOutcome" AS "lastOutcome"
    FROM "asked" a
    FULL JOIN "bought" b
      ON b."tripId" = a."tripId" AND b."lineId" = a."lineId"
    JOIN "list_lines" ll
      ON ll.id = COALESCE(a."lineId", b."lineId")
     AND ll."listId" = $1::uuid
     AND ll."deletedAt" IS NULL
    ${basketLineBuys('COALESCE(a."tripId", b."tripId")', 'll.id', 'll."unit"', 'ab')}
  )`;
}

/**
 * One row per (loose trip, zone line) of the list. `$1` is the list, `$2` is
 * {@link PURCHASE_SESSION_GAP_MS}.
 *
 * Four steps, each a CTE:
 *
 * 1. `loose`: the standing purchases of the list that belong to no basket trip.
 * 2. `marked`: a purchase starts a session when the one before it is more than
 *    the gap away. The first has no predecessor, so `LAG` is null, the comparison
 *    is null and it lands in session zero, which is what it should do.
 * 3. `sessioned`: the running sum of those marks numbers the sessions, and a
 *    session's id is the id of its earliest settlement. That id is stable while
 *    the session grows at its newer end, which is the only end an ordinary
 *    purchase can reach.
 * 4. `loose_rows`: one row per zone line of each session.
 *
 * The order is `(settledAt, id)` everywhere, so two purchases written in the same
 * microsecond still have one answer to "which came first".
 *
 * The window is over the list's loose purchases, which `ix_settlements_list`
 * serves. It cannot be narrowed to a page, because where a session starts depends
 * on every purchase before it.
 *
 * ## Who bought it (plan 0134, section 4.3)
 *
 * A session purchase can now have been made through a basket, where the actor is
 * a participant and `settledByUserId` is null by rule (plan 0051, section 6). So
 * the buyer is the settling user, or the account behind the participant when
 * there is one: `COALESCE`, one primary key lookup per loose row.
 *
 * A guest participant has no account and reads null, as it does today. So does a
 * purchase a deleted basket left behind, because the participant rows went with
 * the basket, and nothing new is kept to name them.
 */
const LOOSE_ROWS_CTE = `
  "loose" AS (
    SELECT s.id AS "id",
           s."lineId" AS "lineId",
           ll."position" AS "position",
           s."settledAt" AS "settledAt",
           s."outcome"::text AS "outcome",
           -- In the line's unit alone (plan 0246, section 3.5): the sum below is
           -- within one line, and a buy made before a unit change counts none.
           (CASE WHEN s."unit" = ll."unit" THEN s."quantity" ELSE 0 END)
             AS "quantity",
           -- The units that met the ask, in the line's unit too (plan 0295,
           -- target 13): the half of a session's ask that its buys took off.
           (CASE WHEN s."unit" = ll."unit" THEN s."applied" ELSE 0 END)
             AS "applied",
           COALESCE(s."settledByUserId", p."userId") AS "buyerUserId"
    FROM "line_settlements" s
    JOIN "list_lines" ll
      ON ll.id = s."lineId"
     AND ll."listId" = $1::uuid
     AND ll."deletedAt" IS NULL
    LEFT JOIN "basket_participants" p
      ON p.id = s."settledByParticipantId"
    WHERE s."listId" = $1::uuid
      AND s."revertedAt" IS NULL
      AND NOT EXISTS (
        SELECT 1
        FROM "baskets" gl
        WHERE gl.id = s."basketId"
          AND ${GENERATED_BASKET}
      )
  ),
  "marked" AS (
    SELECT l.*,
           CASE
             WHEN l."settledAt" - LAG(l."settledAt") OVER w
                  > ($2::double precision * interval '1 millisecond')
             THEN 1
             ELSE 0
           END AS "starts"
    FROM "loose" l
    WINDOW w AS (ORDER BY l."settledAt", l."id")
  ),
  "numbered" AS (
    SELECT m.*,
           SUM(m."starts") OVER (ORDER BY m."settledAt", m."id") AS "session"
    FROM "marked" m
  ),
  "sessioned" AS (
    SELECT n.*,
           FIRST_VALUE(n."id") OVER (
             PARTITION BY n."session" ORDER BY n."settledAt", n."id"
           ) AS "tripId"
    FROM "numbered" n
  ),
  "loose_rows" AS (
    SELECT x."tripId" AS "tripId",
           x."lineId" AS "lineId",
           x."position" AS "position",
           MIN(x."settledAt") AS "firstSettledAt",
           MAX(x."settledAt") AS "lastSettledAt",
           COALESCE(
             SUM(x."quantity") FILTER (WHERE x."outcome" = 'BOUGHT'), 0
           )::int AS "bought",
           COALESCE(
             SUM(x."applied") FILTER (WHERE x."outcome" = 'BOUGHT'), 0
           )::int AS "applied",
           (ARRAY_AGG(x."outcome" ORDER BY x."settledAt" DESC, x."id" DESC))[1]
             AS "lastOutcome",
           (ARRAY_AGG(x."buyerUserId" ORDER BY x."settledAt" DESC, x."id" DESC))[1]
             AS "buyer"
    FROM "sessioned" x
    GROUP BY x."tripId", x."lineId", x."position"
  )`;

/**
 * Every trip of the list, as one relation both head queries select from.
 *
 * `$3` is the oldest a basket may have been generated and still be live, which
 * is the claim's own value from `LineClaimService.since`. Beside
 * `OPEN_GENERATED_BASKET`, which the claim asks too, it makes a trip live exactly
 * while its basket can claim a line.
 *
 * **A trip left with no line is not here at all**: both halves are built from
 * rows that already joined `list_lines`, so a trip whose only line was deleted
 * has no row to be counted from.
 *
 * `boughtLineCount` is the number of rows whose outcome reads `BOUGHT`, stated
 * here the way `toTripRowView` states it: something was bought and nothing is
 * left, which is `applied >= asked` (plan 0274) and not `bought >= asked`.
 */
const TRIPS_CTE = `
  ${basketRowsCte(null)},
  ${LOOSE_ROWS_CTE},
  "trips" AS (
    SELECT gl.id AS "id",
           'BASKET'::text AS "kind",
           gl."name"::text AS "name",
           gl."generatedAt" AS "startedAt",
           (
             ${OPEN_GENERATED_BASKET}
             AND gl."generatedAt" >= $3::timestamptz
           ) AS "live",
           COUNT(*)::int AS "lineCount",
           (COUNT(*) FILTER (
             WHERE r."bought" > 0 AND r."applied" >= r."asked"
           ))::int AS "boughtLineCount"
    FROM "basket_rows" r
    JOIN "baskets" gl ON gl.id = r."tripId"
    GROUP BY gl.id
    UNION ALL
    SELECT r."tripId" AS "id",
           'SESSION'::text AS "kind",
           NULL::text AS "name",
           MIN(r."firstSettledAt") AS "startedAt",
           false AS "live",
           COUNT(*)::int AS "lineCount",
           (COUNT(*) FILTER (WHERE r."lastOutcome" = 'BOUGHT'))::int
             AS "boughtLineCount"
    FROM "loose_rows" r
    GROUP BY r."tripId"
  )`;

const TRIP_COLUMNS = `
  t."id", t."kind", t."name", t."startedAt", t."live",
  t."lineCount", t."boughtLineCount"`;

/**
 * The live trips of a list, newest first. `$1` to `$3` as {@link TRIPS_CTE}.
 *
 * Not paged (section 2): they are bounded by the claim window, and a client
 * needs all of them to know where a claimed line is drawn.
 */
export const LIVE_TRIPS_SQL = `
  WITH ${TRIPS_CTE}
  SELECT ${TRIP_COLUMNS}
  FROM "trips" t
  WHERE t."live"
  ORDER BY t."startedAt" DESC, t."id" DESC
`;

/**
 * A page of ended trips, newest first: the union of ended baskets and loose
 * trips in one keyset order. `$1` to `$3` as {@link TRIPS_CTE}, `$4` the cursor
 * trip's id or null, `$5` its kind or null, `$6` the limit.
 *
 * The cursor carries `{ kind, id }` and the boundary's `startedAt` is looked up
 * here, after `SettlementService`: an ISO timestamp in a token is milliseconds
 * and a `timestamptz` is microseconds, so a token carrying the value skips or
 * repeats the boundary row.
 *
 * The lookup goes to the **source table** and not back to `trips`. A basket's
 * `startedAt` is its `generatedAt` and a session's is the `settledAt` of the
 * settlement its id names, so both are one primary key read. It also keeps
 * working when the boundary session has since split or merged: the settlement
 * still exists, so the page continues from the same moment.
 *
 * The id breaks a tie between a basket and a session that share a `startedAt`,
 * and both ids are uuids, so the row comparison is over one pair of types.
 */
export const ENDED_TRIPS_SQL = `
  WITH ${TRIPS_CTE}
  SELECT ${TRIP_COLUMNS}
  FROM "trips" t
  WHERE NOT t."live"
    AND (
      $4::uuid IS NULL
      OR (t."startedAt", t."id") < (
        SELECT b."at", b."id"
        FROM (
          SELECT gl."generatedAt" AS "at", gl.id AS "id"
          FROM "baskets" gl
          WHERE $5::text = 'BASKET' AND gl.id = $4::uuid
          UNION ALL
          SELECT s."settledAt" AS "at", s.id AS "id"
          FROM "line_settlements" s
          WHERE $5::text = 'SESSION' AND s.id = $4::uuid
        ) b
      )
    )
  ORDER BY t."startedAt" DESC, t."id" DESC
  LIMIT $6
`;

/**
 * The keyset over the zone line's `(position, id)`, shared by both row reads.
 *
 * The lookup carries **no** `"deletedAt"` predicate, deliberately (plan 0132).
 * It reads the boundary row a cursor names, and a line deleted between two pages
 * still has to give up its position, or the subquery answers nothing, the
 * comparison is null and the page starts over from the top. The rows themselves
 * are already filtered where they are built.
 */
function lineKeyset(cursorParam: string): string {
  return `(
      ${cursorParam}::uuid IS NULL
      OR (r."position", r."lineId") > (
        SELECT b."position", b.id
        FROM "list_lines" b
        WHERE b.id = ${cursorParam}::uuid
      )
    )`;
}

/**
 * The rows of one basket trip, in the zone line's own order. `$1` is the list,
 * `$2` the basket, `$3` the cursor line's id or null, `$4` the limit.
 */
export const BASKET_TRIP_ROWS_SQL = `
  WITH ${basketRowsCte('$2')}
  SELECT r."lineId", r."asked", r."bought", r."applied", r."lastOutcome"
  FROM "basket_rows" r
  WHERE ${lineKeyset('$3')}
  ORDER BY r."position", r."lineId"
  LIMIT $4
`;

/**
 * The buyer of a loose row, served only while they are an approved member of
 * the list's zone, which is the rule `LINE_CLAIMS_SQL` follows for a claim:
 * somebody who has left reports as nobody rather than as an id the reader can
 * no longer resolve. `$1` is the list. A purchase a deleted basket left behind
 * names nobody, because its participant row went with the basket, and a
 * guest's names nobody either.
 */
function approvedMember(userExpr: string): string {
  return `EXISTS (
             SELECT 1
             FROM "shopping_lists" sl
             JOIN "zone_memberships" zm ON zm."zoneId" = sl."zoneId"
             WHERE sl.id = $1::uuid
               AND zm."userId" = ${userExpr}
               AND zm.status = 'APPROVED'
           )`;
}

/**
 * What a session asked of a line (plan 0295, targets 13 to 15), as two joins
 * over a `loose_rows` row `r`: the line itself as `al`, and as `k` the newest
 * change of the line that set an amount, at or before the session's last buy
 * of it.
 *
 * **One second on top of that buy.** The database writes a change's
 * `createdAt` (the transaction's start) and core writes `settledAt`, so two
 * clocks a few milliseconds apart would miss the change the buy itself wrote,
 * and the ask would read too high.
 */
const SESSION_ASK_JOINS = `
  JOIN "list_lines" al ON al.id = r."lineId"
  LEFT JOIN LATERAL (
    SELECT c."quantityAfter" AS "leftAfter",
           c."unitAfter" AS "unitAfter"
    FROM "list_line_changes" c
    WHERE c."lineId" = r."lineId"
      AND c."quantityAfter" IS NOT NULL
      AND c."createdAt" <= r."lastSettledAt" + interval '1 second'
    ORDER BY c."createdAt" DESC, c.id DESC
    LIMIT 1
  ) k ON TRUE`;

/**
 * What was left after the session's last buy of the line, or null when the
 * records cannot say (target 15), beside the units its buys applied.
 *
 * - no change at all: a buy from before backend plan 0294, whose record was
 *   swept;
 * - a change in another unit than the line counts now. A change from before
 *   plan 0246 has no unit and counted units;
 * - the line absorbed another one since the session's first buy of it,
 *   because the buys of both are then on one line and the changes of one.
 *
 * `asked` is `sessionLeft + applied`, worked out by `toTripRowView`, which is
 * the rule of an open basket (`OPEN_BASKET_ASKED`).
 */
const SESSION_ASK_COLUMNS = `
  CASE
    WHEN k."leftAfter" IS NOT NULL
     AND COALESCE(k."unitAfter"::text, 'UNIT') = al."unit"::text
     AND NOT EXISTS (
       SELECT 1
       FROM "list_line_changes" m
       WHERE m."mergedIntoLineId" = r."lineId"
         AND m."createdAt" >= r."firstSettledAt"
     )
    THEN k."leftAfter"
  END AS "sessionLeft",
  r."applied" AS "applied"`;

/** The columns of one loose row, shared by the rows read and the line read. */
const LOOSE_ROW_COLUMNS = `
  r."lineId",
  r."bought",
  r."lastOutcome",
  CASE WHEN ${approvedMember('r."buyer"')} THEN r."buyer" END
    AS "settledByUserId",
  ${SESSION_ASK_COLUMNS}`;

/**
 * The rows of one loose trip, in the zone line's own order. `$1` is the list,
 * `$2` is {@link PURCHASE_SESSION_GAP_MS}, `$3` the session's id, `$4` the cursor
 * line's id or null, `$5` the limit.
 *
 * The buyer follows {@link approvedMember}, word for word what it was before
 * plan 0134 widened who the buyer can be. What the session asked follows
 * {@link SESSION_ASK_COLUMNS} (plan 0295).
 */
export const LOOSE_TRIP_ROWS_SQL = `
  WITH ${LOOSE_ROWS_CTE}
  SELECT ${LOOSE_ROW_COLUMNS}
  FROM "loose_rows" r
  ${SESSION_ASK_JOINS}
  WHERE r."tripId" = $3::uuid
    AND ${lineKeyset('$4')}
  ORDER BY r."position", r."lineId"
  LIMIT $5
`;

/**
 * One row of one basket trip, with the head of the trip and the bounds of the
 * line's buys on it (plan 0295). `$1` is the list, `$2` the basket, `$3` the
 * line, `$4` the oldest a basket may have been generated and still be live.
 *
 * The row comes from {@link basketRowsCte}, the relation the rows read
 * selects from, so the sheet and the row cannot disagree.
 *
 * `endedAt` is when the window of the line's changes ends when nothing was
 * bought (target 8): when the basket was finished, which is when its finish
 * wrote the line's frozen row, or now for a basket still open.
 */
export const BASKET_TRIP_LINE_SQL = `
  WITH ${basketRowsCte('$2')}
  SELECT r."lineId", r."asked", r."bought", r."applied", r."lastOutcome",
         ll."unit"::text AS "unit",
         gl."generatedAt" AS "startedAt",
         (
           ${OPEN_GENERATED_BASKET}
           AND gl."generatedAt" >= $4::timestamptz
         ) AS "live",
         sb."firstAt"::text AS "firstBuyAt",
         sb."lastAt"::text AS "lastBuyAt",
         COALESCE(
           (
             SELECT MIN(t."createdAt")
             FROM "basket_trip_rows" t
             WHERE t."basketId" = gl.id AND t."lineId" = r."lineId"
           ),
           CASE WHEN gl."status" <> 'OPEN' THEN gl."updatedAt" END,
           now()
         )::text AS "endedAt"
  FROM "basket_rows" r
  JOIN "baskets" gl ON gl.id = r."tripId"
  JOIN "list_lines" ll ON ll.id = r."lineId"
  LEFT JOIN LATERAL (
    SELECT MIN(s."settledAt") AS "firstAt",
           MAX(s."settledAt") AS "lastAt"
    FROM "line_settlements" s
    WHERE s."basketId" = gl.id
      AND s."lineId" = r."lineId"
      AND s."revertedAt" IS NULL
  ) sb ON TRUE
  WHERE r."lineId" = $3::uuid
`;

/**
 * One row of one loose trip, with the head of the trip and the bounds of the
 * line's buys on it (plan 0295). `$1` is the list, `$2` is
 * {@link PURCHASE_SESSION_GAP_MS}, `$3` the session's id, `$4` the line.
 *
 * A session starts at the `settledAt` of the settlement its id names, which is
 * its earliest, and is never live.
 */
export const LOOSE_TRIP_LINE_SQL = `
  WITH ${LOOSE_ROWS_CTE}
  SELECT ${LOOSE_ROW_COLUMNS},
         al."unit"::text AS "unit",
         (SELECT f."settledAt" FROM "line_settlements" f WHERE f.id = $3::uuid)
           AS "startedAt",
         false AS "live",
         r."firstSettledAt"::text AS "firstBuyAt",
         r."lastSettledAt"::text AS "lastBuyAt",
         r."lastSettledAt"::text AS "endedAt"
  FROM "loose_rows" r
  ${SESSION_ASK_JOINS}
  WHERE r."tripId" = $3::uuid
    AND r."lineId" = $4::uuid
`;

/**
 * The columns of one buy on the line read (plan 0295, target 4), over a
 * settlement `s` and its participant `p`. The buyer follows
 * {@link approvedMember}.
 */
const TRIP_BUY_COLUMNS = `
  s.id AS "id",
  s."outcome"::text AS "outcome",
  s."quantity" AS "quantity",
  s."unit"::text AS "unit",
  s."settledAt" AS "settledAt",
  CASE
    WHEN ${approvedMember('COALESCE(s."settledByUserId", p."userId")')}
    THEN COALESCE(s."settledByUserId", p."userId")
  END AS "buyerUserId",
  s."itemId" AS "itemId",
  s."itemSnapshot" AS "itemSnapshot",
  s."pricePaidCents" AS "pricePaidCents",
  s."paidFor" AS "paidFor",
  s."pricePaidCurrency" AS "pricePaidCurrency",
  s."priceScopeId" AS "priceScopeId",
  s."estimated" AS "estimated",
  s."supermarketLocationId" AS "supermarketLocationId"`;

/**
 * The standing buys of one line on one basket trip, newest first (targets 3
 * and 4). `$1` is the list, `$2` the basket, `$3` the line, `$4` the limit.
 * A taken back buy is not here, as it is not in the row's sum.
 */
export const BASKET_TRIP_BUYS_SQL = `
  SELECT ${TRIP_BUY_COLUMNS}
  FROM "line_settlements" s
  JOIN "baskets" gl ON gl.id = s."basketId" AND ${GENERATED_BASKET}
  LEFT JOIN "basket_participants" p ON p.id = s."settledByParticipantId"
  WHERE s."listId" = $1::uuid
    AND s."basketId" = $2::uuid
    AND s."lineId" = $3::uuid
    AND s."revertedAt" IS NULL
  ORDER BY s."settledAt" DESC, s.id DESC
  LIMIT $4
`;

/**
 * The standing buys of one line on one loose trip, newest first. `$1` is the
 * list, `$2` is {@link PURCHASE_SESSION_GAP_MS}, `$3` the session's id, `$4`
 * the line, `$5` the limit. The session is the one the rows read cuts.
 */
export const LOOSE_TRIP_BUYS_SQL = `
  WITH ${LOOSE_ROWS_CTE}
  SELECT ${TRIP_BUY_COLUMNS}
  FROM "sessioned" x
  JOIN "line_settlements" s ON s.id = x."id"
  LEFT JOIN "basket_participants" p ON p.id = s."settledByParticipantId"
  WHERE x."tripId" = $3::uuid
    AND x."lineId" = $4::uuid
  ORDER BY s."settledAt" DESC, s.id DESC
  LIMIT $5
`;

/**
 * Whether a change `z` was written by a buy of its line that settled at or
 * after `$3`, the trip's first buy: the trip's own buys, and any buy the line's
 * lock let through after them.
 *
 * A buy writes its settlement and its change in one transaction, and both take
 * their `createdAt` from the database's `now()`, the start of that
 * transaction. The schema has no column from a change to its settlement, so
 * that shared moment on the same line is the key. It is exact on every clock:
 * it does not compare a database time with core's `settledAt`.
 */
const WRITTEN_BY_A_LATER_BUY = `EXISTS (
        SELECT 1
        FROM "line_settlements" bs
        WHERE bs."lineId" = z."lineId"
          AND bs."createdAt" = z."createdAt"
          AND bs."settledAt" >= $3::timestamptz
      )`;

/**
 * The changes that led to the amount a trip found on a line (plan 0295,
 * targets 7 to 10), oldest first. `$1` is the list, `$2` the line, `$3` the
 * moment of the trip's first buy of the line (or `$4` when there is none), `$4`
 * the end of the window, `$5` the most rows to read. Both moments arrive as
 * the text Postgres wrote, so no microsecond is lost on the way.
 *
 * ## The window
 *
 * It ends at `$4`. It starts after the newest change before `$3` that left
 * the line at 0, of any kind, a buy included, or at the line's first change
 * when there is none: an amount that one trip left over is still the request
 * of the person who made it.
 *
 * **The 0 is never one this trip's buys wrote**, nor one of a later buy
 * ({@link WRITTEN_BY_A_LATER_BUY}). The two moments come from two clocks:
 * a change's `createdAt` is the start of its transaction, and a buy's
 * `settledAt` is set later, after the line's lock. A first buy that takes
 * the line to 0 while it waits on that lock writes its 0 well before its
 * `settledAt`, and that 0 would otherwise start the window and leave it empty.
 *
 * ## A line that absorbed another
 *
 * A merge inside the window is served as a change of this line, `merged`, by
 * the person who merged. The absorbed line's own changes are served too, from
 * its own window: after its last 0, up to the merge.
 *
 * ## What is served
 *
 * A change that set an amount, and not a buy or a taken back buy: those move
 * the window and are the buys of the read. `byUserId` follows
 * {@link approvedMember}. Folding a run by one person, dropping a change that
 * moved nothing, and the limit of twenty are the service's.
 *
 * The newest `$5` rows are read, so a line whose amount moves for years
 * without reaching 0 reads a bounded number.
 */
export const TRIP_LINE_CHANGES_SQL = `
  WITH "since" AS (
    SELECT COALESCE(MAX(z."createdAt"), '-infinity'::timestamptz) AS "at"
    FROM "list_line_changes" z
    WHERE z."lineId" = $2::uuid
      AND z."quantityAfter" = 0
      AND z."createdAt" < $3::timestamptz
      AND NOT ${WRITTEN_BY_A_LATER_BUY}
  ),
  "merges" AS (
    SELECT m.*
    FROM "list_line_changes" m, "since" w
    WHERE m."mergedIntoLineId" = $2::uuid
      AND m."kind" = 'MERGED'
      AND m."createdAt" > w."at"
      AND m."createdAt" <= $4::timestamptz
  ),
  "picked" AS (
    SELECT c.*, false AS "merged", false AS "absorbed"
    FROM "list_line_changes" c, "since" w
    WHERE c."lineId" = $2::uuid
      AND c."createdAt" > w."at"
      AND c."createdAt" <= $4::timestamptz
    UNION ALL
    SELECT m.*, true AS "merged", false AS "absorbed"
    FROM "merges" m
    UNION ALL
    SELECT a.*, false AS "merged", true AS "absorbed"
    FROM "merges" m
    CROSS JOIN LATERAL (
      SELECT COALESCE(MAX(z."createdAt"), '-infinity'::timestamptz) AS "at"
      FROM "list_line_changes" z
      WHERE z."lineId" = m."lineId"
        AND z."quantityAfter" = 0
        AND z."createdAt" < LEAST(m."createdAt", $3::timestamptz)
        AND NOT ${WRITTEN_BY_A_LATER_BUY}
    ) aw
    JOIN "list_line_changes" a
      ON a."lineId" = m."lineId"
     AND a."createdAt" > aw."at"
     AND a."createdAt" < m."createdAt"
  )
  SELECT c.id AS "id",
         c."createdAt" AS "at",
         c."lineId" AS "lineId",
         c."kind" AS "kind",
         c."merged" AS "merged",
         c."absorbed" AS "absorbed",
         c."quantityBefore" AS "quantityBefore",
         c."quantityAfter" AS "quantityAfter",
         c."unitBefore"::text AS "unitBefore",
         c."unitAfter"::text AS "unit",
         c."actorUserId" AS "actorUserId",
         c."actorParticipantId" AS "actorParticipantId",
         CASE
           WHEN ${approvedMember('c."actorUserId"')} THEN c."actorUserId"
         END AS "byUserId"
  FROM "picked" c
  WHERE c."merged"
     OR (
       c."kind" NOT IN ('BOUGHT', 'BUY_REVERTED', 'MERGED')
       AND c."quantityAfter" IS NOT NULL
     )
  ORDER BY c."createdAt" DESC, c.id DESC
  LIMIT $5
`;

/**
 * The lists one basket is a trip of. `$1` is the basket.
 *
 * `basket_sources` narrowed by coverage (plan 0136, section 7.2), where it used
 * to be the basket's origin rows. The narrowing is the same three predicates
 * `basketAskedCte` asks, so a list this answers is one whose trips really did
 * change rather than one its owner can no longer read.
 *
 * Asked **before** a delete, because the sources cascade away with the basket
 * and there would be nothing left to ask afterwards.
 *
 * **It answers nothing for a `LIVE` basket**, which has no source rows and is
 * not a trip of anything (plan 0133, section 6).
 */
export const BASKET_TRIP_LISTS_SQL = `
  SELECT DISTINCT sl.id AS "listId"
  FROM "baskets" gl
  JOIN "zone_memberships" m ON m."userId" = gl."ownerUserId"
  JOIN "shopping_lists" sl ON sl."zoneId" = m."zoneId"
  WHERE gl.id = $1::uuid
    AND ${GENERATED_BASKET}
    AND EXISTS (
      SELECT 1 FROM "basket_sources" bs
      WHERE bs."basketId" = gl.id
        AND bs."zoneId" = sl."zoneId"
        AND (bs."listId" IS NULL OR bs."listId" = sl.id)
    )
    AND ${WRITABLE_LIST}
`;

/** The lists any basket of one owner is a trip of. `$1` is the owner. */
export const OWNER_TRIP_LISTS_SQL = `
  SELECT DISTINCT sl.id AS "listId"
  FROM "baskets" gl
  JOIN "zone_memberships" m ON m."userId" = gl."ownerUserId"
  JOIN "shopping_lists" sl ON sl."zoneId" = m."zoneId"
  WHERE gl."ownerUserId" = $1::uuid
    AND ${GENERATED_BASKET}
    AND EXISTS (
      SELECT 1 FROM "basket_sources" bs
      WHERE bs."basketId" = gl.id
        AND bs."zoneId" = sl."zoneId"
        AND (bs."listId" IS NULL OR bs."listId" = sl.id)
    )
    AND ${WRITABLE_LIST}
`;

/** One row of {@link LIVE_TRIPS_SQL} and {@link ENDED_TRIPS_SQL}. */
export interface TripRow {
  id: string;
  kind: string;
  name: string | null;
  startedAt: string | Date;
  live: boolean;
  lineCount: number;
  boughtLineCount: number;
}

/** One row of either rows read. `asked` is absent for a loose trip. */
export interface TripLineRow {
  lineId: string;
  asked?: number;
  bought: number;
  /**
   * The units of {@link bought} that met the ask (plan 0274). On a loose trip,
   * those of the session's buys (plan 0295).
   */
  applied?: number;
  lastOutcome: string | null;
  settledByUserId?: string | null;
  /**
   * A loose trip only: what was left after the session's last buy, or null
   * when the records cannot say (plan 0295, target 15).
   */
  sessionLeft?: number | null;
}

/** One row of {@link BASKET_TRIP_LINE_SQL} or {@link LOOSE_TRIP_LINE_SQL}. */
export interface TripLineHeadRow extends TripLineRow {
  unit: string;
  startedAt: string | Date;
  live: boolean;
  /** As Postgres wrote it, to be handed back without losing a microsecond. */
  firstBuyAt: string | null;
  lastBuyAt: string | null;
  endedAt: string;
}

/** One row of {@link BASKET_TRIP_BUYS_SQL} or {@link LOOSE_TRIP_BUYS_SQL}. */
export interface TripBuyRow {
  id: string;
  outcome: string;
  quantity: number;
  unit: string;
  settledAt: string | Date;
  buyerUserId: string | null;
  itemId: string | null;
  itemSnapshot: unknown;
  pricePaidCents: number | null;
  paidFor: number | null;
  pricePaidCurrency: string | null;
  priceScopeId: string | null;
  estimated: boolean | null;
  supermarketLocationId: string | null;
}

/** One row of {@link TRIP_LINE_CHANGES_SQL}. */
export interface TripLineChangeRow {
  id: string;
  at: string | Date;
  lineId: string;
  kind: string;
  merged: boolean;
  /** A change made on a line this one absorbed, before the merge. */
  absorbed: boolean;
  quantityBefore: number | null;
  quantityAfter: number | null;
  unitBefore: string | null;
  unit: string | null;
  actorUserId: string | null;
  actorParticipantId: string | null;
  byUserId: string | null;
}
