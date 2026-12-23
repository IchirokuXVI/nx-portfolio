> **PR:** [#1257](https://github.com/IchirokuXVI/nx-portfolio/pull/1257)

# 0301: a line is suggested by time alone, and says when

> Asked for by the owner on 2026-12-22: "Lines won't be suggested anymore because they have
> been added to recent lists, it will only work based on time. In the sheet and line page you
> will see the time it takes for the app to suggest it again and you can change it. If you
> change it, it won't update by itself anymore. If the user removes the custom time, it goes
> back to the calculated time. If a line has been a lot of time without being bought (for
> example 4 times the suggested time), it won't get suggested anymore. This won't apply for
> suggested times set by the user."
>
> Added by him the same day: a line has three states (automatic, a chosen time, never), and
> "the amount to buy on the suggestion also needs to be recorded, or left empty so the app
> sets it".
>
> This plan is the server half. It removes the staple rule, stores what a person chose for a
> line, stops suggesting a line that went unbought for long, and adds one read that says what
> the app calculated for a line. Velista `0231` is the client half and needs this plan on a
> gateway.
>
> It replaces section 4 of plan `0123` (the staple rule), section 8.1 of plan `0142` (a
> session as a trip for that rule) and the order of section 5 of `0123`. Section 3 of `0123`
> (the period rule) and section 8.2 of `0142` (the amount a suggestion comes with) stand.
>
> The owner said a smarter estimate (recent gaps that weigh more, an estimate that knows the
> amount bought) comes later "with more rulings". It is not in this plan. Do not design it.
>
> Every code fact below was read on `dev` at `59ec1d5a9`.
>
> Prerequisite reading: `0123` (sections 2, 3 and 5), `0125`, `0142` section 8.2, `0296` (the
> order of equal rows), `0047` section 6.3 (why two purchases are not a rate), `0299` if it
> has merged (it adds a column to `list_lines` and a field to the line update, as this plan
> does). Code: `core/src/app/lists/suggestions/` (all of it),
> `core/src/app/entities/list-line.entity.ts`, `core/src/app/lists/line.service.ts`
> (`authorizeEdit`, `prepareEdit`, `reopenAfterEdit`),
> `libs/luna-shopper/contracts/src/lib/messages/list.messages.ts` (`LineView`,
> `UpdateLineRequest`, `LineSuggestionView`), `gateway/src/app/lists/list.controller.ts`.

## Brief for the agent

### Objective

Suggest a line again only when its time has come. Let a line hold a chosen time, a chosen
amount and an off switch. Stop suggesting a calculated line that went unbought for long.
Answer, for one line, what the app calculated.

### Context

- The read is `SuggestionsService.list` (`suggestions.service.ts:80`). It runs four
  statements: the candidates (`SUGGESTION_CANDIDATES_SQL`), their purchases, the recent trips
  of the list and what the last basket asked. Nothing is stored.
- Two pure rules decide. `periodOf` (`suggestion-rules.ts:120`) answers the median gap
  between merged purchases, null below `SUGGESTION_MIN_PURCHASES` (3), and `due` once the
  elapsed days reach the period less `windowOf(period)` (a quarter of it, rounded).
  `isStaple` (`:171`) reads the recent trips. A line is suggested when either says so
  (`suggestions.service.ts:192`).
- The staple rule owns `SUGGESTION_RECENT_TRIPS_SQL`, the constants `STAPLE_TRIPS`,
  `STAPLE_MIN_TRIPS` and `STAPLE_SESSION_MIN_LINES`, and the wire fields `tripsWith` and
  `tripsSeen`. Nothing else reads them.
- The amount of a suggestion is what the newest ended basket asked while that still stands,
  else the amount of the last merged purchase, at least 1 (`suggestions.service.ts:212`).
- The order is `bySuggestionOrder` (`:226`): `PERIOD` rows by `overdueDays`, then `STAPLE`
  rows, then `joinedAt`, then the id.
- `LineSuggestionView` (`list.messages.ts:2267`) carries `reason`, `periodDays`,
  `daysSinceBought`, `tripsWith`, `tripsSeen` and `quantity`. The route is
  `GET /v1/lists/:id/suggestions` (`list.controller.ts:466`). There is no event for it. A
  client reads again on `list.tripsChanged`, `line.settled` and `line.claimChanged`.
- `list_lines` has no column for any of this. `quantity` is an `int` in the base unit of the
  line (`list-line.entity.ts:78`). The newest core migration is `1756005200000-LinePieceEstimate`
  in `core/src/app/db/migrations`.
- Every edit of a line goes through `authorizeEdit` (`line.service.ts:5773`) and
  `reopenAfterEdit`. `authorizeEdit` lists the fields a person with `DECIDE` and no `WRITE`
  may not send on an approved line. `reopenAfterEdit` puts an approved line back to pending
  after an edit by a person who cannot approve, with two exemptions.
- Velista draws "you buy this about every N days" from its own copy of the period rule
  (`estimateFrom`). Velista `0231` removes that copy and reads this plan's number.

### Target state

1. A line carries `reminder`: `enabled` (true by default), `days` (null or 1 to 365) and
   `amount` (null or at least 1, in the unit of the line). It is on `LineView` and on every
   line event. The line update writes it.
2. The suggestions read uses the time of the line: the chosen `days`, else the calculated
   period. The staple rule, its statement, its constants and its specs are gone.
3. A line with `enabled` false is never suggested.
4. A calculated line is no longer suggested once the days since its last purchase pass the
   stop of section 2. A line with chosen `days` never stops.
5. A suggestion comes with the chosen `amount`, else the amount the read calculates today.
6. `GET /v1/lists/:id/lines/:lineId/reminder` answers what the app calculated for one line.
7. The OpenAPI document and the wire types are regenerated and committed.

### Scope

- Work in `libs/luna-shopper/contracts`, `apps/luna-shopper-backend/core`
  (`lists/suggestions`, the line entity, `line.service.ts`, one migration) and the gateway's
  list controller, and the two generated documents.
- Do NOT touch the trips read, the baskets, the settle, the catalog, the harvester, the
  assistant or velista.
- Do NOT change `mergePurchases`, `periodOf`'s median, `windowOf` or the candidates' hold
  (`openBasketCoversLine`).

### Constraints

- R1 to R6 of section 0 are the owner's and are settled. F1 to F8 are the writer's. The owner
  may overrule them before the build, and the PR body lists them for him.
- The rules stay pure functions that take `now`. No rule reads a clock or names a calendar
  day.
- Nothing calculated is stored. Only what a person chose is a column.
- An older client must keep working against the new gateway (section 6).
- If `0299` has merged, give the migration a later timestamp than its migration and keep its
  field in `authorizeEdit`.

### Action boundaries

- Regenerate `openapi.json` and `wire-types.ts` with the two Nx targets. Never edit them by
  hand.
- Run the migration and the integration spec on an ephemeral Luna slot
  (`luna-slot.sh --ephemeral --up <n>`), and take the slot down afterwards.
- Commit, push and open the PR against `dev` without asking. Do not merge.

### Progress evidence

- `npx nx test luna-shopper-backend-core` and `-gateway` green, with the new unit specs.
- `suggestions.integration.spec.ts` green on real Postgres, with the cases of section 7.
- The two regenerated files committed, and `openapi-document.spec.ts` green.
- The PR body lists F1 to F8 and what was run.

## 0. Decisions

The owner's:

- **R1.** A line is suggested by time alone. The staple rule goes.
- **R2.** A line has three states: automatic, a chosen time, never.
- **R3.** A chosen time does not update by itself. Removing it returns to the calculated time.
- **R4.** A calculated line that went unbought for long is no longer suggested. His example
  is four times its time. A chosen time never stops.
- **R5.** The amount a suggestion comes with is chosen too, or left empty so the app sets it.
- **R6.** Off keeps what was chosen. Velista draws the two values dimmed under the switch
  (the mock he picked, option O2), so turning it on again restores them.

The writer's:

- **F1. The number is the buying rhythm.** A line with 10 days is suggested from day 7 or 8,
  as today, because `windowOf` stays. The same holds for a chosen time. Velista says "a few
  days before it is due".
- **F2. The stop has a floor of 30 days.** A line bought every day would stop after four
  days, so one week away from home would end it. The stop is
  `max(4 x period, SUGGESTION_STOP_FLOOR_DAYS)`.
- **F3. A calculated time still needs three merged purchases.** Plan `0047` section 6.3
  holds: two purchases are one interval. A line with fewer has no calculated time, and a
  person can choose one. A chosen time needs one purchase, which the candidates read already
  demands.
- **F4. The reminder belongs to the line and everybody on the list shares it.** It is not a
  setting of one person.
- **F5. Writing it needs `WRITE`, and it never reopens the approval.** It changes nothing a
  person approves: not the name, the amount wanted or the products.
- **F6. A chosen amount counts in the unit of the line.** A change of the line's unit clears
  it, because the number no longer means the same thing.
- **F7. The wire keeps its old fields for older clients** (section 6).
- **F8. Days are whole, 1 to 365.**

## 1. The columns and the write

One migration, modelled on `1756004100000-LineUnit`, adds to `list_lines`:

| Column          | Type      | Default | Meaning                               |
| --------------- | --------- | ------- | ------------------------------------- |
| `remindEnabled` | `boolean` | `true`  | false is "never"                      |
| `remindDays`    | `int`     | null    | the chosen time, null is automatic    |
| `remindAmount`  | `int`     | null    | the chosen amount, null is automatic  |

No backfill and no index. The candidates read filters `remindEnabled` after
`ix_lines_list_quantity` has narrowed to the list.

`LineView` gains `reminder: { enabled: boolean; days: number | null; amount: number | null }`.
`UpdateLineRequest` gains an optional `reminder` with the same three keys, each optional. A
key that is absent is left as it is. `days: null` and `amount: null` return that value to
automatic.

In `line.service.ts`:

- `authorizeEdit` treats `reminder` as it treats `content`: a request that names it drops
  through to the `WRITE` check (F5).
- `reopenAfterEdit` is not called for a request that names `reminder` and nothing else. A
  request that names it beside another field follows the rule of the other field.
- The edit that changes `unit` sets `remindAmount` to null (F6).
- A merge of two lines keeps the reminder of the line that survives.
- Validation: `days` is an integer from 1 to 365, `amount` is an integer from 1 to the limit
  the quantity of a line has. Anything else is a 400 with the existing validation shape.

The line event that an update already emits carries the new `LineView`, so no new event
exists.

## 2. The rule

`suggestion-rules.ts` loses `isStaple`. It gains one pure function, and `periodOf` stays as
it is:

```ts
export interface LineTiming {
  /** The days the line goes by: the chosen ones, else the calculated period. */
  days: number;
  chosen: boolean;
  elapsedDays: number;
  overdueDays: number;
  due: boolean;
  /** Calculated only: unbought for longer than the stop. Never true when chosen. */
  stopped: boolean;
}

export function timingOf(
  purchaseTimes: readonly Date[],
  chosenDays: number | null,
  now: Date
): LineTiming | null;
```

- With no merged purchase it answers null.
- With `chosenDays`, `days` is that number, `stopped` is false, and
  `overdueDays = elapsedDays - (days - windowOf(days))`.
- Without it, `days` is `periodOf(...).periodDays`, and null comes back when `periodOf`
  answers null.
- `stopped` is `elapsedDays > max(SUGGESTION_STOP_FACTOR * days, SUGGESTION_STOP_FLOOR_DAYS)`
  with the two new constants 4 and 30 in `suggestions.constants.ts`.
- `due` is `overdueDays >= 0 && !stopped`.

A purchase restarts a stopped line by itself, because `elapsedDays` starts again.

## 3. The suggestions read

- `SUGGESTION_CANDIDATES_SQL` adds `AND ll."remindEnabled"` and selects `remindDays` and
  `remindAmount`.
- `SUGGESTION_RECENT_TRIPS_SQL` and its row type are deleted, with the constants
  `STAPLE_TRIPS`, `STAPLE_MIN_TRIPS` and `STAPLE_SESSION_MIN_LINES`. The read makes three
  statements, one after the other as today.
- `suggest` asks `timingOf` and answers null unless `due`.
- The amount is `remindAmount` when it is set, else today's rule (the ask that still stands,
  else the last merged purchase, at least 1). The purchase half counts in the unit the line
  has now: the newest merged purchase with rows in that unit answers with those rows alone,
  and with none the amount is `defaultQuantityOf` the unit. Every purchase still counts for
  the time, whatever its unit.
