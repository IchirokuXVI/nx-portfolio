> **PR:** [#1215](https://github.com/IchirokuXVI/nx-portfolio/pull/1215)

# 0292: a token whose successor was never presented keeps the session

> Found on 2026-12-10, while a production user was signed out for the second time. The
> user is old, has a disability, and cannot sign in again without help: the recovery links
> of plan `0210` exist for him. Each sign out costs him a phone call and the owner a link.
>
> What the rows and the logs show (all times UTC):
>
> - 2026-12-09 14:22:12.618: Chrome on his Android phone presents refresh row `03e17d51`.
>   Auth rotates it to `8c5fdf31` and answers 201 in 10 ms.
> - 14:22:12.856: the page sends `/account/me`, `/zones` and `/baskets` with the new access
>   token. The answer arrived, and the new pair was in memory.
> - 14:22:13.258: the last request. He put the phone away.
> - 2026-12-10 12:34:49: the phone presents `03e17d51` again, the token that was spent the
>   day before. Auth logs `Refresh refused, reason: grace_over`. The client clears the pair
>   and shows the front door.
> - `8c5fdf31` is still live today. It was never presented.
>
> So the server did nothing wrong by its own rules, and the client did nothing wrong in
> its code. `TokenStore.set` writes the pair to `localStorage` in the same call that puts it
> in memory, and nothing else writes the key. The write did not survive. The likely cause
> is that Chrome on Android commits `localStorage` to disk lazily, and a process that is
> killed before the commit loses the write. A low memory phone that is put away a second
> after a rotation is that case. The client cannot make a browser keep a write, so the
> answer is on the server.
>
> Plan `0229` already gives a token whose successor was never used one fresh pair, but only
> for two minutes after its rotation. That window was sized for a lost **answer**, which is
> retried within seconds. A lost **write** is retried at the next app open, which is hours
> or days later. This plan replaces the two minute window with a rule about the chain:
> **a spent token may be presented again while its successor has never been presented**,
> up to a bound. It also adds the theft check that makes the longer window safe.
>
> Prerequisite reading: `0229` whole (this plan changes one rule of its section 3.2 and
> keeps every other one), `0005` section 3, the session token review
> (`apps/velista-luna-e2e/reviews/2026-10-27-session-tokens/report.md`, findings F1, F3, F4),
> and in the code `auth/src/app/tokens/token.service.ts` (`rotate`, `spendWithinGrace`,
> `recordSuccessor`, `refuse`), `auth/src/app/identity/identity.service.ts` (`refresh`, about
> line 1081), `auth/src/app/tokens/token-rotation.integration.spec.ts`,
> `libs/velista/data-access/src/lib/auth/token-store.ts` (why the client reads storage
> before it refreshes).
>
> **Build order.** Independent. Auth service only.

## Brief for the agent

### Objective

In `apps/luna-shopper-backend/auth/`, let a refresh row whose successor was never presented
obtain one fresh pair for up to seven days after its rotation instead of two minutes, keep
the chain to one live row, and treat a later presentation of the successor that this
reissue revoked as a theft signal that revokes the live head of its chain. Prove it with
the integration spec against Postgres.

### Context

- `TokenService.rotate` spends a row with one conditional `UPDATE ... RETURNING`. When it
  spends nothing, `spendWithinGrace` locks the row by hash and refuses with a reason, or,
  when the successor is still live, revokes that successor in the same transaction and
  lets the caller issue a new one (`0229` section 3.2.1). That revoke is what keeps one
  live row per chain, and this plan keeps it.
- The window is `REFRESH_REUSE_GRACE_MS = 120_000`, judged in SQL as
  `"revokedAt" < now() - grace` and refused as `grace_over`.
- A successor's access token is a stateless JWT. Its use is not recorded anywhere. "Never
  presented" can only mean the successor **refresh** row was never spent, which is what
  the conditional revoke of section 3.2.1 already tests (`successor_spent` otherwise).
- The reissue leaves the revoked successor with `revokedAt` set and `replacedById` null. A
  later presentation of it is refused as `revoked`, the same reason as a row that a
  password reset revoked. Nothing tells the two apart today.
- `refuse` throws inside the transaction of `IdentityService.refresh`, so every write that
  a refusal makes is rolled back. `0229` section 6 already returns
  `ImpersonationEndedException` as a value and throws it after the commit. A refusal that
  must keep a write uses the same shape.
- The velista client reads `localStorage` before every refresh (`_newestHeldPair`) and
  adopts a pair another document wrote. So one origin never presents a row while it holds
  that row's successor in storage.

### Target state

- `npx nx test luna-shopper-backend-auth`, `lint` and `build` pass, and the integration
  spec of section 4 passes against a slot's auth database.
- A row rotated six days ago whose successor was never presented gets a fresh pair. The
  successor is revoked in the same transaction. The user has exactly one live row in that
  chain afterwards.
- A row rotated eight days ago in the same state is refused as `grace_over`.
- A presentation of the successor that a reissue revoked answers 401, and the live head of
  the chain is revoked by the same request, committed.
- Every rule of `0229` other than the length of the window holds unchanged: `in_flight`,
  `reissued_before`, `successor_spent`, `revoked`, `expired`, `unknown`, one message on the
  wire.

### Scope

- Work only in: `apps/luna-shopper-backend/auth/src/app/tokens/**`,
  `apps/luna-shopper-backend/auth/src/app/identity/identity.service.ts`,
  `apps/luna-shopper-backend/auth/src/app/entities/refresh-token.entity.ts`,
  `apps/luna-shopper-backend/auth/src/app/db/migrations/**`, the specs beside them, and
  this plan file.
- Do NOT touch: the contracts, the gateway, velista, the admin app, the chart, any `.env`,
  `package.json`, the OpenAPI document (nothing on the wire changes).

### Constraints

- No new configuration key, no new dependency, no new NATS pattern. The window stays a
  constant with its reason beside it.
- **One live row per chain, always.** A reissue revokes the unused successor in the
  transaction that inserts the new one, exactly as `0229` section 3.2.1 does today. A
  presentation that cannot revoke the successor (it was spent) gets no pair.
- The grace gives one fresh pair per spent row, one time (`reissued_before`), as today.
- The wire does not change: same request, same body, same 401 message for every refusal.
- The revocation of section 3.3 commits even though the request answers 401.
- Prettier on each changed file, never on a directory.
- Only make the changes this plan asks for. Family reuse detection on every refusal, a
  logout route and an absolute session lifetime stay finding F4 (section 5).

### Acceptance criteria

- [ ] `REFRESH_REUSE_GRACE_MS` is seven days, and its comment states the reason of section
      3.2 and names this plan. The two minute reason is replaced, not kept beside it.
- [ ] `refresh_tokens` has `supersededById uuid NULL`, a foreign key to
      `refresh_tokens(id) ON DELETE SET NULL`, added by a migration listed last in
      `index.ts` with a timestamp after `1773500000000`, and `migrations.spec.ts` passes.
- [ ] The reissue of `spendWithinGrace` writes `supersededById` on the successor it
      revokes, pointing at the new row, in the same transaction.
- [ ] A presentation of a row with `supersededById` set takes the path of section 3.3, and
      that path's writes survive the 401.
- [ ] The `reissued` info line carries `spentAgoMs`, the time since the presented row was
      revoked, so the owner can see how long real retries take.
- [ ] The integration spec covers each case of section 4.

### Action boundaries

- Proceed with in-scope edits, specs, the migration, lint, build, and the slot runs.
- Stop and ask before changing the window to a value other than section 3.2 gives, before
  revoking anything beyond the chain of section 3.3, or before touching a file outside the
  scope.

### Progress evidence

Report when the unit suite passes and when the integration spec passes against a slot.
Ground each claim in a command's output.

## 1. Why the window is the wrong measure

`0229` asks "how long ago was this row spent". That is the right question for a lost
answer, which is retried by the same running page within seconds. It is the wrong question
for a lost write, where the page that held the successor is gone and the next page starts
from storage at the next open. Between the two presentations the clock says nothing about
whether the person is the same.

The rows say more. A successor that was never presented means nobody ever used the newer
token. If a thief had used it, or the person on another device, it would be spent, and the
presentation is refused as `successor_spent` as today. So "the successor is unpresented" is
the condition that matters, and a time bound is only there to limit how long a stolen copy
of the predecessor stays useful against an idle victim (section 3.2).

## 2. What already holds, and stays

The note the owner gave with this plan: if a token was not used and the old one is used
again, a parent cannot have two active children at the same time, so the old child must be
revoked. `0229` section 3.2.1 already does exactly that, and this plan keeps it as a hard
rule:

1. Lock the presented row by hash (`FOR UPDATE`).
2. `UPDATE ... SET "revokedAt" = now() WHERE "id" = successor AND "revokedAt" IS NULL`.
3. One row back: insert the new successor and move `replacedById` of the presented row to
   it. Zero rows back: refuse as `successor_spent`, insert nothing.

Steps 2 and 3 are one transaction, so at no moment are two children of one row live. What
this plan adds to step 3 is one more write: `supersededById` on the revoked child, pointing
at the new one (section 3.3).

## 3. The rules after this plan

### 3.1 The order of the grace path

Unchanged from `0229` section 3.2 except where marked:

| Finding | Reason | Outcome |
| --- | --- | --- |
| No row | `unknown` | 401 |
| `expiresAt <= now()` | `expired` | 401 |
| **`supersededById` set** | **`superseded_presented`** | **401, and section 3.3 revokes the head of the chain, committed** |
| `revokedAt` set, `replacedById` null | `revoked` | 401 |
| `revokedAt` older than the window | `grace_over` | 401. The window is now seven days. |
| Began before `replacedAt` or within the floor | `in_flight` | 401 |
| Successor created after `revokedAt` | `reissued_before` | 401 |
| Successor already spent | `successor_spent` | 401 |
| Successor unpresented | `reissued` | A fresh pair, and the successor revoked with `supersededById` |

`superseded_presented` comes before `revoked`, because a superseded row also has
`replacedById` null and would otherwise read as revoked.

### 3.2 The window is seven days

`REFRESH_REUSE_GRACE_MS = 7 * 24 * 60 * 60 * 1000`.

The production chain of the user of 2026-12-10 shows how far apart his app opens are: the
longest gap between two rotations from 2026-10-27 to 2026-12-09 is four days
(2026-11-20 10:51 to 2026-11-24 14:23). Seven days covers a week without the app, which is
what a weekly shopper does.

The cost is stated, not hidden. A copy of the **immediately previous** refresh token,
taken before the victim's last rotation, now works for up to seven days while the victim
is idle, where it worked for two minutes before. Only that one token: every older row has a
spent successor and stays refused. A thief who uses it gets a pair, and the victim is
signed out at their next open. Section 3.3 is what turns that into a detection instead of a
silent takeover. A copy of the **current** token is no harder to use today than before:
this plan does not change that case at all, and with the token in `localStorage` an attack
that can read one can read the other.

The bound is decision D1, which the owner set at seven days. It also never extends a row past its own `expiresAt`, which the
`expired` rule already checks first.

### 3.3 A superseded successor presented later is a theft signal

A reissue revokes the unused successor S and issues N. Writing `supersededById = N` on S
records that S lost to a presentation of its parent.

For the honest cases this plan exists for, S is never presented: the answer that carried
it was lost (`0229`), or the write that stored it was lost (this plan), so no client holds
S. A client that presents S later held it the whole time, which means the parent was
presented by somebody else. One of the two holders is not the owner of the account, and
the server cannot tell which. RFC 9700 (OAuth 2.0 Security Best Current Practice), section
4.14, says what to do then: revoke the active token, at the cost of making the legitimate
client sign in again.

So a presentation of a row with `supersededById` set:

1. Follows `supersededById` to N, then `replacedById` forward from N while the row is
   revoked, to the live head of the chain (at most a handful of rows: each step is one
   rotation). A recursive CTE or a short loop on the same manager, the builder's choice.
2. Revokes that head with the same conditional update (`"revokedAt" IS NULL`).
3. Commits, then answers the one 401, and logs one warn with reason
   `superseded_presented`, the presented row id, the revoked head id and the user id.

It revokes only that chain, not every session of the user: a phone and a laptop are two
chains, and the signal says nothing about the other one. That is decision D2, the owner's.

The known cost: if one origin holds two documents, and the first lost its storage write
while still running with S in memory, and the second presents the parent from storage, the
second gets N and the first later presents S. Both are signed out. It needs a lost write
and two open documents of one origin at once. The client reads storage before every
refresh, so the ordinary two documents case never presents a parent behind a stored child.

### 3.4 The log line of a reissue

The `reissued` info line gains `spentAgoMs` (milliseconds from the presented row's
`revokedAt` to now, computed in SQL). After a few weeks the owner can read how long real
retries take and move the bound of D1 with evidence.

## 4. Proof

`token-rotation.integration.spec.ts`, against a real Postgres as today, gains:

1. **A lost write a day later.** `refresh(R1)` gives R2. Move R1's `revokedAt` and
   `replacedAt` back 24 hours by SQL. `refresh(R1)` gives R3. R2 is revoked with
   `supersededById` = R3, `R1.replacedById` = R3, and the user has one live row.
2. **Past the bound.** As case 1, moved back eight days: rejects with `grace_over`.
3. **A spent successor stays final.** `refresh(R1)` gives R2, `refresh(R2)` gives R3, move
   R1 back a day: `refresh(R1)` rejects with `successor_spent`, and R3 stays live.
4. **The theft signal.** Case 1, then `refresh(R2)`: rejects with `superseded_presented`,
   and R3 is revoked **after** the call returns (the write committed). `refresh(R3)` then
   rejects.
5. **The head further down.** Case 1, then `refresh(R3)` gives R4, then `refresh(R2)`:
   R4 is revoked.
6. **Another chain is untouched.** Two chains for one user (two sign ins), case 4 on the
   first: the second chain's live row stays live.
7. **A reset stays final** inside the new window: `revokeAllForUser` then `refresh(R1)`
   rejects with `revoked`.
8. Every case of `0229` section 4.1 still passes, with case 5 there (outside the grace)
   moved to eight days.

A unit spec asserts the `superseded_presented` warn line carries no token and no hash, and
that the `reissued` line carries `spentAgoMs`.

## 5. Out of scope

- Revoking the live head on **every** refusal of a spent token (`successor_spent`,
  `grace_over`), which is the strict reading of RFC 9700 and finding F4. Today a refused
  replay leaves the live row alone: on 2026-12-10, `8c5fdf31` stayed live after the
  refusal. Doing it everywhere signs a person out on the two documents race of F6 too, and
  this plan is about fewer sign outs. The owner decided against it (D3).
- Making the browser keep its write. No storage a page can reach promises a durable
  commit before the process is killed, so the client is not changed here.
- Purging old rows, the logout route, an absolute session lifetime.

## 6. The owner's decisions (2026-12-16)

- **D1, the bound: seven days.** A shorter bound limits a stolen previous token more and
  covers fewer lost writes. The row's own 30 day expiry is the hard ceiling either way.
- **D2, what the theft signal revokes: the head of that one chain.** Not every live row of
  the user, so their other devices stay signed in.
- **D3, strict reuse detection on every refusal: no.** A refused replay keeps leaving the
  live row alone (section 5). The theft signal of section 3.3 is the only refusal that
  revokes anything.
