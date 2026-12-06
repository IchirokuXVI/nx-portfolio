> **PR:** [#1166](https://github.com/IchirokuXVI/nx-portfolio/pull/1166)

# 0214: a lost connection comes back without a reload

> Asked for by the owner on 2026-12-05: "the basket list still has problems whenever the
> phone gets locked for a bit and the app is then resumed [...] when the phone is unlocked,
> the whole list reloads which removes your search and goes back to the top (you lose the
> scroll so you might forget what you were looking at)". The owner suspected the connection
> at the supermarket, and asked whether other pages do the same.
>
> They do. The cause is not in the basket. One request with no response marks the whole app
> offline, and when the backend answers again `ConnectionRecovery` reloads the document.
> Plans `0001` D6 and `0003` section 3.1 chose that reload and called it weak and temporary.
> This plan replaces it: the page stays, and the stores read again quietly.
>
> Every fact below was read on `dev` at `f3f4de557` on 2026-12-05. The cause was found by
> reading the code. Nobody reproduced it on a phone, so target 8 is the proof.
>
> Prerequisite reading: plan `0035` section 4.2 (what a resume does), plan `0071` (the
> startup gate and `BackendReadiness`), plan `0159` (the dropped writes ledger), plan `0168`
> (the socket keeps trying, the header mark), plan `0169` (the stores reread on a reconnect,
> and `onEdge`), `libs/velista/platform/src/lib/connection-state.ts`,
> `libs/velista/data-access/src/lib/connection-recovery.ts`,
> `libs/velista/data-access/src/lib/gateway-interceptor.ts` L112 to L134, and
> `libs/velista/ui/src/lib/layout/app-layout.html` L139 to L150.

## Brief for the agent

Read the section "Angular conventions" of `CLAUDE.md` before you write code.

### Objective

When the app loses its connection and gets it back, nothing reloads the document. The page
on screen keeps its search, its scroll position and its open sheet, and each store that
holds server state reads again quietly. The blocking screen appears only after the app was
unable to reach the backend for five seconds, not after one failed request.

### Context

- **The chain today.**
  1. A phone unlocks. `AppResumed.resumes` rises
     (`libs/velista/platform/src/lib/app-resumed.ts`), so `BasketStore`, `BasketListStore`
     and `LiveBasketStore` refetch at once, and the socket reconnects.
  2. The radio is often not back yet. One request ends with status 0. The interceptor
     calls `ConnectionState.reportNetworkFailure()` (gateway-interceptor.ts L127 and L306).
  3. `ConnectionState.offline` is true from that moment (connection-state.ts L38), and
     `AppLayout` draws `lib-connection-lost` over the outlet (app-layout.html L139).
  4. `ConnectionRecovery` probes `/health/ready` every 10 seconds. On the first answer it
     calls `ReloadBlocker.reloadWhenIdle()` (connection-recovery.ts L133 to L138). Only the
     walk lab's record page holds a blocker, so the reload runs at once.
  5. The new document is a fresh visit. `PageReturn` keeps search and scroll in memory and
     only for a history pop (`libs/velista/platform/src/lib/page-return.ts`).
- **The basket read is innocent.** A failed `BasketStore.refresh()` keeps the basket on
  screen and the state `ready` (basket-store.ts L2148 to L2151).
- **The stores already know how to catch up.** Plan `0169` gave each socket fed store a
  quiet reread on `REALTIME_CLIENT.reconnects`, through `onEdge`
  (`libs/velista/platform/src/lib/on-edge.ts`). Section 3 lists them with their guards.
- **The reload fixed several things for free.** Section 4 lists each one. The largest are a
  first read that failed, `BackendReadiness` that never returns to `ready`, and the
  `BasketSocket` latch.
- **`BackendReadiness` leaves `ready` when `offline` turns true**
  (`libs/velista/platform/src/lib/backend-readiness.ts` L141 to L150). Only
  `reportReady()` brings it back, and only `StartupProbe` calls that (startup-probe.ts
  L159). `StartupProbe` asks again only on a resume or on a press of Try again.
  `SessionValidation` already expects readiness to leave and return (session-validation.ts
  L62 to L68).
- **`ConnectionRecovery.probe()` has no deadline** (L101 to L113). A request that is opened
  and never answered holds `_probing` true, and no later tick can probe.
- **`BasketSocket` stops after two failed connects** (basket-socket.ts L17, L376 to L385).
  It has no resume and no `online` handling. Only `open()` with another id, or `close()`
  then `open()`, starts it again. A reload did that by accident. `RealtimeSocket` has no
  such latch since plan `0168`.

### Target state

1. **`ConnectionState` tells three things apart.**
   - `impaired`: the browser says offline, or a request got no response and none has
     succeeded since. This is what `offline` computes today.
   - `offline`: `impaired` has held for `COVER_AFTER_MS` (5 000) without a break. It falls
     the moment `impaired` falls. `AppLayout` and `BackendReadiness` keep reading `offline`
     and need no edit for this.
   - `recoveries`: a counter, zero at the start. It rises when the failing flag clears (a
     response arrived after a request had none), and when the cover drops. It does not rise
     for a flip of `navigator.onLine` during which no request failed and no cover showed.
   - The clock for `offline` starts again on a resume, because a timer does not run while
     the page is frozen. A server render starts no timer (`LiveConnection` is the
     precedent, live-connection.ts L86 to L95).
2. **`ConnectionRecovery` probes from the first failure, and never reloads.**
   - It probes while `impaired`, not only while `offline`: at once, then after 1, 2 and 5
     seconds, then every 10 seconds. It also probes at once on a resume while impaired and
     on the `online` edge. It does not probe while the page is hidden.
   - Each probe has a deadline of `RECOVERY_PROBE_TIMEOUT_MS` (4 000).
   - Any HTTP response calls `ConnectionState.reportReachable()`, as today.
   - A 2xx also calls `BackendReadiness.reportReady()`. While readiness is `unreachable`
     and the answer was not a 2xx, the probe continues on the same schedule until a 2xx.
   - The call to `reloadWhenIdle()` is removed. `ReloadBlocker` stays, for app updates and
     for the Reload now button.
3. **Each store of section 3 reacts to `recoveries`** with one more `onEdge` line beside
   the one it has, under these two rules:
   - A store that holds data rereads quietly, with the act and the guard it uses for
     `reconnects`.
   - A store whose first read failed reads again through the method that its Try again
     calls. That read may show its skeleton, because the page shows a failure panel.
   - Section 3 names the retry method of each store and each gap to close.
4. **`BasketSocket` gets `retry()`**. It clears the failure count and `degraded`, never
   `revoked`, and connects again if a basket is open and the socket is not connected.
   `BasketStore` calls it on the recovery edge and on a resume, before its refresh.
5. **`BasketStore` reads again after a failed `openLive()`.** The guard of its edge effect
   (L359) passes when `_id` is null and the address is `live`. `refresh()` already handles
   that case (L937).
6. **The cover says what happens now.** `connection.lost.body` changes in both locales:
   - en: "Check your wifi or mobile data. The app picks up where you were as soon as you
     are back."
   - es: "Comprueba tu wifi o tus datos móviles. La app seguirá donde estabas en cuanto
     vuelvas a tener conexión."
   - The Reload now button stays and keeps its path through `ReloadBlocker`.
   - The comments that describe the automatic reload are corrected: `ConnectionLost` in
     `libs/velista/ui/src/lib/home/state-panels.ts` L88 to L101, app-layout.html L140 to
     L147, mutations.ts L119 to L121 and L225 to L228, line-store.ts L1137 to L1139,
     list-page.ts L1275 to L1277, token-store.ts L363 to L365.
7. **Specs.**
   - `connection-state.spec.ts`: one failure is `impaired` and not `offline`. `offline`
     rises after 5 seconds of fake time and falls at once. `recoveries` rises on each of
     its two causes and on neither non cause. A resume restarts the clock.
   - `connection-recovery.spec.ts`: the probe schedule, the deadline, no probe while
     hidden, `reportReady` on a 2xx only, and no reload on any path. The test at L86 that
     expects one reload is rewritten.
   - One spec per store touched: the recovery edge rereads what is held, retries what
     failed, and does nothing on a store that never asked.
   - `basket-socket.spec.ts`: `retry()` after the latch connects again, and does nothing
     after a revocation.
   - `app-layout.spec.ts` L748, `backend-readiness.spec.ts` and `startup-gate.spec.ts`
     L90 reach `offline` through the clock, not through one `reportNetworkFailure()`.
8. **Browser check on a slot**, with the velista front end against a Luna backend that
   already listens. Use Playwright request routing to abort every gateway request.
   - On a basket with a typed search and a scrolled list: abort for 3 seconds, then allow.
     No cover appears, no navigation happens (a marker on `window` survives), the search
     text and the scroll position are the same, and a change made through the gateway
     during the gap is on screen within a few seconds.
   - Abort for 15 seconds: the cover appears after about 5 seconds and goes by itself. The
     same four facts hold.
   - Repeat the long gap on the list page and on home.
   - Record what you saw in "What the build decided". If you can reach a phone or the
     emulator of plan `0166`, lock it for a minute on the basket and record that too.

### Scope

- Work only in:
  - `libs/velista/platform/src/lib/connection-state.ts` and its spec, and
    `libs/velista/platform/src/lib/testing/**` if a double needs the new members.
  - `libs/velista/data-access/src/lib/connection-recovery.ts` and its spec.
  - The stores of section 3 under `libs/velista/data-access/src/lib/**`, their specs, and
    `libs/velista/data-access/src/lib/testing/**`.
  - `libs/velista/data-access/src/lib/baskets/basket-socket.ts` and `basket-store.ts`.
  - `libs/velista/feature-lists/src/lib/comments-sheet/**` and
    `libs/velista/feature-shopping-lists/src/lib/row-comments-sheet/**`.
  - `libs/velista/ui/assets/i18n/en.json` and `es.json`, the one key.
  - The comments named in target 6, and the specs named in target 7.
- Do not touch: `gateway-interceptor.ts`, `realtime-socket.ts`, `room-registry.ts`,
  `startup-probe.ts`, `reload-blocker.ts`, `app-updates.ts`, `app-resumed.ts`,
  `page-return.ts`, the behaviour of `mutations.ts`, any page listed in section 5, the
  Android project, `package.json`, anything under `apps/luna-shopper-backend`, and any
  file of another app.

### Constraints

- Angular 21, zoneless, signals. `effect` with `untracked` and hand written
  subscriptions. No `@angular/core/rxjs-interop` in `data-access` or `platform`.
- `platform` makes no HTTP request and imports nothing from `data-access`.
- No new npm dependency and no new HTTP route.
- No document reload and no navigation on a recovery.
- A reread reads only what the store holds.
- Jest fake timers in specs, not `fakeAsync`.
- Prose in files has no dashes as punctuation (the owner's rule).
- Only make the changes this plan names. No feature, refactor or abstraction beyond them.

### Action boundaries

- Proceed with reversible, in scope edits, specs, lint, builds and slot runs.
- Stop and ask before you add a dependency, change `RealtimeClientI`, edit a file outside
  the scope, or change one of the two timing constants.
- If the browser check shows a reload from another cause, report it and do not chase it.

### Progress evidence

Report when a numbered target is done, and at the end. Ground each claim in a tool result:
the spec run, the lint run, `npx nx build velista`, the browser check. Name each decision
that the plan did not settle in the section "What the build decided".

## 1. Decisions

- **D1. A recovery is an edge, not a new document.** The reload existed because the app had
  no way to bring a page up to date. Plan `0169` built that way for the socket. A lost and
  found connection is the same event with a different cause, so it takes the same road.
- **D2. One failed request is a suspicion, not a verdict.** A phone that wakes needs a few
  seconds to find its network. The cover after one failure blocks a page that works again
  before the person has read the cover. The app probes from the first failure and covers
  after five seconds without an answer.
- **D3. Five seconds.** The traces of plan `0168` show a socket back within 1.5 seconds of
  a wake. A wifi that has to associate again takes longer. Five seconds is past both, and
  short enough that nobody shops for long from a dead list. Inside those seconds the header
  mark of plan `0168` appears after two, and a write that fails says so on its row.
- **D4. Each store owns its reaction**, as in plan `0169` D2. The recovery edge is a second
  `onEdge` line and not a central service.
- **D5. A failed first read is tried again.** The reload healed a page that failed to load
  while the network was down. The store that holds that failure is the one place that
  knows its retry.
- **D6. Two edges close together are not merged.** A wake can raise a resume, a reconnect
  and a recovery within a second. `BasketStore.refresh()` collapses them into one read
  with at most one queued. The other stores can read twice. Plan `0169` D6 already accepts
  a burst of that size.
- **D7. The cover stays, and so does Reload now.** A person with no connection for a
  minute still needs to be told, and a way out that they control costs nothing.
- **D8. `recoveries` lives on `ConnectionState`.** `ui` and `data-access` both read
  `platform`, and the state that the counter describes is already there.

## 2. SSR rules that bind this plan

Plan `0166` section 2, unchanged. `ConnectionState` starts its timer only in a browser.
`ConnectionRecovery` already schedules nothing on a server.

## 3. The stores, and what each does on the recovery edge

Read on `f3f4de557`. Paths are under `libs/velista/data-access/src/lib/` unless a row says
otherwise. "Same act" means the act and the guard of the `reconnects` line.

| Store | `reconnects` line | When it holds data | When its first read failed |
| --- | --- | --- | --- |
| `account/profile-store.ts` | L154 | same act, `_reread()` L294 | `load()` L260, when the profile is null and the state is `failed` |
| `baskets/basket-list-store.ts` | L240 | same act, `_scheduleRefresh()` L400 | `reload()` L280, when `_asked` and `failed` |
| `baskets/shared-list-store.ts` | L102 | same act | `reload()` L118, when `_asked` and `failed` |
| `baskets/live-basket-store.ts` | L103 | same act, `load()` L138 | the same `load()` already retries |
| `baskets/basket-store.ts` | L348, its own socket and the resume | `refresh()` L924, after `BasketSocket.retry()` | the same, with the guard of target 5 |
| `due-lines/due-line-store.ts` | L68 | same act, `refetch()` L91 | the same act retries |
| `lines/line-store.ts` | L362 | same act, `_caughtUp()` L2239 | `load(listId)` for each held list in `failed` |
| `lists/list-store.ts` | L71 | same act, `refresh(zoneId)` L133 | `load(zoneId)` L110 for each zone in `failed` with no rows |
| `memberships/member-names.ts` | L83 | same act, `refresh()` L167 | nothing: a failed zone leaves `_asked`, and the next `ensure()` reads |
| `memberships/membership-store.ts` | L136 | same act, `_reread(zoneId)` L292 | `load(zoneId, statuses)` L185 for each zone in `failed` with no rows; swallow the rethrow |
| `profiles/shopping-profile-store.ts` | L199 | same act, `_refreshProfiles()` L662 | `load()` L253 when `failed` |
| `purchases/purchase-store.ts` | L102 | same act, `refetch()` L192 | `reload()` L138 when `failed` |
| `trips/trip-store.ts` | L115 | same act, `refetch()` L216 | the same act retries, with its skeleton |
| `zones/zone-store.ts` | L220 | same act, `refresh()` L231 | `load()` L253 when the listing is `failed`; `loadZone(id)` L402 for each detail in `failed` |
| `feature-lists/.../comments-sheet.ts` | L328 | same act, `_reread()` L469 | the same act; a reread that succeeds also clears `errorKey` (L456), which it leaves set today |
| `feature-shopping-lists/.../row-comments-sheet.ts` | L550 | same act | `retry(lineId)` L747 for each group in `failed` |

`LineStore` knows which lists a page holds through `hold(listId)`. A failed list that no
page holds stays failed until its page asks again.

## 4. What the reload did for free, and where it goes

| What | Where | In this plan |
| --- | --- | --- |
| A first read that failed is read again | the stores of section 3 | target 3 |
| `BackendReadiness` returns to `ready` | backend-readiness.ts L141 | target 2. This also frees the landing page's held actions (landing-page.ts L139) and lets `OperatorSettingsStore` read again (operator-settings-store.ts L62) |
| `BasketSocket` starts again after its latch | basket-socket.ts L376 | target 4 |
| `SessionValidation` whose one profile read failed | session-validation.ts L69 to L81 | covered by the `ProfileStore` row of section 3 |
| A failed panel that a page holds by itself | section 5 | no, see section 5 |
| The dropped writes notice shows on the list page | list-page.ts L1280 | no, see section 6 |
| Data that the socket does not feed is read again (item names and prices, group names, the category tree, shop sections, chains and coverage) | `catalog/item-names.ts`, `catalog/group-names.ts`, `catalog/category-store.ts`, `shops/*`, `profiles/shopping-profile-store.ts` L114 | no. It is as old after a minute offline as after a minute online. The list page reads prices again on a resume and when the socket connects (list-page.ts L1502) |

## 5. Not in this plan

- **Failure panels that a page owns.** These keep their Try again and no edge reaches
  them: `catalog-page.ts`, `product-page.ts`, the setup steps `shops-step.ts` and
  `place-step.ts`, `change-choices.ts`, the history pane of `settle-sheet.ts`,
  `members-page.ts`, `list-settings-sheet.ts`. The stores `BasketChangeStore`, `ShopStore`,
  `ShopMapStore` and `CatalogAddStore` are in the same position. A person who lands on one
  presses Try again. If the browser check finds one that is reached often, name it.
- Keeping search and scroll across a real reload (an app update, Reload now).
- An outbox for writes (backlog `0003`).
- Removing the `BasketSocket` latch (plan `0168` section 3 defers it). `retry()` re-arms
  it and nothing else changes.
- A refetch on resume for a store that has none (plan `0035` section 4.2 stands).

## 6. The dropped writes ledger

Plan `0159` writes a lost quantity write to `sessionStorage` because the reload took the
inline note with the document. With no reload the inline note stays on the row
(line-store.ts L1658), so the person is told. The ledger still earns its place: the app
can be closed or updated before the person acts. Its behaviour does not change here.

One effect is new. The open list page took the ledger when it was built
(list-page.ts L1282), so an entry recorded after that waits for the next visit to the
list. A later quantity write on the same line settles it (mutations.ts L284). A redo by
another path does not, and the next visit then shows a notice for a change that landed.
Check this in the browser. If it shows, report it and do not fix it here.

## 7. Choices that are mine

The owner can overrule each one before the build.

- Five seconds before the cover, and four seconds for a probe's deadline.
- The Reload now button stays.
- The new body copy of the cover in both locales.
- Page owned failure panels keep Try again (section 5).
- `BasketSocket.retry()` runs on a resume too, not only on a recovery.
- The names `impaired`, `recoveries`, `COVER_AFTER_MS` and `RECOVERY_PROBE_TIMEOUT_MS`.

## 8. What the build decided

Built on 2026-12-05 on `dev` at `f3f4de557`. Every line reference of this plan was true
there. The plan itself was not on `dev` yet (PR #1164), so the build branch carries its
commit.

The branch then merged `dev` at `be9c29a83`, the merge of plan `0213`, and resolved five files under
`libs/velista/data-access/src/lib`: `auth/token-store.ts` and four under `baskets/`.

### 8.1 `ConnectionState`

- **One event is one recovery.** A response that clears the failing flag and drops the
  cover in the same moment raises `recoveries` one time.
- **A resume restarts the clock only before the cover is up.** A cover that already shows
  stays through a resume. To drop it there would count a recovery that did not happen, and
  every store would read while the app is still offline.
- **`reportNetworkFailure()` starts the clock without a read of `navigator.onLine`.** The
  app is impaired by definition at that moment.
- `COVER_AFTER_MS` is exported from `connection-state.ts`.

### 8.2 `ConnectionRecovery`

- **"After 1, 2 and 5 seconds" is read as gaps.** Each gap counts from the end of the probe
  before it: 1 s, 2 s, 5 s, then 10 s again and again. The schedule is the one constant
  `RECOVERY_PROBE_GAPS_MS`, beside `RECOVERY_PROBE_TIMEOUT_MS`.
- **A resume, the `online` edge and a page that becomes visible again each probe at once
  and start the schedule from its first gap.** The third trigger is not in the plan. It
  follows from "no probe while hidden": a hidden page schedules nothing, so the moment it
  shows again is the next chance to ask.
- **Readiness alone never starts the probe.** It starts on `impaired`. Once it runs, it
  continues while readiness is `unreachable` and no 2xx came. A 503 at startup stays the
  business of `StartupProbe`.
- A server render registers nothing.

### 8.3 The stores

- **"No rows" means no entry for the zone** in `ListStore` and `MembershipStore`. A zone
  that has rows and a failed state gets the quiet reread, not the retry.
- **`MembershipStore` retries with the statuses that the zone last asked for**, and only a
  zone that still has them. A zone that a page forgot is not read again.
- **`LineStore` runs `_caughtUp()` first**, then `load(listId)` for each held list in
  `failed`.
- **`ZoneStore` notes its failures before `refresh()`**, so each failed detail is read one
  time on the edge.
- **`PurchaseStore` and `ShoppingProfileStore` do nothing in a state that never asked**
  (`idle`, or `loading` before a first `load()`).
- **`BasketStore` seeds the recovery counter with its current value.** `ConnectionState`
  lives for the whole app and a `BasketStore` for one page, so a recovery from before the
  page opened is not an edge.
- **`BasketSocket.retry()` only re-arms the failure latch.** The store calls it
  unconditionally on a resume and on a recovery, before the read. It never moves `revoked`:
  a revoked socket stays as it is. Its guard is plan `0213`'s (`_id === null`, a socket
  held, or a connect in flight), and it clears `_failures` and `degraded` after the guard,
  because a socket that exists or connects has latched nothing. It connects at once and
  cancels a backoff timer that waits. The store does not call it on the socket's own
  reconnect, because that socket is not latched. The after read path of plan `0213`
  (`retryAfterRead()`, after a basket read that succeeds while a latch is set) is the one
  place that clears `revoked`. The owner decided this on 2026-12-06, when the two plans met
  on `dev`: only the server's answer about this participant moves the revoked latch.
- **The comments sheet clears `errorKey` on a recovery reread that succeeds, and on that
  edge only.** `errorKey` is one slot for a failed read and a failed typed send, so the
  line of a failed send goes too. The reconnect line is unchanged. To tell the two apart
  needs a flag, which this plan does not name.
- `store-doubles.ts` and the platform testing doubles needed no change.

### 8.4 Edits outside the letter of the scope

- `gateway-interceptor.spec.ts`: two assertions read `impaired()` where they read
  `offline()`. One failure no longer means offline, so the old assertion was false.
- `app-layout.spec.ts`: two more tests (the app update screen that wins over the cover, and
  the walk lab) reach `offline` through the clock. They passed before the edit, but they
  no longer tested anything.

### 8.5 What the browser check showed

Headless Chromium at 390 by 844, velista on a front end slot against a fresh Luna slot
with the demo seed, a basket of 42 rows, the search "tomato" and a scrolled page. Gateway
requests were aborted with Playwright routing, a `visibilitychange` pair stood in for the
unlock, and a line was renamed from outside during each gap. Runs marked "socket too" also
refused the realtime socket.

| Run | Cover | Navigations | Search and scroll | The outside change on screen |
| --- | --- | --- | --- | --- |
| Basket, 3 s | never | 0 | kept (2154 px) | 0.9 s after the gap |
| Basket, 3 s, socket too | never | 0 | kept | 0.8 s after the gap |
| Basket, 15 s | on at 5.1 s, off by itself 3.6 s after the gap | 0 | kept | 4.0 s after the gap |
| Basket, 15 s, socket too | on at 5.2 s, off by itself 3.6 s after | 0 | kept | 4.0 s after the gap |
| Basket, 15 s, browser offline | on at 5.5 s, off 0.1 s after | 0 | kept | 0.3 s after |
| List page, 15 s, socket too | on at 5.1 s, off by itself 3.6 s after | 0 | kept (2400 px) | 3.7 s after the gap |
| Home, 15 s, socket too | on at 5.1 s, off by itself 5.1 s after | 0 | no field, no scroll | 5.3 s after the gap |

The marker on `window` survived every run. No failure panel stayed, and the console showed
only the aborted requests. The reload is gone in the browser. Nobody locked a real phone or
the emulator, and the faked resume does not freeze timers, so that proof is still open.

Three things the check found. None is fixed here.

- **The cover can stay for some seconds after the network is back.** With no `online`
  event (a captive portal, or the routing of this check), only the next probe ends it, and
  after the fourth probe the gap is 10 s. The wait was 3.6 s to 5.1 s in these runs and can
  reach about 10 s. With a real `online` event it was 0.1 s.
- **The realtime socket came back late in one run.** After a 4 s gap in which each connect
  was refused at once, the socket reopened 18 s after the network was back. The stores had
  read again by then, but a later change by another person took 11.7 s to show. The refusal
  may be a product of the simulation. `realtime-socket.ts` is on the do not touch list.
- **Section 6 is confirmed.** A quantity write that failed in a gap left its inline note on
  the row and one ledger entry. A redo by another path (a `PATCH` of the line) settled
  neither. The next visit to the list showed the notice "may not have been saved" for a
  change that had landed, and the row kept "That did not save" beside the new value. The
  first line of the notice was drawn under the sticky search bar.

### 8.6 Left out

- A lock of a real phone or of the emulator of plan `0166`.
- The edit sheet as the redo path of section 6. The redo through the gateway was enough to
  show the effect.
- Two comments outside target 6 still describe the old reload: the doc comment of
  `BrowserFacade.reload()` and a spec comment in `line-store.spec.ts` near L1060.
- `basket-change-store.spec.ts` builds a `BasketStore` over a fake socket with no
  `retry()`. It passes, because nothing in it moves the resume or the recovery counter.
