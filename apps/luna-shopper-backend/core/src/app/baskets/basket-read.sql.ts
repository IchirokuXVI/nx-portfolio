import type {
  LineApprovalStatus,
  LineUnit,
} from '@portfolio/luna-shopper/contracts';
import { WRITABLE_LIST } from '../baskets/basket.sql';
import { basketLineBuys } from '../lists/trips/basket-asked.sql';
import { OPEN_GENERATED_BASKET } from './open-basket.sql';

/**
 * The six reads behind a basket (plan 0136, section 3; plan 0137, section 3;
 * plan 0188).
 *
 * Raw SQL rather than a query builder, for the reason `basket.sql.ts`
 * gives at length: every camelCase column is quoted by hand, because TypeORM does
 * not rewrite `alias.property` inside a raw select expression, and an unquoted
 * `ll."listId"` reaches Postgres as `listid` and fails at runtime where no mocked
 * repository could catch it.
 *
 * **None of them is per line.** A basket read is the session, the covered lines,
 * their product sets, the settlements in scope, what other baskets bought
 * lately and the standing skips, whatever the basket holds.
 */

/**
 * How far back the session scan looks. `$2` of {@link BASKET_SESSION_SQL}.
 *
 * A session longer than this is cut at the edge, which is accepted and is why
 * the constant sits beside the query rather than in a configuration file: a
 * single trip through a shop is hours, and an unbounded scan would grow without
 * limit on an account that has shopped for years.
 */
export const BASKET_SESSION_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The current shopping session of a basket that never ends. `$1` is the basket,
 * `$2` is {@link BASKET_SESSION_LOOKBACK_MS}, `$3` is `PURCHASE_SESSION_GAP_MS`.
 *
 * A `LIVE` basket has no end, so "what has been bought" cannot mean "everything
 * ever". The answer is the newest run of standing purchases in which no two
 * neighbours are further apart than the gap, **and only when that run is still
 * going**, which is what the `HAVING` asks: the newest purchase has to be within
 * one gap of now.
 *
 * It answers at most one row. No row means there is no current session, so
 * `bought` is zero on every row of the basket and yesterday's shop does not
 * reappear as today's progress.
 *
 * ## `now()` is the database's clock
 *
 * Neither an application server nor a device decides where a session ends. The
 * same reasoning as `LOOSE_ROWS_CTE`, which numbers a list's loose sessions with
 * the same window: two readers must not disagree about which purchases are in
 * the session because their clocks differ by a minute.
 *
 * The order is `("settledAt", id)` everywhere, so two purchases written in the
 * same microsecond still have one answer to which came first.
 */
export const BASKET_SESSION_SQL = `
  WITH "scoped" AS (
    SELECT s.id AS "id", s."settledAt" AS "settledAt"
    FROM "line_settlements" s
    WHERE s."basketId" = $1::uuid
      AND s."revertedAt" IS NULL
      AND s."settledAt" >= now() - ($2::double precision * interval '1 millisecond')
  ),
  "marked" AS (
    SELECT x.*,
           CASE
             WHEN x."settledAt" - LAG(x."settledAt") OVER w
                  > ($3::double precision * interval '1 millisecond')
             THEN 1
             ELSE 0
           END AS "starts"
    FROM "scoped" x
    WINDOW w AS (ORDER BY x."settledAt", x."id")
  ),
  "numbered" AS (
    SELECT m.*,
           SUM(m."starts") OVER (ORDER BY m."settledAt", m."id") AS "session"
    FROM "marked" m
  )
  SELECT MIN(n."settledAt") AS "startedAt"
  FROM "numbered" n
  WHERE n."session" = (SELECT MAX("session") FROM "numbered")
  HAVING MAX(n."settledAt")
         >= now() - ($3::double precision * interval '1 millisecond')
`;

/** The one row {@link BASKET_SESSION_SQL} answers, or none. */
export interface BasketSessionRow {
  startedAt: Date;
}

