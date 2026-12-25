import type { LineUnit } from '@portfolio/luna-shopper/contracts';
import { openBasketCoversLine } from '../../baskets/basket-read.sql';
import { basketAskedCte } from '../trips/basket-asked.sql';

/**
 * The reads behind the lines a list suggests (plan 0123, sections 2 and 5).
 *
 * Raw SQL for the reason `trips.sql.ts` gives: every camelCase column is quoted by
 * hand, because TypeORM does not rewrite `alias.property` inside a raw select
 * expression, and every rule here is a `WHERE` no mocked repository could prove.
 *
 * Three statements, each over a set of lines and never one per line. The service
 * runs them one after the other, so a request never holds two pooled connections.
 *
 * **A basket trip is a `GENERATED` basket, always** (plan 0133, section 6). The
 * permanent basket holds every line its owner can write, so counting it would
 * hold every candidate and suggest nothing, for ever. The last ask read asks
 * it inside {@link basketAskedCte}; the candidates read asks it itself.
 *
 * **What an ended trip asked is read from `basket_trip_rows`** (plan 0135). Its
 * finish wrote the numbers down, so the last ask read goes through
 * {@link basketAskedCte} rather than naming origins, and it went on working
 * when plan 0136 dropped that table. The relation also answers for an `OPEN`
 * basket, from its coverage, and the read then sets that half aside with its
 * own `status <> 'OPEN'`: "ended" is a status here and nothing else.
 *
 * **"Live" is the claim's own test, and "ended" is the trip being over.** The
 * candidates read asks {@link openBasketCoversLine}, which is the claim's own
 * fragment and carries the claim's own window, from `LineClaimService.since`, so
 * a line is held exactly while a basket may claim it. The last ask read asks
 * for a trip that is no longer open, and it does not ask the window: an open
 * basket past it is finished by the sweep within one tick, and until then it is a
 * trip in progress rather than a trip to learn from.
 */

/**
 * The candidates of section 2: lines of the list at zero, approved, switched on
 * (plan 0301), bought at least once, and held by no open trip. `$1` is the
 * list, `$2` the oldest a basket may have been generated and still hold
 * anything, `$3` the skip window in milliseconds.
 *
 * **A trip a shopper skipped the line on does not hold it** (plan 0137, section
 * 5.4). The fragment carries that rule too, so the line is suggested back while
 * the skip is fresh. That is the intended consequence and not an accident:
 * nobody is out buying it.
 *
 * **The hold is coverage, and not `claimed`** (plan 0136, section 7.3). A claim
 * ends the moment the line is bought all the way through, which is the moment a
 * shopper still in the shop has just bought it. Suggesting it back then is wrong,
 * so this asks the wider question {@link openBasketCoversLine} answers: is a live
 * basket looking at this list at all, however much of the line is settled. The
 * line becomes a candidate when that basket ends.
 *
 * It is one fragment shared with the claim on purpose, so the two cannot
 * disagree: a line the suggestions offer back while the claim calls it taken
 * would be the same line in two states on one screen.
 *
 * A deleted line is skipped by hand (plan 0132). It has to be: a line at zero
 * that was bought before is precisely what the rest of this matches, so a
 * deleted one would be suggested back onto the list it was deleted from.
 *
 * `ix_lines_list_quantity` serves the list and the zero, and since plan 0132 it
 * holds only standing lines, so it serves the new predicate too. The purchase
 * `EXISTS` is an index lookup by line, on `ix_settlements_line`.
 */
export const SUGGESTION_CANDIDATES_SQL = `
  SELECT ll.id AS "lineId",
         ll."joinedAt" AS "joinedAt",
         ll."remindDays" AS "remindDays",
         ll."remindAmount" AS "remindAmount"
  FROM "list_lines" ll
  WHERE ll."listId" = $1::uuid
    AND ll."deletedAt" IS NULL
    AND ll."quantity" = 0
    AND ll."approvalStatus" = 'APPROVED'
    AND ll."remindEnabled"
    AND EXISTS (
      SELECT 1
      FROM "line_settlements" s
      WHERE s."lineId" = ll.id
        AND s."outcome" = 'BOUGHT'
        AND s."revertedAt" IS NULL
    )
    AND NOT ${openBasketCoversLine('ll', '$2', '$3')}
`;

