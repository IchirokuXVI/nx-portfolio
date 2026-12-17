# 0296: a line that joins a list goes to the top

> Asked for by the owner on 2026-12-18: "make new lines go to the top of the list. No need to
> keep custom sorting. New lines will be any line that wasn't present in the list before OR a
> line that is increased from 0 to another amount. That is because users might increase the
> amount of a line they are currently seeing, and it would disappear and go to the top."
>
> Today a new line takes `MAX(position) + 1` and every read sorts `position ASC`, so a new line
> goes to the bottom. Velista `0189` removed the reorder mode and kept that rule (its decision
> A). The owner confirmed it on 2026-11-17. This plan replaces that rule. It amends velista
> `0189` decision A and backend `0007` section 2 (the order a list's lines are read in).
>
> Every code fact below was read on `dev` at `5f67e8d0e`.
>
> Velista `0223` is the client half. Build this plan first.

## Brief for the agent

Read "Luna Shopper backend" in `CLAUDE.md` before you write code.

### Objective

The line that most recently **joined** a list is first in the list's order, for every reader of
that order. A line joins a list when it is created on it, or when a write that asks for it
raises its quantity from 0 or less to above 0. Nothing else moves a line.

### Context

- `list_lines.position` (`entities/list-line.entity.ts:156`) is the list's order. It is an
  integer with no unique constraint. It is **not** `list_line_items.position`, which orders the
  products inside one line. That column is out of scope. Do not touch it.
- Two places give a new line its position, both through `maxPosition`
  (`lists/line.service.ts:2708`): the single add at `:1508` and the batch add at `:1961`, which
  gives the batch's lines consecutive positions in the order they were given.
- Every reader sorts `position ASC, id ASC`: the line page read (`applyOrder`, `:5139`, with a
  cursor on `(position, id)`), the add target and choice reads (`:2347`, `:2439`, `:2589`),
  the merge (`line-merge.service.ts:212` and `isEarlier` at `:108`), the settlement read
  (`settlement.service.ts:505`), the suggestions tie break, the admin list read
  (`admin/admin-list.service.ts:225`), and the list card statement (`list.service.ts:838`).
  Velista sorts by the same field (`select-list-state.ts:290`).
- `reorder` (`:4834`) rewrites positions to `1..n`. Velista has not called it since `0189`. The
  route stays for Android bundles older than `0189`.
- The quantity of a line is written in many places. Some ask for the line, and some record or
  undo a buy:
  - Asks: the line update (amount set from a row, the sheet or the line page), `addQuantity`
    (a row step, `:4039`), `raiseForAdd` (an add that lands on an existing line, `:2672`), the
    rename path that merges (`applyRename`, `:3295`), the basket's set ask
    (`baskets/basket-demand.service.ts`), and a basket add onto a list
    (`baskets/basket-line-add.service.ts`).
  - Buys and their undo: `settlement.service.ts:217`, `baskets/basket-settle.service.ts:228`,
    `baskets/basket-revert.step.ts:232`.
  - Unclear from a first read: `countExtra` (`:4177`). Classify it by the rule in target 3 and
    say which side it fell on in the PR.
- A line at 0 or less is hidden on the zone list at rest (velista `0192`). The search finds it.

### Target state

1. **The order is "lower position is higher on the list", unchanged.** No new column. Every
   reader keeps `position ASC, id ASC`. The meaning of a low number changes from "added first"
   to "joined last".
2. **A created line takes the list's lowest position minus one.** Replace `maxPosition` with
   `minPosition` (`COALESCE(MIN(position), 1)`). A batch of `n` lines takes `min - n` to
   `min - 1`, the first given line lowest, so the batch reads in the order it was given, above
   every line that was there. Negative numbers are fine.
3. **A write that asks for a line and raises its quantity from `<= 0` to `> 0` gives it the
   lowest position minus one**, in the same transaction and the same save as the quantity. One
   helper decides it, for example `joinsList(before, after): boolean`, and every "ask" site of
   the context calls it. A write that records a buy, or takes one back, never changes
   `position`. A revert that brings a line back above 0 thus puts it where it was.
4. **A raise above 0 from above 0 never moves a line.** Neither does a decrease, a rename that
   does not merge, a product change, an approval decision or a comment.
5. **A merge keeps the visible line's place.** When two lines merge, the survivor takes the
   lowest position among the two lines that were above 0 before the merge. When neither was,
   it keeps its own position. A merge is not a join, even when the survivor was at 0.
6. **The answer and the event carry the new position.** The line view of the write and its
   `line.updated` or `line.added` already carry `position` (`list.mappers.ts:140`). No wire
   shape changes, and no OpenAPI change is expected. Run the generator anyway and commit any
   diff.
7. **One migration puts every existing list in the new order.** Per list,
   `position = ROW_NUMBER() OVER (PARTITION BY "listId" ORDER BY "createdAt" DESC, id DESC)`.
   The newest line is 1 and goes on top. The hand order that lists had before `0189` is not
   kept (owner, 2026-12-18). The `down` renumbers by `createdAt ASC`, which is the order of a
   list that was never reordered by hand, and says in a comment that the hand order is gone.
8. **The memory fakes and the in-process fakes follow the same rules.** `line-items.fake.ts`
   and any fake that hands out `position`.

### Scope

In: `apps/luna-shopper-backend/core/src/app/lists/line.service.ts`, `line-merge.service.ts`,
the basket write services named in the context, one migration under
`apps/luna-shopper-backend/core/src/app/db/migrations` with its line in `index.ts`, the specs
of those files, and the comments that state the old order (`maxPosition`, "the list's next"
at `:1489`, "goes at the end" and "comes last in position order" at `:1847`).

Out:

- The `reorder` route and `ReorderLinesRequest`. They stay. A reorder from an old bundle
  writes `1..n`, which reads in the same direction.
- `list_line_items.position`.
- The `created` and `updated` read orders. They stay as they are.
- Velista. That is plan `0223`.

### Constraints

- Read the lowest position in the same transaction as the write that uses it. Two adds at the
  same moment can read the same minimum. They then share a position and `id` breaks the tie,
  as two adds can today with the maximum. Do not add a lock or a unique index for it.
- A buy that reaches 0 and a revert of it must leave `position` exactly as it was. Assert that
  in a spec of each of the three buy sites.
- No new environment variable, no new column, no new route.

### Action boundaries

Build this plan only. Stop and ask if a quantity write cannot be classified as an ask or a buy
by the rule of target 3, or if a reader turns out to depend on "low position means old" for
something other than order (for example a retention or a "first line" rule). Open the PR
against `dev` and do not merge it.

### Progress evidence

Report the specs of section 1 by name with their result, the migration run on an ephemeral
luna slot with a before and after query of one list, and the `openapi` generator result.

## 1. Verification

Unit and integration specs, each of which fails on today's code or guards a trap above:

1. A single add on a list with lines at positions 1 to 3 gets position 0 and reads first.
2. A batch of three adds reads above the old lines, in the order given.
3. A row step from 0 to 1 moves the line first. A step from 1 to 2 does not move it.
4. An amount set from 0 to 3 through the update moves it. From 2 to 3 does not.
5. A typed add that lands on a hidden line at 0 moves it. One that lands on a line at 2 does not.
6. A basket set ask from 0 to 1 moves the line.
7. A buy that takes a line to 0, then its revert, leaves `position` unchanged, for each of the
   three buy sites.
8. A merge of a line at 0 (higher on the list) into or from a line at 2 leaves the merged line
   at the place of the line at 2.
9. The page read with a cursor walks a list with negative positions in full, once each.
10. The migration: on a list with hand order `[c, a, b]` and creation order `a, b, c`, the
    result reads `c, b, a`.
11. The add target rule ("earliest by position wins") now picks the line higher on the list.
    Update the specs that state it, and keep their reason in the comment.

Run on an ephemeral luna slot (`luna-slot.sh --ephemeral --up <n>`): the migration, an add
over the gateway, a step from 0, and a read of `GET /v1/lists/:id/lines`.

Run `npx nx test luna-shopper-backend-core`, the lint of the touched projects, and
`npx nx run luna-shopper-backend-gateway:openapi`.

## 2. Decisions

- **D1. Reuse `position`, add no column.** The alternative is a timestamp, for example
  `joinedAt`, read `DESC`. It states the fact more plainly, but it is a new wire field, an
  OpenAPI and admin wire type change, a velista mapper change, and a second order beside a
  `position` that every reader already uses. The owner dropped hand order, so `position` has no
  other job left.
- **D2. Only a write that asks moves a line** (target 3). A buy that empties a line and its
  undo are one act and its reverse. Undo puts things back where they were.
- **D3. "Earliest by position" now means "highest on the list"** for the add target, the add
  choice order and the merge survivor. That is the line a person sees first. The alternative
  keeps the old meaning by sorting those reads by `createdAt`, which makes the server pick a
  line that is drawn lower than another one of the same name.
- **D4. The merge keeps the visible place** (target 5), because a merge is done from a line
  the person is looking at.
- **D5. Existing lists are renumbered by creation, newest first** (target 7). The history of
  when each line last went from 0 to more is in `list_line_changes` for only 30 days, so it
  cannot order an older list.

The rule of target 3 is the owner's. D1 to D5 were taken when this plan was written, and the
owner can reverse each one.

## 3. Questions for the owner

1. A revert of a buy brings the line back to its old place, not to the top (D2). Is that
   right?
2. A line created at 0 (a buy for a list that does not ask, plan `0273`) still gets the top
   position, but it is hidden. Is that fine?
3. When two lines have the same name, an add now lands on the one higher on the list (D3).
   Is that right?