/**
 * "A purchase somebody made lately, and not through this basket" (plan 0188),
 * for a `line_settlements` row under `settlementAlias`.
 *
 * `basketParam` is the reading basket and `gapParam` is
 * `PURCHASE_SESSION_GAP_MS`, or null to answer no for every purchase. The
 * caller says which line: this fragment is the rest of the rule.
 *
 * One fragment, read by the covered lines and by {@link BASKET_ELSEWHERE_SQL},
 * so the read cannot select a line for a purchase it then fails to load, or
 * load one it did not select.
 *
 * - **`IS DISTINCT FROM`, not `<>`.** A buy made on the zone list page is a
 *   loose buy with a null `basketId`, and `NULL <> $2` is null, which a `WHERE`
 *   reads as false. A loose buy is "not of this basket" and has to count.
 * - **`BOUGHT` alone.** Another basket's "the shop had none" says nothing about
 *   this one's row: the line still has its quantity and is a row anyway.
 * - **`now()` is the database's clock**, for the reason {@link
 *   BASKET_SESSION_SQL} gives about its own window.
 * - **A null gap answers false**, which is how a finished basket opts out: the
 *   rule holds only while a basket is open.
 *
 * Beside a line id it is one range on `ix_settlements_line`, which is
 * `("lineId", "settledAt" DESC)`: the line, then the newest purchases first,
 * stopping at the window.
 */
export function boughtElsewhere(
  settlementAlias: string,
  basketParam: string,
  gapParam: string
): string {
  const s = settlementAlias;
  return `${s}."basketId" IS DISTINCT FROM ${basketParam}::uuid
            AND ${s}."outcome" = 'BOUGHT'
            AND ${s}."revertedAt" IS NULL
            AND ${s}."settledAt"
                >= now() - (${gapParam}::double precision * interval '1 millisecond')`;
}

/**
 * The lines a basket shows. `$1` is the covered list ids, `$2` the basket, `$3`
 * the session start or null for no lower bound, `$4` whether any purchase is in
 * scope at all, `$5` the window of {@link boughtElsewhere} in milliseconds, or
 * null for a basket that is not open.
 *
 * Four predicates carry rules, and the last is the one that is easy to miss:
 *
 * - **`deletedAt IS NULL`** (plan 0132). A line the household deleted is not on
 *   anybody's list, so it is not a row here either. Its purchases survive on the
 *   settlement, which is what that plan bought.
 * - **`approvalStatus IN ('APPROVED', 'PENDING')`.** A `PENDING` line is a
 *   request nobody has agreed to yet and is still coverable, because plan 0092
 *   made one adoptable and plan 0136 section 5.4 lets one be bought. A
 *   `REJECTED` line is a decision, and a decision is not shopping.
 * - **`quantity > 0` OR a purchase in scope.** The second half is what keeps a
 *   row on the screen after it is bought to zero, so the revert has something to
 *   be pressed on. Without it a settle would make its own row vanish.
 * - **OR a purchase somebody else made lately** (plan 0188). Two people shop
 *   one list from two baskets, and the half above kept the row for the buyer
 *   alone: in every other basket it vanished under the thumb. A line bought
 *   lately is a row even at zero, whoever bought it.
 * - **No `LIMIT`.** The cap is on rows and a row is several lines, so it cannot
 *   be applied here. It is applied to the grouping, in TypeScript.
 *
 * Ordered by `("createdAt", id)`, which is what makes the first line of a group
 * its anchor: the oldest ask for a thing names the row.
 */
export function coveredLinesSql(narrow: CoveredLineNarrowing): string {
  const extra = narrow === 'LINES' ? 'AND ll.id = ANY($6::uuid[])' : '';
  return `
  SELECT
    ll.id AS "id",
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
  WHERE ll."listId" = ANY($1::uuid[])
    AND ll."deletedAt" IS NULL
    AND ll."approvalStatus" IN ('APPROVED', 'PENDING')
    AND (
      ll.quantity > 0
      OR (
        $4::boolean
        AND EXISTS (
          SELECT 1
          FROM "line_settlements" s
          WHERE s."lineId" = ll.id
            AND s."basketId" = $2::uuid
            AND s."revertedAt" IS NULL
            AND ($3::timestamptz IS NULL OR s."settledAt" >= $3::timestamptz)
        )
      )
      OR (
        $5::double precision IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM "line_settlements" e
          WHERE e."lineId" = ll.id
            AND ${boughtElsewhere('e', '$2', '$5')}
        )
      )
    )
    ${extra}
  ORDER BY ll."createdAt", ll.id
`;
}

