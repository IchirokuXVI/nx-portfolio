> **PR:** [#1219](https://github.com/IchirokuXVI/nx-portfolio/pull/1219)

# 0223: a line that joins a zone list is drawn at the top

> Asked for by the owner on 2026-12-18: "make new lines go to the top of the list. No need to
> keep custom sorting. New lines will be any line that wasn't present in the list before OR a
> line that is increased from 0 to another amount. That is because users might increase the
> amount of a line they are currently seeing, and it would disappear and go to the top."
>
> The same day he chose a `joinedAt` time for the order, and decided that "an undo won't put it
> back on top, it will leave it where it was".
>
> Backend `0296` is the server half. Every line carries `joinedAt`, the time it last joined its
> list: when it was created, or when a write that asks for it raised it from 0 or less to above
> 0. A buy and its undo never change it. The default read order is `joined`, newest first.
> `position` stays on the wire, frozen, for older bundles. Build `0296` first.
>
> Amends velista `0189` decision A (new lines keep going to the end) and its decision H only in
> where the new row now is: right under the field.
>
> Every code fact below was read on `dev` at `5f67e8d0e`.
>
> Prerequisite reading: backend `0296`, velista `0088` section 3 (what goes in To buy),
> `0189` (the field at the top, decision H), `0192` (a line at 0 is hidden and found by
> searching).

## Brief for the agent

Read the section "Angular conventions" of `CLAUDE.md` before you write code.

### Objective

On a zone list, the line that most recently joined is drawn first in To buy, on the phone that
made it at once and on every other phone when the event arrives. A row that a person is working
on never moves under their finger.

### Context

- `Line` (`libs/velista/models/src/lib/domain.ts`) carries `position` and no time of its own.
  `toLine` (`libs/velista/data-access/src/lib/mapping/mappers.ts:389`) reads it from `unknown`.
- `LINE_ORDERS` (`libs/velista/models/src/lib/requests.ts:416`) is
  `['position', 'created', 'updated']`. `LineStore` asks for `order: 'position'` in its reads
  (`line-store.ts:529`, `:563`, `:1722`).
- The page sorts by `position` with rejected lines last (`sortLines`,
  `libs/velista/feature-lists/src/lib/select-list-state.ts:290`). `composeListView` keeps the
  order it is given for "List order" (`libs/velista/models/src/lib/compose-list-view.ts:19`).
- The store makes the optimistic line with `position: this._nextPosition(listId)`
  (`line-store.ts:675`), the highest plus one, and `_insert` (`:2110`) appends it.
  `_settleNew` (`:2190`) appends the server's row when no row was drawn for it. `_settleRaise`
  (`:2165`) places a row by `position`.
- A row step and an amount set patch the stored line at once and send the write.
- **The search is the one place a person can see a line at 0 and raise it** (`0192`). The
  search is flat and in list order (`composeListGroups`,
  `libs/velista/models/src/lib/compose-list-groups.ts:138`). Under the new order, a step from 0
  to 1 on a result would move that result to the top of the results while the person is still
  pressing it. That is the problem the owner named for lines above 0, and the rule alone does
  not prevent it here.
- `LineMemory` (`libs/velista/data-access/src/lib/lines/line-memory.ts`) gives a new line the
  highest position plus one (`:399`), orders by position (`order`, `:1170`) and picks targets
  with `earlierFirst` (`:1246`).
- The filter sheet labels the default order "List order" / "Orden de la lista"
  (`list.view.order.list` in `libs/velista/ui/assets/i18n/*.json`).

### Target state

1. **`Line` gains `joinedAt: Date`.** `toLine` reads it from `unknown`. A missing or unreadable
   value maps to `new Date(0)` and keeps the line, so a server before `0296` draws its lines
   last rather than dropping them. `position` stays on `Line` for `LineMemory` and the specs
   that build lines, and nothing new reads it for order.
2. **`'joined'` is the order velista reads in.** Add it to `LINE_ORDERS`. `LineStore` asks for
   it wherever it asked for `'position'`.
3. **One comparison is the list order:** rejected lines last, then `joinedAt` newest first,
   then `id`. Export it from `libs/velista/models` and use it in `sortLines`, in
   `_settleRaise`, in `LineMemory`'s `order` and `earlierFirst`, and wherever else the code
   sorted lines by `position`. Grep for `.position` under `libs/velista` and say in the PR what
   each hit became.
4. **An optimistic add is drawn at the top.** The optimistic line gets
   `joinedAt = max(now, newest joinedAt on the list + 1 ms)`, so a phone whose clock is behind
   still draws it first. `_insert` and `_settleNew` place the row by the comparison, not at the
   end. A batch add keeps the order it was given, first given newest, as the server does.
5. **An optimistic raise from 0 or less to above 0 is drawn at the top too.** The same patch
   that sets the quantity sets `joinedAt` as in target 4, for a row step, an amount set from a
   sheet or the line page, and an add that lands on a line at 0. A failed write puts the whole
   line back, `joinedAt` included. A buy and the undo of a buy patch no `joinedAt`, so an undone
   buy is drawn where it was (owner, 2026-12-18). The server's answer replaces the predicted
   value.
6. **A search keeps its rows still.** While words are in the field, the results keep the order
   they had when the words last changed. A result whose `joinedAt` changes (by this person's
   step or by an event) keeps its place in the results. A line that starts to match is placed
   by the comparison. The order is computed again when the words change or the field empties.
   Hold it as a map of line id to rank, taken in the page when the query changes, and pass it
   into `composeListGroups` so the rule stays pure and tested there.
7. **At rest no row moves.** A line above 0 has no write that changes its `joinedAt`. Lines
   arrive at the top and push the others down. Check that the column does not set
   `overflow-anchor: none`, so a row that arrives above the viewport while the person is
   scrolled down does not shift what they are reading. Today nothing in velista sets it.
8. **Decision H of `0189` stays.** After an add, the page brings the new row into view with
   `block: 'nearest'`. The row is now right under the field, so on a list scrolled down that is
   a scroll to the top of the column.
9. **`LineMemory` follows backend `0296`:** `joinedAt` set on create and on a raise from 0 that
   asks, unchanged by a buy or its undo, and a merge keeps the newest `joinedAt` among the lines
   that were above 0. The line service shared spec states it, and both implementations pass it.
10. **Comments that say "at the end" are corrected.** At least `line-store.ts:2185` ("it goes at
    the end, where a new line is"), `isComplete` at `:445` (the lines a partial read misses are
    now the oldest), and any comment that states the `0189` rule.

### Scope

In: `libs/velista/models` (`domain.ts`, `requests.ts`, the comparison, `compose-list-groups.ts`,
`compose-list-view.ts`), `libs/velista/data-access` (`mappers.ts`, `line-store.ts`,
`line-memory.ts`, the line service shared spec), `libs/velista/feature-lists` (`list-page.ts`,
`select-list-state.ts`), their specs, and the e2e tests of `apps/velista-luna-e2e` that assume a
new line is last (read `catalog.spec.ts` and `over-bought.spec.ts` first, then grep for row
index assertions).

Out:

- The shopping list (basket) page. Its order is its own (backend `0110`, aisle and product).
- The A to Z order and the category view.
- The catalog tab's held lines and the product page's lists table.
- Drawing `joinedAt` anywhere ("added 2 min ago"). That is a design question of its own.
- The backend. That is `0296`.

### Constraints

- `joinedAt` is never sent. No request carries it.
- The search order snapshot lives in the page and goes into the pure function as an argument.
  Do not keep it in `LineStore`: a store outlives the page, and a stale snapshot would order the
  next search.
- Do not hide a row while it moves, and do not animate the move. A row that joins is inserted.
- An Android bundle older than this plan sorts by `position` and keeps today's order until it
  updates. That is accepted. Do not add a version check.

### Action boundaries

Build this plan only, after backend `0296` is merged into `dev`. Stop and ask if target 6 needs
a product decision that section 2 does not cover, for example how a result that stops matching
and then matches again is placed. Open the PR against `dev`, and do not merge it.

### Progress evidence

Report the tests of section 1 by name with their result, and the browser walk with a short note
for each step.

## 1. Verification

Unit tests, each of which fails on today's code or guards a trap above:

1. Mapper: `joinedAt` is read. A missing value maps to `new Date(0)` and the line is kept.
2. Comparison: newest first, rejected last, `id` breaks a tie.
3. Store: an add on a list of three lines draws the optimistic row first, and the server's row
   replaces it in the same place.
4. Store: with the newest line on the list one minute in the future, an add is still drawn
   first.
5. Store: a `line.added` event for another person's line, arriving before any answer, is drawn
   first.
6. Store: a step from 0 to 1 patches `joinedAt`. A failed write puts the old value back.
7. Store: a step from 1 to 2 patches no `joinedAt`.
8. Store: the undo of a buy that brings a line from 0 to 1 patches no `joinedAt`.
9. `composeListGroups`: with a search snapshot, a result whose `joinedAt` becomes the newest
   keeps its rank. A new match is placed by the comparison. With no snapshot the order is the
   list order.
10. List page: the snapshot is taken when the words change, kept while they stay, and dropped
    when the field empties.
11. Line service shared spec: create, raise from 0, raise from above 0, buy and undo, merge, for
    both `LineMemory` and `LineApi`.

The e2e test: on a list with two lines, add a third. It is the first row of To buy after a
reload. Search for a line at 0, step it to 1: it stays in place in the results. Clear the field:
it is the first row of To buy.

The browser walk, on a slot at 375 by 812, with a list long enough to scroll:

1. Add a line from the field. It is drawn first, under the field.
2. Scroll down, and from a second session add a line. The rows you are reading do not move.
3. Search a line at 0 and press its plus three times, one second apart. The row does not move.
4. Clear the field. The line is first in To buy at 3.
5. Press the plus of a line in the middle of To buy. It does not move.
6. Buy a line to 0 in a basket, then undo the buy from the basket row. It comes back where it
   was, not at the top.

Run `npx nx test velista/data-access`, `npx nx test velista/models`,
`npx nx test velista/feature-lists`, the lint of the touched projects, and `npx nx build velista`,
because only the build type checks the app.

## 2. Decisions

- **D1. The search order is frozen per query** (target 6). The alternative holds only the rows
  this person touched in place. That still lets another person's step move a row under this
  person's finger, and it needs a set of touched ids with its own lifetime. Freezing per query
  covers both with one rule a person can predict: the list reorders when you change what you are
  looking for.
- **D2. The store predicts the new time** (targets 4 and 5). The alternative waits for the
  answer, so on a slow connection the line would be drawn in its old place for a moment and then
  jump. The `+ 1 ms` over the newest line makes the prediction draw first even when the phone's
  clock is behind the server's.
- **D3. No animation.** A row that is inserted at the top is plain to see under the field where
  the person just typed.

The rule of what joins a list, the `joinedAt` time and the undo rule are the owner's. D1 to D3
were taken when this plan was written, and the owner can reverse each one.

## 3. Questions for the owner

Answered by the owner on 2026-12-18:

1. The filter sheet still says "List order" / "Orden de la lista". Rename it to "Newest first"
   / "Más recientes primero"? It says what the order now is. The cost is two translation values
   and no key change.

   Yes. Rename it to "Newest first" / "Más recientes primero".

2. During a search, a line raised from 0 stays where it was in the results and goes to the top
   of To buy only when the field empties (D1). Is that right?

   Yes. A line raised during a search goes to the top only once the field is cleared.
