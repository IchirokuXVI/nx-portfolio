> **PR:** [#1150](https://github.com/IchirokuXVI/nx-portfolio/pull/1150)

# 0282 Not today or they had none on a bought row takes the buy back

> Decided on 2026-12-02 for velista `0211`. The default view of a basket row puts Bought and
> Not today side by side in one bar, so a person can press Not today on a row that is already
> bought. The owner's rules:
>
> - **Not today on a bought row removes the buy and marks the row skipped. They had none on
>   a bought row removes the buy and marks it not available.** Not today comes from the bar.
>   They had none comes from the row sheet, which velista `0211` makes draw it on a row the
>   person bought (today the sheet draws it only while something is left).
> - **From the row, a person only ever takes back their own buy.** On a row somebody else
>   bought, both are off in velista `0211`, and this service refuses them as well. This is
>   velista `0151` ("a tap never undoes another person's buy"), now enforced by the server
>   for these two writes.
> - **The write states what the person saw**, so a buy that lands between the drawing and
>   the press is refused as stale, never undone.
>
> Today both are refused on a row with nothing left. `BasketSkipService` throws "This row
> has nothing left to skip" when the held quantity is zero
> (`core/src/app/baskets/basket-skip.service.ts`), and `BasketSettleService` throws "This
> row is already finished" for `NOT_AVAILABLE` at zero (`basket-settle.service.ts`). A
> client could revert and then skip, but that is two writes, and a flatmate's read between
> them sees the row wanted for a moment. This plan does both in one transaction.

## Brief for the agent

### Objective

When a skip or a `NOT_AVAILABLE` settle names a `bought` and reaches a row whose units this
basket bought, all of them by the caller in this trip, take those buys back and write the
skip or the outcome in the same transaction. Refuse it when any of those buys is somebody
else's, or when the row changed since it was seen.

### Context

- `BasketSkipService.skip` (`basket-skip.service.ts`): locks the entries, sums the held
  quantity, refuses at zero, then inserts a skip for each asking line that has no standing
  skip (`standingSkipsAmong`). A line already skipped is left exactly as it is, so a second
  skip succeeds and changes nothing. After the commit it calls
  `opened.announceBasketMoved(inserted)` and `this.claims.announceReleased(...)`.
- `BasketSettleService` (`basket-settle.service.ts`): the `from` bargain (`held !== from`
  answers `StaleQuantityException`), then the `NOT_AVAILABLE` refusal at zero. A
  `NOT_AVAILABLE` does not lower the line, so on a row with units left a second one writes
  another close. After the commit it emits `RealtimeEvent.LineSettled` per line and calls
  `opened.announceLinesMoved(...)`.
- `BasketRevertService.revert` (`basket-revert.service.ts`): takes buys back newest first,
  scoped by `basketId`, records `this.changes.buyReverted` for each line it raises (plan
  `0203`), and emits `RealtimeEvent.LineSettled` per line after the commit. **It opens its
  own transaction** (`this.dataSource.transaction`), so it cannot be called from inside the
  skip's. A purchase ends a skip and its revert puts the skip back (`SKIP_STANDS`).
- `LineSettlement.settledByParticipantId`: who bought, always the participant, the owner too.
- A LIVE basket never finishes; its trip is the session since `startedAt`.
- The requests: `SkipBasketRowRequest` and the settle request in
  `libs/luna-shopper/contracts/src/lib/messages/basket.messages.ts` and their schemas; the
  gateway DTOs `SkipBasketRowDto` and `SettleBasketRowDto` in
  `gateway/src/app/baskets/basket.dto.ts`. Every row write carries `lineIds`.
- Error codes: `ERROR_CODES` and their statuses in
  `libs/luna-shopper/platform/src/lib/errors/error-codes.ts`, the en and es text in
  `error-catalog.ts`, the exception classes in `domain-exception.ts`, the gateway's
  `ApiProblemResponses` decorator, and velista's own list in
  `libs/velista/models/src/lib/problem.ts`.
- Velista `0131`: a row closed through **another** basket cannot be reverted from this one.

### Target state

1. **The refactor first.** Extract the body of `revert` that runs inside the transaction
   into a step that takes the caller's `EntityManager` and the locked lines (for example
   `revertUnitsIn(manager, locked, row, opened, units)`). It writes the reverts and their
   change rows, **returns the locked lines as the revert leaves them** and the announcements
   to make, and opens nothing. `revert` calls it inside its own transaction; the skip and the
   settle call it inside theirs, after their own lock. The checks the revert makes before its
   lock are not copied: the caller has made its own under the lock.
2. **What the person saw.** Both requests gain an optional `bought`: the units the person saw
   bought on the row, the sum over `lineIds` as drawn. Under the lock:
   - The caller's own buys are counted: unreverted `BOUGHT` settlements of this basket on the
     named lines, within this trip (for a LIVE basket, settled since its `startedAt`), in the
     entry's unit.
   - `bought` must equal all this basket's unreverted bought units on the named lines in the
     trip, and the held quantity must be zero (the settle also checks `from`, which is zero).
     Otherwise `StaleQuantityException` with the current numbers, as the settle answers
     today. **A `bought` on a row that still has units left is stale.**
   - A request with no `bought` behaves exactly as today.