/**
 * Which slice of the coverage a read wants.
 *
 * `ALL` is the basket read.
 *
 * `LINES` is the lines somebody named, by id, as `$6`: the patch of plan 0204,
 * and every write on a row since plan 0201, which names its lines and never
 * rebuilds a row from a key. A line of those that the statement does not answer
 * is not a row of the basket, by the same four predicates the read applies.
 */
export type CoveredLineNarrowing = 'ALL' | 'LINES';

/** Every covered line of the basket. `$1` to `$5` as above. */
export const COVERED_LINES_SQL = coveredLinesSql('ALL');

/** The lines a write named, of those the basket shows. `$6` is their ids. */
export const COVERED_LINES_BY_ID_SQL = coveredLinesSql('LINES');

/**
 * The lines a **finished** trip asked for, as it asked them (plan 0209,
 * section 1.1). `$1` is the basket ids.
 *
 * The same row as {@link COVERED_LINES_SQL}, read from `basket_trip_rows`, which
 * the finish wrote, and not from the lists as they stand now. So a finished
 * basket's numbers stop when it finishes:
 *
 * - **`quantity` is what is still left of `asked`** after the units of this
 *   basket's purchases that met the ask (`applied`, plan 0274), never below
 *   zero. The read adds those units back, so a row asks exactly what the trip
 *   row says, also after a buy above the ask. A line the household raised or
 *   lowered afterwards does not move it.
 * - **A list the owner lost is still read.** The trip happened, and the trips
 *   read of `lists/trips/basket-asked.sql.ts` answers its frozen rows with no
 *   access check either. The redaction of the reader is applied afterwards, as
 *   on an open basket.
 * - **A line deleted after the finish is still read.** Its row stays in
 *   `list_lines` (plan 0132), so its name is still there to draw.
 *
 * The name, the products and the favourite are today's: only the numbers are
 * frozen (plan 0209, section 1.1, "what stays live").
 *
 * The purchases are this basket's standing buys, the definition every reader
 * of a trip uses. Ordered by basket, then by `("createdAt", id)` as the covered
 * lines are, so the first line of a group is its anchor on both reads.
 */
export const FROZEN_LINES_SQL = `
  SELECT
    r."basketId" AS "basketId",
    ll.id AS "id",
    r."listId" AS "listId",
    ll.content AS "content",
    GREATEST(r."asked" - b."applied", 0)::int AS "quantity",
    -- What "asked" counts, frozen beside it (plan 0246, section 3.4).
    r."unit"::text AS "unit",
    ll."pieceEstimate" AS "pieceEstimate",
    ll."pieceEstimateUnit"::text AS "pieceEstimateUnit",
    ll.version AS "version",
    ll."itemSetHash" AS "itemSetHash",
    ll."favoriteItemId" AS "favoriteItemId",
    ll."preferredSupermarketId" AS "preferredSupermarketId",
    ll."categoryId" AS "categoryId",
    ll."approvalStatus" AS "approvalStatus",
    ll."createdAt" AS "createdAt"
  FROM "basket_trip_rows" r
  JOIN "list_lines" ll ON ll.id = r."lineId"
  -- Within one line, and in the unit of the trip row (plan 0246, section
  -- 3.5): a buy in another unit is never subtracted from what it asked.
  ${basketLineBuys('r."basketId"', 'r."lineId"', 'r."unit"')}
  WHERE r."basketId" = ANY($1::uuid[])
  ORDER BY r."basketId", ll."createdAt", ll.id
`;

/** One row of {@link FROZEN_LINES_SQL}: a covered line, and its basket. */
export interface FrozenLineRow extends CoveredLineRow {
  basketId: string;
}