- `bySuggestionOrder` orders by `overdueDays` descending, then `joinedAt` descending, then
  the id descending.

## 4. The read for one line

`GET /v1/lists/:id/lines/:lineId/reminder`, `READ` on the list, pattern
`LIST_PATTERNS.lineReminder`, answered by `SuggestionsService.reminder`:

```ts
export interface LineReminderView {
  lineId: string;
  /** The median days between merged purchases, or null below three of them. */
  calculatedDays: number | null;
  /** What a suggestion would come with when no amount is chosen, or null when never bought. */
  calculatedAmount: number | null;
  /** How many merged purchases the line has. */
  purchases: number;
  /** Whole days since the last merged purchase, or null when never bought. */
  daysSinceBought: number | null;
  /** The line is automatic and went unbought past the stop. */
  stopped: boolean;
}
```

It answers for any standing line of the list, at zero or not, and held by a basket or not.
It runs the purchases statement and the last ask statement with one line id and the same
pure functions, so the pane and the list cannot disagree. A deleted line or a line of
another list is the 404 the line read gives.

What a person chose is not repeated here. It is on `LineView`.

## 5. The gateway

- The route of section 4, with `@ApiContractResponse`.
- `reminder` on the DTO of the line update, validated as section 1 says.
- Regenerate the document and the wire types.

