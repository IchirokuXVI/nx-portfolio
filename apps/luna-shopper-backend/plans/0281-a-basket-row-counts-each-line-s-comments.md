> **PR:** [#1151](https://github.com/IchirokuXVI/nx-portfolio/pull/1151)

# 0281 A basket row counts each line's comments

> Decided on 2026-12-02 for velista `0211` and `0212`. The default view of a basket row gets
> a comments part that shows how many comments the row has: all of them, not only unread
> ones, and no number when there are none. It opens one sheet with the comments of the
> row's lines (velista `0212`). The lines read already counts the comments of each line
> (backend `0214`, `commentCountsOfMany` in `core/src/app/lists/line.service.ts`), but the
> basket read carries no count.
>
> **Whose count (the owner's rule).** A person who can see a line's comments on the zone
> list sees them, and their count, from the basket too. Reading comments needs `READ` on the
> line's list (`GET /v1/lines/:id/comments`); writing one needs `WRITE` or `DECIDE`.
>
> **The redaction.** The basket redacts by absence (plan `0130`, section 6; `basket-rows.ts`):
> an entry on a list the caller does not write has no `listId`, and `lists` does not name that
> list. That stays as it is: `listId` and `lists` keep meaning "served", and every rule built
> on them (`canWrite`, the demand edits) is untouched. A list the caller only reads is named in
> a separate field, used only for comments. It tells the caller nothing new: a person with
> `READ` on a list is a member of its zone and sees the list on the zone page.

## Brief for the agent

### Objective

Add `commentCount` to each entry of a row in the basket read: the number of comments on that
entry's line when the caller can read that line's list, null otherwise. Name the lists the
caller reads but does not write, so a client can group their comments. Carry both through the
contracts, the OpenAPI document and the admin wire types.

### Context

- The basket read: `core/src/app/baskets/basket-read.service.ts` and `basket-read.sql.ts`.
  A row (`basket-rows.ts`) has one entry per line it covers; every entry carries `lineId`.
  `toEntryView` decides `served` (the caller writes the entry's list) and adds `listId` only
  then.
- Permissions: `ListAccessService.permissionsAmong(userId, listIds)` answers `READ`, `WRITE`,
  `DECIDE` and `MANAGE` for many lists in one query. The read already calls it once for the
  basket's **owner** (`demandEditable`); this plan adds one call for the **caller**, over the
  covered list ids. Backend `0283` needs the same answer and uses this call.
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

1. **The caller's permissions.** One `permissionsAmong(callerUserId, coveredListIds)` per
   read. None for a guest participant (no account) or a basket that covers nothing.
2. **The count.** Each entry of each row carries `commentCount`: an integer of zero or more,
   the comments on that line now, when the caller holds `READ` on the entry's list; null
   otherwise, and on every entry for a guest. One count query for the readable lines of a
   read, never one per line, and no query when none is readable.
3. **The lists read, not written.** An entry whose list the caller reads but does not write
   carries `commentListId`, that list's id, and no `listId` (as today). The read gains
   `commentLists`, one item per such list: `listId`, `name`, `zoneId`, `zoneName`, and
   `canComment` (true when the caller holds `DECIDE`, which lets them comment without
   `WRITE`). A served entry has no `commentListId`; its list is in `lists` as today. An entry
   the caller cannot read has neither.
4. **The other entry builders** (the admin read, the history read, the frozen read of a
   finished trip) answer `commentCount` null and no `commentListId`, and their reads carry an
   empty `commentLists`. Say in the PR which builders exist.
5. **The row write answers** (settle, revert, skip, demand, rename, product change, and the
   supermarket write of backend `0283`) carry the fields as the read does, through the same
   entry builder.
6. **The patch does not change.** `entryPatch` keeps leaving per reader fields out.
7. The contract schemas for the entry and the read gain the fields. The recorded read
   answer's fixture gains them and is recorded again; it is not edited by hand. The OpenAPI
   document and `libs/luna-shopper-admin/models/src/lib/wire/wire-types.ts` are regenerated
   and committed (CLAUDE.md, "The committed OpenAPI document must always be current").

velista reads the fields through velista `0211`, which owns the mapper, model, store and fake.

### Scope

- `core/src/app/baskets/` (the read, its SQL, the entry builders), `core/src/app/lists/` for
  the shared count reader, `libs/luna-shopper/contracts`, the recorded answer, the two
  generated files.

### Constraints

- No new table and no migration: the count is read, not stored.
- `listId`, `lists` and `canWrite` keep their meaning; nothing that reads them changes.
- The ten raw SQL traps of the luna backend memory apply to the new query; test it against
  real Postgres in the integration spec.

### Action boundaries

- Stop and ask if counting needs a stored column or a migration.
- Stop and ask if naming a read only list needs a change to `served` or `lists`.

### Progress evidence

An integration spec against real Postgres:
- a row with two served entries whose lines have 0 and 3 comments reads 0 and 3;
- an entry on a list the caller only reads carries its count and `commentListId`, no
  `listId`, and `commentLists` names that list with `canComment` false;
- the same list with `DECIDE` and no `WRITE`: `canComment` true;
- an entry on a list the caller cannot read reads null, with no `commentListId`;
- a guest participant reads null on every entry and an empty `commentLists`;
- one `permissionsAmong` and one count query per read;
- a settle's answer carries the fields; the lines read still counts as before.

`npx nx affected -t lint test`; the two generate targets leave no diff.

## Not in this plan

- A live count when a comment is written: the next basket read or row write carries it.
- Unread counts.
