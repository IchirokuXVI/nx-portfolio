import type {
  LineApprovalStatus,
  LineChangeKind,
} from '@portfolio/luna-shopper/contracts';
import type { CoveredLineRow } from '../basket-read.sql';

/**
 * What changed on a basket's lists, and what this viewer has seen of it (plan
 * 0138, sections 5 to 8).
 *
 * Raw SQL rather than a query builder, for the reason `basket.sql.ts` gives at
 * length: every camelCase column is quoted by hand, because TypeORM does not
 * rewrite `alias.property` inside a raw select expression, and an unquoted
 * `ch."createdAt"` reaches Postgres as `createdat` and fails at runtime where no
 * mocked repository could catch it.
 *
 * ## The marking rule is here and nowhere else
 *
 * Whether a change is still marked for one viewer is a comparison between four
 * times, and all four are the **database's**: the change's own `createdAt`, the
 * two ends of this viewer's cursor, and `now()`. Not one of them passes through
 * JavaScript, so two readers cannot disagree about what is marked because their
 * clocks differ, and a phone with a wrong clock shows a mark for the right length
 * of time.
 *
 * ## No timestamp travels in a cursor
 *
 * The changes view pages on the boundary row's **id** and reads its sort key back
 * in SQL, which is the shape `ITEM_SETTLEMENTS_SQL` established: an ISO timestamp
 * in a token is milliseconds and a `timestamptz` is microseconds, so a token
 * carrying the value skips or repeats the boundary row.
 */

/**
 * Where a viewer starts, and what they have acknowledged.
 *
 * `$1` is the participant. Two CTEs rather than one join, because the `start` is
 * needed by the `COALESCE`s below **and** as a fallback when there is no cursor
 * row at all, which is every viewer's first read.
 *
 * ## The basket is read off the participant
 *
 * A participant row belongs to one basket, so `"basketId"` here is the basket
 * the viewer reads through. The rule of a buy change needs it (plan 0203,
 * section 2), and reading it here means no caller can hand a basket that is not
 * the participant's.
 *
 * ## `start` is the later of joining and the basket's creation
 *
 * A person is not shown what changed before they could see the basket. For the
 * owner of a `LIVE` basket the two moments are the same by construction; for
 * somebody who left and came back the new `joinedAt` wins, and their old cursor
 * row is kept, so the later of the two decides.
 */
const VIEWER_CTES = `
  "scope" AS (
    SELECT GREATEST(p."joinedAt", gl."generatedAt") AS "start",
           p."userId" AS "userId",
           p."basketId" AS "basketId"
    FROM "basket_participants" p
    JOIN "baskets" gl ON gl.id = p."basketId"
    WHERE p.id = $1::uuid
  ),
  "viewer" AS (
    SELECT COALESCE(c."seenFrom", s."start") AS "from",
           COALESCE(c."seenThrough", s."start") AS "through",
           s."start" AS "start",
           c."ackedAt" AS "ackedAt",
           s."userId" AS "userId",
           s."basketId" AS "basketId"
    FROM "scope" s
    LEFT JOIN "basket_change_cursors" c ON c."participantId" = $1::uuid
  )`;

/**
 * "This change is young enough to be served". `$3` is the retention in
 * milliseconds.
 *
 * **Both reads filter it themselves rather than trusting the sweep** (section
 * 10). A row the sweep has not reached yet is already invisible, so lowering the
 * retention takes effect on the next read rather than on the next tick, and no
 * screen depends on whether a timer fired.
 */
const WITHIN_RETENTION = `ch."createdAt" >= now() - ($3::double precision * interval '1 millisecond')`;

/**
 * "This change is not this viewer's own" (section 5).
 *
 * By participant **and** by account, which are two different questions: the
 * participant catches the change they made on this basket, and the account
 * catches the one they made on their own list page or from another basket. Either
 * one matching is enough, because somebody who adds a line does not want a banner
 * about it.
 *
 * A change with no actor at all is nobody's own, so it is marked for everybody.
 */
const NOT_THIS_VIEWERS = `
    (ch."actorParticipantId" IS NULL OR ch."actorParticipantId" <> $1::uuid)
    AND (
      ch."actorUserId" IS NULL
      OR v."userId" IS NULL
      OR ch."actorUserId" <> v."userId"
    )`;

/** The two kinds a buy writes (plan 0203, section 1), as an SQL list. */
const BUY_KINDS = `('BOUGHT', 'BUY_REVERTED')`;

