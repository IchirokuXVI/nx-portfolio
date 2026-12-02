# 0282 Not today or they had none on a bought row takes the buy back

> Decided on 2026-12-02 for velista `0211`. The default view of a basket row puts Bought and
> Not today side by side in one bar, so a person can press Not today on a row that is already
> bought. The owner's rules:
>
> - **Not today on a bought row removes the buy and marks the row skipped. They had none on
>   a bought row removes the buy and marks it not available.**
> - **From the row, a person only ever takes back their own buy.** On a row somebody else
>   bought, Not today and They had none are off (velista `0211`), and this service refuses
>   them as well. This is velista `0151` ("a tap never undoes another person's buy"), now
>   enforced by the server for these two writes.
> - **The write states what the person saw**, so a buy that lands between the drawing and
>   the press is refused as stale, never undone.
>
> Today both are refused on a row with nothing left. `BasketSkipService` throws "This row
> has nothing left to skip" when the held quantity is zero
> (`core/src/app/baskets/basket-skip.service.ts`), and `BasketSettleService` throws "This
> row is already finished" for `NOT_AVAILABLE` at zero (`basket-settle.service.ts`). A
> client could revert and then skip, but that is two writes, and a flatmate's read between
> them sees the row pending for a moment. This plan does both in one transaction.

## Brief for the agent

### Objective

When a skip or a `NOT_AVAILABLE` settle reaches a row whose units were all bought by the
caller through this basket, take those buys back and write the skip or the outcome in the
same transaction, instead of refusing. Refuse it when any of those buys is somebody else's,
or when the row changed since the person saw it.

### Context

- `BasketSkipService.skip` (`basket-skip.service.ts`): locks the entries, sums the held
  quantity, refuses at zero, then writes the skip. Its header explains why a skip carries
  no `from` today.
- `BasketSettleService` (`basket-settle.service.ts`): the `from` bargain (`held !== from`
  answers `StaleQuantityException`), then the `NOT_AVAILABLE` refusal at zero.
- `BasketRevertService.revert` (`basket-revert.service.ts`): how a buy through a basket is
  taken back, newest first, scoped by `basketId`, and what it announces. **It opens its own
  transaction** (`this.dataSource.transaction`), so it cannot be called from inside the
  skip's. A purchase ends a skip and its revert puts the skip back (`SKIP_STANDS`); read
  that before changing the order of writes.
- `LineSettlement.settledByParticipantId`: who bought, always the participant, the owner
  too.
- The gateway: `SkipBasketRowDto` and `SettleBasketRowDto` in
  `gateway/src/app/baskets/basket.dto.ts`. Every row write carries `lineIds`, and `rowKey`
  is one of them.
- Velista `0131`: a row closed through **another** basket cannot be reverted from this one.

### Target state

1. **The refactor first.** Extract the body of `revert` that runs inside the transaction
   into a step that takes the caller's `EntityManager` (for example `revertUnitsIn(manager,
   row, opened, units)`), returns what it announces, and opens nothing. `revert` calls it
   inside its own transaction; the skip and the settle call it inside theirs. No copy of the
   revert's rules.
2. **What the person saw.** The skip body gains an optional `bought`: the units the person
   saw bought on the row, the sum over `lineIds` as drawn. The `NOT_AVAILABLE` settle
   already carries `from` (what the lines held as drawn, zero on a bought row) and gains the
   same optional `bought`. Inside the lock:
   - `held` must equal `from` (the settle) or be zero (the skip over a buy), and the units
     this basket bought on the lines and not reverted must equal `bought`; otherwise
     `StaleQuantityException`, with the current numbers, as the settle answers today.
   - A skip with no `bought` behaves exactly as today.
3. **Only the caller's own buys.** Every unreverted `BOUGHT` settlement of this basket on the
   row's lines must have `settledByParticipantId` equal to the caller's participant. If any
   is somebody else's, refuse with a new conflict code, `basket_row_bought_by_other`, and
   change nothing. The client shows the row sheet instead, where a buy by somebody else is
   taken back with their name in view (velista `0151`).
4. **Skip over a buy.** On a row with nothing left whose buys pass items 2 and 3, take those
   buys back through the step of item 1, then write a **fresh** skip, in one transaction.
   Fresh means its time is now: an older skip that the revert would put back is replaced,
   so the 12 hours of a live basket start at the press. The answer is the row as a skip
   leaves it.
5. **They had none over a buy.** The same for a `NOT_AVAILABLE` settle: check, take the buys
   back, then write the outcome. After the revert the lines hold what was bought, and the
   close writes its usual row per entry with no units.
6. **Rows bought only above the ask stay refused, as today.** A row whose held quantity is
   zero only because units were bought above the ask, and whose own asked units were never
   bought through this basket, is not a "bought row" in this sense: the rule is stated on
   the units this basket bought and the caller may take back. If after the revert the row
   would still hold nothing, the request is refused with today's messages.
7. **Still refused**, with today's codes: a row closed through another basket, a row whose
   trip is finished, a row that is already skipped (for the skip) or already not available
   (for the settle).
8. **A row bought in part** (some units bought, some left) is not touched by this plan: the
   skip skips what is left and keeps the part bought, as today (velista `0211`, O2). A
   `NOT_AVAILABLE` there also behaves as today.
9. **Announcements.** The revert's announcements and the skip's or the settle's go out after
   the one commit, in that order; a reader never sees the row pending between the two,
   because nothing is announced before the commit.
10. **The trip's spend.** A buy taken back stops counting toward the trip's spend, as a
    revert does today. The owner confirmed this is right.
11. The gateway DTOs gain `bought`, the new error code is added, and the OpenAPI document and
    the admin wire types are regenerated.

### Scope

- `core/src/app/baskets/` (the skip, settle and revert services and their specs), the
  gateway DTOs and error code, the two generated files, and the velista store call that
  sends `bought`.

### Constraints

- One transaction per request. Reuse the revert's step rather than copying it.
- No migration.

### Action boundaries

- Stop and ask if taking a buy back here would also undo a buy made through another basket.
- Stop and ask if a buy's participant cannot be told from its settlement row.

### Progress evidence

Integration specs against real Postgres:
- a row the caller bought, then a skip with the right `bought`, reads skipped with no buy,
  and an unskip then reads pending;
- the same with an old skip under the buy: the new skip's time is the press;
- a row the caller bought, then they had none, reads not available with no buy;
- a row somebody else bought, or bought by both, is refused with
  `basket_row_bought_by_other` and nothing changes;
- a `bought` that no longer matches is refused as stale and nothing changes;
- a row bought only above the ask is refused as today;
- a row closed through another basket and a finished trip are still refused;
- a skip without `bought` behaves as today.

`npx nx affected -t lint test`; the two generate targets leave no diff.

## Not in this plan

- **Bought over they had none.** The settle accepts it today: `NOT_AVAILABLE` does not lower
  the line, so `from` still matches, and the newer buy becomes the row's act, so the close
  stops standing (`toRuleEntry` in `basket-rows.ts`, backend `0204`). The close stays in
  the history under the buy. velista `0211` sends it as an ordinary settle.
- A revert from the row scoped to the caller's own units on a row two people bought (the
  gap velista `0151` names): the row opens the sheet for it.