## 6. The wire and older clients

An installed Android app and a browser tab that was not reloaded map the old shape.

- `LineSuggestionView` keeps `reason`, `periodDays`, `tripsWith` and `tripsSeen`. `reason`
  is always `PERIOD`. `periodDays` is `LineTiming.days`, chosen or calculated. `tripsWith`
  and `tripsSeen` are always null. The enum value `STAPLE` stays in the contract and is
  marked deprecated.
- It gains `chosen: boolean`, so a client can say that the time was chosen by hand.
- An older client ignores `reminder` on `LineView` and never sends it.

A later plan removes the three dead fields once `minClientVersion` has passed the release
that carries velista `0231`.

## 7. Acceptance criteria

Unit, in `suggestion-rules.spec.ts`:

1. `timingOf` with three purchases 10 days apart and no chosen days: due from day 7 (10 less
   `windowOf(10)`), not due on day 6.
2. The same line is not due and is `stopped` on day 41, and due and not stopped on day 40.
3. A period of 2 days stops after day 30, not after day 8 (the floor).
4. Chosen days 14 with one purchase: due from day 10, and still due on day 400.
5. Two purchases and no chosen days answer null.
6. No spec names `isStaple`, and no file imports a `STAPLE_` constant.

Integration, in `suggestions.integration.spec.ts`:

7. A line in every recent trip with two purchases is not suggested.
8. A line with `remindEnabled` false is not suggested, and is again after it is set true.
9. A suggestion carries `remindAmount` when set, and today's amount after it is set null.
10. The order is most overdue first across chosen and calculated lines.
11. The line read answers `calculatedDays` null with two purchases, the median with three,
    and `stopped` true past the stop.
12. A person with `READ` and no `WRITE` is refused the reminder write with 403. A person
    with `WRITE` on an approved line writes it, and the line stays approved.
13. A change of the line's unit clears `remindAmount` and leaves `remindDays`.

## 8. Known and not changed

- A household with no line bought three times gets no suggestion until somebody chooses a
  time. The staple rule covered part of that. This is the cost of R1, and the owner chose it.
- The estimate does not know amounts: six bottles bought at once count as one purchase.
  That is the later plan the owner announced.
- The trips read still calls a session a trip. Only the staple rule's use of it is gone.