/**
 * "This viewer is shown this change" (plan 0138, section 5; plan 0203, section
 * 2). Each change is selected by the rule of its own kind.
 *
 * - **A buy and a taken back buy** are shown to every basket but the one they
 *   were made through. `IS DISTINCT FROM`, because a buy on the list page has a
 *   null `basketId`, and null is distinct from every basket. The rule is the
 *   same for every reader of one basket. {@link NOT_THIS_VIEWERS} does **not**
 *   apply: a buy through one basket of an account is a change in the other
 *   basket of the same account, and a buy on the list page is a change in the
 *   basket of the person who made it.
 * - **Every other kind** keeps {@link NOT_THIS_VIEWERS}.
 */
const SHOWN_TO_VIEWER = `
    (CASE
       WHEN ch.kind IN ${BUY_KINDS}
       THEN ch."basketId" IS DISTINCT FROM v."basketId"
       ELSE (${NOT_THIS_VIEWERS})
     END)`;

/**
 * "This change moved the category". Null is also "no category", so the pair says
 * it only by its two sides being different.
 */
function movedCategory(alias: string): string {
  return `${alias}."categoryIdBefore" IS DISTINCT FROM ${alias}."categoryIdAfter"`;
}

/**
 * "This change is a rename or a category edit": what can move a line to another
 * row while it stays in the basket, because a row with no product is a name and
 * a category (plan 0298).
 *
 * Asked of the columns and not of the kind. The kind names only the strongest
 * thing that moved, so a category edit that also moves the amount, the unit or
 * the approval is a `QUANTITY_CHANGED` or an `APPROVAL_CHANGED`. The three
 * kinds left out fill the same columns with what a line was or became, and move
 * nothing. A merge has a rule of its own, {@link mergeTouchedBasket}.
 */
const EDITS_IDENTITY = `(
      ch.kind NOT IN ('ADDED', 'DELETED', 'MERGED')
      AND (ch."contentBefore" IS NOT NULL OR ${movedCategory('ch')})
    )`;

/**
 * "This rename or category edit says something about a row" (plans 0297 and
 * 0298; the owner, 2026-12-23). `coveredParam` is the ids of the covered lines,
 * which the caller read with the rule of the basket read.
 *
 * It says something when its line is covered now, or was in the basket just
 * before it or just after it. The last two are a line that left in that very
 * change (a rename that also sets the amount to zero) or since (an edit and
 * then a delete). An edit of a line that stood outside the basket on both sides
 * (at zero, or rejected) moved no row, so the covered row that has its name and
 * its category must not say it changed. A delete, a rejection and a fall to
 * zero are different: they **are** how a line left.
 *
 * It is a condition of the statements and not of the fold, so the marks, the
 * newest unseen change and the count leave out the same changes. It needs
 * {@link identityJoins}.
 */
function identityEditTouchedBasket(coveredParam: string): string {
  return `(
      NOT ${EDITS_IDENTITY}
      OR ch."lineId" = ANY(${coveredParam}::uuid[])
      OR COALESCE("held"."before", false)
      OR COALESCE("held"."after", false)
    )`;
}

/**
 * "This merge says something about a row" (plan 0297; the owner, 2026-12-23).
 *
 * A merge says something when the line that went was in the basket just before
 * it. When it was not, the row of the survivor changed in one of three cases:
 *
 * - **It brought units.** A rejected line is in no basket, and the merge still
 *   adds its amount to the survivor. A line at zero that is given an amount in
 *   the same write is never the one that goes: it joins the list anew, above
 *   the other line, and the line above survives.
 * - **The survivor went to another row** while it was in the basket
 *   ({@link survivorJoin}). It left the row it stood in, so that row is marked
 *   too. One of the two rows must be there to mark: a survivor that the same
 *   write took to zero is no row, and the row it left can be gone with it.
 * - **The two names are one name.** That is also how a merge reads when the
 *   renamed line is the one that **stayed**. A change written before the
 *   survivor columns cannot say which of the two it was, so the row is marked.
 *   It must be there to mark: with nothing left to buy after the merge, and a
 *   survivor that is not covered now, the merge moved no row (2026-12-23).
 *
 * A condition of the statements for the reason {@link identityEditTouchedBasket}
 * gives, with the same `coveredParam`. It needs {@link absorbedJoin} and
 * {@link survivorJoin}. A row that lacks a value of the line that went counts,
 * and one that lacks the survivor columns is read without them.
 */
function mergeTouchedBasket(coveredParam: string): string {
  return `(
      ch.kind <> 'MERGED'
      OR COALESCE(
        "absorbed"."before"
          OR ch."quantityBefore" > 0
          OR (
            COALESCE("survivor"."before" AND "survivor"."moved", false)
            AND (
              ch."mergedIntoLineId" = ANY(${coveredParam}::uuid[])
              OR ${survivorLeftRow(coveredParam)}
            )
          )
          OR (
            "absorbed"."sameName"
            AND (
              ch."quantityAfter" > 0
              OR ch."mergedIntoLineId" = ANY(${coveredParam}::uuid[])
            )
          ),
        true
      )
    )`;
}

