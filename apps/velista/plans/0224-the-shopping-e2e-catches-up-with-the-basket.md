> **PR:** [#1232](https://github.com/IchirokuXVI/nx-portfolio/pull/1232)

# 0224: the shopping e2e catches up with the basket

> Asked for by the owner on 2026-12-19: check whether velista `0096` is correctly implemented,
> make sure its e2e tests are fine, and write a new plan that covers `0096` and what it needs
> today. He left the decisions to the builder. Section 9 lists them.
>
> Velista `0096` was written on 2026-09-13 for a basket that has since changed under it. PR #507
> built a part of it: the three specs of that day were brought up to the screens, and the suite
> went green. The rest was never built. `live.spec.ts`, `generated.spec.ts`, `history.spec.ts`
> and `expiry.spec.ts` do not exist, three steps of the world reset are absent, and the plan's
> section on CI names a workflow job that k8s `0016` deleted. Meanwhile some forty velista plans
> (`0138` to `0223`) changed the words, the rows and the routes that `0096` quotes.
>
> This plan replaces the unbuilt part of `0096`. It keeps each journey of `0096` that the app
> still has, rewrites each step that the app now does in another way, and leaves out by name
> each step that waits on a screen nobody built. `0096` stays as it is, as the record of what
> was asked in September. Where the two disagree, this plan is the one to build.
>
> Every code fact below was read on `dev` at `f96d06ee3`.
>
> Prerequisite reading: velista `0096` in full, velista `0080` (what the suite is and why it has
> no snapshot), backend `0130` section 11 (visitors and links), backend `0203` (a removed row
> stays six hours), the memory notes "velista-luna-e2e suite" and "e2e in this repo", and each
> file under `apps/velista-luna-e2e/src/support/`.

## Brief for the agent

### Objective

Add to `apps/velista-luna-e2e` the journeys of section 3, with the helpers and the world reset
of section 2, and the expiry pass of section 5, so that the whole suite passes two times in a
row against one slot with no reseed between the runs.

### Context

- The suite is Playwright, one worker, no web server of its own. It reads `VELISTA_BASE_URL`
  (velista's own origin) and `E2E_GATEWAY_URL`. `E2E_SEED=1` runs the seed from
  `global-setup.ts`. No snapshot exists. Each spec puts the values that it depends on back
  through `resetAliceWorld` (`support/api.ts`).
- The suite has eighteen spec files today. This plan adds four and extends two. It deletes
  none and renames none.
- The demo world: Alice owns the zone "Weekly shop" with the lists Groceries and Hardware. Dana
  holds the full permission set on both. Her account is named "Calm Harbour", and the screens
  that list the people of a group call her `dana`. The seeded lines
  are Milk (2), Bread (1), Eggs (12), Nails (100) and Apples (rejected).
- The suite runs in CI from the gate script `k8s/e2e/velista-luna/gate.sh`, which
  `stage-unit.yml` calls on a push to `main`. A pull request never runs it. A change here is
  thus proven only by a run against a slot before the pull request.
- "Nothing is a test id" (`support/app.ts`, its header). Each selector is a role, a label or a
  visible name that the app draws for a person. Section 4 gives the words that were read from
  the components on `dev`. Read the component again before you trust a word from this plan.

### Target state

Each journey of section 3 passes. The whole suite passes two times in a row against one slot
with no reseed. `expiry.spec.ts` passes against a backend that runs the short lifetime and
skips itself with a reason against any other. `npx nx lint velista-luna-e2e` and
`npx tsc -p apps/velista-luna-e2e/tsconfig.json --noEmit` are clean.

### Scope

- Work only in: `apps/velista-luna-e2e/` (`support/`, the four new specs, `guest.spec.ts`,
  `member.spec.ts`, `playwright.config.ts`), `k8s/e2e/velista-luna/gate.sh` (the one block of
  section 5) and `k8s/e2e/luna-shopper-backend/compose.apps.yml` (two variables of core).
- Do NOT touch: any file under `libs/`, `apps/velista` or `apps/luna-shopper-backend`, any
  other spec of the suite beyond what a renamed helper forces, and `0096` itself.
- A journey that fails because the app is wrong is a finding. Report the step, the request,
  the answer and what the app was expected to do. Mark the step `test.fixme` with one line
  that names the finding, and continue. Do not fix the app from here.

### Constraints

- A spec drives the browser for everything under test. `support/api.ts` only puts the world in
  a known state and reads back what the app wrote. Each helper names its route in its doc
  comment.
- Each value that a spec depends on is set as an absolute value, never as a delta.
- A spec never depends on another spec. Each new spec calls `resetAliceWorld` first.
- **A new spec does not sleep.** A wait is an `expect` on what the screen or the API will say,
  with `expect.poll` for a read that follows a write through the broker. The one exception is
  a bounded check that something did not happen, as `sync.spec.ts` line 108 does, with a
  comment that says so.
- **Assert rows by name, never by count.** A removed row stays on the live basket for six
  hours (backend `0203`), and the reset deletes each line that an earlier spec added. Alice's
  live basket thus carries rows that say "No longer on the list" from other specs.
- **On the live basket, assert the pending number only.** Its "got this trip" count is as wide
  as the six hour session, and other specs buy through that basket over the API.
- **A mark is acknowledged 1.5 seconds after it is drawn** (`CHANGE_SEEN_DWELL_MS`). A step
  that asserts a mark or the banner starts `page.waitForFunction(..., { polling: 'raf' })`
  before the write and awaits it after, as `member.spec.ts` line 273 does.
- Do not touch a source file while the suite runs. A watcher restart gives `ECONNREFUSED`
  sign ins that look like a real failure.
- Only make the changes this plan names.

### Action boundaries

- Proceed with the edits in scope and with runs against the slot that the orchestrator names.
  Do not start or stop a slot. The orchestrator owns them.
- Stop and report before you add a row to the demo world, before you change `gate.sh` beyond
  section 5, and when a journey cannot pass without a change to the app.

### Progress evidence

Report after `support/` compiles, and after each spec file passes alone, with the Playwright
summary line. The last report is the whole suite, run two times, with both summary lines, and
the expiry pass with its line.

### Session strategy

Four sessions, one after the other, because every spec rewrites the same household and two
runs at the same time race on it:

1. `support/`, the reset, `playwright.config.ts` and `live.spec.ts`.
2. `generated.spec.ts` and `history.spec.ts`.
3. The added steps of `guest.spec.ts` and `member.spec.ts`.
4. `expiry.spec.ts`, `gate.sh` and `compose.apps.yml`.

## 1. What `0096` asked for, and where it stands

| Piece of `0096`                       | State on `dev`                                             | This plan                     |
| ------------------------------------- | ---------------------------------------------------------- | ----------------------------- |
| Section 2, gateway helpers            | About half exist, some under other names                   | Adds the rest (section 2)     |
| Section 2, `resetAliceWorld`          | Steps 1, 3 and 5 exist. Steps 2, 4 and 6 do not            | Adds 2, 4 and 6               |
| Section 2, delete `finishOpenBaskets` | Still used by four files, and step 1 of the reset needs it | Keeps it (decision D2)        |
| 3.1 `live.spec.ts`                    | Absent. No spec opens the live basket in a browser         | Builds it, three steps reworded |
| 3.2 `generated.spec.ts`               | Absent. `shop.spec.ts` holds steps 2 and 10 and parts of 1, 4 and 6 | Builds the missing steps in a new file (D1) |
| 3.3 `guest.spec.ts`                   | Steps 1 to 5a, 7a and 8 pass. Seven assertions are absent  | Adds them                     |
| 3.4 `member.spec.ts`                  | Steps 1, 2a and 3 pass. Steps 2b, 2c, 4, 5 and 6 are absent | Adds them, step 6 reworded   |
| 3.5 `history.spec.ts`                 | Absent. Its steps 2 and 3 need a "Bought" tab that was never built | Builds steps 1, 4 and 5 (D4) |
| 3.6 `expiry.spec.ts`                  | Absent. The app does what it asks                          | Builds it                     |
| Section 6, the CI step                | Names `docker-ci.yml`, which is gone                       | Moves it to `gate.sh`         |
| Criterion "`shop.spec.ts` is gone"    | Not met, and no longer wanted                              | Dropped (D1)                  |
| Criterion "no spec sleeps"            | Seven sleeps in six files, most of them absence checks     | Kept for new code only (D7)   |

## 2. The support files

**`support/api.ts`**, each helper naming its route:

- `finishBasket(s, basketId)`: `PATCH /v1/baskets/:id` with `{ status: 'FINISHED' }`.
  `finishOpenBaskets` calls it.
- `revertRow(s, basketId, rowKey, body)`: `POST /v1/baskets/:id/rows/:rowKey/revert`.
  `over-bought.spec.ts` line 360 writes it inline today. Leave that spec as it is.
- `unskipRow(s, basketId, rowKey, lineIds)`: `DELETE /v1/baskets/:id/rows/:rowKey/skip`.
- `acknowledgeChanges(s)`: reads `newestUnseenChangeId` from `GET /v1/baskets/live`, then
  `POST /v1/baskets/:id/changes/seen` with `{ through }`. It does nothing when no change is
  unseen.
- `addLine(s, listId, content, quantity)`: `POST /v1/lists/:id/lines` with
  `{ content, named: true, quantity, unit: 'UNIT' }`, the body that
  `trip-buy-sheet.spec.ts` line 62 sends.
- `setListAccess(s, listId, entries)`: `PUT /v1/lists/:id/access` with `{ entries }`, and
  `readListAccess(s, listId)`, the `GET` of the same route. Read the DTO in
  `gateway/src/app/lists/list.controller.ts` for the shape of an entry.
- `pendingOf(rows)`: the pending number of a basket, counted with `progressOf` from
  `@portfolio/luna-shopper/basket-rules`, the rule the app itself counts with.
- `purchaseSessions(s)` and `purchaseSessionRows(s, kind, id)`: `GET /v1/purchases/sessions`
  and `GET /v1/purchases/sessions/:kind/:id/rows`.
- `guestAddLine(secret, basketId, body)`: `POST /v1/baskets/:id/lines` with the header
  `x-participant-secret`. It returns the status and the body and never throws, because its
  one caller expects a refusal.
- The type that `readLiveBasket` returns gains `unseenChangeCount`, `newestUnseenChangeId` and
  the row's `mark`.

**`resetAliceWorld`** gains three steps and widens one. The order matters:

1. As today, and also for Dana: each `OPEN` `GENERATED` basket of hers is finished. The
   over bought specs do this by hand today. Leave their calls as they are.
2. New. On Alice's live basket, for the seeded lines: each standing skip and each standing
   "No stock" is taken back, and each purchase made through that basket in the current
   session is reverted. A purchase made by hand, through a generated basket or through
   Dana's live basket has no revert that the reset can call, and it stays in the session.
   That is why a spec asserts the pending number of a live basket and never its "got" count.
3. As today: each line that an earlier run added is deleted.
4. New. Dana's access on both lists is put back to the set that the demo world gives her
   (`demoWorld.core.listAccess`), written only when the stored table differs.
5. As today: Bread approved, the quantities, the products, the postal code.
6. New, and last. The changes of Alice's live basket are acknowledged, and Dana's. Steps 1
   to 5 are changes of demand, and a spec that asserts "1 change" must start from none.
   `member.spec.ts` lines 261 to 266 wait up to fifteen seconds for a banner to clear. That
   wait can stay. It now returns at once.

The reset runs before every spec of the suite. A step that is slow or that throws on an
empty world thus breaks all eighteen files. Each new step must be a no-op on a fresh seed.

**`support/app.ts`**

- `generateBasket` gains an optional people argument: the usernames to tick under "Share
  with". Each present caller stays valid.
- `openLiveBasket(page)`: from the bottom bar's "Shopping list" link, and asserts the URL
  `/en/shopping-lists/live`.
- `namedRow(page, name)`: a row by the name it draws, which also finds a marked row and a
  crossed out row. `row()` finds neither.
- `banner(page)` (`lib-changes-banner`), `changesSheet(page)` (the URL ends in
  `/sheet/changes`, the sheet is "What changed"), `markOf(row)` (the `.mark` text).
- `openSessionHolding(page, row)`: on a zone list, the group of loose buys that holds a row.
  The page orders trips by their start and draws twenty, and a session starts at its first
  buy, up to six hours back. One run of the suite makes about thirty five baskets from
  Groceries, each a trip of its own, so the session is pages down. The helper presses "Show
  older trips" until the row is drawn. `trip-buy-sheet.spec.ts`, `amount-on-close.spec.ts`
  and `line-sheet-saves-by-itself.spec.ts` took the first group or the first page, and went
  red on the second run in a row. They use the helper now.
- `markDrawn` and `pressBannerWhenItSays`: the two `page.waitForFunction` waits with
  `polling: 'raf'` that the dwell forces. The second presses the banner in the frame that
  sees it, because the banner can be gone before a click from the test arrives.
- `openSettleSheet` already waits for `/sheet/rows/<rowKey>/settle`. `0096` says `lines`. The
  code is right.

**`playwright.config.ts`** exports `LINK_VISIT_TTL_SECONDS` from
`E2E_LINK_VISIT_TTL_SECONDS` and documents that the backend must run with the same lifetime.
Its header comment names the job `e2e-velista-luna`. Change that to the gate.

## 3. The journeys

Each numbered item is one `test.step`. "Through the API" means `support/api.ts`, as the named
user. Each line that a spec adds carries the stamp of its run in its name ("Oat milk
<stamp>"), because a row that somebody else removed stays on a live basket for six hours.
The names below leave the stamp out.

### 3.1 `live.spec.ts`: the basket that is always there

1. **It exists with no creation.** Alice signs in and opens the live basket from the bottom
   bar. Milk, Bread, Eggs and Nails are rows. Apples is not. `listBaskets` holds no `OPEN`
   `GENERATED` basket.
2. **A line that a second account adds arrives without a reload.** Dana, through the API,
   adds "Oat milk" (1) to Groceries. On Alice's page the row appears with the mark "New", and
   the banner reads "1 change on your lists".
3. **The changes sheet.** Dana adds a second line, "Rye bread", so that the banner stands
   again. Alice opens the sheet from the banner. It says "“Rye bread” was added, asking for
   1" and "in Groceries". With the sheet open, `readLiveBasket` comes to say that the unseen
   count is zero. After the sheet is closed, the banner is gone.
4. **A changed amount and a delete.** Alice first grants Dana `MANAGE` on Groceries through
   the API: a line that Dana adds is approved at once, and only `MANAGE` deletes an approved
   line. The next reset takes the grant back. Dana then sets Eggs to 6 and deletes "Oat
   milk". The Eggs row shows "Changed" and the new amount. The "Oat milk" row stays, says "No
   longer on the list" and holds no button. The progress says "N to buy", where N is
   `pendingOf` over the rows that the API gives, and the removed row is not in it.
5. **Marks wait for a person to see them.** Alice leaves the basket for the home page. Dana,
   through the API, sets Nails to 50. Through the API, Alice's live basket carries the mark
   on Nails and an unseen count of one, and it still does after a `page.reload()` of the home
   page. Alice opens the basket, and the row shows "Changed". This replaces the reload of
   `0096`, which raced the dwell (decision D5).
6. **Skip and take back.** Alice skips Nails from its row. The row says "Skipped for now".
   Through the API the zone line still asks for its amount and no settlement was written. She
   takes the skip back from the row.
7. **The shop had none.** Alice opens Bread's settle sheet and presses "No stock". The row
   says so, the progress gains "1 not available", and Bread's zone line still asks for 1. She
   takes it back.
8. **Buy and take back.** Alice buys Milk from the row. The zone line is at 0. She takes the
   buy back from the row. The zone line asks for 2 again and no settlement stands, asserted
   against the ids present when the step started. The part buy of `0096` is not repeated
   here: `buy-steppers.spec.ts` lines 116 to 160 hold it.
9. **An open sheet follows a change.** Alice opens Milk's settle sheet, which offers "Got all
   2". Dana, through the API, sets Milk to 5. The button says "Got all 5" with no reload.
   This replaces the stale write of `0096` (decision D6).
10. **Nothing can be removed, and the trip cannot be finished.** The page offers no control
    that removes a row, and the More sheet offers no "Finish". The filter chips ("Remove:
    …") and the people sheet are not what this step is about. Scope the search to the rows
    and to the More sheet.

### 3.2 `generated.spec.ts`: a generated basket, shared, to a named trip

`shop.spec.ts` keeps search, filter, group, prices and what the next basket remembers. This
file holds what it lacks.

1. **Generate with sources and a person.** From Groceries and Hardware, with a name, and
   `dana` ticked under "Share with". The request that makes the basket names her, and the
   people sheet lists her.
2. **It follows its lists.** Dana, through the API, adds "Screws" (1) to Hardware. On Alice's
   page the row arrives with the mark "New".
3. **A buy carries the shop and no amount.** With a shop chosen (the flow of `shop.spec.ts`
   lines 187 to 227), Alice buys Milk from the row. The request to
   `POST /v1/baskets/:id/rows/:rowKey/settle` carries `priceScopeId` and no price field
   (`page.waitForRequest`, then `postDataJSON()`). `lineSettlements` gives the purchase a
   price that is not null.
4. **Presence.** Dana opens the basket in her own context. Alice's header shows two faces in
   "See who is on this list". On Alice's live basket, in a second tab, that button is absent.
5. **Finish.** The banner says "This trip is finished.". The parts of each row's bar are
   disabled, and no row offers a buy or a skip. The pencil still opens the row's sheet, which
   offers no "Got …" and no "No stock".
6. **A named trip on the zone list.** The Groceries page shows a group whose head carries the
   name of the trip. Open, the row of the Milk line says what was bought and what was asked
   for. Find that row by its line id: the zone list names a line by its cheapest product
   (velista `0145`), so the seeded Milk line is drawn there as "Bread".
7. **The numbers froze.** Dana, through the API, sets Milk to 7. After a reload, the trip's
   Milk row says what it said in step 6.
8. **Reopen.** Alice presses "Reopen" on the banner. The banner goes, and the rows offer
   their controls again.

### 3.3 `guest.spec.ts`: seven added assertions

Add each one to the step that already stands at that point of the journey. Add a step only
where none fits.

- The share sheet says when the link stops working (`.works-until`, "Works until …").
- The join page says "You can shop this list for 12 hours.".
- On the guest's basket: a visit notice that starts "You are on this list until", no line
  composer and no searchbox "Add or find something", and no text that invites the guest to
  create an account or to register.
- After Dana adds a line through the API, the guest's changes sheet tells it with no list
  name and no person's name.
- **The server refuses a guest who adds a line.** The spec reads `sessionSecret` from the
  answer to the guest's `POST /v1/share-links/:secret/join` (`page.waitForResponse`) and
  calls `guestAddLine` with a valid body. The answer is 403. This is the one assertion of the
  suite about a request that the screen does not make.
- In Alice's people sheet, Guest 1's pane says "with the link, until …", offers no "Keep on
  this list", and explains that a guest cannot stay.
- After the revoke, the guest's page says "Whoever shared it took it back." and does not say
  "Your time on this list has ended".

### 3.4 `member.spec.ts`: four added steps

The steps about the aisle and about "bought from another shopping list" stay as they are.
The new steps go after them, or in a second `test` of the file when that keeps the first one
readable.

1. **A visitor with an account is here for a limited time.** On Dana's basket a notice says
   she is on the list until a time and to ask the owner to add her. In Alice's people sheet,
   Dana's pane says "with the link, until …".
2. **Alice keeps her.** "Keep on this list" in that pane. The "until" line goes, and the share
   sheet's people picker shows her ticked. Dana's notice is gone after a reload of her page.
   It was meant to go with no reload, and it does not: core announces nothing when a visitor
   is kept (finding F1, section 11). The spec carries a `test.fixme` for the missing half.
3. **An add from the basket names its list and waits.** Through the API, Alice narrows
   Dana's access on Hardware to read and write. Dana, in her own live basket (opened by its
   URL, because the bottom bar leads to the shared basket while it is open), adds "Washers"
   and picks Hardware. The row says "waiting for the list to agree". Through the API the zone
   line is `PENDING` with Dana as its author. Alice approves it through the API, and the row
   loses that sentence with no reload.
4. **A locked amount says why.** "Lists and amounts" opens only for a row with at least one
   amount that its reader can change (velista `0200`), so a row on Hardware alone never shows
   Dana a locked control. Dana thus adds "Washers" to Groceries too, through the API. In her
   live basket, that row's sheet draws Hardware's amount as a stepper that is
   `aria-disabled`, with the sentence that sends her to the list itself, and Groceries'
   amount as one that is not. In Alice's own live basket the Hardware stepper of the same row
   is not disabled.
   `0096` expected no control at all. The owner changed that on 2026-11-25 to a locked
   control with a reason.

### 3.5 `history.spec.ts`: purchases with no basket made for them

1. After the reset Alice has no open generated basket. She buys Milk from the live basket
   with a shop chosen, and Eggs by hand from the Groceries page ("I bought this" on the
   line's sheet). The seeded Eggs line names no product, so its buy can carry no price. A
   buy by hand of a line that has a product gets the cheapest price of the buyer's shops
   (backend `0202`), so Bread by hand would not be "without a price".
2. The Groceries page shows both under one dated group, found as the group that holds the
   Eggs row with a buyer's name on it. Its head carries a date and no name. Each row, found
   by its line id, names who bought it and says what was bought and what was asked for.
3. Through the API, the entry of `purchaseSessions` that ended last has kind `SESSION`, and
   its rows hold Milk with a price and Eggs with none.

The "Bought" tab and the empty "My lists" of `0096` are not here. Section 8 says why.

### 3.6 `expiry.spec.ts`: a visit that ends

Gated: `test.skip(!LINK_VISIT_TTL_SECONDS, …)` with a reason that says how to run it.

1. Alice generates a basket and makes a link. A guest joins. The guest's notice says "Your
   time on this list ends at …", the wording of the last thirty minutes of a visit, which
   proves that core runs the short lifetime.
2. The guest's page says "Your time on this list has ended", with no reload, inside the
   lifetime plus the sweep interval plus thirty seconds. One `expect` with that timeout, no
   sleep.
3. The guest's own read is refused with 401 and the code `participant_expired`, and so is a
   write with the guest's secret. Through the API, the rows are as they were.
4. A second guest opens the same link and joins, because the link's twelve hours are not the
   visit's.

## 4. Words and routes read on `dev`

These save a search. They are not a contract: read the component before you assert.

- Live basket: `/en/shopping-lists/live`. Progress `.progress` says "N to buy" or "N to buy,
  M got this trip", and `.progress-unavailable` adds "· 1 not available".
- Row (`lib-basket-row`): `.mark` is "New" or "Changed". The bar's parts are named "Bought,
  X", "Bought, X. Take the buy back", "Skip, X", "Skip, X. Put it back on the list" and "No
  stock, X. Take it back". A removed row is `.row.is-removed` with `.removed-note`.
- Changes: banner "N change(s) on your lists". Sheet "What changed", entries "“X” was added,
  asking for 1", "“X” asks for 6 instead of 12", "“X” was removed", and "in Groceries".
- Settle sheet: "Got all N", "No stock", "Skip", "Back on the list".
- Finished trip: `.finished[role=status]`, "This trip is finished.", button "Reopen".
- Zone list trips: `lib-trip-group button.head`, `lib-trip-row button[data-line-id]`. A row
  of a session is named "X, Bought · name, N bought, M asked for". A row of a basket's trip
  names no buyer: "X, Bought, N bought, M asked for".
- Visit: `lib-visit-notice`, "You are on this list until {time}. Ask {name} to add you to
  keep it." The owner's name there is a username, so match it with a pattern.
- People sheet pane: `.until` "with the link, until {time}", button "Keep on this list",
  `.cannot-stay`.
- Ended: "Your time on this list has ended" against "You are no longer on this list" with
  "Whoever shared it took it back.".
- Core: `BASKET_LINK_SESSION_TTL` (default `12h`, the form `20s` is valid) and
  `BASKET_ACCESS_SWEEP_INTERVAL` (default `1m`).

## 5. The expiry pass

A short lifetime breaks each other journey that has a visitor in it. The pass is thus a
second start of core, after the suite.

**`compose.apps.yml`**, in the environment of core:

```yaml
BASKET_LINK_SESSION_TTL: ${BASKET_LINK_SESSION_TTL:-12h}
BASKET_ACCESS_SWEEP_INTERVAL: ${BASKET_ACCESS_SWEEP_INTERVAL:-1m}
```

Each other run keeps the real values.

**`gate.sh`**, inside `if [ "$with_luna" = true ]`, after the run of the suite: recreate core
alone with `BASKET_LINK_SESSION_TTL=30s` and `BASKET_ACCESS_SWEEP_INTERVAL=5s` (`docker
compose … up -d --wait --no-deps --force-recreate core`, over the two compose files and the
project name that `stack.sh e2e-up` used), then run `expiry.spec.ts` alone with
`E2E_LINK_VISIT_TTL_SECONDS=30` and `E2E_ACCESS_SWEEP_SECONDS=5`. Thirty seconds and not
twenty: the guest has to land and to read the notice inside the visit, which is two waits of
up to ten seconds each on a loaded runner. A failure sets `rc=1` as the suite's does. Read how
`stack.sh` names its compose files and its project before you write the command, and reuse
its variables where the script exports them.

The gate first runs on a push to `main`, and a red gate stops the staging deploy of velista.
Prove the block as far as a development machine allows: `bash -n`, `docker compose config`
with the two variables set and unset, and the spec itself against a slot.

**Locally**, the orchestrator restarts the backend slot with the two variables exported in
front of `luna-slot.sh --ephemeral --up <n>`. The script hands the caller's environment to
each service.

## 6. How to run it

```sh
npx playwright install chromium                 # once per fresh worktree
bash k8s/e2e/luna-shopper-backend/luna-slot.sh --list
tools/dev/ng-slot.sh --list

bash k8s/e2e/luna-shopper-backend/luna-slot.sh --ephemeral --up 6
tools/dev/ng-slot.sh --up --apps velista --backend-slot 6

E="${TMPDIR:-/tmp}/luna-slot-ephemeral/slot6/env/apps/luna-shopper-backend"
export AUTH_DB_URL=$(sed -n 's/^AUTH_DB_URL=//p' $E/auth/.env)
export CORE_DB_URL=$(sed -n 's/^CORE_DB_URL=//p' $E/core/.env)
export CATALOG_DB_URL=$(sed -n 's/^CATALOG_DB_URL=//p' $E/catalog/.env)
E2E_SEED=1 LUNA_REQUIRE_STACK=1 \
  VELISTA_BASE_URL=http://localhost:42005 E2E_GATEWAY_URL=http://localhost:43500 \
  npx nx e2e velista-luna-e2e --skip-nx-cache

bash k8s/e2e/luna-shopper-backend/luna-slot.sh --ephemeral --down 6
tools/dev/ng-slot.sh --down
```

Read the ports from `--list`. Put the block in a script file: the worktree sandbox refuses a
chain of inline variables. `LUNA_REFERENCE_SEED=0`, which `0096` asks for, does nothing since
backend `0180` and is left out.

## 7. Acceptance criteria

- [ ] `live.spec.ts` proves that a change on a zone list reaches the open live basket with no
      reload, marked, and that a mark waits until its reader has seen it.
- [ ] `generated.spec.ts` proves a shared generated basket from its creation to a named,
      frozen trip on the zone list, and its reopening.
- [ ] `guest.spec.ts` proves, against the server and not only the screen, that a guest cannot
      add a line.
- [ ] `member.spec.ts` proves that a visitor with an account is on the basket for a limited
      time and that the owner can keep them.
- [ ] `history.spec.ts` passes for purchases made with no generated basket.
- [ ] `expiry.spec.ts` passes against a backend with a short lifetime, and skips itself with
      a reason against any other.
- [ ] `resetAliceWorld` leaves on Alice's live basket no skip, no "No stock" and no buy made
      through it on a seeded line, and it leaves no narrowed access and no unseen change.
- [ ] The whole suite is green two times in a row against one slot with no reseed.
- [ ] `gate.sh` runs the expiry pass after the suite, and a failure of it fails the gate.

## 8. Not in this plan

- **The "Bought" tab** (`0096` section 3.5 steps 2 and 3). Velista `0095` section 3 was never
  built, and the owner set it aside on 2026-10-15. The journey belongs to the plan that
  builds the tab.
- **A stale write refused in words** (`0096` section 3.1 step 9). The settle sheet follows
  the socket, so the stale state lasts a few milliseconds. To hold it open a spec has to hold
  the socket, which tests the harness more than the app. The unit specs of
  `basket-error-copy` hold the sentence.
- **The rename of `shop.spec.ts`** and the removal of `finishOpenBaskets`.
- **The seven sleeps** in the specs that later plans wrote. Most of them check that something
  did not happen. A plan that replaces them has to read each one.
- Any fix to the app. A finding goes into the pull request, and into a plan of its own.

## 9. Decisions taken for the owner

- **D1. `shop.spec.ts` stays, and `generated.spec.ts` is a new file beside it.** Since
  September `shop.spec.ts` gained seven describes for later plans (1,223 lines). To rename
  it gives a large diff with no new proof. The new file holds only the steps that no spec
  asserts.
- **D2. `finishOpenBaskets` stays.** `0096` wanted it deleted because its reason was gone.
  It has a new reason since then: an open generated basket claims its lines for sixty hours
  and draws a card. Four files call it.
- **D3. The reset also finishes Dana's open generated baskets.** Two specs do that by hand
  today, and the new member steps open her live basket.
- **D4. `history.spec.ts` covers the zone list and the API only.** The "Bought" tab does not
  exist.
- **D5. "A reload keeps the marks" is asserted with the reader away from the basket.** As
  `0096` wrote it, the step races the 1.5 second dwell, and a mark stays drawn for a while
  after its acknowledgement, so the screen cannot tell the two apart.
- **D6. The stale write becomes "an open sheet follows a change".** See section 8.
- **D7. "No spec sleeps" holds for new code.** The old sleeps stay.
- **D8. The expiry pass is in `gate.sh` and can fail the gate.** `0096` placed it in a
  workflow that no longer exists. A pass that cannot fail proves nothing. It adds a restart
  of core, a reseed and about a minute of waiting to a gate that has forty five.
- **D9. The expiry pass shortens the sweep too.** `0096` named one variable. With the sweep
  at its default of one minute, the eviction can arrive a minute after the visit ends.
- **D10. Member step 6 asserts a locked control with its reason,** which is what the owner
  ruled on 2026-11-25, and not the absent control of `0096`.
- **D11. The visit of the expiry pass lasts 30 seconds,** not the 20 of `0096`. Section 5
  gives the reason.
- **D12. The history buys Milk at a shop and Eggs by hand,** not Eggs and Bread. Section 3.5
  gives the reason.
- **D13. The kept visitor's notice is asserted after a reload,** with a `test.fixme` for the
  half that the app does not do (finding F1).
- **D14. Three older specs changed by a few lines** to find their trip through
  `openSessionHolding`. The scope said to leave them, and the suite could not be green two
  times in a row without it.
- **D15. One plan, in velista's directory,** although two of its files are under `k8s/e2e`.
  They exist only for this suite.

## 10. Verification

```sh
npx nx lint velista-luna-e2e
npx tsc -p apps/velista-luna-e2e/tsconfig.json --noEmit
bash -n k8s/e2e/velista-luna/gate.sh
```

Then section 6, the whole suite, two times, and the expiry pass one time. Paste the three
summary lines into the pull request. Give every slot back.

## 11. Findings about the app

Nothing here was fixed. Each one is for a plan of its own.

- **F1. A kept visitor is not told.** The owner presses "Keep on this list" for a visitor with
  an account, and `POST …/participants` answers 201. The visitor's open basket keeps the
  notice "You are on this list until …" until a reload. In core,
  `basket-sharing.service.ts` `addParticipant` announces only when the member became live,
  and a visitor who is already on the basket is not that case. Nothing reaches the basket's
  room, so the visitor's page never reads the participants again.
- **F4. The current session sinks below every newer basket.** The zone list and the purchases
  read order a session by its first buy. A person who buys by hand during a day with many
  generated baskets finds the session they are in several "Show older trips" presses down.
- **F2. A finished trip keeps its pencil.** The row's "Edit X" stays enabled on a finished
  trip and opens a sheet with nothing to do in it.
- **F3. A trip on the zone list names the Milk line "Bread".** The list shows the cheapest
  product of a line (velista `0145`) and the basket shows its favourite. On a trip the two
  screens name one purchase in two ways.