/**
 * Every purchase of every candidate, in one statement. `$1` is the line ids.
 *
 * A purchase is a standing `BOUGHT` row. `NOT_AVAILABLE` rows carry no units and
 * reverted rows were taken back, so neither is a purchase. The rows come as they
 * are, one per settlement: folding the ones a single trip wrote is
 * `mergePurchases`, which is a pure function under a unit spec.
 *
 * `basketId` rides along for the quantity rule of plan 0142, section 8.2: the
 * estimate uses what a basket trip asked only while that trip is where the line
 * was last bought, or is newer than its last purchase. It is the raw column and
 * not a trip: a purchase made through a deleted basket names a row that is gone
 * and matches no trip, which is the right answer.
 *
 * `unit` is what the row's quantity counts and `lineUnit` what the line counts
 * now (plan 0246). They differ after a person changed the unit of the line. No
 * row is left out for it: a purchase in another unit is still a time the line
 * was bought, and only the amount asks the unit. `lineQuantity` is what the line
 * asks for now, the amount when no purchase is in its unit.
 */
export const SUGGESTION_PURCHASES_SQL = `
  SELECT s."lineId" AS "lineId",
         s."settledAt" AS "settledAt",
         s."quantity" AS "quantity",
         s."unit" AS "unit",
         ll."unit" AS "lineUnit",
         ll."quantity" AS "lineQuantity",
         s."basketId" AS "basketId"
  FROM "line_settlements" s
  JOIN "list_lines" ll ON ll.id = s."lineId"
  WHERE s."lineId" = ANY($1::uuid[])
    AND s."outcome" = 'BOUGHT'
    AND s."revertedAt" IS NULL
  ORDER BY s."lineId", s."settledAt", s.id
`;

/**
 * What the newest ended basket trip that asked for each candidate asked for it
 * (section 5). `$1` is the list, `$2` the line ids.
 *
 * One number per zone line, because sibling basket lines (plan 0094) each used
 * to carry a part of one ask. That sum is what a finished basket's trip rows
 * already hold (plan 0135), so this reads them rather than repeating it. A line
 * no ended basket ever asked for has no row, and the service falls back to its
 * last purchase.
 *
 * `DISTINCT ON` keeps the newest trip per line, by `generatedAt` and then by the
 * basket's id, so two baskets generated in the same microsecond still have one
 * answer.
 *
 * It answers **which** trip and **when** as well as how many (plan 0142,
 * section 8.2). Without those two the estimate cannot tell a basket that is
 * still the last word on the line from one last spring, and a household that
 * has shopped from the permanent basket every week since would go on being
 * offered what that old basket asked.
 */
export const SUGGESTION_LAST_ASKED_SQL = `
  WITH ${basketAskedCte(null)}
  SELECT DISTINCT ON (a."lineId")
         a."lineId" AS "lineId",
         a."asked" AS "asked",
         a."basketId" AS "tripId",
         gl."generatedAt" AS "startedAt"
  FROM "basket_asked" a
  JOIN "baskets" gl ON gl.id = a."basketId"
  WHERE a."lineId" = ANY($2::uuid[])
    AND a."asked" > 0
    AND gl."status" <> 'OPEN'
  ORDER BY a."lineId", gl."generatedAt" DESC, gl.id DESC
`;

/** One row of {@link SUGGESTION_CANDIDATES_SQL}. */
export interface CandidateRow {
  lineId: string;
  /** The line's place on its list (backend plan 0296), the last tie break. */
  joinedAt: Date | string;
  /** The chosen days and amount (plan 0301), or null for the calculated ones. */
  remindDays: number | null;
  remindAmount: number | null;
}

/** One row of {@link SUGGESTION_PURCHASES_SQL}. */
export interface PurchaseRow {
  lineId: string;
  settledAt: string | Date;
  quantity: number;
  /** What {@link quantity} counts: the unit of the line when it was settled. */
  unit: LineUnit;
  /** The unit of the line now, the same on every row of one line. */
  lineUnit: LineUnit;
  /** What the line asks for now, the same on every row of one line. */
  lineQuantity: number;
  /** The basket it was bought through, or null off the list page. */
  basketId: string | null;
}

/** One row of {@link SUGGESTION_LAST_ASKED_SQL}. */
export interface LastAskedRow {
  lineId: string;
  asked: number;
  /** The basket that asked, so the rule can ask whether it is still the newest. */
  tripId: string;
  startedAt: string | Date;
}
