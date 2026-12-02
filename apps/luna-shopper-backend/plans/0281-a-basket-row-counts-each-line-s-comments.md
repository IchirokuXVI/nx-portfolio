# 0281 A basket row counts each line's comments

> Decided on 2026-12-02 for velista `0211`. The default view of a basket row gets a comments
> button that shows how many comments the row has: all of them, not only unread ones, and no
> number when there are none. The lines read already counts the comments of each line
> (backend `0214`, `commentCountsOfMany` in `core/src/app/lists/line.service.ts`), but the
> basket read carries no count, and a basket holds no lines of its own to read them from.
> This plan adds the count to each entry of a basket row.

## Brief for the agent

### Objective

Add `commentCount` to each entry of a row in the basket read: the number of comments on that
entry's line, counted the way the lines read counts them. Carry it through the contracts, the
gateway, the OpenAPI document and the admin wire types.

### Context

- The basket read: `core/src/app/baskets/basket-read.service.ts` and `basket-read.sql.ts`.
  A row (`basket-rows.ts`) has one entry per line it covers.
- The count to reuse: `LineService.commentCountsOfMany` and how `list.mappers.ts` puts it on
  a line. Read backend `0214` for what the count includes and why a missing value is null.
- The contract: the basket read schemas in `libs/luna-shopper/contracts` (the row and its
  entries), and the gateway DTOs that describe them.
- velista maps the entry in `libs/velista/data-access/src/lib/mapping/` (rule D4); velista
  `0211` reads the field.

### Target state

1. Each entry of each row in the basket read carries `commentCount`: an integer of zero or
   more, the comments on that line now. One query for all the lines of a read, never one
   per line.
2. The count follows the same read rule as the comments themselves. If a caller may not
   read a line's comments (check whether a guest participant may), the field is null for
   that entry. State the rule found in the PR.
3. The basket's patches and events carry null for the field, meaning unknown, never zero,
   as the lines events do (backend `0214`).
4. The contract schema, the gateway DTO, `apps/luna-shopper-backend/gateway/docs/openapi.json`
   and `libs/luna-shopper-admin/models/src/lib/wire/wire-types.ts` are regenerated and
   committed (CLAUDE.md, "The committed OpenAPI document must always be current").
5. The velista mapper reads the field from `unknown` and the entry model gains
   `commentCount: number | null`.

### Scope

- `core/src/app/baskets/` (the read and its SQL), `core/src/app/lists/` only to reuse the
  count, `libs/luna-shopper/contracts`, the gateway DTOs, the two generated files, and the
  velista basket mapper and model.

### Constraints

- No new table and no migration: the count is read, not stored.
- Rule D4 for velista: map from `unknown`.
- The ten raw SQL traps of the luna backend memory apply to the new query; test it against
  real Postgres in the integration spec.

### Action boundaries

- Stop and ask if counting needs a stored column or a migration.
- Stop and ask if the comment read rule for a basket participant is unclear in the code.

### Progress evidence

A unit spec for the mapping and an integration spec against real Postgres: a row with two
entries whose lines have 0 and 3 comments reads 0 and 3; a deleted comment is not counted;
a caller who may not read the comments reads null. `npx nx affected -t lint test`; the two
generate targets leave no diff.

## Not in this plan

- A live count when a comment is written: the next basket read carries it.
- Unread counts.