/** One row of {@link COVERED_LINES_SQL}: one covered list line. */
export interface CoveredLineRow {
  id: string;
  listId: string;
  content: string;
  quantity: number;
  /** What `quantity` counts (plan 0246, section 3.4). */
  unit: string;
  /** What the line says one piece weighs or holds (plan 0299), or null. */
  pieceEstimate: number | null;
  pieceEstimateUnit: LineUnit | null;
  /** `list_lines.version`, which orders two patches of one line (plan 0204). */
  version: number;
  itemSetHash: string | null;
  /** The favourite of the line (plan 0199), which a basket row follows (0201). */
  favoriteItemId: string | null;
  /** The chain the line prefers (velista 0135), or null for any (plan 0283). */
  preferredSupermarketId: string | null;
  approvalStatus: LineApprovalStatus;
  createdAt: Date;
  /** The category the line stores (plan 0297), part of its row (plan 0298). */
  categoryId: string | null;
}

/**
 * The product sets of the covered lines, in attachment order. `$1` is the line
 * ids.
 *
 * One query for every line rather than a relation load per line: a basket reads a
 * few hundred lines and the N+1 would be the whole cost of the read. It came
 * from `basket.sql.ts`, where the generation run used it for exactly the
 * same job.
 */
export const COVERED_LINE_ITEMS_SQL = `
  SELECT lli."lineId" AS "lineId", lli."itemId" AS "itemId"
  FROM "list_line_items" lli
  WHERE lli."lineId" = ANY($1::uuid[])
  ORDER BY lli."lineId", lli.position ASC, lli."createdAt" ASC
`;

/** One row of {@link COVERED_LINE_ITEMS_SQL}. */
export interface CoveredLineItemRow {
  lineId: string;
  itemId: string;
}

/**
 * This basket's standing purchases of these lines, in scope. `$1` is the basket,
 * `$2` the line ids, `$3` the session start or null, `$4` the skip window in
 * milliseconds.
 *
 * It rides `ix_settlements_basket_live` from plan 0134, which is
 * `("basketId", "lineId", "settledAt")` over the standing rows: exactly this
 * query's three predicates and its order.
 *
 * Oldest first per line, so the caller reading the newest act of a row takes the
 * last entry rather than sorting again.
 *
 * ## `fresh`, and why it is computed here
 *
 * A `LIVE` basket's "the shop had none" runs out with the skip window (plan
 * 0137, section 4), and the comparison is the database's rather than an
 * application server's: two readers must not disagree about whether a close
 * still holds because their clocks differ by a minute. It is computed for every
 * row and read for none of a `GENERATED` basket's, where the close holds until
 * the trip is finished.
 */
export const BASKET_SETTLEMENTS_SQL = `
  SELECT
    s.id AS "id",
    s."lineId" AS "lineId",
    s."outcome"::text AS "outcome",
    s.quantity AS "quantity",
    s."applied" AS "applied",
    s."unit"::text AS "unit",
    s."settledAt" AS "settledAt",
    s."settledByParticipantId" AS "settledByParticipantId",
    s."itemId" AS "itemId",
    (s."settledAt" > now() - ($4::double precision * interval '1 millisecond'))
      AS "fresh"
  FROM "line_settlements" s
  WHERE s."basketId" = $1::uuid
    AND s."lineId" = ANY($2::uuid[])
    AND s."revertedAt" IS NULL
    AND ($3::timestamptz IS NULL OR s."settledAt" >= $3::timestamptz)
  ORDER BY s."lineId", s."settledAt", s.id
`;

/**
 * The standing purchases of several finished baskets, for their history counts
 * (plan 0209, section 1.2). `$1` is the basket ids, `$2` the skip window in
 * milliseconds.
 *
 * {@link BASKET_SETTLEMENTS_SQL} for a page of baskets at once, with the basket
 * beside each row. A finished basket is a `GENERATED` one, so every standing
 * purchase it made is in scope and there is no lower bound. The lines are not
 * narrowed: a purchase of a line with no trip row joins no entry and counts
 * nowhere, as on the screen.
 */
