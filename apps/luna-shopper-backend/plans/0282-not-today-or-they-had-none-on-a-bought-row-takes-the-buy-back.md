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
> - **Anyone on the basket takes back anyone's buy.** Any live participant of the basket,
>   guests included, may take back any buy made through that basket, whoever made it, as the
>   plain revert already allows (plan `0054`, section 3.5). Not today and they had none over
>   a bought row take the buy back and record the skip or the close also when somebody else
>   bought it.
> - **The write states what the person saw**, so a buy that lands between the drawing and
>   the press is refused as stale, never undone.
>
> **Correction, 2026-12-04.** This plan first said that from the row a person only takes
> back their own buy, and the first build refused the two writes over somebody else's buy
> with a code of its own, `basket_row_bought_by_other` (409). The owner decided on
> 2026-12-04 that anyone on the basket, guests included, takes back anyone's buy. The
> refusal and its code were removed, and the items below read as the rule now stands.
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
basket bought in this trip, whoever on the basket bought them, take those buys back and
write the skip or the outcome in the same transaction. Refuse it when the row changed since
it was seen.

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
   - This basket's buys are counted, whoever made them: unreverted `BOUGHT` settlements of this basket on the
     named lines, within this trip (for a LIVE basket, settled since its `startedAt`), in the
     entry's unit.
   - `bought` must equal all this basket's unreverted bought units on the named lines in the
     trip, and the held quantity must be zero (the settle also checks `from`, which is zero).
     Otherwise `StaleQuantityException` with the current numbers, as the settle answers
     today. **A `bought` on a row that still has units left is stale.**
   - A request with no `bought` behaves exactly as today.
3. **Whoever bought, scoped by the basket** (corrected on 2026-12-04). Any live participant
   of the basket, guests included, takes back every one of those settlements, whoever made
   it, as `BasketRevertService.revert` does. Each one taken back names the caller in
   `revertedByParticipantId`. The scope stays the basket's: a buy made through another
   basket or on the list page is never counted and never taken back.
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
11. **No new error code** (corrected on 2026-12-04). The two routes answer `stale_quantity`
    for a `bought` the row no longer matches, which their `ApiProblemResponses` name.
12. **Contracts and documents.** `bought` in `SkipBasketRowRequest`, the settle request and
    their schemas, and in the gateway DTOs. The OpenAPI document and the admin wire types are
    regenerated.

velista sends `bought` through velista `0211`, which owns the store call.

### Scope

- `core/src/app/baskets/` (the skip, settle and revert services and their specs),
  `libs/luna-shopper/contracts`, the gateway DTOs and problem responses, the two generated
  files. Since the correction of 2026-12-04 no error code is added, so
  `libs/luna-shopper/platform` and `libs/velista/models` are left as they were.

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
- a row somebody else on the basket bought, or bought by both, is taken back by the caller
  with Not today and with They had none, each buy naming the caller as who took it back, and
  the row reads skipped or not available;
- a guest participant takes back the guest's own buy and the owner's;
- a buy made through another basket on the same line stays standing;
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
- A revert from the row scoped to some of a row's buyers on a row two people bought: since
  the owner's decision of 2026-12-04, Not today and They had none take back every buy of the
  basket on the row, whoever made it.