/**
 * A name as `normalizeContent` folds it, which is how two lines meet: no
 * accents, no case, and one space for each run of white space.
 */
function foldedName(column: string): string {
  return `lower(btrim(regexp_replace(
        regexp_replace(normalize(${column}, NFD), '[\\u0300-\\u036f]', '', 'g'),
        '\\s+', ' ', 'g')))`;
}

/**
 * "A purchase of this line stood at the moment of the change", read from the
 * changes of the line. `lineId` is an SQL expression.
 *
 * For the two lines of a merge alone. Their purchases are all on the survivor
 * after it, where nothing says whose they were. The `BOUGHT` and `BUY_REVERTED`
 * changes still name the line that was bought.
 */
function boughtByItsChanges(lineId: string, gapParam: string): string {
  return `(
            SELECT count(*) FILTER (WHERE b.kind = 'BOUGHT')
                 > count(*) FILTER (WHERE b.kind = 'BUY_REVERTED')
            FROM "list_line_changes" b
            WHERE b."lineId" = ${lineId}
              AND b.kind IN ${BUY_KINDS}
              AND b."createdAt" <= ch."createdAt"
              AND b."createdAt"
                  >= ch."createdAt" - (${gapParam}::double precision * interval '1 millisecond')
          )`;
}

/**
 * What the line that a `MERGED` took away was just before it, joined to `ch`.
 * `gapParam` is `PURCHASE_SESSION_GAP_MS`. Every other kind gets nulls, and its
 * subqueries do not run.
 *
 * The line is gone, but its change carries its name, amount, unit and approval
 * as they stood before the write, and {@link boughtByItsChanges} says if a buy
 * stood.
 */
function absorbedJoin(gapParam: string): string {
  return `
  LEFT JOIN LATERAL (
    SELECT
      ch."approvalBefore" <> 'REJECTED'
        AND (
          ch."quantityBefore" > 0
          OR ${boughtByItsChanges('ch."lineId"', gapParam)}
        ) AS "before",
      ${foldedName('ch."contentBefore"')} = ${foldedName('ch."contentAfter"')} AS "sameName"
    WHERE ch.kind = 'MERGED'
  ) "absorbed" ON true`;
}

/**
 * What the line that a `MERGED` kept was just before it, joined to `ch` (the
 * owner, 2026-12-23). `gapParam` is `PURCHASE_SESSION_GAP_MS`. It gives nulls
 * for every other kind, and for a merge written before the survivor columns
 * existed, which is then read as it always was.
 *
 * `"before"` is whether it was in the basket, by the same rule as the line that
 * went. `"moved"` is whether the merge took it to another row:
 *
 * - A line that held no product stood in the row of its name and its
 *   category. A new name, category (plan 0298) or unit moves it, and so does a
 *   product that the merge gave it. The rows of `list_line_items` that a merge
 *   writes carry its own time, so a product attached later is not one of them.
 * - A line that held a product stood in the row of that product, and neither
 *   its name nor its category decided its row. Only a new unit moves it. Which
 *   product it was is recorded nowhere, so a merge that made it count as another
 *   one is not seen.
 *
 * A survivor that a later merge took away moved nothing: the fold has no line
 * to key its rows by.
 */
function survivorJoin(gapParam: string): string {
  return `
  LEFT JOIN LATERAL (
    SELECT
      ch."survivorApprovalBefore" <> 'REJECTED'
        AND (
          ch."survivorQuantityBefore" > 0
          OR ${boughtByItsChanges('ch."mergedIntoLineId"', gapParam)}
        ) AS "before",
      EXISTS (
        SELECT 1 FROM "list_lines" sl WHERE sl.id = ch."mergedIntoLineId"
      )
      AND CASE
        WHEN ch."survivorHeldProductBefore" THEN
          ch."survivorUnitBefore" <> ch."unitAfter"
          AND EXISTS (
            SELECT 1
            FROM "list_line_items" si
            WHERE si."lineId" = ch."mergedIntoLineId"
          )
        ELSE
          ${foldedName('ch."survivorContentBefore"')} <> ${foldedName('ch."contentAfter"')}
          OR ch."survivorUnitBefore" <> ch."unitAfter"
          OR ch."survivorCategoryIdBefore" IS DISTINCT FROM ch."categoryIdAfter"
          OR EXISTS (
            SELECT 1
            FROM "list_line_items" si
            WHERE si."lineId" = ch."mergedIntoLineId"
              AND si."createdAt" <= ch."createdAt"
          )
      END AS "moved"
    WHERE ch.kind = 'MERGED' AND ch."survivorContentBefore" IS NOT NULL
  ) "survivor" ON true`;
}

/**
 * "A covered line is in the row of the name and the category that the survivor
 * of a merge left". `coveredParam` is the ids of the covered lines. It asks for
 * a line with no product, because a line with one is in the row of its product.
 */
