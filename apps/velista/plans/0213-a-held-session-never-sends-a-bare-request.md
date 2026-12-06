> **PR:** [#1163](https://github.com/IchirokuXVI/nx-portfolio/pull/1163)

# 0213: a held session never sends a bare request

> On 2026-12-04 in production the owner of a basket opened the app after 31 minutes in the
> background. Her access token had expired and the first refresh got no answer. The
> interceptor then sent her waiting requests with no `Authorization` header, although she
> was signed in. The gateway answered the two basket requests 401 `not_a_participant`, the
> client read that as "removed from the basket", wrote an ended marker over her record and
> drew "you are no longer on this list" over her own basket. Nobody had removed her.
>
> The cause is general and was already recorded: finding F5 of the session token review of
> 2026-10-27 (`apps/velista-luna-e2e/reviews/2026-10-27-session-tokens/report.md`), which
> backend plan `0229` left out of scope. Since velista `0035` and `0067` a refresh that got
> no answer, a 5xx or an unreadable body keeps the session, and `ensureFreshToken()` then
> answers null. The interceptor reads that null as "nobody is signed in" and sends the
> request bare. On a route that serves strangers the server then creates an identity: test
> 5 of the review made a signed in member a guest participant on a friend's basket.
>
> This plan closes the class in three places. The client never lets a request leave
> without a credential while a session is held. The client handles every 401 by what its
> body says and stops guessing "removed". The gateway serves a request with no token on
> the five routes that create or decide an identity only when the body asks for that.
>
> One plan and one pull request for both halves, on purpose. The gateway refuses a body
> property that its DTO does not declare (`forbidNonWhitelisted`,
> `libs/luna-shopper/platform/src/lib/validation/validation-pipe.ts`), and after this plan
> it refuses a stranger who does not send the property. Neither half can merge alone.
>
> Prerequisite reading: the review report sections 4 and 5 (F5, test 5), velista `0035`
> section 2 and `0067` sections 2, 4 and 5 (what keeps and what ends a session), backend
> `0020` (the optional guard refuses a stale token), backend `0229` section 3.2 and 3.3
> (the grace and its 30 ms floor), velista `0154` (the ended marker), velista `0159` (the
> replay rule), velista `0168` (the account socket never gives up). In the code:
> `libs/velista/data-access/src/lib/gateway-interceptor.ts` and its spec,
> `auth/token-store.ts`, `auth/unproven-session.ts`,
> `auth/optional-auth-refuses-unproven.spec.ts`, `errors.ts`, `mutations.ts`,
> `baskets/basket-store.ts` (`_fail`), `baskets/basket-socket.ts`,
> `apps/luna-shopper-backend/gateway/src/app/auth/jwt-auth.guard.ts`,
> `gateway/src/app/baskets/participant.guard.ts`.
>
> **Build order.** Independent. Section 5 is a step of the owner at the release and not of
> the builder.
>
> Skills: `nx-portfolio-angular-developer`.

## Brief for the agent

### Objective

In `libs/velista/data-access`, make a request that starts with a session held never leave
the device without a credential, replace the null of `ensureFreshToken()` with a four
state result, try a refresh that got no answer one more time, and make every reader of a
401 act on the code in its body. In `apps/luna-shopper-backend/gateway`, make five routes
serve a request with no token only when its body carries `anonymous: true`, and make the
client send that property only when it holds no session.

### Context

- `gatewayInterceptor` (`gateway-interceptor.ts:105-114`) asks `accessTokenIfFresh()`, then
  `ensureFreshToken()` when a session is held. `decorate` (`:365-383`) sets `Authorization`
  only for a token that is not null. Nothing checks the token again.
- `TokenStore.ensureFreshToken()` (`token-store.ts:196-208`) answers null with the session
  kept in four cases: no answer and a 5xx (`:352-367`), an unreadable 200 (`:338-348`), and
  a cross document race whose one restart is spent (`:372-375`).
  `authorizeOptionalAuthCall()` (`:254-272`) already tells the four states apart, for the
  zone routes and the recovery sign in only.
- `gateway-interceptor.spec.ts` asserts the bare request in two cases: "clears the session
  when the refresh itself is rejected" and "keeps the session when the refresh could not
  be answered for". Both change.
- On a 401 the interceptor passes `not_a_participant`, `participant_expired` and
  `invalid_google_token` straight to the caller and ends a support tab on
  `impersonation_ended` (`:158-171`). Any other 401 goes to `retryAfterRefresh`. There a
  refresh that answers null builds a 401 `unauthorized` of the client's own (`:286-291`),
  and a 401 on the retry calls `tokens.reportRejected` whatever its code (`:319-321`). So
  a really removed member whose first attempt was answered `unauthorized` is signed out by
  the retry's `not_a_participant`.
- `BasketStore._fail` reads any 401 on a basket by id. A held record makes it write the
  ended marker and set `revoked`. `BasketApi.refreshSocketToken` writes a record for every
  reader, with `secret: null` for an owner or a registered participant, so "held" proves
  nothing for them. An earlier marker draws `revoked` for any later 401.
- `BasketSocket._connect` latches `revoked` on any 401 from the token mint, and
  `_onAttemptFailed` latches `degraded` after two failures of any kind. Only `open()` with
  another basket id clears either.
- `NetworkError.refusedOffline` is true when the browser was offline as the request was
  handed on. `Mutations.run` keeps the replay of a dropped write only then
  (`mutations.ts:304-309`).
- `OptionalJwtAuthGuard` lets a request with no `Authorization` header through with no
  user, on eight routes. `ParticipantGuard` answers 401 `not_a_participant` by itself when
  a request carries neither a secret nor a bearer. Neither guard changes in this plan.
- Production sets `minClientVersion: '0.20.0'`
  (`k8s/helm/velista/values.production.yaml`). `MinClientVersionGuard` is global and
  refuses an older build with 426 before any route runs.

### Target state

- `npx nx test velista/data-access`, `lint` for it, and `npx nx build velista` pass.
  `npx nx test luna-shopper-backend-gateway` and its `lint` pass, with `openapi.json` and
  the admin wire types regenerated.
- With a session held and a refresh that cannot be answered (no answer on both tries, a
  5xx, an unreadable 200, a spent restart), no request that was waiting reaches
  `HttpTestingController`. Each fails as a `NetworkError` with `neverApplied` true and
  `reason` `session-unproven`. The pair is still stored.
- A refresh that gets no answer and then an answer about 500 ms later sends the waiting
  requests with the new bearer, and no caller sees a failure.
- A basket owner whose requests fail that way keeps the basket on screen. No ended marker
  is written and no "removed" card is drawn. The basket socket tries again on the next
  resume.
- A member who really was removed still sees the removed card, is not signed out, and is
  not signed out when the refusal arrives on the interceptor's retry.
- `POST /v1/zones`, `POST /v1/zones/join`, `POST /v1/share-links/:secret/join`,
  `POST /v1/auth/google/state` and `POST /v1/auth/google/nonce` answer 401 `unauthorized`
  to a request with no token and no `anonymous: true`, and serve it as today with the
  property. A request with a valid token is served with or without it.
- A person with no account still creates a zone, joins one, joins a basket from a share
  link as a guest, and starts a Google sign in, in the app.

### Scope

- Work only in:
  - `libs/velista/data-access/src/lib/gateway-interceptor.ts`, `errors.ts`,
    `mutations.ts`, `auth/token-store.ts`, `auth/unproven-session.ts`, `auth/auth-api.ts`,
    `auth/google-sign-in.ts` (only if a call there needs the new argument),
    `zones/zone-api.ts`, `baskets/basket-api.ts`, `baskets/basket-store.ts`,
    `baskets/basket-socket.ts`, `realtime/realtime-socket.ts`, the specs beside them, and
    one new structural spec (section 4.2).
  - Any other file under `libs/velista` or `apps/velista` only to follow the rename of
    `refusedOffline` or of `ensureFreshToken`, and the three comments section 2.7 names.
  - `apps/luna-shopper-backend/gateway/src/app/zones/zone.dto.ts` and
    `zone.controller.ts`, `baskets/basket-sharing.dto.ts` and
    `basket-sharing.controller.ts`, `auth/google.controller.ts` and the DTO file of
    `MintOAuthStateDto` and `MintGoogleNonceDto`, one new helper under `auth/`, the specs
    beside them, `gateway/docs/openapi.json` and
    `libs/luna-shopper-admin/models/src/lib/wire/wire-types.ts` (generated, never by hand).
  - Every other caller of the five routes that sends no token: the specs under
    `apps/luna-shopper-backend-e2e/src`, `apps/velista-luna-e2e/src` and
    `apps/velista-luna-e2e/reviews/2026-10-27-session-tokens/session-tokens.spec.ts`, and
    any seed or gate script that a search for the five paths finds. Only the request body
    changes there.
  - This plan file.
- Do NOT touch: `jwt-auth.guard.ts`, `participant.guard.ts`, `jwt.strategy.ts`, the auth
  and core services, the contracts barrel, any `ui` or feature component beyond the
  rename, the routes, the Android project, any chart or values file, any workflow,
  `package.json`.

### Constraints

- Angular 21, zoneless, signals, no `@angular/core/rxjs-interop` in `data-access`
  (CLAUDE.md says why). Rules D2, D4 and D5 of `libs/velista/data-access` hold.
- What ends a session does not change: the four places of `0067` section 5, and no fifth.
  A refresh that got no answer, a 5xx or an unreadable body keeps the pair.
- A removed basket member is never signed out, on the first attempt or on the retry.
- No request is held or queued, and nothing is sent again by itself except the one refresh
  retry of section 2.1 (`0001` D6 and `0159`: no outbox).
- Only a JSON `true` in `anonymous` counts, in the gateway and in the client.
- No new header, no new error code, no new log line, no telemetry.
- Prose in files has no dashes as punctuation (the owner's rule). Prettier on each changed
  file, never on a directory.
- Only make the changes this plan names. No feature, refactor or abstraction beyond them.

### Acceptance criteria

- [ ] `TokenStore` has `freshToken()` with the four states of section 2.1, and the name
      `ensureFreshToken` appears in no source file.
- [ ] A refresh with no answer is presented one more time after the wait of section 2.1,
      and only then answers `unavailable`. A 5xx and an unreadable body are not tried
      again.
- [ ] The interceptor does what the table of section 2.2 states, for the first attempt
      and for the retry, and the two existing spec cases that assert a bare request assert
      the opposite.
- [ ] `tokens.reportRejected` is not called when the retry's 401 carries one of the four
      resource codes, with a spec for `not_a_participant`.
- [ ] `NetworkError` has `neverApplied` and `reason` as section 2.3 states,
      `refuseUnprovenSession` sets `neverApplied` true, and `Mutations.run` keeps a replay
      exactly when `neverApplied` is true.
- [ ] `BasketStore._fail` follows the list of section 2.4, with a spec per row.
- [ ] `BasketSocket` latches `revoked` only on the two named codes, has `retry()`, and
      `BasketStore` calls it as section 2.5 states.
- [ ] The five gateway routes refuse and serve as the target state says, and a spec lists
      the routes under `OptionalJwtAuthGuard` so that a new one fails it (section 4.3).
- [ ] The client sends `anonymous: true` on the five calls only when no session is held,
      and never on a call that carries a bearer.
- [ ] The structural spec of section 4.2 passes and names its offenders.
- [ ] `openapi.json` and `wire-types.ts` are regenerated and committed.
- [ ] The review battery's test 5 passes against a velista slot and a Luna slot, and its
      observed result is in the PR body.

### Action boundaries

- Proceed with in-scope edits, specs, lint, build, the two generators and one slot check.
- Stop and ask before: changing either guard, adding a dependency, a config key, an error
  code or a NATS pattern, touching a chart, or widening the scope list.
- If a caller of one of the five routes outside the scope list sends no token and cannot
  send the property, say which and stop.

### Progress evidence

- Report when the client half passes its specs, when the gateway half passes its specs,
  and when the slot check is done. Ground each claim in the command and its result.
- The PR body lists: the test commands and their results, the result of test 5, every
  file outside `libs/velista/data-access` and the gateway that changed and why, and
  anything this plan asked for that was not built.

## 1. The rule

**A request that starts with a session held never leaves the device without a
credential.** When no fresh token can be had, the request fails on the device as a
`NetworkError` that says it was never applied. A person with no session sends nothing, as
today, and on the five routes says so in the body.

**A 401 is a refusal by the server and is always handled, by what its body says.**

| The 401 says | Who handles it | What happens |
| --- | --- | --- |
| `not_a_participant` | basket store, basket socket, join page | The removed card and the marker. No refresh, no sign out. |
| `participant_expired` | basket store, basket socket | The expired card. No refresh, no sign out. |
| `invalid_google_token` | the interceptor passes it on | As today. |
| `impersonation_ended` | interceptor | The support tab ends, as today. |
| `unauthorized`, or a body that cannot be read | interceptor | A refresh and one retry. A second refusal of a pair that is still the newest ends the session (`0067`, place 2). With no session held, the reader is asked to sign in. |

No reader concludes "removed" from a 401 that did not say so.

## 2. The client

### 2.1 `TokenStore`

`freshToken(): Promise<FreshToken>` replaces `ensureFreshToken()`.

| State | Meaning |
| --- | --- |
| `token` | Carries an access token that is valid now. |
| `none` | No session was held when the call started. |
| `unavailable` | A session is held and could not be proven now. The pair is kept. |
| `ended` | A session was held when the call started and the refresh was refused. The pair is gone. |

`authorizeOptionalAuthCall()` is built on it and keeps its four results and its callers.
`refresh()` keeps its signature.

In `_exchange`, a refresh that got **no answer** (a failure that carries no status) waits
500 ms and presents the same pair one more time. One time, and only for no answer. The
wait is a constant with this reason beside it: backend `0229` refuses a second
presentation that begins less than 30 ms after a rotation as a copy, and gives a token
whose answer was lost one fresh pair inside two minutes. The exposure equals today's,
because the 401 path already refreshes again about 100 ms after a bare request. The spec
uses Jest fake timers.

Correct the comment on the old method and the comment in `_exchange` that says
`ConnectionState` raises the blocking screen for a 5xx. It does not: the interceptor
reports any status as reachable.

### 2.2 The interceptor

For a request that is not `SKIP_AUTH` and that starts with a session held:

| `freshToken()` answers | The interceptor |
| --- | --- |
| `token` | Sends the request with the bearer, as today. |
| `unavailable` | Does not dispatch. Throws `NetworkError` with `neverApplied` true and `reason` `session-unproven`. Reports nothing to `ConnectionState`: the refresh request passed through this interceptor and reported its own result. |
| `ended` | Does not dispatch. Throws the 401 `unauthorized` `GatewayError` that `retryAfterRefresh` builds today. `leavePageWhenSessionRefused` moves the person. |

One exception: a request that carries `x-participant-secret` leaves without a bearer when
none can be had. The secret is its credential and `ParticipantGuard` reads it first. A
guest in a shop is not stopped by an account session that the request does not need.

In `retryAfterRefresh`:

- A refresh that answers null **with the session still held** throws the same
  `NetworkError` (`neverApplied` true, because the first attempt was refused and so not
  applied, `reason` `session-unproven`). With no session left it throws the 401 as today.
- A 401 on the retry calls `tokens.reportRejected` only when its code is not a resource
  code. The four resource codes (`not_a_participant`, `participant_expired`,
  `invalid_google_token`, `impersonation_ended`) are one constant that the first attempt
  and the retry both read.

### 2.3 `NetworkError` and the replay rule

`refusedOffline` becomes `neverApplied`: the server cannot have applied this request. It
is true when the browser was offline as the request was handed on (as today), when the
request was not dispatched (section 2.2), and for `refuseUnprovenSession`. `reason` is
`no-response` or `session-unproven`, for a support report and for specs. No page reads it.

`Mutations.run` reads `neverApplied` where it read `refusedOffline`. The rule of `0159`
does not change: a replay is kept only for a write that cannot have landed. The stored
ledger holds the replay and not the flag, so no stored entry changes shape.

### 2.4 `BasketStore._fail`

For a 401 on a basket by id, in this order:

1. `participant_expired`: `revoked` with the reason `EXPIRED`, as today.
2. `not_a_participant`: as today. A held record becomes the ended marker and the state is
   `revoked`. An earlier marker draws `revoked`. With neither, a signed in reader sees
   `notYours` and a signed out one `needsSignIn`. The early return for a state that is
   already `revoked` stays.
3. Any other 401 with no session held and no stored secret: `needsSignIn`.
4. Any other 401: the request failed. Nothing is written, no access state changes, and
   the last line of the method decides as for any other failure (`failed` with no basket,
   `ready` with one). After section 2.2 this row is not reachable from the gateway of
   today. It stays, with a spec, so that a 401 with no name can never draw the card again.

The marker branch is under row 2 only. An old marker no longer turns an unrelated 401
into "removed".

### 2.5 `BasketSocket`

- `_connect` latches `revoked` only when the mint's refusal is `not_a_participant` or
  `participant_expired`. Any other failure, a 401 included, goes to `_onAttemptFailed()`.
- `retryAfterRead()` clears `degraded`, `revoked`, `revokedReason` and the failure count
  and starts a connect, when a basket is held and no socket is. The mint is the revocation
  check, so a person who really was removed latches again after one request, provided that
  request gets an answer.
- `BasketStore` calls `retryAfterRead()` after a basket read that succeeds, only while the
  socket is `degraded` or `revoked`. A participant read that succeeds contradicts the
  latch, and it is the only thing that clears `revoked`. A resume no longer clears it: the
  effect that reads `AppResumed.resumes` calls the plain `retry()`, which re-arms the
  failure latch and leaves `revoked` alone.

  Plan `0214` changed these two bullets on the owner's decision of 2026-12-06, when the two
  plans met on `dev`: only the server's answer about this participant moves the revoked
  latch.

The two failure latch itself stays. Removing it as `0168` did for the account socket is
another plan.

### 2.6 The five calls say when nobody is signed in

The body of each call carries `anonymous: true` when, and only when, no session is held as
the call is made. The property is left out otherwise, never sent false.

| Call | Where the decision is read |
| --- | --- |
| `ZoneApi.createZone`, `joinZone` | The `anonymous` result of the gate, beside the terms version. |
| `BasketApi.join` | `TokenStore.hasSession()`. |
| `AuthApi.mintGoogleState`, `mintGoogleNonce` (silent and not) | `TokenStore.hasSession()`. |

A request that carries the property and a session that appeared in between (another
document signed in) is served as the signed in person, because the server reads the token
first. The memory doubles need no change.

### 2.7 The rest

- `RealtimeSocket._connect` uses `freshToken()`. Only `token` connects. Every other state
  counts as a failed attempt, as null does today.
- Three comments become true again and are corrected to say why: the join in
  `basket-api.ts` ("a stale token gets a refresh and a retry"), `entry-error-copy.ts`
  (the credentials "have been deleted"), `account-error-copy.ts` (`unauthorized` "never
  reaches a page"). After this plan `unauthorized` reaches a page only when the session
  ended.

## 3. The gateway

Five DTOs gain one optional property, validated as `acknowledgedAutomaticFetch` is (plan
`0206`): `anonymous`, a boolean, where only a JSON `true` counts.

| Route | DTO | With no token and `anonymous: true` |
| --- | --- | --- |
| `POST /v1/zones` | `CreateZoneDto` | A guest account is created, as today. |
| `POST /v1/zones/join` | `JoinZoneDto` | A guest account is created, as today. |
| `POST /v1/share-links/:secret/join` | `JoinBasketDto` | A guest participant is created, as today. |
| `POST /v1/auth/google/state` | `MintOAuthStateDto` | The state names no account, as today. |
| `POST /v1/auth/google/nonce` | `MintGoogleNonceDto` | The nonce names no account, as today. |

One helper under `gateway/src/app/auth/` takes the caller and the property and throws the
platform `UnauthorizedException` when there is no caller and the property is not `true`.
Each of the five handlers calls it first. It is in the handler and not in the guard,
because a guard runs before the body is validated. The property is never forwarded to a
service.

Not changed, on purpose: `POST /v1/auth/google/exchange` and `.../id-token` follow what
the state or the nonce decided. `POST /v1/auth/recovery-sign-in` keeps its client gate.
The participant routes keep `ParticipantGuard` as it is.

`@ApiProblemResponses` of each of the five names the 401 where it does not already. Then:

```sh
npx nx run luna-shopper-backend-gateway:openapi
npx nx run luna-shopper-admin/models:wire-types
```

## 4. Tests

### 4.1 Behaviour

- `gateway-interceptor.spec.ts`: one table driven block over the ways a refresh fails with
  the session kept, as the target state says. Further cases: the refused refresh (no
  dispatch, 401), the secret exception, the retry whose refresh is unavailable, the retry
  answered `not_a_participant` (session kept).
- `token-store.spec.ts`: the four states, and the one retry.
- `basket-store.spec.ts` and `basket-socket.spec.ts`: one case per row of sections 2.4 and
  2.5. Every existing case that reaches `revoked` from a 401 with no named code changes.
- `mutations.spec.ts` and every spec that names `refusedOffline`: the rename.

### 4.2 The class, in the client

A structural spec in the style of `optional-auth-refuses-unproven.spec.ts`: it reads the
sources of `libs/velista` and `apps/velista` with comments stripped, spec files excluded,
and names each offender. It asserts:

- the name `ensureFreshToken` appears nowhere;
- `freshToken(` and `accessTokenIfFresh(` are called only from the interceptor, the
  account socket and the token store;
- the header name `Authorization` is set only in the interceptor;
- the property `anonymous: true` is written only in the three API files of section 2.6;
- a comparison with the number 401 appears only in a named list of files, each with its
  reason beside it: the interceptor, `errors.ts`, `basket-store.ts`, `basket-socket.ts`,
  `zone-api.ts`, `walk-entry-saver.ts`, and the memory doubles.

It is coarse on purpose. The mistake here is an omission, and a new reader of a 401 then
fails the build until somebody adds it to the list and says why.

### 4.3 The class, in the gateway

One spec reads the guard metadata of every controller and lists each route under
`OptionalJwtAuthGuard`. It compares the list with a committed one of eight, each marked
"asks for `anonymous`" (the five) or "follows another route" (the three). A new optional
route fails the spec until it is added to one of the two groups. For each of the five an
HTTP spec sends no token: without the property the answer is 401 `unauthorized`, with it
the route's ordinary answer, and with a token the ordinary answer either way.

### 4.4 The slot check

Test 5 of the review battery, with the command of section 7 of the report, against a
velista slot pointed at a Luna slot (ephemeral, `CLAUDE.md` says how). It fails today: the
join goes out with no bearer and a guest participant is created. Run it one time, at the
end.

## 5. The release (the owner, not the builder)

The gateway refuses a stranger who does not send the property, and build 0.20.0 does not
send it. So the release that carries this plan raises the floor:

- `lunaShopperBackend` `minClientVersion` in `k8s/helm/velista/values.production.yaml`
  moves from `0.20.0` to the version of that release, in a commit before the tag.
- An older build then meets 426 on every request, before any route, and takes the new
  bundle.
- A rollback past that release needs `chart_ref` at an older tag. Older images under the
  new floor would refuse every client with no newer bundle to move to.
- During the rollout a new bundle can meet an old gateway pod for some seconds. A person
  with no session who creates or joins in that window gets a 400 for the unknown property
  and tries again.

Not confirmed when this plan was written: whether an installed Android app on 0.20.0
takes the new bundle over the air after a 426, or needs a store update. Check it on
staging before the release.

## 6. Decisions (the owner, 2026-12-05)

- A request with a session held fails on the device. It does not wait and is not queued.
- The refresh is tried a second time after no answer.
- No new header. The server side lock is the body property on the five routes, and the
  floor rises with it.
- Every 401 is handled by its body. None changes nothing.
- No telemetry.
- The failure on the device is a `NetworkError`, also when the first attempt was answered
  401 and the refresh that followed could not be answered.
- The basket socket tries again on resume and after a good read. Its two failure latch
  stays for now.
- A 5xx on the refresh never removes the session, and raises no blocking screen. Both are
  as today.

## 7. Out of scope

- The two failure latch of `BasketSocket` (`0168` for the basket).
- One refresh across documents with the Web Locks API (F6) and compare and set on the
  stored pair (F7).
- A `sub` check in `JwtStrategy`, and the liveness of a support session in
  `ParticipantGuard`.
- `UpgradePage._alreadyRegistered`, which reads a refresh that could not be answered as
  "not already registered".
- An httpOnly refresh cookie (`0004` section 11).
