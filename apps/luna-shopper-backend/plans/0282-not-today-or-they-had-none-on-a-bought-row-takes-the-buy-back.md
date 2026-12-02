# 0282 Not today or they had none on a bought row takes the buy back

> Decided on 2026-12-02 for velista `0211`. The default view of a basket row puts Bought and
> Not today side by side in one bar, so a person can press Not today on a row that is already
> bought. The owner's rule: **Not today on a bought row removes the buy and marks the row
> skipped. They had none on a bought row removes the buy and marks it not available.**
>
> Today both are refused on a row with nothing left. `BasketSkipService` throws "This row
> has nothing left to skip" when the held quantity is zero
> (`core/src/app/baskets/basket-skip.service.ts`), and `BasketSettleService` throws "This
> row is already finished" for `NOT_AVAILABLE` at zero (`basket-settle.service.ts`). A
> client could revert and then skip, but that is two writes, and a flatmate's read between
> them sees the row pending for a moment. This plan does both in one transaction.

## Brief for the agent

### Objective

When a skip or a `NOT_AVAILABLE` settle reaches a row whose units were bought through this
basket on this trip, take those buys back and write the skip or the outcome in the same
transaction, instead of refusing.

### Context

- `BasketSkipService.skip` (`basket-skip.service.ts`): locks the entries, sums the held
  quantity, refuses at zero, then writes the skip. Its header explains the rules, including
  why a skip carries no `from`.
- `BasketSettleService` (`basket-settle.service.ts`): the `from` bargain, then the
  `NOT_AVAILABLE` refusal at zero.
- `BasketRevertService.revert` (`basket-revert.service.ts`): how a buy through a basket is
  taken back, and what it announces. A purchase ends a skip and its revert puts the skip
  back (`SKIP_STANDS`); read that before changing the order of writes.
- Velista `0131`: a row closed through **another** basket cannot be reverted from this one.

### Target state

1. **Skip over a buy.** On a row with nothing left, if the units were bought through this
   basket on this trip, the skip takes those buys back exactly as the revert does, then
   writes the skip, in one transaction. The answer is the row as a skip leaves it.
2. **They had none over a buy.** The same for a `NOT_AVAILABLE` settle: take the buys back,
   then write the outcome. The `from` of the request is checked against the held quantity
   after the buys are taken back (the row the person saw read zero; after the revert it
   holds what was bought), or the check is skipped for this case; choose one, keep the
   stale guard meaningful, and state the choice in the PR.
3. **Still refused**: a row closed through another basket, a row whose trip is finished, and
   a row that is already skipped (for the skip) or already not available (for the settle).
   The error codes stay as they are.
4. The realtime announcements are those of a revert followed by those of the skip or the
   settle, or one combined announcement if the services already allow it; a reader never
   sees the row pending between the two.
5. The OpenAPI document is regenerated if any route, DTO or error code changes.

### Scope

- `core/src/app/baskets/` (the skip, settle and revert services and their specs). The
  gateway only if a DTO or an error code changes.

### Constraints

- One transaction per request. Reuse the revert's code rather than copying it.
- No migration.

### Action boundaries

- Stop and ask if taking a buy back here would also undo a buy made through another basket
  or on another trip.
- Stop and ask on a row **bought in part** (some units bought, some left): the owner has not
  said whether a skip or a none there also removes the part that was bought (velista `0211`
  open question O2). Until answered, leave a row with units left as it behaves today.

### Progress evidence

Integration specs against real Postgres: a fully bought row, then a skip, reads skipped with
no buy; then an unskip reads pending. A fully bought row, then they had none, reads not
available with no buy. A row closed through another basket is still refused. A finished
trip is still refused. `npx nx affected -t lint test`.

## Not in this plan

- Bought over a skip already ends the skip (the purchase path); nothing changes there.
- Bought over they had none, and a row bought in part (O2 of velista `0211`).
