# 0281 A basket row counts each line's comments

> Decided on 2026-12-02 for velista `0211` and `0212`. The default view of a basket row gets
> a comments part that shows how many comments the row has: all of them, not only unread
> ones, and no number when there are none. It opens one sheet with the comments of the
> row's lines (velista `0212`). The lines read already counts the comments of each line
> (backend `0214`, `commentCountsOfMany` in `core/src/app/lists/line.service.ts`), but the
> basket read carries no count. This plan adds the count to each entry of a basket row.
>
> **Whose count.** Only entries the basket serves to the caller carry a count. The basket
> redacts by absence (plan `0130`, section 6; `basket-rows.ts`): an entry on a list the
> caller does not write has no `listId`, and `lists` does not name that list. A count there
> would be a number with no list, zone or author names to show beside it. So the count
> follows the same line: served entries get it, every other entry gets null. There is no
> READ check and no `permissionsAmong` call for this.

## Brief for the agent

### Objective

Add `commentCount` to each entry of a row in the basket read: the number of comments on that
entry's line when the basket serves that entry to the caller, null otherwise. Carry it
through the contracts, the OpenAPI document and the admin wire types.

### Context

- The basket read: `core/src/app/baskets/basket-read.service.ts` and `basket-read.sql.ts`.
  A row (`basket-rows.ts`) has one entry per line it covers. `toEntryView` decides
  `served` (the caller writes the entry's list) and adds `listId` only then.
- The count to reuse: `LineService.commentCountsOfMany`, a private method today. Move it to
  a small shared reader in `core/src/app/lists/` that both the lines read and the basket
  read call, so the two cannot count differently. Read backend `0214` for what the count
  includes.
- The other entry builders: the admin read of a basket, the history read and the frozen
  read of a finished trip build entries too.
- The room patch: `entryPatch` in `libs/luna-shopper/contracts/src/schemas/messages/
  basket.schemas.ts` leaves out every per reader field, because a room holds guests.
- The recorded answer: `gateway/src/app/baskets/basket-read-answer.recorded.json` and
  `basket-read-answer.spec.ts`.

### Target state

1. **The read.** Each entry of each row carries `commentCount`. On a served entry: an
   integer of zero or more, the comments on that line now. On any other entry, and on every
   entry for a guest participant (a guest is served no list): null. One count query for the
   served lines of a read, never one per line, and no query when nothing is served.
2. **The other entry builders** (the admin read, the history read, the frozen read of a
   finished trip) answer null. Say in the PR which builders exist and that each answers
   null.
3. **The row write answers** (settle, revert, skip, demand, rename, product change, and the
   supermarket write of backend `0283`) carry the field as the read does, through the same
   entry builder.
4. **The patch does not change.** `entryPatch` keeps leaving per reader fields out; the
   count is not added to it.
5. The contract schema for the entry gains the field. The recorded read answer's fixture
   gains it and is recorded again; it is not edited by hand. The OpenAPI document and
   `libs/luna-shopper-admin/models/src/lib/wire/wire-types.ts` are regenerated and committed
   (CLAUDE.md, "The committed OpenAPI document must always be current").

velista reads the field through velista `0211`, which owns the mapper, model, store and fake.

### Scope

- `core/src/app/baskets/` (the read, its SQL, the entry builders), `core/src/app/lists/` for
  the shared count reader, `libs/luna-shopper/contracts`, the recorded answer, the two
  generated files.

### Constraints

- No new table and no migration: the count is read, not stored.
- The ten raw SQL traps of the luna backend memory apply to the new query; test it against
  real Postgres in the integration spec.

### Action boundaries

- Stop and ask if counting needs a stored column or a migration.

### Progress evidence

An integration spec against real Postgres: a row with two served entries whose lines have 0
and 3 comments reads 0 and 3; an entry on a list the caller does not write reads null; a
guest participant reads null on every entry; a settle's answer carries the count; the lines
read still counts as before. `npx nx affected -t lint test`; the two generate targets leave
no diff.

## Not in this plan

- A live count when a comment is written: the next basket read or row write carries it.
- Counts for lists the caller only reads: the basket cannot name them (see above).
- Unread counts.