export const BASKETS_SETTLEMENTS_SQL = `
  SELECT
    s."basketId" AS "basketId",
    s.id AS "id",
    s."lineId" AS "lineId",
    s."outcome"::text AS "outcome",
    s.quantity AS "quantity",
    s."applied" AS "applied",
    s."unit"::text AS "unit",
    s."settledAt" AS "settledAt",
    s."settledByParticipantId" AS "settledByParticipantId",
    s."itemId" AS "itemId",
    (s."settledAt" > now() - ($2::double precision * interval '1 millisecond'))
      AS "fresh"
  FROM "line_settlements" s
  WHERE s."basketId" = ANY($1::uuid[])
    AND s."revertedAt" IS NULL
  ORDER BY s."basketId", s."lineId", s."settledAt", s.id
`;

/** One row of {@link BASKETS_SETTLEMENTS_SQL}. */
export interface BasketsSettlementRow extends BasketSettlementRow {
  basketId: string;
}

/** One row of {@link BASKET_SETTLEMENTS_SQL}: one standing purchase in scope. */
export interface BasketSettlementRow {
  id: string;
  lineId: string;
  outcome: string;
  quantity: number;
  /** How many of `quantity` met what the line asked (plan 0274). */
  applied: number;
  /** What `quantity` counts (plan 0246, section 3.5). */
  unit: string;
  settledAt: Date;
  settledByParticipantId: string | null;
  /**
   * The product the buy named, or null. The latest of them in the trip is what
   * the line counts as (plan 0201, section 1).
   */
  itemId: string | null;
  /** Inside the skip window, by the database's clock. Read for `LIVE` alone. */
  fresh: boolean;
}

/**
 * What other baskets bought of these lines lately, one row per line (plan
 * 0188). `$1` is the reading basket, `$2` the line ids, `$3` the window in
 * milliseconds.
 *
 * It answers a **count, a time and one boolean, and nothing else**, which is
 * the redaction: the row a reader is served must not name who bought, so the
 * participant, the account and the basket of the purchase are never selected. A
 * column this statement does not load cannot leak through a mapper that forgot
 * to drop it (plan 0130, section 6).
 *
 * `throughBasket` is whether the **newest** of those purchases was made through
 * a basket (plan 0203, section 3). It decides between the two notes of a row,
 * "bought from another shopping list" and "bought from the list". A boolean,
 * never the id of that basket. The order is `("settledAt", id)`, as everywhere,
 * so two purchases of one instant still have one newest.
 *
 * Summed here rather than in TypeScript because nothing downstream wants the
 * purchases apart: the row says how many and when the newest was.
 *
 * The predicate is {@link boughtElsewhere}, the same one that selected the
 * line, so the two cannot disagree.
 */
export const BASKET_ELSEWHERE_SQL = `
  SELECT s."lineId" AS "lineId",
         SUM(s.quantity)::int AS "quantity",
         MAX(s."settledAt") AS "settledAt",
         (array_agg(
            (s."basketId" IS NOT NULL)
            ORDER BY s."settledAt" DESC, s.id DESC
          ))[1] AS "throughBasket"
  FROM "line_settlements" s
  -- Within one line, and in the line's unit (plan 0246, section 3.5): a buy
  -- made before the line changed its unit is not a count of what it asks.
  JOIN "list_lines" sl ON sl.id = s."lineId" AND sl."unit" = s."unit"
  WHERE s."lineId" = ANY($2::uuid[])
    AND ${boughtElsewhere('s', '$1', '$3')}
  GROUP BY s."lineId"
`;

/** One row of {@link BASKET_ELSEWHERE_SQL}: one line's purchases elsewhere. */
export interface BasketElsewhereRow {
  lineId: string;
  /** Units bought through other baskets, or through none, inside the window. */
  quantity: number;
  /** The newest of those purchases. */
  settledAt: Date;
  /** That newest purchase was made through a basket, and not on the list page. */
  throughBasket: boolean;
}

