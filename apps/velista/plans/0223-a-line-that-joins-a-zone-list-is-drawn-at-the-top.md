# 0223: a line that joins a zone list is drawn at the top

> Asked for by the owner on 2026-12-18: "make new lines go to the top of the list. No need to
> keep custom sorting. New lines will be any line that wasn't present in the list before OR a
> line that is increased from 0 to another amount. That is because users might increase the
> amount of a line they are currently seeing, and it would disappear and go to the top."
>
> Backend `0296` is the server half. It keeps `position` as the order, with a low number
> highest on the list, and gives a line the list's lowest position minus one when it is
> created, or when a write that asks for it raises it from 0 or less to above 0. A buy and its
> revert never move a line. Build `0296` first. This plan changes no wire shape.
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

On a zone list, a line that joins the list is drawn first in To buy, on the phone that made it
at once and on every other phone when the event arrives. A row that a person is working on
never moves under their finger.

### Context

- The page sorts by `position` with rejected lines last (`sortLines`,
  `libs/velista/feature-lists/src/lib/select-list-state.ts:290`). With backend `0296` that sort
  already draws the server's answer in the new order. No sort changes.
- The store makes the optimistic line with `position: this._nextPosition(listId)`
  (`libs/velista/data-access/src/lib/lines/line-store.ts:675`), which is the highest plus one,
  and `_insert` (`:2110`) appends it. `_settleNew` (`:2190`) appends the server's row when no
  row was drawn for it. `_settleRaise` (`:2165`) already places a row by its position.
- A row step and an amount set patch the stored line at once and send the write. The patch
  keeps the line's `position` until the answer comes.
- **The search is the one place a person can see a line at 0 and raise it** (`0192`). The
  search is flat and in list order (`composeListGroups`,
  `libs/velista/models/src/lib/compose-list-groups.ts:138`, through `composeListView`). With
  backend `0296`, a step from 0 to 1 on a result moves that result to the top of the results
  while the person is still pressing it. That is the exact problem the owner named for lines
  above 0, and the rule alone does not prevent it here.
- `LineMemory` (`libs/velista/data-access/src/lib/lines/line-memory.ts:399`) gives a new line
  the highest position plus one, and `earlierFirst` (`:1246`) picks targets by position.
- The filter sheet labels the default order "List order" / "Orden de la lista"
  (`libs/velista/ui/assets/i18n/*.json`, key under `list.view.order.list`).

### Target state

1. **An optimistic add is drawn at the top.** `_nextPosition` becomes the lowest position minus
   one (one when the list holds none, minus one, so zero). `_insert` and `_settleNew` place the
   row by its position, as `_settleRaise` does, not at the end. A batch add keeps the order it
   was given, first given highest.
2. **An optimistic raise from 0 or less to above 0 is drawn at the top too.** The store gives
   the patched line the lowest position minus one in the same patch, for a row step, an amount
   set from a sheet or the line page, and an add that lands on a line at 0. A failed write puts
   the whole line back, position included. A buy and a revert of a buy patch no position.
3. **A search keeps its rows still.** While words are in the field, the results keep the order
   they had when the words last changed. A result whose position changes (by this person's
   step or by an event) keeps its place in the results. A line that starts to match is placed
   by its position. The order is recomputed when the words change or the field empties. Hold
   the order as a map of line id to rank, taken in the page when the query changes, and pass
   it into `composeListGroups` so the rule stays pure and tested there.
4. **At rest no row moves.** A line above 0 has no write that moves it under `0296`. Lines
   arrive at the top and push the others down. Check that the column does not set
   `overflow-anchor: none`, so a row that arrives above the viewport while the person is
   scrolled down does not shift what they are reading. Today nothing in velista sets it.
5. **Decision H of `0189` stays.** After an add, the page brings the new row into view with
   `block: 'nearest'`. The row is now right under the field, so on a list scrolled down that is
   a scroll to the top of the column.
6. **`LineMemory` follows backend `0296`.** Lowest minus one on create and on a raise from 0
   that asks. No move on a buy or a revert. The merge keeps the place of the line that was
   above 0. The shared spec of the line service states it, and both implementations pass it.
