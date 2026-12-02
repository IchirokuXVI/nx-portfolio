# 0281 A basket row counts each line's comments

> Decided on 2026-12-02 for velista `0211` and `0212`. The default view of a basket row gets
> a comments part that shows how many comments the row has: all of them, not only unread
> ones, and no number when there are none. It opens one sheet with the comments of every
> line of the row (velista `0212`). The lines read already counts the comments of each line
> (backend `0214`, `commentCountsOfMany` in `core/src/app/lists/line.service.ts`), but the
> basket read carries no count, and a basket holds no lines of its own to read them from.
> This plan adds the count to each entry of a basket row.
>
> The owner's rule: **the count is shown to whoever may read the comments**. The check is
> one batched query: `ListAccessService.permissionsAmong(userId, listIds)` answers the
> permissions of one account on many lists at once. So the count is not limited to the
> lists the basket serves.

## Brief for the agent

### Objective

Add `commentCount` to each entry of a row in the basket read: the number of comments on that
entry's line, or null when the caller may not read them. Carry it through the contracts, the
gateway, the OpenAPI document and the admin wire types.

### Context

- The basket read: `core/src/app/baskets/basket-read.service.ts` and `basket-read.sql.ts`.
  A row (`basket-rows.ts`) has one entry per line it covers.
- The count to reuse: `LineService.commentCountsOfMany`, a private method today. Move it to
  a small shared reader in `core/src/app/lists/` that both the lines read and the basket
  read call, so the two cannot count differently. Read backend `0214` for what the count
  includes.
- Who may read: `CommentService.list` requires `READ` on the line's list
  (`listAccess.requireRead`). Comments belong to accounts; a guest participant has no
  account and reads no comments. `ListAccessService.permissionsAmong` answers `READ` for
  many lists in one query.
- The contract: the basket read schemas in `libs/luna-shopper/contracts` (the row and its
  entries). The gateway forwards them.
- The recorded answer: `gateway/src/app/baskets/basket-read-answer.recorded.json` and its
  spec record what the read answers; they change with the new field.
- velista maps the entry in `libs/velista/data-access/src/lib/mapping/` (rule D4); velista
  `0211` and `0212` read the field.

### Target state

1. Each entry of each row in the basket read carries `commentCount`: an integer of zero or
   more, the comments on that line now. One count query for all the lines of a read, never
   one per line.
2. **Who sees it.** The count is set where the caller holds `READ` on the entry's list,
   answered by one `permissionsAmong` call for all the lists of the read. Elsewhere it is
   null: a list the caller may not read, and every entry for a guest participant. velista
   `0212` reads null as "this person cannot read these comments", so null must never mean
   anything else in the read.
3. **Patches.** The basket's patches do not carry the field at all. A client keeps the last
   count it read for an entry that a patch updates. Never null in a patch, because null
   means "cannot read" (target state 2).
4. The contract schema, `apps/luna-shopper-backend/gateway/docs/openapi.json` and
   `libs/luna-shopper-admin/models/src/lib/wire/wire-types.ts` are regenerated and
   committed (CLAUDE.md, "The committed OpenAPI document must always be current"). The
   recorded read answer is updated.
5. The velista mapper reads the field from `unknown` and the entry model gains
   `commentCount: number | null`; `applyBasketPatch` keeps the count it had.

### Scope

- `core/src/app/baskets/` (the read and its SQL), `core/src/app/lists/` for the shared count
  reader, `libs/luna-shopper/contracts`, the recorded answer, the two generated files, and
  the velista basket mapper, model and patch path.

### Constraints

- No new table and no migration: the count is read, not stored.
- Rule D4 for velista: map from `unknown`.
- The ten raw SQL traps of the luna backend memory apply to the new query; test it against
  real Postgres in the integration spec.

### Action boundaries

- Stop and ask if counting needs a stored column or a migration.
- Stop and ask if `permissionsAmong` does not answer `READ` the way `requireRead` does for
  some caller.

### Progress evidence

A unit spec for the mapping and an integration spec against real Postgres: a row with two
entries whose lines have 0 and 3 comments reads 0 and 3; an entry on a list the caller
cannot read reads null; a guest participant reads null on every entry; the lines read still
counts as before. `npx nx affected -t lint test`; the two generate targets leave no diff.

## Not in this plan

- A live count when a comment is written: the next basket read carries it.
- Unread counts.