function survivorLeftRow(coveredParam: string): string {
  return `(
                NOT ch."survivorHeldProductBefore"
                AND EXISTS (
                  SELECT 1
                  FROM "list_lines" cl
                  WHERE cl.id = ANY(${coveredParam}::uuid[])
                    AND cl."itemSetHash" IS NULL
                    AND cl."unit" = ch."survivorUnitBefore"
                    AND cl."categoryId" IS NOT DISTINCT FROM ch."survivorCategoryIdBefore"
                    AND ${foldedName('cl.content')} = ${foldedName('ch."survivorContentBefore"')}
                )
              )`;
}

/**
 * What the line of a rename or a category edit was just before and just after
 * it, joined to `ch` and `v`. `gapParam` is `PURCHASE_SESSION_GAP_MS`. Every
 * other kind gets nulls, and its subqueries do not run.
 *
 * A change records only what it moved, and the line as it stands holds what
 * later changes moved. So a value that this change did not move is the
 * `before` of the first later change of the line that moved it, and the line's
 * own when none did. **Every** later change is read, also one this viewer is
 * not shown: whose change it was says nothing about what the line was called.
 *
 * `"held"` is whether the line was in the basket on each side: not rejected,
 * and above zero or at zero with a purchase of the last hours, which is what
 * keeps a bought line on the screen (`coveredLinesSql`). A purchase taken back
 * later still stood at the time.
 */
function identityJoins(gapParam: string): string {
  return `
  LEFT JOIN "list_lines" ll ON ll.id = ch."lineId"
  LEFT JOIN LATERAL (
    SELECT
      (array_agg(n."contentBefore" ORDER BY n."createdAt", n.id)
        FILTER (WHERE n."contentBefore" IS NOT NULL))[1] AS "content",
      (array_agg(n."quantityBefore" ORDER BY n."createdAt", n.id)
        FILTER (WHERE n."quantityBefore" IS NOT NULL))[1] AS "quantity",
      (array_agg(n."unitBefore" ORDER BY n."createdAt", n.id)
        FILTER (WHERE n."unitBefore" IS NOT NULL))[1] AS "unit",
      (array_agg(n."approvalBefore" ORDER BY n."createdAt", n.id)
        FILTER (WHERE n."approvalBefore" IS NOT NULL))[1] AS "approval",
      (array_agg(n."categoryIdBefore" ORDER BY n."createdAt", n.id)
        FILTER (WHERE ${movedCategory('n')}))[1] AS "categoryId",
      COALESCE(bool_or(${movedCategory('n')}), false) AS "categoryMoved"
    FROM "list_line_changes" n
    WHERE ${EDITS_IDENTITY}
      AND n."lineId" = ch."lineId"
      AND (n."createdAt", n.id) > (ch."createdAt", ch.id)
  ) "later" ON true
  LEFT JOIN LATERAL (
    SELECT EXISTS (
      SELECT 1
      FROM "line_settlements" s
      WHERE s."lineId" = ch."lineId"
        AND s."outcome" = 'BOUGHT'
        AND s."settledAt" <= ch."createdAt"
        AND s."settledAt"
            >= ch."createdAt" - (${gapParam}::double precision * interval '1 millisecond')
        AND (s."revertedAt" IS NULL OR s."revertedAt" > ch."createdAt")
    ) AS "lately"
    WHERE ${EDITS_IDENTITY}
  ) "bought" ON true
  LEFT JOIN LATERAL (
    SELECT
      COALESCE(ch."approvalBefore", "later"."approval", ll."approvalStatus"::text) <> 'REJECTED'
        AND (
          COALESCE(ch."quantityBefore", "later"."quantity", ll.quantity) > 0
          OR "bought"."lately"
        ) AS "before",
      COALESCE(ch."approvalAfter", "later"."approval", ll."approvalStatus"::text) <> 'REJECTED'
        AND (
          COALESCE(ch."quantityAfter", "later"."quantity", ll.quantity) > 0
          OR "bought"."lately"
        ) AS "after"
    WHERE ${EDITS_IDENTITY}
  ) "held" ON true
  ${absorbedJoin(gapParam)}
  ${survivorJoin(gapParam)}`;
}

/** The category of the line just after a change that did not move it. */
const CATEGORY_AFTER_CHANGE = `CASE WHEN "later"."categoryMoved" THEN "later"."categoryId" ELSE ll."categoryId" END`;

/**
 * The two sides of what a rename, a category edit or a merge made of its line,
 * for the fold to key: the row the line stood in and the one it went to (the
 * owner, 2026-12-23). A merge took its line to the row of the survivor, and its
 * change carries both sides whole.
 *
 * `"stoodAs"` is null when the line was not in the basket before the change,
 * because then no row lost it. `"survivorStoodAs"` is the same for the line that
 * a merge kept, and null as well when the merge did not move it: both lines of
 * a merge end in one row, so `"becameAs"` serves the two.
 */
