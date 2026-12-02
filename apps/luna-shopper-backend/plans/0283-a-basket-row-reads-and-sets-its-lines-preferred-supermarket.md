# 0283 A basket row reads and sets its lines' preferred supermarket

> Decided on 2026-12-02 for velista `0211`. The default view of a basket row shows the price
> of one pack at the line's preferred supermarket (velista `0135`, a chain id on the line,
> null for any), and a popover of prices at each supermarket of the profile. A press on a
> supermarket in the popover makes it the preferred one of **every line of the row**, for
> everyone in those lists; a press on the chosen one clears it.
>
> Two things are missing. The basket read carries no preferred supermarket: its entries
> (`core/src/app/baskets/basket-rows.ts`) have no such field, and nothing under
> `core/src/app/baskets/` reads the column. And the only write is per line
> (`LineService` through the lists route, `preferredSupermarketId` in
> `gateway/src/app/lists/list.dto.ts`), so a row of three lists would take three writes that
> can half fail, and other readers would see the change arrive line by line.

## Brief for the agent

### Objective

Add `preferredSupermarketId` to each entry of a row in the basket read. Add one route that
sets it, or clears it, on every line of a row in one transaction. Carry both through the
contracts, the gateway, the OpenAPI document and the admin wire types.

### Context

- The basket read: `core/src/app/baskets/basket-read.service.ts`, `basket-read.sql.ts`,
  `basket-rows.ts` (one entry per line a row covers; `canWrite` per entry).
- The row routes: `gateway/src/app/baskets/basket.controller.ts`, with `PUT` and `DELETE`
  `:id/rows/:rowKey/skip` as the shape of a set and its undo, and `basket-skip.service.ts` for
  how a row is resolved, its entries locked and the change announced.
- The column and its single line write: `ListLine.preferredSupermarketId`, written by
  `LineService` (`core/src/app/lists/line.service.ts`) and merged by
  `line-merge.service.ts`. The line's own route stays as it is.
- The gateway route rules of this repo: every `POST` answers 201 with a body, no 204.

### Target state

1. **Read.** Each entry of each row carries `preferredSupermarketId`: the line's chain id, or
   null for any.
2. **Set.** `PUT /v1/baskets/:id/rows/:rowKey/supermarket` with `{ supermarketId }` sets that
   chain on every line of the row; `DELETE` on the same path sets null on every line. One
   transaction, the entries locked as the skip locks them. The answer is the row as the
   write leaves it, in the shape the other row writes answer.
3. **Who may.** Every line of the row must be writable by the caller (`canWrite`); otherwise
   the write is refused and changes nothing. A guest participant follows the same rule.
4. **What may be chosen.** A chain that exists. The route does not require that the chain
   lists the product: a preference can come before a price.
5. **Announcements.** The lists see a line change for each line, as the line route announces
   one, and the basket sees one row change. A reader never sees part of the row changed.
6. **Contract and documents.** The contract schemas, the gateway DTO,
   `apps/luna-shopper-backend/gateway/docs/openapi.json` and
   `libs/luna-shopper-admin/models/src/lib/wire/wire-types.ts` are regenerated and
   committed (CLAUDE.md, "The committed OpenAPI document must always be current").
7. **velista** maps the entry's field from `unknown` (rule D4) and gains the store call for
   the two routes; velista `0211` draws them.

### Scope

- `core/src/app/baskets/` (the read, a small service for the write and its specs),
  `core/src/app/lists/` only to reuse the line write and its announcement, the gateway
  controller and DTOs, `libs/luna-shopper/contracts`, the two generated files, and the
  velista basket mapper, model and store.

### Constraints

- No migration: the column exists.
- Reuse the line write's validation and announcement rather than writing the column by hand.
- Rule D4 for velista.

### Action boundaries

- Stop and ask if setting the column needs a migration.
- Stop and ask if a row's lines can belong to a list the caller reads but may not write in a
  way the skip does not already handle, and say how the skip handles it.

### Progress evidence

Integration specs against real Postgres: a row of two lines reads both preferences; `PUT`
sets the chain on both and the read shows it; `DELETE` clears both; a row with one line the
caller cannot write is refused and both lines keep their value. `npx nx affected -t lint
test`; the two generate targets leave no diff.

## Not in this plan

- Which chain the row shows when its lines disagree (velista `0211`, O3): the read carries
  each line's value and the client decides.
- A preferred supermarket per profile or per person.
