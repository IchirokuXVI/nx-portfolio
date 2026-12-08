> **PR:** [#1174](https://github.com/IchirokuXVI/nx-portfolio/pull/1174)

# 0290: a guest account in use is not reaped

> Decided on 2026-12-06, while the invite links were designed. The orphan reaper deletes a
> guest account that is older than 30 days and holds no membership row. Two things are wrong
> with that rule now.
>
> It looks at the age of the account, not at its use. A guest who has used the app for two
> months and leaves their last group today is deleted on the next run, although they used
> the account today. The owner: an account that was used in the last 30 days is not deleted,
> even with no group, so nobody loses the account the day after they looked something up.
>
> It counts any membership row. Since backend `0286` a rejected request keeps its row, and a
> kicked or banned person always had one. Such a guest is never cleaned up. The owner: only a
> row of a member, or of a person who waits, keeps an account.
>
> Independent of the rest of the series, after backend `0286`.
>
> Code anchors, on `main` at `e8394c618`:
> `apps/luna-shopper-backend/auth/src/app/reaper/orphan-user-reaper.service.ts:86` to `:116`
> (`reap`: `kind: TEMPORARY, createdAt: LessThan(cutoff)`, then
> `reconciliation.usersWithoutMemberships`); `auth/src/app/config/app-config.ts:144` to `:150`
> (`ORPHAN_USER_GRACE`, 30 days); `auth/src/app/entities/user.entity.ts`;
> `auth/src/app/identity/identity.service.ts:264` to `:287` (`createTemporaryUser`) and the
> token issue and refresh paths;
> `core/src/app/account/account-deletion.service.ts:442` to `:453` (any row counts).

## Brief for the agent

### Objective

Make the reaper delete a guest account only when it has not been used for the grace period
and it is neither a member of a group nor waiting to join one.

### Context

- No column records when an account was last used. `admin_users` has `lastLoginAt`; `users`
  has nothing.
- A session refreshes its access token about every 15 minutes while the app is open. That is
  the cheapest honest signal of use.

### Target state

1. **`users.lastSeenAt`**, nullable. It is set when tokens are issued and when they are
   refreshed. A refresh writes it only when the stored value is more than one hour old, so an
   open app does not write on every refresh.
2. **The candidates** of the reaper are temporary users whose `lastSeenAt`, or `createdAt`
   when it is null, is older than the grace period.
3. **The membership question.** `reconciliation.usersWithoutMemberships` answers the users
   with no membership whose status is `APPROVED` or `PENDING`. Rows that are `KICKED`,
   `REJECTED` or `BANNED` do not keep an account.
4. Everything else is as today: the batch, the idempotent `deleteAccount`, the log line.

### Scope

- Work in `apps/luna-shopper-backend/auth` (entity, migration, token paths, reaper) and the
  one query in `core`.
- Do NOT change the grace period or add a second one.
- Do NOT reap registered accounts.

### Constraints

- The write of `lastSeenAt` never fails a refresh: a failed write is logged and the tokens
  are answered.
- No dashes as punctuation in comments.

### Action boundaries

- If another holder of a guest's data should also keep the account (a basket the guest owns,
  for example), report it and change nothing for it.

### Progress evidence

The specs of section 1, `npx nx affected -t lint test`.

## 1. Specs

1. A guest made 60 days ago and seen yesterday, with no group, is kept.
2. A guest not seen for 31 days with no row is deleted.
3. A guest not seen for 31 days whose only rows are `KICKED`, `REJECTED` or `BANNED` is
   deleted.
4. A guest not seen for 31 days who waits to join a group is kept. So is a member.
5. A refresh sets `lastSeenAt` when it is null or more than an hour old, and does not write
   otherwise.
6. A user with a null `lastSeenAt` is judged by `createdAt`.

## 2. Acceptance criteria

- Using the app keeps a guest account.
- A guest who was only ever turned away or removed is cleaned up.

## Not in this plan

- Telling a guest that their account will be removed.