7. **Comments that say "at the end" are corrected.** At least `line-store.ts:2185` ("it goes at
   the end, where a new line is"), and the `0189` remark in any comment that states the old
   rule.

### Scope

In: `line-store.ts`, `line-memory.ts` and their specs, the line service shared spec,
`compose-list-groups.ts` and its spec, `list-page.ts` and its spec, and the e2e tests of
`apps/velista-luna-e2e` that assume a new line is last (read `catalog.spec.ts` and
`over-bought.spec.ts` first, then grep for row index assertions).

Out:

- The shopping list (basket) page. Its order is its own (backend `0110`, aisle and product),
  not `position`.
- The A to Z order and the category view. They do not read `position` for order.
- The catalog tab's held lines and the product page's lists table.
- The admin app. It reads the server's order and follows it with no change.
- The backend. That is `0296`.

### Constraints

- No new wire field. `Line.position` stays a number, and the mapper does not change.
- The search order snapshot lives in the page and goes into the pure function as an argument.
  Do not keep it in `LineStore`: a store outlives the page, and a stale snapshot would order
  the next search.
- Do not hide a row while it moves, and do not animate the move. A row that joins is inserted.
- An older Android bundle (before this plan) still appends its optimistic row and then sees
  the server's answer re-sort it to the top. That is accepted. Do not add a version check.

### Action boundaries

Build this plan only, after backend `0296` is merged into `dev`. Stop and ask if target 3 needs
a product decision that section 2 does not cover, for example how a result that stops matching
and then matches again is placed. Open the PR against `dev`, and do not merge it.

### Progress evidence

Report the tests of section 1 by name with their result, and the browser walk with a short
note for each step.

## 1. Verification

Unit tests, each of which fails on today's code or guards a trap above:

1. Store: an add on a list with lines at 1 to 3 draws the optimistic row first, and the
   server's row replaces it in the same place.
2. Store: a `line.added` event for another person's line, arriving before any answer, is drawn
   first.
3. Store: a step from 0 to 1 patches the position to the lowest minus one. A failed write puts
   the old position back.
4. Store: a step from 1 to 2 patches no position.
5. Store: a revert of a buy that brings a line from 0 to 1 patches no position.
6. `composeListGroups`: with a search snapshot, a result whose position drops to the lowest
   keeps its rank. A new match is placed by position. With no snapshot the order is the list
   order, as today.
7. List page: the snapshot is taken when the words change, kept while they stay, and dropped
   when the field empties.
8. Line service shared spec: create, raise from 0, raise from above 0, buy and revert, merge,
   for both `LineMemory` and `LineApi`.

The e2e test: on a list with two lines, add a third. It is the first row of To buy after a
reload. Search for a line at 0, step it to 1: it stays in place in the results. Clear the
field: it is the first row of To buy.

The browser walk, on a slot at 375 by 812, with a list long enough to scroll:

1. Add a line from the field. It is drawn first, under the field.
2. Scroll down, and from a second session add a line. The rows you are reading do not move.
3. Search a line at 0 and press its plus three times, one second apart. The row does not move.
4. Clear the field. The line is first in To buy at 3.
5. Press the plus of a line in the middle of To buy. It does not move.
6. Buy a line to 0 in a basket, then revert the buy from the basket row. It comes back where
   it was, not at the top.

Run `npx nx test velista/data-access`, `npx nx test velista/models`,
`npx nx test velista/feature-lists`, the lint of the touched projects, and
`npx nx build velista`, because only the build type checks the app.

## 2. Decisions

- **D1. The search order is frozen per query** (target 3). The alternative is to hold only
  the rows this person touched in place. That still lets another person's step move a row
  under this person's finger, and it needs a set of touched ids with its own lifetime.
  Freezing per query covers both with one rule that a person can predict: the list reorders
  when you change what you are looking for.
- **D2. The store predicts the new position** (target 2). The alternative waits for the
  answer, so on a slow connection the line would be drawn in its old place for a moment and
  then jump. Under the server rule the prediction is always the answer, except when two
  people add at the same moment, and then the answer re-sorts it.
- **D3. No animation.** A row that is inserted at the top is plain to see under the field
  where the person just typed.

The rule of what joins a list is the owner's. D1 to D3 were taken when this plan was written,
and the owner can reverse each one.

## 3. Questions for the owner

1. The filter sheet still says "List order" / "Orden de la lista". Rename it to "Newest
   first" / "Más recientes primero"? It says what the order now is. The cost is two
   translation values and no key change.
2. During a search, a line raised from 0 stays where it was in the results and goes to the top
   of To buy only when the field empties (D1). Is that right?