const IDENTITY_COLUMNS = `
    CASE WHEN "absorbed"."before" THEN jsonb_build_object(
      'content', ch."contentBefore",
      'unit', ch."unitBefore",
      'categoryId', ch."categoryIdBefore"
    )
    WHEN "held"."before" THEN jsonb_build_object(
      'content', COALESCE(ch."contentBefore", "later"."content", ll.content),
      'unit', COALESCE(ch."unitBefore", "later"."unit", ll."unit"),
      'categoryId', CASE WHEN ${movedCategory('ch')} THEN ch."categoryIdBefore" ELSE ${CATEGORY_AFTER_CHANGE} END
    ) END AS "stoodAs",
    CASE WHEN "survivor"."before" AND "survivor"."moved" THEN jsonb_build_object(
      'content', ch."survivorContentBefore",
      'unit', ch."survivorUnitBefore",
      'categoryId', ch."survivorCategoryIdBefore",
      'heldProduct', ch."survivorHeldProductBefore"
    ) END AS "survivorStoodAs",
    CASE WHEN "absorbed"."before" OR "survivor"."before" THEN jsonb_build_object(
      'content', ch."contentAfter",
      'unit', ch."unitAfter",
      'categoryId', ch."categoryIdAfter"
    )
    WHEN "held"."before" THEN jsonb_build_object(
      'content', COALESCE(ch."contentAfter", "later"."content", ll.content),
      'unit', COALESCE(ch."unitAfter", "later"."unit", ll."unit"),
      'categoryId', CASE WHEN ${movedCategory('ch')} THEN ch."categoryIdAfter" ELSE ${CATEGORY_AFTER_CHANGE} END
    ) END AS "becameAs"`;

/**
 * "This change is still marked for this viewer": unseen, or acknowledged less
 * than the mark window ago. `windowParam` is the mark window in milliseconds.
 *
 * `v."ackedAt"` is null for a viewer with no cursor row, and `now() < NULL` is
 * unknown, so the `COALESCE` answers false where a `WHERE` would have dropped
 * the row.
 */
function stillMarked(windowParam: string): string {
  return `COALESCE(
      ch."createdAt" > v."through"
      OR (
        ch."createdAt" > v."from"
        AND now() < v."ackedAt" + (${windowParam}::double precision * interval '1 millisecond')
      ),
      false
    )`;
}

/** Every column of a change the folds need, aliased for the row types below. */
const CHANGE_COLUMNS = `
    ch.id AS "id",
    ch."createdAt" AS "createdAt",
    ch."listId" AS "listId",
    ch."lineId" AS "lineId",
    ch.kind AS "kind",
    ch."contentBefore" AS "contentBefore",
    ch."contentAfter" AS "contentAfter",
    ch."quantityBefore" AS "quantityBefore",
    ch."quantityAfter" AS "quantityAfter",
    ch."approvalBefore" AS "approvalBefore",
    ch."approvalAfter" AS "approvalAfter",
    ch."categoryIdBefore" AS "categoryIdBefore",
    ch."categoryIdAfter" AS "categoryIdAfter",
    ch."mergedIntoLineId" AS "mergedIntoLineId"`;

/**
 * The changes that are still **marked** for this viewer, newest first.
 *
 * `$1` is the participant, `$2` the covered lists, `$3` the retention, `$4` the
 * mark window, `$5` the cap, `$6` the covered lines and `$7`
 * `PURCHASE_SESSION_GAP_MS`.
 *
 * A change is marked while it is either **unseen** or **lingering**:
 *
 * | It is     | When                                                                    |
 * | --------- | ----------------------------------------------------------------------- |
 * | unseen    | newer than what this viewer acknowledged                                 |
 * | lingering | acknowledged, and the window since **their** acknowledgement is not up   |
 *
 * So a mark lasts from the change until the window after this viewer
 * acknowledged it, however long that took. A phone in a pocket for three hours
 * acknowledges nothing, and the mark is there when it comes out.
 *
 * `v."ackedAt"` is null for a viewer with no cursor row, and `now() < NULL` is
 * unknown rather than true, so nothing lingers for somebody who has acknowledged
 * nothing. That is also arithmetically right: with no cursor the two ends of the
 * window are the same moment, so the lingering range is empty.
 */