/**
 * "This skip still stands", for a `basket_line_skips` row aliased `k` (plan
 * 0137, section 3).
 *
 * A skip stands while nobody took it back **and** its basket has no standing
 * settlement on that line later than it. The second half is the whole of section
 * 3.1: the settle, the revert and any later path that buys through a basket end
 * a skip without naming one, because a rule that lives in one `WHERE` cannot be
 * forgotten by the fourth writer. A purchase taken back stops being standing, so
 * the skip comes back with no write either.
 *
 * It filters on **no outcome**. A close ends a skip that came before it and a
 * skip ends a close that came before it, so only the newer of the two acts is
 * ever left standing and the state order of plan 0130 section 4 then answers
 * correctly in both directions.
 *
 * One definition, read by the basket and by the two writes, so none of them can
 * disagree with the others about what is still skipped.
 */
export const SKIP_STANDS = `
    k."revertedAt" IS NULL
    AND NOT EXISTS (
      SELECT 1
      FROM "line_settlements" s
      WHERE s."basketId" = k."basketId"
        AND s."lineId" = k."lineId"
        AND s."revertedAt" IS NULL
        AND s."settledAt" > k."skippedAt"
    )`;

/**
 * The standing skips of one basket, newest per line. `$1` is the basket, `$2`
 * the skip window in milliseconds (plan 0137, section 3).
 *
 * A skip **stands** while it was not taken back and this basket has no standing
 * settlement on that line later than it. That second half is the whole of
 * section 3.1: the settle, the revert and any later path that buys through a
 * basket end a skip without naming one, because a rule that lives in one
 * `WHERE` cannot be forgotten by the fourth writer, and a purchase taken back
 * puts the skip back with no write either.
 *
 * **It filters on no outcome**, on purpose. A close ends a skip that came before
 * it and a skip ends a close that came before it, so only the newer of the two
 * acts is left standing and the state order of plan 0130 section 4 then gives
 * the right answer in both directions.
 *
 * `fresh` is the twelve hour window, computed against the database's `now()` for
 * the reason {@link BASKET_SESSION_SQL} gives about its own: two readers must
 * agree, and `basket-rows.ts` receives booleans and never a clock.
 *
 * The `NOT EXISTS` is one index lookup per standing skip on
 * `ix_settlements_basket_line`, and a basket holds a handful of skips.
 */
export const STANDING_SKIPS_SQL = `
  SELECT DISTINCT ON (k."lineId")
         k."lineId" AS "lineId",
         k."skippedAt" AS "skippedAt",
         k."skippedByParticipantId" AS "skippedByParticipantId",
         (k."skippedAt" > now() - ($2::double precision * interval '1 millisecond'))
           AS "fresh"
  FROM "basket_line_skips" k
  WHERE k."basketId" = $1::uuid
    AND ${SKIP_STANDS}
  ORDER BY k."lineId", k."skippedAt" DESC, k.id DESC
`;

/**
 * Which of these lines already carry a standing skip of this basket. `$1` is the
 * basket, `$2` the line ids.
 *
 * The `PUT` asks it through its own transaction's manager, so it sees the
 * purchases and the skips that transaction has written, and inserts a row only
 * for an entry that has none (plan 0137, section 5.1). That is what makes a
 * second `PUT` write nothing.
 *
 * It shares {@link SKIP_STANDS} with the read, which is the point: a skip the
 * read calls standing and the write calls gone would let one row be skipped
 * twice.
 */
export const STANDING_SKIP_LINES_SQL = `
  SELECT DISTINCT k."lineId" AS "lineId"
  FROM "basket_line_skips" k
  WHERE k."basketId" = $1::uuid
    AND k."lineId" = ANY($2::uuid[])
    AND ${SKIP_STANDS}
`;

/**
 * Which of these lines this basket holds an unreverted skip on. `$1` is the
 * basket, `$2` the line ids.
 *
 * The `DELETE` asks it under the lock, immediately before
 * {@link REVERT_SKIPS_SQL}, so it knows which entries actually changed and
 * announces those alone.
 *
 * **Standing or not**, which is where it differs from
 * {@link STANDING_SKIP_LINES_SQL}: section 5.2 marks a skip a purchase already
 * ended, so it has to name one too.
 *
 * A separate statement rather than a `RETURNING` on the update, because what
 * TypeORM's `manager.query` hands back for an `UPDATE ... RETURNING` is not the
 * plain row array a `SELECT` gives, and a rule that only works when the driver
 * shapes its answer a particular way is a rule that breaks silently: the
 * announce simply stops firing, and nothing fails.
 */
