> **PR:** [#1218](https://github.com/IchirokuXVI/nx-portfolio/pull/1218)

# 0296: a line that joins a list goes to the top

> Asked for by the owner on 2026-12-18: "make new lines go to the top of the list. No need to
> keep custom sorting. New lines will be any line that wasn't present in the list before OR a
> line that is increased from 0 to another amount. That is because users might increase the
> amount of a line they are currently seeing, and it would disappear and go to the top."
>
> The same day he chose a `joinedAt` time over reusing `position`, and decided that "an undo
> won't put it back on top, it will leave it where it was".
>
> Today a new line takes `MAX(position) + 1` and every read sorts `position ASC`, so a new line
> goes to the bottom. Velista `0189` removed the reorder mode and kept that rule (its decision
> A), which the owner confirmed on 2026-11-17. This plan replaces that rule. It amends velista
> `0189` decision A and backend `0007` section 3 (the default order of a list's lines).
>
> Every code fact below was read on `dev` at `5f67e8d0e`.
>
> Velista `0223` is the client half. Build this plan first.

## Brief for the agent

Read "Luna Shopper backend" in `CLAUDE.md` before you write code.

### Objective

Every line records when it last **joined** its list, and the list's order is newest join first.
A line joins a list when it is created on it, or when a write that asks for it raises its
quantity from 0 or less to above 0. Nothing else changes the time.

### Context

- `list_lines.position` (`entities/list-line.entity.ts:156`, `double precision`) is the list's
  order today. Two places write it for a new line, both through `maxPosition`
  (`lists/line.service.ts:2708`): the single add at `:1508` and the batch add at `:1961`.
  `reorder` (`:4834`) rewrites it. Velista has not called `reorder` since `0189`, and the route
  stays for Android bundles older than `0189`.
- `list_line_items.position` orders the products inside one line. It is a different column and
  out of scope.
- Readers that sort lines `position ASC, id ASC`: the page read (`applyOrder`, `:5139`), the add
  target and choice reads (`:2347`, `:2439`, `:2589`), the merge (`line-merge.service.ts:212`,
  `isEarlier` at `:108`), the settlement read (`settlement.service.ts:505`), the suggestions tie
  break (`suggestions/suggestions.service.ts:238`), the admin list read
  (`admin/admin-list.service.ts:225`), and the list card statement (`list.service.ts:838`).
- The page read takes `order` from `LINE_ORDERS = ['position', 'created', 'updated']`
  (`libs/luna-shopper/contracts/src/lib/messages/list.messages.ts:2000`). `created` already
  pages a time column with a `(createdAt, id) <` cursor (`:5124`). Its cursor value is
  `toISOString()`, which has millisecond precision while the column has microseconds.
- `LineView` (`list.messages.ts:283`) is the line on the wire: every read, every write answer,
  and the `line.added` and `line.updated` events. It carries `position`, `createdAt` and
  `updatedAt` as ISO strings.
- The quantity of a line is written in many places. Some ask for the line, and some record or
  undo a buy:
  - Asks: the line update (amount set from a row, the sheet or the line page), `addQuantity`
    (a row step, `:4039`), `raiseForAdd` (an add that lands on an existing line, `:2672`), the
    rename path that merges (`applyRename`, `:3295`), the basket's set ask
    (`baskets/basket-demand.service.ts`), and a basket add onto a list
    (`baskets/basket-line-add.service.ts`).
  - Buys and their undo: `settlement.service.ts:217`, `baskets/basket-settle.service.ts:228`,
    `baskets/basket-revert.step.ts:232`.
  - Not clear from a first read: `countExtra` (`:4177`). Classify it by the rule of target 3
    and say in the PR which side it fell on.
- A line at 0 or less is hidden on the zone list at rest (velista `0192`). The search finds it.

### Target state

1. **A new column `list_lines."joinedAt"`, `timestamptz(3) NOT NULL DEFAULT now()`.** Three
   digits, so the stored value equals what a JS `Date`, the wire and a cursor can hold. One
   index, `ix_lines_list_joined` on `("listId", "joinedAt" DESC, id DESC)`.
2. **A created line joins now.** The single add sets `joinedAt` to the time of the write. A
   batch of `n` lines gives the line given at index `i` that time plus `n - 1 - i`
   milliseconds, so the first given line is newest and the batch reads in the order it was
   given, above every line that was there.
3. **A write that asks for a line and raises its quantity from `<= 0` to `> 0` sets
   `joinedAt` to now**, in the same save as the quantity. One helper decides it, for example
   `joinsList(before, after): boolean`, and every "ask" site of the context calls it.
4. **Nothing else changes `joinedAt`.** Not a raise from above 0, a decrease, a rename that
   does not merge, a product change, an approval decision, a comment, or a reorder. **A buy
   that empties a line, and the undo of a buy, never change it** (owner, 2026-12-18). An undone
   buy thus brings the line back to the place it had.
5. **A merge keeps the visible line's place.** The survivor takes the newest `joinedAt` among
   the lines that were above 0 before the merge. When neither was, it keeps its own. A merge is
   not a join, even when the survivor was at 0.
6. **`joined` is the default order.** Add `'joined'` to `LINE_ORDERS`. `resolveOrder` returns
   it when no order is given. It sorts `"joinedAt" DESC, id DESC`, with a
   `("joinedAt", id) < (:cv, :cid)` cursor. `'position'` stays accepted and keeps its meaning,
   for bundles that ask for it by name.
7. **Every reader of the list's order reads `joined`.** The readers of the context switch from
   `position ASC, id ASC` to `"joinedAt" DESC, id DESC`. "Earliest by position" in their names
   and comments becomes "first on the list".
8. **`LineView` carries `joinedAt`**, an ISO 8601 UTC string, beside `createdAt`. The mapper
   (`list.mappers.ts`) and every place that builds a `LineView` by hand fill it. Regenerate the
   OpenAPI document and the admin wire types and commit both.
9. **`position` is frozen as the order of old bundles.** A new line still takes
   `MAX(position) + 1`, and `reorder` still writes it. Nothing new reads it. Removing the column
   is a backlog plan for when no bundle older than velista `0223` is in use.
10. **The migration fills `joinedAt` from `createdAt`**, truncated to milliseconds, so every
    existing list reads newest line first. The hand order that lists had before `0189` is not
    kept (owner, 2026-12-18). The `down` drops the column and its index.
11. **The fakes follow the same rules**, including `line-items.fake.ts` if it hands out lines,
    and any in-process fake that builds a `LineView`.

### Scope

In: `apps/luna-shopper-backend/core/src/app/entities/list-line.entity.ts`, `lists/line.service.ts`,
`lists/line-merge.service.ts`, `lists/list.mappers.ts`, the readers named in the context, the
basket write services named in the context, one migration under
`apps/luna-shopper-backend/core/src/app/db/migrations` with its line in `index.ts`,
`libs/luna-shopper/contracts/src/lib/messages/list.messages.ts`, the gateway query DTO that
validates `order`, the two generated files, and the specs of all of these.

Out:

- Removing `position`, the `reorder` route, or `ReorderLinesRequest`.
- `list_line_items.position`.
- The `created` and `updated` orders. Their cursor precision is a defect of its own: note it
  in the PR if the specs of target 6 show it.
- Velista. That is plan `0223`.

### Constraints

- Write `joinedAt` from one clock per write, the service's `new Date()`, never per row inside a
  batch except for the offsets of target 2. Two writes in the same millisecond tie, and `id`
  breaks the tie.
- A buy that reaches 0 and the undo of it must leave `joinedAt` exactly as it was. Assert that
  in a spec of each of the three buy sites.
- `joinedAt` is a fact about the line, not a client field. No request DTO accepts it.
- No new environment variable and no new route.

### Action boundaries

Build this plan only. Stop and ask if a quantity write cannot be classified as an ask or a buy
by the rule of target 3, or if a reader turns out to need "the oldest line" rather than "the
first line on the list". Open the PR against `dev` and do not merge it.

### Progress evidence

Report the specs of section 1 by name with their result, the migration run on an ephemeral luna
slot with a before and after query of one list, and the diff of the two generated files.

## 1. Verification

Unit and integration specs, each of which fails on today's code or guards a trap above:

1. A single add on a list of three lines reads first.
2. A batch of three adds reads above the old lines, in the order given.
3. A row step from 0 to 1 moves the line first. A step from 1 to 2 does not change `joinedAt`.
4. An amount set from 0 to 3 through the update moves it. From 2 to 3 does not.
5. A typed add that lands on a hidden line at 0 moves it. One that lands on a line at 2 does not.
6. A basket set ask from 0 to 1 moves the line.
7. A buy that takes a line to 0, then its undo, leave `joinedAt` unchanged, for each of the three
   buy sites.
8. A merge of a line at 0 with a line at 2 gives the merged line the `joinedAt` of the line at 2.
9. The page read in `joined` order with a page size of 2 walks a list of five lines, two of them
   in the same millisecond, once each and in order.
10. `order=position` still answers `position ASC`.
11. The add target rule now picks the line first on the list. Update the specs that state the
    old rule and keep their reason in the comment.
12. The answer of an add, a step and a merge, and the `line.added` and `line.updated` events,
    carry `joinedAt`.
13. The migration: a list with lines created `a`, `b`, `c` reads `c, b, a`.

Run on an ephemeral luna slot (`luna-slot.sh --ephemeral --up <n>`): the migration, an add over
the gateway, a step from 0, and `GET /v1/lists/:id/lines` with no order.

Run `npx nx test luna-shopper-backend-core`, `npx nx test luna-shopper-backend-gateway`, the lint
of the touched projects, `npx nx run luna-shopper-backend-gateway:openapi`, and
`npx nx run luna-shopper-admin/models:wire-types`.

## 2. Decisions

- **D1. A time, not a reused `position`** (owner, 2026-12-18). It states a fact a reader can
  use, needs no lookup of the lowest number before a write, and does not grow one number per
  join.
- **D2. Only a write that asks sets the time** (target 3). The undo of a buy leaves the line
  where it was (owner, 2026-12-18).
- **D3. Every reader of the list's order switches to `joined`** (target 7), so the line the
  server calls "first" is the line drawn first. Today that is the add target, the add choice
  order and the merge survivor. The alternative leaves them on `position` and picks a line
  drawn below another one of the same name.
- **D4. The merge keeps the visible place** (target 5), because a merge is done from a line
  the person is looking at.
- **D5. `position` stays, frozen** (target 9). An Android bundle older than velista `0223`
  sorts by it, so it keeps today's meaning for them until they update. Dropping it now would
  break their order and the `reorder` route at once.
- **D6. Existing lists start from `createdAt`** (target 10). When each line last went from 0
  to more is kept in `list_line_changes` for only 30 days, so it cannot order an older list.

The rule of what joins a list, D1 and D2 are the owner's. D3 to D6 were taken when this plan
was written, and the owner can reverse each one.

## 3. Questions for the owner

Answered by the owner on 2026-12-18:

1. A line created at 0 (a buy for a list that does not ask, plan `0273`) still joins now, but
   it is hidden. Is that fine?

   Yes. It joins now and stays hidden until a person raises it.

2. When two lines have the same name, an add now lands on the one higher on the list (D3). Is
   that right?

   Yes. An add lands on the line higher on the list.