export const MARKED_CHANGES_SQL = `
  WITH ${VIEWER_CTES}
  SELECT ${CHANGE_COLUMNS},
         ${IDENTITY_COLUMNS},
         (ch."createdAt" > v."through") AS "unseen"
  FROM "list_line_changes" ch
  CROSS JOIN "viewer" v
  ${identityJoins('$7')}
  WHERE ch."listId" = ANY($2::uuid[])
    AND ${WITHIN_RETENTION}
    AND ${SHOWN_TO_VIEWER}
    AND ${identityEditTouchedBasket('$6')}
    AND ${mergeTouchedBasket('$6')}
    AND ${stillMarked('$4')}
  ORDER BY ch."createdAt" DESC, ch.id DESC
  LIMIT $5
`;

/**
 * The changes that took a line off this basket lately, one for each line,
 * newest first (plan 0203, section 6).
 *
 * `$1` is the participant, `$2` the covered lists, `$3` the retention, `$4` the
 * window a removed row lives for (`PURCHASE_SESSION_GAP_MS`), `$5` the mark
 * window and `$6` the cap.
 *
 * A removed row used to live as long as its mark, so it was built from
 * {@link MARKED_CHANGES_SQL}. It now lives for six hours from the change that
 * removed it, whatever the viewer acknowledged, so it has a read of its own.
 *
 * ## Which change removed a line
 *
 * A delete, a quantity taken to zero, or a rejection. The before and after
 * columns carry everything that moved whichever kind won, so the test is on
 * the columns: a rename that also set the quantity to zero is a removal.
 *
 * - **Not an add.** A line that was added at zero was never in the basket.
 * - **Not a merge.** The absorbed line names no row, and the survivor is marked.
 * - **Not a buy.** A line that a buy took to zero is still covered while the
 *   buy is inside its window, and it is no row after that (plan 0203, section
 *   3). It is never a removed row.
 *
 * ## The newest removal of a line decides
 *
 * `DISTINCT ON` keeps the newest removing change of each line, and the rule of
 * the viewer is applied **after** that. So a line that somebody took to zero,
 * that came back, and that the viewer then deleted is not drawn for the viewer:
 * the removal a viewer made is not drawn for that viewer, as before.
 *
 * The caller still asks whether the line is covered now. A line that was taken
 * to zero and raised again is covered, and it is no removed row.
 *
 * `marked` is the test of {@link MARKED_CHANGES_SQL}. It decides `mark` on the
 * row and nothing else: the row is served with or without it.
 */
export const REMOVING_CHANGES_SQL = `
  WITH ${VIEWER_CTES},
  "removing" AS (
    SELECT DISTINCT ON (c."lineId") c.*
    FROM "list_line_changes" c
    CROSS JOIN "scope" s
    WHERE c."listId" = ANY($2::uuid[])
      AND c."createdAt" >= now() - ($3::double precision * interval '1 millisecond')
      AND c."createdAt" >= now() - ($4::double precision * interval '1 millisecond')
      AND c."createdAt" > s."start"
      AND c.kind IN ('DELETED', 'QUANTITY_CHANGED', 'RENAMED', 'APPROVAL_CHANGED')
      AND (
        c.kind = 'DELETED'
        OR c."quantityAfter" = 0
        OR c."approvalAfter" = 'REJECTED'
      )
    ORDER BY c."lineId", c."createdAt" DESC, c.id DESC
  )
  SELECT ${CHANGE_COLUMNS},
         ${stillMarked('$5')} AS "marked"
  FROM "removing" ch
  CROSS JOIN "viewer" v
  WHERE ${NOT_THIS_VIEWERS}
  ORDER BY ch."createdAt" DESC, ch.id DESC
  LIMIT $6
`;

/**
 * How many changes this viewer has not seen, behind a cap.
 *
 * `$1` is the participant, `$2` the covered lists, `$3` the retention, `$4` the
 * cap plus one, `$5` the covered lines and `$6` `PURCHASE_SESSION_GAP_MS`. The
 * `LIMIT` inside the subquery is the whole point: somebody back from three
 * weeks away costs a bounded read rather than a count over everything, and the
 * answer then means "this many or more".
 */
export const UNSEEN_CHANGE_COUNT_SQL = `
  WITH ${VIEWER_CTES}
  SELECT count(*)::int AS "count"
  FROM (
    SELECT 1
    FROM "list_line_changes" ch
    CROSS JOIN "viewer" v
    ${identityJoins('$6')}
    WHERE ch."listId" = ANY($2::uuid[])
      AND ${WITHIN_RETENTION}
      AND ${SHOWN_TO_VIEWER}
      AND ${identityEditTouchedBasket('$5')}
      AND ${mergeTouchedBasket('$5')}
      AND ch."createdAt" > v."through"
    LIMIT $4
  ) "capped"
`;

