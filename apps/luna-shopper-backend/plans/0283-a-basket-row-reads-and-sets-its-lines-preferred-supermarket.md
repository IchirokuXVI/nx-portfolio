# 0283 A basket row reads and sets its lines' preferred supermarket

> Decided on 2026-12-02 for velista `0211`. The default view of a basket row shows the price
> of one pack at the line's preferred supermarket (velista `0135`, a chain id on the line,
> null for any), and a popover of prices at each supermarket of the profile. A press on a
> supermarket in the popover makes it the preferred one of **every line of the row**, for
> everyone in those lists; a press on the chosen one clears it.
>
> **The owner's rule on approval (temporary, may change later): nothing changes in the
> approval rules.** An edit by a writer can send an approved line back for approval
> (`LineService.reopenAfterEdit`). A person whose choice would do that cannot choose the
> chain from the basket. They change it from the line page of the zone list, where the
> approval rules apply as they do today. So this route never reopens approval: it refuses
> where it would.
>
> Two things are missing. The basket read carries no preferred supermarket: its entries
> (`core/src/app/baskets/basket-rows.ts`) have no such field, and nothing under
> `core/src/app/baskets/` reads the column. And the only write is per line
> (`LineService` through the lists route, `preferredSupermarketId` in
> `gateway/src/app/lists/list.dto.ts`), so a row of three lists would take three writes that
> can half fail.

## Brief for the agent

### Objective

Add `preferredSupermarketId` and `canChooseSupermarket` to each entry of a row in the basket
read. Add one route that sets the chain, or clears it, on every line of a row in one
transaction, refused unless every entry allows it. Carry both through the contracts, the
gateway, the OpenAPI document and the admin wire types.

### Context

- The basket read: `core/src/app/baskets/basket-read.service.ts`, `basket-read.sql.ts`,
  `basket-rows.ts` (one entry per line a row covers; `canWrite` per entry).
- The row routes: `gateway/src/app/baskets/basket.controller.ts`, with `PUT` and `DELETE`
  `:id/rows/:rowKey/skip` as the shape of a set and its undo (`SkipBasketRowDto` with
  `lineIds` in the body; `UnskipBasketRowQueryDto` with `lineIds` in the query, because a
  body on a `DELETE` is not delivered reliably), and `basket-skip.service.ts` for how a row
  is resolved, its entries locked and the change announced.
- The column and its single line write: `ListLine.preferredSupermarketId`, written by
  `LineService` (`core/src/app/lists/line.service.ts`, `validateReference`) and merged by
  `line-merge.service.ts`. The line's own route stays as it is. It checks the id's form
  only, not that the chain exists.
- When an edit reopens approval: `LineService.reopenAfterEdit`. A `REJECTED` line goes back
  to `PENDING` on any edit. An `APPROVED` line goes back to `PENDING` unless the list has
  `autoApproveLines` or the caller holds `DECIDE` or `MANAGE`.
- Who may write a line from a basket: `canWrite` on the entry, and the product change
  (`basket-product-change.service.ts`) and the row rename (`basket-row-rename.service.ts`)
  as the closest writes on a row's lines.
- The chains: catalog owns them. The gateway already reads catalog for the basket
  (`basket-catalog.service.ts`). Core never reads catalog.
- The gateway route rules of this repo: no 204; every `POST` answers 201 with a body.

### Target state

1. **Read.** Each entry of each row carries `preferredSupermarketId` (the line's chain id, or
   null for any) and `canChooseSupermarket`, true only when all of these hold:
   - the caller is an account with `WRITE` on the entry's list (a guest participant: false);
   - the edit would not reopen approval: the line is not `REJECTED`, and it is not
     `APPROVED` unless the list has `autoApproveLines` or the caller holds `DECIDE` or
     `MANAGE`. Write this as one function beside `reopenAfterEdit` that both read, so the
     two rules cannot drift;
   - the basket is not finished.
2. **Set.** `PUT /v1/baskets/:id/rows/:rowKey/supermarket` with `{ lineIds, supermarketId }`
   sets that chain on every named line; `DELETE` on the same path with `?lineIds=a,b` sets
   null on every named line. `rowKey` must be one of `lineIds`, as on every row write. One
   transaction, the entries locked as the skip locks them. The answer is the row as the
   write leaves it, in the shape the other row writes answer (the `PUT` answers 200, the
   `DELETE` 200 with the row).
3. **Who may.** Inside the lock, every named line must pass the rule of item 1, read again
   there. If one fails, the write is refused with `basket_row_supermarket_locked` and changes
   nothing. It never reopens approval: `reopenAfterEdit` is not called on this path, because
   no line it writes can be one that rule would move.
4. **What may be chosen.** Any chain catalog knows, not only the profile's. The gateway
   checks the id against catalog before it sends the write, and refuses an unknown one with
   `supermarket_not_found`. The route does not require that the chain lists the product: a
   preference can come before a price.
5. **Same value.** Choosing the value a line already has changes nothing on that line: no
   save, no version bump, no event. A write where every line already holds it answers the
   row and announces nothing.
6. **Announcements.** Each changed line is announced as the line route announces an edit,
   one line event per list, after the commit. The basket rebuilds the row from those events
   as it does today; no separate row event.
7. **Contract and documents.** The contract schemas, the gateway DTOs, the error codes,
   `apps/luna-shopper-backend/gateway/docs/openapi.json` and
   `libs/luna-shopper-admin/models/src/lib/wire/wire-types.ts` are regenerated and
   committed (CLAUDE.md, "The committed OpenAPI document must always be current"). The
   recorded read answer (`basket-read-answer.recorded.json`) is updated.
8. **velista** maps both fields from `unknown` (rule D4), carries them through
   `applyBasketPatch` and `BasketMemory`, and gains the store calls for the two routes;
   velista `0211` draws them.

### Scope

- `core/src/app/baskets/` (the read, a small service for the write and its specs),
  `core/src/app/lists/` for the shared approval rule and to reuse the line write and its
  announcement, the gateway controller, DTOs and catalog check, `libs/luna-shopper/contracts`,
  the recorded answer, the two generated files, and the velista basket mapper, model, fake
  and store.

### Constraints

- No migration: the column exists.
- Reuse the line write's announcement rather than writing events by hand.
- Rule D4 for velista.

### Action boundaries

- Stop and ask if setting the column needs a migration.
- Stop and ask if the approval rule of item 1 cannot be shared with `reopenAfterEdit`
  without changing what `reopenAfterEdit` does.

### Progress evidence

Integration specs against real Postgres: a row of two lines reads both preferences and both
flags; `PUT` sets the chain on both and the read shows it; `DELETE` clears both; a row with
one approved line on a list without auto approval, written by a plain writer, reads the flag
false and the write is refused with `basket_row_supermarket_locked`, both lines unchanged and
still approved; a `DECIDE` holder on the same row may write; a guest reads false and is
refused; a finished basket is refused; an unknown chain is refused at the gateway; the same
value writes nothing and announces nothing. `npx nx affected -t lint test`; the two generate
targets leave no diff.

## Not in this plan

- Which chain the row shows when its lines disagree (velista `0211`, O3): the read carries
  each line's value and the client decides.
- A preferred supermarket per profile or per person.
- A change to the approval rules. The owner may revisit the basket rule later.