export const UNREVERTED_SKIP_LINES_SQL = `
  SELECT DISTINCT k."lineId" AS "lineId"
  FROM "basket_line_skips" k
  WHERE k."basketId" = $1::uuid
    AND k."lineId" = ANY($2::uuid[])
    AND k."revertedAt" IS NULL
`;

/**
 * Take back every skip this basket still holds on these lines. `$1` is the
 * basket, `$2` the line ids, `$3` the participant taking them back.
 *
 * **Standing or not** (plan 0137, section 5.2). Marking one a purchase already
 * ended costs nothing and leaves no stray row that a later revert of that
 * purchase could bring back to life. Finding none is not an error.
 */
export const REVERT_SKIPS_SQL = `
  UPDATE "basket_line_skips" k
  SET "revertedAt" = now(),
      "revertedByParticipantId" = $3::uuid
  WHERE k."basketId" = $1::uuid
    AND k."lineId" = ANY($2::uuid[])
    AND k."revertedAt" IS NULL
`;

/**
 * One line id, as {@link STANDING_SKIP_LINES_SQL} and
 * {@link UNREVERTED_SKIP_LINES_SQL} answer it.
 */
export interface BasketSkipLineRow {
  lineId: string;
}

/** One row of {@link STANDING_SKIPS_SQL}: one line's newest standing skip. */
export interface BasketLineSkipRow {
  lineId: string;
  skippedAt: Date;
  skippedByParticipantId: string;
  fresh: boolean;
}

/**
 * "This basket holds no fresh skip on this line" (plan 0137, section 5.4).
 *
 * A household is told "Marta is buying this" so that nobody buys it twice, and
 * Marta has said she is not buying it today, so the line is free again. The
 * claim and the coverage test both ask it, from the one definition, so a line
 * the suggestions offer back while the claim calls it taken cannot happen.
 *
 * **Fresh, not merely standing.** A skip that outlived its window says nothing
 * about the claim any more, and a stale one holding a line free for ever would
 * be a claim that expired quietly rather than one that was released.
 *
 * When the window runs out **no event fires**, because nothing happened except
 * the clock: a cold read says claimed and a socket that was listening still says
 * free until the next event on that line. Plan 0052 section 4.1 accepted exactly
 * that for the claim window itself, and a sweep emitting an event per expired
 * skip is more machinery than a twelve hour courtesy deserves.
 */
export function noFreshSkip(
  basketAlias: string,
  lineAlias: string,
  windowParam: string
): string {
  return `NOT EXISTS (
    SELECT 1
    FROM "basket_line_skips" k
    WHERE k."basketId" = ${basketAlias}.id
      AND k."lineId" = ${lineAlias}.id
      AND k."skippedAt"
          > now() - (${windowParam}::double precision * interval '1 millisecond')
      AND ${SKIP_STANDS}
  )`;
}

/**
 * "An open trip covers this line's list", as one fragment (plan 0136, section
 * 7.3).
 *
 * The claim and the suggestions both ask it, and they are written against this
 * one definition so that they cannot disagree: a line the suggestions call
 * claimed and the claim calls free would put the same line in two states on one
 * screen.
 *
 * `lineAlias` is the `list_lines` row being asked about, `sinceParam` is the
 * oldest a basket may have been generated and still claim anything, which is
 * `LineClaimService.since`, and `skipWindowParam` is `LineClaimService.skipWindow`.
 *
 * **A basket a shopper skipped this line on does not cover it** (plan 0137,
 * section 5.4). The suggestions share the fragment, so a skipped line can be
 * suggested to the household again, and that is the intended consequence rather
 * than an accident: nobody is out buying it.
 *
 * **It answers for `GENERATED` baskets alone.** The permanent basket has no
 * `basket_sources` rows, so the join excludes it before `OPEN_GENERATED_BASKET`
 * has to: it covers every list its owner can write, and a claim over all of them
 * would tell every household that somebody is always out buying everything.
 *
 * {@link WRITABLE_LIST} is imported rather than restated, so the claim and the
 * coverage cannot disagree about which lists a basket reads.
 */