3. **Only the caller's own buys.** Every one of those settlements must have
   `settledByParticipantId` equal to the caller's participant. If any is somebody else's,
   refuse with a new code, `basket_row_bought_by_other` (409), and change nothing. velista
   `0211` opens the row sheet instead, where a buy by somebody else is taken back with their
   name in view (velista `0151`).
4. **Skip over a buy.** With items 2 and 3 passed, take the buys back through the step of
   item 1, then on the lines it returns write a **fresh** skip: an older skip of this basket
   on the line that the revert would leave standing is marked reverted (`revertedAt`,
   `revertedByParticipantId` set to now and the caller), then a new skip is inserted, so the
   12 hours of a LIVE basket start at the press. The answer is the row as a skip leaves it.
5. **They had none over a buy.** The same for a `NOT_AVAILABLE` settle: take the buys back,
   then write the close on the lines the step returns (one settlement per line with no units,
   as today).
6. **Rows bought only above the ask stay refused, as today.** A row whose held quantity is
   zero though this basket bought none of its asked units (only units above the ask) has
   nothing for item 2 to take back: `bought` does not match, so it is stale, and without
   `bought` today's messages answer. velista `0211` cannot tell this case from the row's
   numbers, so it draws Not today and shows the stale notice when this refusal comes.
7. **Without `bought`, nothing changes.** As today: a skip on a row with units left skips the
   lines that have no standing skip and leaves the others as they are, so a second skip
   succeeds and changes nothing; a skip at zero is refused ("nothing left to skip"); a
   `NOT_AVAILABLE` on a row with units left writes a close (a second one writes another);
   a `NOT_AVAILABLE` at zero is refused ("already finished"); a row closed through another
   basket and a finished trip are refused with today's codes.
8. **A row bought in part** (units bought and units left) is not touched by this plan: a skip
   there sends no `bought` and skips what is left (velista `0211`, O2).
9. **Change rows and announcements of the combined write**, in this order, all after the one
   commit: the step's `buyReverted` change rows are written inside the transaction (one per
   line it raised); then `RealtimeEvent.LineSettled` per reverted line, as the revert emits;
   then for the skip `opened.announceBasketMoved` and `claims.announceReleased` for the lines
   skipped, or for the close `RealtimeEvent.LineSettled` per line and
   `opened.announceLinesMoved`. Nothing is announced before the commit, so a reader never
   sees the row wanted in between.
10. **The trip's spend.** A buy taken back stops counting toward the trip's spend, as a revert
    does today. The owner confirmed this is right.
11. **The new code, registered everywhere a code is:** `BASKET_ROW_BOUGHT_BY_OTHER:
    'basket_row_bought_by_other'` in `ERROR_CODES`, status 409, en and es text in the error
    catalog ("Somebody else bought this. Open the row to take their buy back" / "Lo compró
    otra persona. Abre la fila para quitar su compra"), an exception class in
    `domain-exception.ts`, the route's `ApiProblemResponses`, and velista's `ERROR_CODES`
    list.
12. **Contracts and documents.** `bought` in `SkipBasketRowRequest`, the settle request and
    their schemas, and in the gateway DTOs. The OpenAPI document and the admin wire types are
    regenerated.

velista sends `bought` through velista `0211`, which owns the store call.

### Scope

- `core/src/app/baskets/` (the skip, settle and revert services and their specs),
  `libs/luna-shopper/contracts`, `libs/luna-shopper/platform` (the error code), the gateway
  DTOs and problem responses, `libs/velista/models` (the code's entry), the two generated
  files.

### Constraints

- One transaction per request. Reuse the revert's step rather than copying it.
- No migration.

### Action boundaries

- Stop and ask if taking a buy back here would also undo a buy made through another basket.
- Stop and ask if a buy's participant cannot be told from its settlement row.

### Progress evidence

Integration specs against real Postgres:
- a row the caller bought, then a skip with the right `bought`, reads skipped with no buy,
  and an unskip then reads wanted;
- the same with an older skip under the buy: the old skip is marked reverted and the new
  skip's time is the press;
- a row the caller bought, then a `NOT_AVAILABLE` with `bought`, reads not available with no
  buy;
- a row somebody else bought, or bought by both, is refused with `basket_row_bought_by_other`
  and nothing changes;
- a guest participant's own buy is taken back by that guest;
- a buy from an older session of a LIVE basket (before `startedAt`) is not counted, so the
  `bought` the client drew for this trip is stale if it counted it;
- a `bought` that no longer matches, and a `bought` on a row with units left, are refused as
  stale and nothing changes;
- a `lineIds` that does not include `rowKey` is refused as today;
- a row bought only above the ask is refused;
- a row closed through another basket and a finished trip are still refused;
- a skip without `bought` behaves as today, including a second skip that changes nothing;
- the announcements: the reverted lines' `LineSettled` events come before the skip's or the
  close's, all after the commit.

`npx nx affected -t lint test`; the two generate targets leave no diff.

## Not in this plan

- **Bought over they had none.** The settle accepts it today: `NOT_AVAILABLE` does not lower
  the line, so `from` still matches, and the newer buy becomes the row's act, so the close
  stops standing (`toRuleEntry` in `basket-rows.ts`, backend `0204`). The close stays in the
  history under the buy.
- A revert from the row scoped to the caller's own units on a row two people bought (the gap
  velista `0151` names): the row opens the sheet for it.
