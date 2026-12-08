> **PR:** [#1175](https://github.com/IchirokuXVI/nx-portfolio/pull/1175)

# 0287: a group has invite links

> Decided on 2026-12-06. A group is joined today with one eight character code that never
> ends, has no count of uses and can only be replaced. The owner replaces it with invite
> links: an admin gets a link with an end, an optional limit of people and an optional
> approval, sees every link of the group with who joined through each, and revokes one
> without removing anybody. Backend `0006` section 8 recorded this as future work.
>
> This plan is the links themselves: the tables, the routes an admin uses, and the operator's
> view. Joining with a link is backend `0288`. The join code keeps working until backend
> `0289` removes it. velista `0215` draws the sheet; the mock is
> `apps/velista/plans/mocks/invite-links/`.
>
> Needs backend `0286` only for the words of the history (Rejected).
>
> Code anchors, on `main` at `e8394c618`:
> `apps/luna-shopper-backend/core/src/app/entities/basket-share-link.entity.ts:42` to `:102`
> and `core/src/app/baskets/basket-sharing.service.ts:175` to `:262` (the nearest pattern: a
> secret stored plain, an end, a revoke that keeps the row);
> `core/src/app/zones/zone.service.ts:372` to `:415` (`regenerateJoinCode`, owner or admin);
> `core/src/app/zones/zone-authz.service.ts` (`requireRole`);
> `gateway/src/app/zones/zone.controller.ts:329` to `:344` (the regenerate route);
> `gateway/src/app/admin/admin-core.controller.ts:187` to `:199` (the operator regenerate);
> `libs/luna-shopper/contracts/src/lib/messages/zone.messages.ts:15` to `:66`;
> `libs/luna-shopper/contracts/src/lib/events/realtime.events.ts` and
> `realtime/src/app/realtime/constants.ts:88` to `:111` (the staff room `zone:{id}:staff`).

## Brief for the agent

### Objective

Store invite links for a group, and give its owner and admins the routes to get one, change
it, make another, list them all and revoke one.

### Context

- "Staff" below means a member with status `APPROVED` and role `OWNER` or `ADMIN`.
- A link belongs to the admin who made it. Two admins who open the sheet get two links
  (the owner, 2026-12-06). Nobody is handed a link somebody else made.
- A link outlives the role of whoever made it. An admin who is demoted, leaves or is removed
  leaves their links working, because people may still hold them. Any staff member revokes
  them (the owner, 2026-12-06).
- The sheet opens with a link ready, so the read that opens it also creates one when the
  caller has none that works. This is deliberate and differs from the basket link of backend
  `0140`, where opening only reads.

### Target state

1. **`zone_invite_links`** in the core database:

   | Column | Meaning |
   | --- | --- |
   | `id` | uuid |
   | `zoneId` | the group, deleted with it |
   | `token` | `randomBytes(24)` as base64url, unique, stored plain because the admin copies it again |
   | `createdByUserId`, `createdByUsername` | who made it, and their name in the group at that moment |
   | `ttlSeconds` | the chosen time, or null for a link with no end |
   | `expiresAt` | `now() + ttlSeconds` on the database clock, or null |
   | `maxUses` | the limit of people, or null |
   | `useCount` | how many people used it, default 0 |
   | `requiresApproval` | default false |
   | `revokedAt`, `revokedByUserId` | null while not revoked |
   | `createdAt`, `updatedAt` | |

   Checks: `ttlSeconds` and `expiresAt` are both null or both set, `ttlSeconds > 0`,
   `maxUses > 0`, `useCount >= 0`.
2. **`zone_invite_link_uses`**: `id`, `linkId` (deleted with the link), `zoneId`, `userId`,
   `username` (the name at that moment), `usedAt`, `joinedAt` (null until the person is in the
   group), `outcome`. Unique on `(linkId, userId)`. Backend `0288` writes it. This plan
   creates it and reads it.
   `outcome` is one of `WAITING`, `JOINED`, `REJECTED`, `KICKED`, `BANNED`, `LEFT`.
3. **`zone_memberships.inviteLinkId`**, nullable, set to null when the link is deleted: the
   link a membership last came through. Backend `0288` writes it.
4. **A link works** when it is not revoked, its end is null or in the future, and its limit is
   null or above `useCount`. This is one SQL fragment on the database clock, used by every
   read and write. No caller compares a date in TypeScript.
5. **The options of a link** are `ttlSeconds` (any positive integer or null), `maxUses` (any
   positive integer or null) and `requiresApproval`. The server takes a duration, never a
   date, so a phone with a wrong clock cannot make a dead link. velista offers fixed choices;
   the server does not know them.
6. **Routes**, all under `JwtAuthGuard`, staff only, default throttle:

   | Route | What it does |
   | --- | --- |
   | `PUT /v1/zones/:id/invite-links/current` | Answers the caller's newest link of this group that works. With none, creates one and answers it. |
   | `POST /v1/zones/:id/invite-links` | Creates another link for the caller. Body: the options, each optional. Answers 201 with the link. |
   | `PATCH /v1/zones/:id/invite-links/:linkId` | Changes the options of a link that works. Only the admin who made it. |
   | `POST /v1/zones/:id/invite-links/:linkId/revoke` | Revokes a link that works. Any staff. Answers 201 with the link. |
   | `GET /v1/zones/:id/invite-links` | The history. |

7. **The options of a new link.** `current` and `POST` with no body copy the options of the
   caller's newest link of this group, working or not. A copied link with no end takes 7 days
   in its place. With no earlier link the options are 7 days (`604800`), no limit, no
   approval.
8. **`current` is safe to call twice.** Two calls at once for one admin and one group answer
   the same link. Take a transaction level advisory lock on the pair before the read.
9. **A change keeps the token.** `PATCH` never changes `token`. A new `ttlSeconds` sets
   `expiresAt = now() + ttlSeconds` from the moment of the change; the same `ttlSeconds`
   leaves `expiresAt` alone, so a change of the approval does not extend the link. A
   `maxUses` at or below `useCount` is refused with `invite_link_limit_below_uses`. A link
   that does not work is refused with `invite_link_not_working` (409).
10. **The history** answers two lists. `working`: every link of the group that works, newest
    first. `ended`: every other link through which at least one person asked or joined,
    newest first. An ended link nobody used is not listed. Each link carries its options,
    `createdAt`, `createdByUsername`, whether the caller made it, `useCount`, the count of
    people with `joinedAt`, the count of `WAITING`, a state (`WORKING`, `EXPIRED`, `REVOKED`,
    `USED_UP`), the time it ended, and its people: `username`, `outcome`, `joinedAt`. The
    token is answered for working links only.
11. **Realtime.** One event, `zone.inviteLinksChanged { zoneId }`, to `zone:{id}:staff`, after
    any change to a link of the group or to one of its uses. It carries no token. Clients
    read the history again.
12. **The operator.** `GET /v1/admin/zones/:id/invite-links` answers the same history, and
    `POST /v1/admin/zones/:id/invite-links/:linkId/revoke` revokes with an audit line, as the
    operator regenerate does today. Back office `0076` draws them.
13. **Cleaning.** A daily sweep deletes links that ended more than 30 days ago and that
    nobody used. They are in no list already.
14. **`ZoneView` does not carry a link.** No token is in any view that a member who is not
    staff receives.

### Scope

- Work in `libs/luna-shopper/contracts`, `apps/luna-shopper-backend/core` (entities, one
  migration, a `zone-invite-link.service.ts` beside `zone.service.ts`), the gateway zone and
  admin controllers with their DTOs, the realtime event list, and the generated documents.
- Do NOT touch `zone.join`, `joinCode` or the regenerate routes.
- Do NOT add a route that lists the links of another admin for editing. Only the maker edits.

### Constraints

- The gateway route rules: no 204, every `POST` answers 201 with a body.
- Every time comparison uses the database clock.
- Raw SQL is tested on real Postgres, not on a fake repository.
- No dashes as punctuation in comments.

### Action boundaries

- If `current` cannot be made safe under two calls without a schema change beyond this plan,
  stop and report it.
- Do not hash the token. The admin has to see it again, and plan `0051` settled that for the
  basket link.

### Progress evidence

The specs of section 1 on an ephemeral luna slot, `npx nx affected -t lint test`, the
regenerated `openapi.json` and `wire-types.ts`, and a curl walk of the five routes in the PR
body.

## 1. Specs

1. `current` creates a link with 7 days, no limit and no approval for an admin with no link,
   and answers the same link on the next call.
2. Two `current` calls at once create one link.
3. Two admins get two links.
4. A member who is not staff is refused on every route.
5. `POST` creates a second link and leaves the first working; `current` then answers the new
   one.
6. A new link copies the options of the caller's last link, except that a last link with no
   end gives 7 days.
7. `PATCH` keeps the token, moves the end only when `ttlSeconds` changes, refuses a limit at
   or below `useCount`, refuses a link that does not work, and refuses an admin who did not
   make the link.
8. Revoke by any staff member; a revoked link is `REVOKED` and is listed only if it was used.
9. A link is `EXPIRED` when the database clock passes its end, with no write.
10. The history lists working links of every admin, and ended links only with a use.
11. A demoted admin's link still works and still lists.
12. The staff room receives `zone.inviteLinksChanged`; the zone room does not.
13. The sweep deletes an old ended link with no use and keeps one with a use.

## 2. Acceptance criteria

- An admin opens one route and has a link.
- Every link of a group and its people can be read by its staff and by an operator.
- No join behaviour changes yet.

## Not in this plan

- Joining with a link, the public preview, and writing uses: backend `0288`.
- Removing the join code: backend `0289`.
- Revoking every link of one admin at once. The owner set it aside on 2026-12-06.