export function openBasketCoversLine(
  lineAlias: string,
  sinceParam: string,
  skipWindowParam: string
): string {
  return `EXISTS (
    SELECT 1
    FROM "shopping_lists" sl
    JOIN "basket_sources" bs
      ON bs."zoneId" = sl."zoneId"
     AND (bs."listId" IS NULL OR bs."listId" = sl.id)
    JOIN "baskets" gl ON gl.id = bs."basketId"
    JOIN "zone_memberships" m
      ON m."zoneId" = sl."zoneId" AND m."userId" = gl."ownerUserId"
    WHERE sl.id = ${lineAlias}."listId"
      AND ${OPEN_GENERATED_BASKET}
      AND gl."generatedAt" >= ${sinceParam}::timestamptz
      AND ${WRITABLE_LIST}
      AND ${noFreshSkip('gl', lineAlias, skipWindowParam)}
  )`;
}

/**
 * The lists a reader was served, named for a caption. `$1` is the list ids.
 *
 * One query rather than `namesOfLists` plus a second read for the zone, because
 * `BasketListRef` carries the zone's id as well as its name and the caption
 * ("from Weekly shop, in Flat 3B") needs both.
 *
 * **It does no access check and must not be called without one.** The caller
 * passes the lists the redaction has already decided are served, which is the
 * rule `namesOfLists` states for itself: a reader who may not have the names
 * costs no query rather than costing one and having the answer discarded.
 *
 * A list deleted since simply drops out, which is the intended answer rather
 * than an error: naming fewer households is better than a raw id.
 */
export const BASKET_LIST_REFS_SQL = `
  SELECT sl.id AS "listId",
         sl.name AS "name",
         sl."zoneId" AS "zoneId",
         z.name AS "zoneName",
         sl."autoApproveLines" AS "autoApproveLines"
  FROM "shopping_lists" sl
  JOIN "zones" z ON z.id = sl."zoneId"
  WHERE sl.id = ANY($1::uuid[])
  ORDER BY z.name, sl.name, sl.id
`;

/**
 * The lines of these lists that hold one product among their products (plan
 * 0201, section 5). `$1` is the list ids, `$2` the product.
 *
 * A line at zero is answered too, which is the point: a list that asked for a
 * product before holds its line at zero, and the page raises that line instead
 * of making a second one. A deleted line and a rejected one are not answered,
 * for the reasons {@link coveredLinesSql} gives.
 *
 * Oldest first for each list, so the caller takes the first.
 */
export const LINES_HOLDING_ITEM_SQL = `
  SELECT ll.id AS "lineId",
         ll."listId" AS "listId",
         ll.content AS "content",
         ll.quantity AS "quantity"
  FROM "list_lines" ll
  WHERE ll."listId" = ANY($1::uuid[])
    AND ll."deletedAt" IS NULL
    AND ll."approvalStatus" IN ('APPROVED', 'PENDING')
    AND EXISTS (
      SELECT 1
      FROM "list_line_items" lli
      WHERE lli."lineId" = ll.id
        AND lli."itemId" = $2::uuid
    )
  ORDER BY ll."listId", ll."createdAt", ll.id
`;

/** One row of {@link LINES_HOLDING_ITEM_SQL}. */
export interface LineHoldingItemRow {
  lineId: string;
  listId: string;
  content: string;
  quantity: number;
}

/** One row of {@link BASKET_LIST_REFS_SQL}. */
export interface BasketListRefRow {
  listId: string;
  name: string;
  zoneId: string;
  zoneName: string;
  /**
   * Whether the list approves its lines by itself, which decides whether an
   * edit reopens approval (plan 0283). Read here and never put on the wire.
   */
  autoApproveLines: boolean;
}
