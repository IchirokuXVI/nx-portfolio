> **PR:** [#1176](https://github.com/IchirokuXVI/nx-portfolio/pull/1176)

# 0288: a person joins with an invite link

> Decided on 2026-12-06. Backend `0287` stores invite links. This plan lets a person use one:
> a public preview that names the group, and a join that takes the token. It also ends the
> rule of backend `0042` that approval is the only door: a link lets people straight in
> unless its maker asked for approval (the owner, 2026-12-06: nobody guesses a long random
> token, and the stakes are a shopping list).
>
> Needs backend `0286` (the `REJECTED` status) and `0287` (the tables). velista `0216` draws
> the page. The join code keeps working beside the token until backend `0289`.
>
> Code anchors, on `main` at `e8394c618`:
> `apps/luna-shopper-backend/core/src/app/zones/zone.service.ts:179` to `:219` (`join`) and
> `:232` to `:243` (`getByCode`); `core/src/app/zones/membership.service.ts:137` to `:177`
> (`approve`: the status, `approvedByUserId`, `SharedListGrantService.grantZoneSharedLists` in
> the same transaction, then `MemberApproved`, `coverageMoved`, `emitZoneCounts`);
> `gateway/src/app/zones/zone.controller.ts:104` to `:135` (`resolveIdentity`), `:168` to
> `:198` (`POST /v1/zones/join`) and `:248` to `:259` (`GET /v1/zones/by-code/:code`);
> `gateway/src/app/zones/zone.dto.ts:59` to `:77` (`JoinZoneDto`);
> `gateway/src/app/auth/jwt-auth.guard.ts:23` to `:40` (`OptionalJwtAuthGuard`);
> `libs/luna-shopper/platform/src/lib/throttling/throttler-config.ts:106` to `:137`
> (`anonymousZone`, `joinCode`);
> `core/src/app/account/account-deletion.service.ts` (what a deleted user leaves behind).

## Brief for the agent

### Objective

Let a person preview an invite link and join its group with it, straight in or after an
approval as the link says, and record each use.

### Context

- `POST /v1/zones/join` is one of the two handshake routes: with no session it mints a guest
  and answers `{ tokens, data }`. That stays.
- Today `join` always writes `PENDING`. Approval grants the group's shared lists in the same
  transaction. A direct join must do exactly what an approval does, or the new member sees an
  empty group.
- Chat apps and link scanners open a link to draw a preview. A preview is a `GET` and must
  never join anybody.

### Target state

1. **The preview.** `GET /v1/invite-links/:token`, `OptionalJwtAuthGuard`, on the throttle
   bucket that guards the code preview today, renamed `inviteLink`. For a link that works it
   answers `{ zoneName, invitedBy, requiresApproval, viewer }`. `invitedBy` is the link's
   `createdByUsername`. `viewer` is null with no session, else one of `NONE`, `MEMBER`,
   `WAITING`, `KICKED`, `REJECTED`, `BANNED`, from the caller's membership. `zoneId` is added
   only for `MEMBER` and `WAITING`.
   A link that ended, was revoked, is used up or never existed answers one 404,
   `invite_link_not_found`, so a dead link and an invented one read the same. A caller who is
   `MEMBER` or `WAITING` gets the 200 even when the link is used up, because they are not
   asking to use it.
2. **The join.** `JoinZoneDto` gains `inviteToken`. Exactly one of `inviteToken` and `joinCode`
   is required until backend `0289` removes the second. `JoinZoneRequest` carries it to
   `zone.join`.
3. **One transaction** in core for a join with a token:
   1. Lock the link row. A link that does not work answers the same 404 as the preview.
   2. Read the caller's membership. `BANNED` answers the 403 of today. `APPROVED` or `PENDING`
      answers the 409 of today, and no use is counted.
   3. Count the use: `useCount + 1` and one row in `zone_invite_link_uses`. A person who
      already has a use row on this link is not counted twice.
   4. Decide the door. The person waits when the link requires approval, or when their row is
      `KICKED` or `REJECTED`. Otherwise they are in.
   5. Waiting: the row becomes or is created `PENDING`, the use is `WAITING`.
   6. In: the row becomes or is created `APPROVED` through the same code that `approve` runs,
      with `approvedByUserId` set to the link's maker, and the use is `JOINED` with `joinedAt`.
   7. Set `zone_memberships.inviteLinkId`.
4. **The answer** is the `MembershipView` of today plus `waitReason`: null when the person is
   in, else `LINK`, `KICKED` or `REJECTED`. velista `0216` picks its page from it.
5. **Events.** A wait emits what a join emits today. A direct join emits what a join followed
   by an approval emits, in that order, so every client that already listens stays right.
   Both emit `zone.inviteLinksChanged`.
6. **Uses follow the membership.** When a membership whose `inviteLinkId` names a link is
   approved, rejected, kicked, banned or leaves, the use row of that person on that link takes
   the matching outcome, in the same transaction. An approval also sets `joinedAt`. A use on
   an older link keeps the outcome it had when the person moved to another link.
7. **A press counts, an entry does not.** A person who asks through a link with a limit uses
   one of its places whether or not an admin lets them in. The link is `USED_UP` when
   `useCount` reaches `maxUses`.
8. **A deleted account** leaves no use rows: account deletion in core removes them with the
   memberships. `useCount` is not lowered.
9. **The join code path** is untouched. A join with a code writes no use and no
   `inviteLinkId`.

### Scope

- Work in `libs/luna-shopper/contracts`, `apps/luna-shopper-backend/core` (zones, account
  deletion), the gateway zone controller and DTOs, the throttle configuration, and the
  generated documents.
- Refactor `approve` so that the direct join calls its body. Do NOT copy it.
- Do NOT remove `joinCode`, `getByCode` or the regenerate routes.
- Do NOT send any notification about a direct join. The owner set it aside on 2026-12-06.

### Constraints

- The link's limit holds under two joins at once: the count and the check are one statement
  or happen under the row lock.
- The preview leaks nothing about a dead link, and nothing about the group beyond its name
  and one username.
- The token is never logged.
- No dashes as punctuation in comments.

### Action boundaries

- If the shared list grant cannot run inside the join transaction, stop and report it. Do not
  grant after the commit.
- A `BANNED` person is refused whatever the link says.

### Progress evidence

The specs of section 1 on an ephemeral luna slot, `npx nx affected -t lint test`, the backend
e2e for a guest who joins with a link and sees the group's shared list, the regenerated
`openapi.json` and `wire-types.ts`.

## 1. Specs

1. The preview names the group and its inviter for a working link, and answers one 404 for
   an expired, a revoked, a used up and an invented token.
2. The preview answers `viewer` from the session, and `zoneId` only to a member or a person
   who waits.
3. A join through a link with no approval gives an `APPROVED` membership with the shared lists
   granted, `approvedByUserId` the maker, a `JOINED` use with `joinedAt`, and `waitReason` null.
4. A join through a link with approval gives `PENDING`, a `WAITING` use and `waitReason: LINK`.
   An approval then sets `JOINED` and `joinedAt`; a rejection sets `REJECTED`.
5. A `KICKED` person on a link with no approval lands in `PENDING` with `waitReason: KICKED`;
   a `REJECTED` one with `waitReason: REJECTED`.
6. A `BANNED` person is refused and no use is counted. A member is refused with the 409 and no
   use is counted.
7. Two joins at once on a link with one place left: one is in, one gets the 404.
8. A guest with no session joins with a token and gets tokens and a membership.
9. A kick after a direct join sets the use to `KICKED` and keeps `joinedAt`.
10. A person who joins through a second link keeps their use on the first with its last
    outcome.
11. A deleted account leaves no use rows.
12. A body with both `inviteToken` and `joinCode`, or with neither, is refused.
13. A join with a code behaves as before.

## 2. Acceptance criteria

- A person opens a link, sees which group it is, presses once and is in.
- A link with approval, and a person removed or rejected before, wait as before.
- The history of backend `0287` shows who came through each link.

## Not in this plan

- Rendering the group's name into the page for chat previews. velista `0217` uses a fixed
  card on purpose.
- A notice to admins when somebody joins.