/**
 * One page of the changes view, newest first (section 8).
 *
 * `$1` is the participant, `$2` the covered lists, `$3` the retention, `$4` the
 * cursor row's id or null, `$5` the limit plus one, `$6` the lists this reader
 * was served.
 *
 * **The viewer's own changes are here**, unlike in the marks above, because this
 * is a history rather than a nudge: somebody looking at what happened to their
 * basket wants to see the line they added themselves in its place in the order.
 * The own buys of the reading basket are here too (plan 0203, section 2).
 *
 * ## The owner of another basket, loaded only for a reader who may know them
 *
 * `originOwnerUserId` is the owner of the basket that an outside buy was made
 * through (plan 0203, section 5). The `CASE` is the redaction: it answers null
 * unless the change is a buy through **another** basket on a list this reader
 * was served. So a guest, who is served no list, is never handed the column. The
 * join is on the two buy kinds alone, and a basket deleted since joins nothing.
 *
 * `unseen` is still computed per viewer, so the view can draw where the reading
 * mark falls without a second read.
 */
export const BASKET_CHANGES_PAGE_SQL = `
  WITH ${VIEWER_CTES}
  SELECT ${CHANGE_COLUMNS},
         ch."actorUserId" AS "actorUserId",
         ch."actorParticipantId" AS "actorParticipantId",
         ch."basketId" AS "basketId",
         CASE
           WHEN ch."basketId" IS DISTINCT FROM v."basketId"
            AND ch."listId" = ANY($6::uuid[])
           THEN ob."ownerUserId"
         END AS "originOwnerUserId",
         (ch."createdAt" > v."through") AS "unseen"
  FROM "list_line_changes" ch
  CROSS JOIN "viewer" v
  LEFT JOIN "baskets" ob
    ON ob.id = ch."basketId" AND ch.kind IN ${BUY_KINDS}
  WHERE ch."listId" = ANY($2::uuid[])
    AND ${WITHIN_RETENTION}
    AND (
      $4::uuid IS NULL
      OR (ch."createdAt", ch.id) <
         (
           SELECT b."createdAt", b.id
           FROM "list_line_changes" b
           WHERE b.id = $4::uuid
         )
    )
  ORDER BY ch."createdAt" DESC, ch.id DESC
  LIMIT $5
`;

/**
 * The lines a set of changes names, **including the ones no read serves**.
 *
 * `$1` is the line ids. Raw SQL rather than a repository find, which is what
 * makes it see a soft deleted row: `@DeleteDateColumn` filters every find and not
 * a statement. That is the point of this query, since a removed line is exactly
 * the one a mark has to describe.
 *
 * Ordered by `("createdAt", id)`, the order the basket read anchors a row by, so
 * the first line of a group is the one that names it here too.
 */
export const CHANGE_LINES_SQL = `
  SELECT ll.id AS "id",
         ll."listId" AS "listId",
         ll.content AS "content",
         ll.quantity AS "quantity",
         ll."unit"::text AS "unit",
         ll."pieceEstimate" AS "pieceEstimate",
         ll."pieceEstimateUnit"::text AS "pieceEstimateUnit",
         ll.version AS "version",
         ll."itemSetHash" AS "itemSetHash",
         ll."favoriteItemId" AS "favoriteItemId",
         ll."preferredSupermarketId" AS "preferredSupermarketId",
         ll."categoryId" AS "categoryId",
         ll."approvalStatus" AS "approvalStatus",
         ll."createdAt" AS "createdAt"
  FROM "list_lines" ll
  WHERE ll.id = ANY($1::uuid[])
  ORDER BY ll."createdAt", ll.id
`;

/**
 * Where this viewer starts, as text.
 *
 * `$1` is the participant. `::text` rather than a `Date`, because the value is
 * handed straight back to {@link ACKNOWLEDGE_CHANGES_SQL} as a parameter and a
 * `timestamptz` rendered by Postgres and parsed by Postgres is exact, where a
 * JavaScript `Date` is milliseconds and loses the microseconds a cursor is
 * compared on.
 */
export const VIEWER_START_SQL = `
  SELECT GREATEST(p."joinedAt", gl."generatedAt")::text AS "start"
  FROM "basket_participants" p
  JOIN "baskets" gl ON gl.id = p."basketId"
  WHERE p.id = $1::uuid
`;

/**
 * "This change belongs to a list this basket covers, and is still served."
 *
 * `$1` is the change, `$2` the coverage, `$3` the retention. Asked before the
 * upsert below, so a `through` naming a change of somebody else's list is a
 * `not_found` rather than a write that quietly does nothing: the two are
 * different answers and a client can only correct one of them.
 */
export const COVERED_CHANGE_SQL = `
  SELECT ch.id AS "id"
  FROM "list_line_changes" ch
  WHERE ch.id = $1::uuid
    AND ch."listId" = ANY($2::uuid[])
    AND ch."createdAt" >= now() - ($3::double precision * interval '1 millisecond')
`;

