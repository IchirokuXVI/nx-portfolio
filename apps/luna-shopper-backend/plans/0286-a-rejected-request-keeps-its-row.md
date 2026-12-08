> **PR:** [#1173](https://github.com/IchirokuXVI/nx-portfolio/pull/1173)

# 0286: a rejected request keeps its row

> Decided on 2026-12-06, with the invite links of backend `0287` and `0288`. Today an admin who
> rejects a request to join deletes the membership row, so nothing remembers that the person
> asked and was told no. The owner wants the invite history to name that person as Rejected,
> apart from a person who joined and was removed later (Kicked), and wants a person who was
> rejected to wait for a yes on every later link, the same as a kicked one. Both need the row.
>
> First of the series. Backend `0288` reads the new status. Nothing in velista changes with
> this plan.
>
> Code anchors, on `main` at `e8394c618`: `libs/luna-shopper/contracts/src/lib/enums/zone.enums.ts:17`
> to `:32` (`ZoneRole`, `MembershipStatus`);
> `apps/luna-shopper-backend/core/src/app/zones/membership.service.ts:205` to `:224` (`reject`,
> which deletes the row and emits `MemberRejected { id, userId }`) and `:137` to `:177`
> (`approve`); `core/src/app/zones/zone.service.ts:179` to `:219` (`join`: a `KICKED` row is
> reused and set back to `PENDING`); `core/src/app/entities/zone-membership.entity.ts` (the
> `status` column and its two indexes);
> `core/src/app/account/account-deletion.service.ts:442` to `:453`
> (`usersWithoutMemberships`); the operator reject behind
> `gateway/src/app/admin/admin-core.controller.ts:388`.

## Brief for the agent

### Objective

Add the membership status `REJECTED`, and make a rejection set it and keep the row.

### Context

- `MembershipStatus` is `PENDING`, `APPROVED`, `KICKED`, `BANNED`. `KICKED` means "was in the
  group and was removed, may ask again". A rejection has no status: the row is deleted.
- Every reader that lists memberships filters by status. A row with a status that a reader
  does not name must never appear where a deleted row did not.
- velista maps wire data from `unknown` (rule D4), and today it removes the group from the
  applicant's screen when `member.rejected` arrives. That stays true.

### Target state

1. **The enum.** `MembershipStatus.REJECTED = 'REJECTED'`, with a doc line: asked to join and
   an admin said no, never was a member, may ask again.
2. **Reject.** `MembershipService.reject` and the operator reject set `status = REJECTED` on a
   `PENDING` row and keep it. They emit `MemberRejected { id, userId }` exactly as today, to
   the same rooms, so a client that knows nothing of this plan behaves as before.
3. **Ask again.** `ZoneService.join` treats a `REJECTED` row as it treats a `KICKED` row: it is
   reused and set back to `PENDING`. `BANNED` still refuses.
4. **Nothing else sees the row.** A `REJECTED` membership gives no access and is in no list
   that a deleted row was not in: `listMine`, `get`, `countsMine`, the zone counts, the
   pending requests, `requireMember`, `requireApproved`, the shared list grants and the
   realtime access checks. `membership.list` returns `REJECTED` rows only when the caller
   asks for that status, under the rule that already guards every status other than
   `APPROVED` (owner or admin).
5. **The migration** adds the value. If `status` is a Postgres enum type, the migration only
   adds the value and uses it in no statement of the same transaction.
6. **The document.** The OpenAPI document and the admin wire types are regenerated.

### Scope

- Work in `libs/luna-shopper/contracts`, `apps/luna-shopper-backend/core` (zones, account
  deletion where it names statuses), the gateway DTOs that name the enum, and the generated
  documents.
- Do NOT change who may reject, the `MemberRejected` payload, or any velista file.
- Do NOT change what the orphan reaper counts. Backend `0290` owns that.

### Constraints

- A reader that switches over `MembershipStatus` must name `REJECTED` explicitly. Search every
  use of the enum and of the literal `'KICKED'`, and decide each one.
- No dashes as punctuation in comments.

### Action boundaries

- If a reader exists where a `REJECTED` row would change what a person sees, stop and report
  it. Do not hide the row with a second filter in the gateway.

### Progress evidence

The specs of section 1 on real Postgres (an ephemeral luna slot), `npx nx affected -t lint test`,
the regenerated `openapi.json` and `wire-types.ts` in the diff.

## 1. Specs

1. Rejecting a `PENDING` request leaves one row with `REJECTED`, and `MemberRejected` is
   emitted with the same payload as before.
2. The rejected person's `listMine`, `countsMine` and `get` answer as if the row did not
   exist. The staff counts no longer count the request.
3. A rejected person who joins again lands in `PENDING` on the same row.
4. `membership.list` with `statuses=REJECTED` answers the row to an admin and refuses a member.
5. The operator reject does the same and writes its audit line.
6. Rejecting a row that is not `PENDING` is refused as today.

## 2. Acceptance criteria

- A rejection is a status, not a deletion.
- No screen of velista or the back office shows anything new.

## Not in this plan

- Showing Rejected anywhere. Backend `0287` and velista `0215` do that in the invite history.
- The reaper. A rejected guest account now holds a row, which backend `0290` stops counting.