/**
 * Move this viewer's cursor to the change they drew (section 6).
 *
 * `$1` is the participant, `$2` the change, `$3` the viewer's `start` as text and
 * `$4` the coverage.
 *
 * **One statement**, so `seenThrough` is copied from the change's own column
 * inside the database and no timestamp passes through JavaScript to lose its
 * microseconds. `ackedAt` is `now()`, which is what the mark window is measured
 * from.
 *
 * The `ON CONFLICT` shifts the old `seenThrough` into `seenFrom`, which is what
 * makes the just acknowledged changes **linger** rather than vanish, and its
 * `WHERE` is what makes the route idempotent: a `through` at or before the cursor
 * writes nothing, so two phones of one account racing each other cannot move a
 * cursor backwards.
 *
 * The `SELECT` finds no row when the change is at or before `start`, so a viewer
 * cannot acknowledge their way behind the moment they joined.
 */
export const ACKNOWLEDGE_CHANGES_SQL = `
  INSERT INTO "basket_change_cursors" ("participantId", "seenFrom", "seenThrough", "ackedAt")
  SELECT $1::uuid, $3::timestamptz, ch."createdAt", now()
  FROM "list_line_changes" ch
  WHERE ch.id = $2::uuid
    AND ch."listId" = ANY($4::uuid[])
    AND ch."createdAt" > $3::timestamptz
  ON CONFLICT ("participantId") DO UPDATE
    SET "seenFrom" = "basket_change_cursors"."seenThrough",
        "seenThrough" = EXCLUDED."seenThrough",
        "ackedAt" = now()
    WHERE "basket_change_cursors"."seenThrough" < EXCLUDED."seenThrough"
`;

/** One change, as every read of the table answers it. */
export interface ChangeRow {
  id: string;
  createdAt: Date;
  listId: string;
  lineId: string;
  kind: LineChangeKind;
  contentBefore: string | null;
  contentAfter: string | null;
  quantityBefore: number | null;
  quantityAfter: number | null;
  approvalBefore: LineApprovalStatus | null;
  approvalAfter: LineApprovalStatus | null;
  categoryIdBefore: string | null;
  categoryIdAfter: string | null;
  mergedIntoLineId: string | null;
  /** Newer than what this viewer acknowledged. */
  unseen: boolean;
}

/** What decides the key of a line that holds no product. */
export interface LineIdentity {
  content: string;
  unit: string;
  /** The category it stored, or null (plan 0298). */
  categoryId: string | null;
  /**
   * Whether it held a product then. Only the survivor of a merge has it. A line
   * without it is keyed by the product it counts as now.
   */
  heldProduct?: boolean;
}

/** One row of {@link MARKED_CHANGES_SQL}. */
export interface MarkedChangeRow extends ChangeRow {
  /**
   * What the line was before a rename, a category edit or a merge took it, or
   * null when it was not in the basket then and for every other kind.
   */
  stoodAs: LineIdentity | null;
  /**
   * What the line that a merge kept was before it, or null when it was not in
   * the basket then or did not move, for every other kind, and for a merge that
   * did not record it.
   */
  survivorStoodAs: LineIdentity | null;
  /**
   * What the change made of it. Set whenever {@link stoodAs} or
   * {@link survivorStoodAs} is.
   */
  becameAs: LineIdentity | null;
}

/** One row of {@link BASKET_CHANGES_PAGE_SQL}: a change with its actor. */
export interface ChangePageRow extends ChangeRow {
  actorUserId: string | null;
  actorParticipantId: string | null;
  /**
   * The basket the write came **through**, which is how a reader learns that the
   * actor is one of this basket's own people without a query: a change stamped
   * with this basket was made by a participant of it.
   */
  basketId: string | null;
  /**
   * The owner of the basket an outside buy was made through, or null (plan
   * 0203, section 5). Loaded only for a buy through another basket on a list
   * this reader was served, so it needs no redaction after the query.
   */
  originOwnerUserId: string | null;
}

/** One row of {@link REMOVING_CHANGES_SQL}: the newest removal of one line. */
export interface RemovingChangeRow extends Omit<ChangeRow, 'unseen'> {
  /** Still marked for this viewer, which decides `mark` on the row. */
  marked: boolean;
}

/**
 * One row of {@link CHANGE_LINES_SQL}: a line a change names, deleted or not.
 *
 * The same shape {@link CoveredLineRow} has, and an alias rather than a second
 * declaration of it: the two statements select the same columns on purpose, so the
 * fold can put a covered line and a line that left side by side and group both by
 * the same merge key.
 */
export type ChangeLineRow = CoveredLineRow;

/** The one row {@link UNSEEN_CHANGE_COUNT_SQL} answers. */
export interface UnseenCountRow {
  count: number;
}

/** The one row {@link VIEWER_START_SQL} answers. */
export interface ViewerStartRow {
  start: string;
}
