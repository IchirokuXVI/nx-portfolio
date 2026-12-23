> **PR:** [#1240](https://github.com/IchirokuXVI/nx-portfolio/pull/1240)

# 0297: a line has a category

> Asked for by the owner on 2026-12-20: "A line will have a category from the catalog, this is
> mostly for free text lines which currently don't have a category. The user will have to set it
> manually (the assistant might be able to do so in the future)."
>
> On 2026-12-22 he asked for the plans to be built unattended and said "take sensible defaults".
> Every decision in section 2 is such a default. He can reverse each one.
>
> This plan stores the value and carries it on the line. It changes nothing on the basket.
> Backend `0298` makes the basket read it, velista `0225` lets a person set it, and velista
> `0226` draws it. Build this plan first.
>
> Reverses one sentence of backend `0166` (line 89): "Core stores no category on a line". Core
> now stores one id, and still knows nothing else about a category.
>
> Every code fact below was read on `dev` at `ac42dc848`.
>
> Prerequisite reading: backend `0207` (the `named` flag, the model for a new optional field on
> a line), `0283` (a value set on a line from the basket), `0293` (lines of one name on one
> list), velista `0138` (the headings of the basket are root categories).

## Brief for the agent

### Objective

A list line can carry the id of one root category of the catalog. The add routes and the edit
route accept it, every read of a line answers it, and nothing else changes.

### Context

- `ListLine` (`apps/luna-shopper-backend/core/src/app/entities/list-line.entity.ts:58`) holds
  `preferredSupermarketId` (`:144`) and `named` (`:155`). Both arrived as one optional field on
  the same routes, and they are the model to copy.
- Migrations are hand written SQL in `core/src/app/db/migrations`, named
  `<timestamp>-<Name>.ts`, and each one is listed by hand in `CORE_MIGRATIONS`
  (`migrations/index.ts`). `migrations.spec.ts` asserts the list. The newest is
  `1756004800000-LineJoinedAt.ts`. Copy `1756003600000-LineFavoriteAndSupermarket.ts` for a
  nullable uuid and `1756003900000-LineNamed.ts` for the column comment.
- The routes: `POST /v1/lists/:id/lines` (`gateway/src/app/lists/list.controller.ts:488`),
  `POST /v1/lists/:id/lines/batch` (`:536`), `PATCH /v1/lines/:id` (`:608`),
  `POST /v1/baskets/:id/lines` (`gateway/src/app/baskets/basket.controller.ts:1130`). Their
  DTOs are `AddLineDto`, `AddLinesItemDto` and `UpdateLineDto` in `lists/list.dto.ts` and
  `AddBasketLineDto` in `baskets/basket.dto.ts`.
- The payloads are `AddLineRequest`, `AddLinesItem` and `UpdateLineRequest`
  (`libs/luna-shopper/contracts/src/lib/messages/list.messages.ts:723`, `:932`, `:981`) and
  `AddBasketLineRequest` (`basket.messages.ts:1093`). Their schemas refuse unknown properties
  (`schemas/messages/list.schemas.ts`, `basket.schemas.ts`), so each one must be extended.
- `LineView` is `list.messages.ts:294`, its schema `list.schemas.ts:201`, its mapper
  `core/src/app/lists/list.mappers.ts:136`.
- In `core/src/app/lists/line.service.ts`: the create (about `:2357`), `addMany` (about
  `:1940`), `movesQuantityAlone` (`:584`), `applyLineChoices` (`:794`), `validateReference`
  (`:839`, whose `field` union names the fields it checks), `prepareEdit` (`:3319`),
  `applyRename` (`:3552`), `reopenAfterEdit` (`:4926`) and `authorizeEdit` (`:5087`).
- `editReopensApproval` (`core/src/app/lists/list-acts.ts:73`) puts an approved line back to
  pending when a plain writer edits it. `mergedChoices`
  (`core/src/app/lists/line-merge.service.ts:58`) decides what a merged line keeps.
- A category is a row of `categories` in the catalog service
  (`apps/luna-shopper-backend/catalog/src/app/entities/category.entity.ts:23`). A root has
  `parentId` null. An id is a uuid derived from the slug, so it is the same in every
  environment. `GET /v1/catalog/categories` (`gateway/src/app/catalog/catalog.controller.ts:757`)
  sends `CATEGORY_PATTERNS.tree` and answers `CategoryTreeView`.
- Core never calls the catalog. The gateway checks catalog ids before it forwards a write:
  `assertKnownChain` (`gateway/src/app/baskets/basket-catalog.service.ts:204`) is the model.

### Target state

1. **`list_lines` gains `"categoryId" uuid NULL`**, with a column comment that says it is the id
   of a root category of the catalog, that core never reads the catalog, and that it has an
   effect only on a line with no product. No index. No backfill: every existing line has none.
2. **The four add payloads and the edit payload take an optional `categoryId`.** On an add, an
   absent value and `null` both mean none. On `PATCH /v1/lines/:id`, an absent value changes
   nothing, `null` clears it, and a uuid sets it. Only a JSON string in uuid form or `null`
   passes the gateway.
3. **`LineView` always answers `categoryId: string | null`.**
4. **The gateway checks the id.** When a write states a `categoryId` that is not `null`, the
   gateway reads the category tree and requires a category of that id whose `parentId` is
   `null`. An unknown id and the id of a child are both refused with `validation_failed` on the
   field `categoryId`. A catalog that does not answer refuses the write with the same 503 that
   `assertKnownChain` gives. A write that states no category calls nothing. Put the check in
   one place and use it in all four routes.
5. **Core checks the uuid shape only**, through `validateReference`.
6. **The value is stored on any line**, also one with products. It is never cleared by core:
   not when a product is added, not on a rename. Backend `0298` reads it only for a line with
   no product.
7. **A category edit needs WRITE on the list**, as every edit but a quantity does. Name the
   field in `authorizeEdit`.
8. **An edit that changes only the category does not reopen approval.** A request whose only
   stated field is `categoryId` leaves `approvalStatus` as it is, for an approved line and for
   a rejected one. A request that changes the category with another field follows today's rule
   for that other field. It still writes a row of the line history (target 13).
9. **An edit that states `categoryId` is not a quantity only edit.** `movesQuantityAlone`
   answers false for it, so the event carries the whole line and a basket that shows the line
   reads again.
10. **A merge keeps the survivor's category, else the absorbed line's.** That is the rule
    `mergedChoices` applies to the other choices of a line.
11. **`addMany` stores the category of each item it creates.** An item that meets an existing
    line changes no category.
12. **The OpenAPI document and the admin wire types are regenerated and committed.**
13. **An edit that moves the category writes a row of the line history** (the owner changed this
    on 2026-12-22; the plan had it out of scope). The row is one of `list_line_changes`, beside
    the renames and the quantities. It names who made the edit, `categoryIdBefore` and
    `categoryIdAfter`, each an id or null for none. An edit that moves nothing else is of the
    kind `CATEGORY_CHANGED`. An edit that also moves the name, the amount or the approval is one
    row of that kind, with the category pair filled too. A category that does not change writes
    no row. `GET /v1/baskets/:id/changes` serves both fields.

14. **A rename meets only a line of the same category** (the owner changed this on 2026-12-22).
    The rule is D7. Before that day a rename looked at the name alone.
15. **`GET /v1/admin/catalog/categories/:id/usage` answers how many lines draw a category** (the
    owner changed this on 2026-12-22). The answer is `{ categoryId, listLineCount }`, from the
    core pattern `adminCategory.usage`. The rule is D8.

### Scope

In: the core entity, one migration and its entry in the index, `line.service.ts`,
`line-merge.service.ts`, `list.mappers.ts`, `baskets/basket-line-add.service.ts` (it passes the
field on), the contracts messages and schemas with `schemas.spec.ts`, the gateway DTOs and
controllers, the gateway check, `openapi.json`, `wire-types.ts`, and the specs of section 1.

Out:

- The basket: its rows, its merge key and its read. That is backend `0298`.
- Which line an add meets. That is backend `0298`.
- The assistant. It sends no category.
- The back office, but for the warning of D8 (admin plan `0077`), which the owner ordered on
  2026-12-22.

### Constraints

- Do not make core call the catalog, and do not copy category names into core.
- Do not add a foreign key. The catalog is another database.
- Do not refuse a line whose stored category no longer exists. The catalog can delete a
  category that no product uses, and it does not know about lines. A read answers the stored
  id as it is.
- Never edit `openapi.json` or `wire-types.ts` by hand, and never format them.

### Action boundaries

Build this plan only. Open the PR against `dev` and do not merge it. Stop and report if the
gateway cannot read the tree for a guest's write (the tree route needs an account, the NATS
pattern may not): say what you found and choose the smallest change that lets a guest who may
write a list set a category.

### Progress evidence

Report the tests of section 1 by name with their result, and the diff stat of the two generated
files.

## 1. Verification

Each test fails on today's code or guards a trap above.

Core unit:

1. `migrations.spec.ts` lists the new migration in order.
2. The mapper answers `categoryId`, set and null.
3. `mergedChoices`: survivor set keeps its own. Survivor empty takes the absorbed line's.
4. `movesQuantityAlone` is false when `categoryId` is stated, also as `null`.

Core integration (real Postgres, `luna-shopper-backend-core:test-integration` with
`LUNA_INTEGRATION=1 LUNA_REQUIRE_STACK=1`, which skips and passes without them): a new file
`line-category.integration.spec.ts` beside `line-named.integration.spec.ts`.

5. An add with a category stores it. An add with none stores null.
6. A PATCH sets it, a PATCH with `null` clears it, a PATCH that does not state it keeps it.
7. A plain writer changes only the category of an approved line on a list that does not auto
   approve: the line stays approved. The same person changes the name: the line is pending.
8. A reader (no WRITE) is refused.
9. A product added to a line with a category keeps the category.
10. `addMany` stores the category of a created item and leaves a met line's category alone.
11. The `line.updated` event of a category edit carries the whole line.

Contracts: `schemas.spec.ts` accepts the field on the five payloads and on `LineView`, and
refuses a number.

Gateway: a new `line-category.http.spec.ts` beside `line-named.http.spec.ts`.

12. A root id passes on each of the four routes.
13. A child id and an unknown id answer `validation_failed` naming `categoryId`.
14. A value that is not a uuid is refused before any catalog call.
15. With the catalog down, a write that states a category answers 503, and a write that states
    none passes.
16. `openapi-document.spec.ts` and `wire-types.spec.ts` pass after the regeneration.

Run:

```sh
npx nx test luna-shopper-backend-core
npx nx test luna-shopper-backend-gateway
npx nx test luna-shopper/contracts
npx nx run luna-shopper-backend-gateway:openapi
npx nx run luna-shopper-admin/models:wire-types
npx nx affected -t lint test build
```

Run the integration specs on an ephemeral Luna slot and take it down after.

## 2. Decisions

All taken when this plan was written, on the owner's "take sensible defaults".

- **D1. A root category, not a leaf.** The headings of the basket are roots (velista `0138`),
  and a person picks one of a short list with one press. A leaf needs a tree to pick from and
  draws under the same heading.
- **D2. Core stores an opaque id and the gateway checks it.** That is how every catalog id
  reaches core today.
- **D3. A category edit alone does not reopen approval** (target 8). An approver approved what
  is asked for and how much. The category says where the line is drawn. The cost: backend
  `0298` makes the category part of what a basket row is, so a writer can split a row of an
  approved line without an approval. The line itself still asks for the same thing.
  **The owner changed this on 2026-12-22:** the edit still does not reopen approval, and it now
  writes a row to the line history that names who changed the category, from what and to what
  (target 13).
- **D4. The category stays when a product is added** (target 6). The product then decides the
  heading, and the stored value comes back into use if the product is removed.
- **D5. A stored category that the catalog deleted is answered as it is.** The clients treat an
  id they cannot name as no category (velista `0138` already does for a product's root).
- **D6. A plan that takes a root category away moves the lines in the same release.** The owner
  ruled this on 2026-12-22. A plan that removes, replaces or gives a new slug to a root category
  of the catalog also rewrites `list_lines."categoryId"` in core, in the same release, from its
  static table of old id to new id. The precedent for the table is the catalog migration
  `1758500000000-DiaCategoryTree`, with `ROOT_REMAP` and `LEAF_REMAP`.
  - A root with a successor is remapped by a core migration.
  - A root with no successor has its lines set to no category, by a release task under k8s plan
    `0011`, with its window, its `check.sh` and its dump.
  - There is no root that catches the rest.
  - Nothing is built for this now: no migration and no release task. Backend `0298` adds a spec
    in catalog that fails when a root id leaves the tree and names this rule.
  - This rule is for a plan. An operator who deletes or moves a root in the back office is D8.
- **D7. A rename meets only a line that stores the same category.** The owner changed this on
  2026-12-22. The rule is for two lines with no product, and none is the same as none. "Sopas"
  with no category, renamed to "Sopa" beside a "Sopa" under dairy, merges nothing and asks
  nothing: two lines stay.
  - **With a product on either side the name decides alone**, as it did before. The stored
    category of such a line is hidden, so it does not count. A line holds a product when it has
    a product or a product group, the test an add makes.
  - **The line is compared as the edit leaves it.** A `categoryId` in the same request decides,
    and not the one stored before. So do `itemIds` in the same request.
  - **The rename passes over a line of another category** and meets the first line below it that
    is the same thing, if there is one. A line of another category in another unit thus refuses
    nothing.
  - **A merge that happens is the merge of before**: the same question with
    `line_merge_required`, the same line survives, and the category follows target 10.
  - `allowSameName` still keeps both lines of one category. `confirmMerge` with no line to meet
    is a plain rename.
  - A merge by id compares no category, because a person chose both lines.
- **D8. The back office warns and does not refuse.** The owner ruled this on 2026-12-22: "the
  root delete just warning the user". Before an operator deletes a category, or puts a root inside
  another category, the app says how many lines have it and that they will read "Unknown
  category". The operator may go on. The delete and the move themselves are unchanged.
  - Only lines with no product are counted, because a line with a product never draws its stored
    category. Deleted lines are not counted. Lines at zero and rejected lines are.
  - Core answers the count and the gateway asks it for an operator only. Catalog asks nobody.
  - A delete asks about every category and not a root only (2026-12-22, after a review). A root
    that was moved inside another keeps its id, and so do the lines that store it.
- **D9. A rename marks the rows of a basket it touched, and no other.** The owner changed this on
  2026-12-23. Two rules follow.
  - **A rename of a line outside the basket marks no row and is not counted.** The covered row
    that already has the new name did not change. A line that left the basket in the same change
    (the rename also set the amount to zero, or rejected the line) or later (a delete after the
    rename) still marks the row of its name, as before.
  - **A rename that moves a line from one row to another also marks the row it left**, when that
    row still exists. The mark is `CHANGED`, because that is what a delete of the line gives the
    same row: one of its entries went and its amount fell. There was no reason to use another.
  - When the row it left no longer exists, nothing is drawn for it. A delete draws a removed row
    only for a line that is not covered, and this line is covered under its new name. A removed
    row would also carry the id of the same line as the row of the new name.
  - The same rule for an edit of a category is in backend `0298`, which makes the category part
    of a row.
  - **A rename that merges follows both rules when the renamed line is the one that goes**
    (2026-12-23, after a review). The row that line stood in is marked when it still exists, and so
    is the row of the line that stays. A line that was at zero with no purchase in the six hours
    before, and so in no basket, adds nothing to the row it goes to. That merge marks nothing and
    is not counted.
  - **When the renamed line is the one that stays, the row it left is marked too** (the owner
    changed this on 2026-12-23: "Is it better to have a new column or a new history entry ? This
    should be done either way, with the best approach"). The row is marked when it still exists and
    the line was in the basket just before the merge. The row of the new name is marked, as before.
    With both lines at zero and the line that stays in no basket, the merge marks nothing and is not
    counted (2026-12-23, after a second review).
  - **A line that stays and gets its first product from the merge has left the row of its name**
    (2026-12-23, after a third review, whose findings are read as inside the owner's "This should be
    done either way, with the best approach"). "Leche" with no product is renamed to "Milk" and
    stays, and the "Milk" that goes holds a product. The line goes from the row "Leche" to the row
    of the product, and both rows are marked. The merge records if the line that stays held a
    product before it.
  - **The merge counts only when a row can be marked** (2026-12-23, after the same review). A rename
    that also sets the amount to zero can leave the line that stays in no basket. Then the merge
    counts only when a row with the old name is still there, and that row is marked.
  - **The planner chose columns and not a second history entry** (2026-12-23). A merge records on its
    one change what the line that stays was before it. A second entry would count 2 for one merge,
    show two entries for one act, and reverse plan `0138`, which writes no second row for the line
    that stays.
  - **A merge written before the columns is read as it was read before them.** Nothing fills in old
    rows, because what the line was is recorded nowhere.

## 3. Questions for the owner

1. D3, answered on 2026-12-22: a category edit does not ask for approval again, and the line
   history names it.
2. Should the back office show or edit the category of a line? The plan leaves it out.

## What the build decided

- **The check is a plain class, `LineCategoryCheck`** (`gateway/src/app/lists/line-category-check.ts`), built by the three controllers as `LineUnitCheck` is. No controller constructor changed.
- **The check runs after the unit check and before core is asked.** A caller who may not write the list and sends a bad category thus reads the 400 and not the 403.
- **A batch reads the tree one time** for all its items, and one bad id refuses the whole batch.
- **`null` on any of the four routes asks the catalog nothing**, so a category can be cleared while the catalog is down.
- **A tree the gateway cannot read is treated as a catalog that did not answer** (503).
- **The refusal names `categoryId` in `detail`**, not in the `errors` map, as every refusal the gateway raises itself does. A value that is not a uuid is refused by the DTO and is in `errors.categoryId`.
- **`from`, `reportExtra`, `confirmMerge` and `allowSameName` do not count as another stated field** for target 8, because none of them says anything about the line. An empty `adoptItemIds` does count.
- **A person who holds DECIDE and not WRITE cannot change the category** of an approved line, as they cannot change its supermarket.
- **A single add that meets or raises a line leaves its category alone**, the rule target 11 states for `addMany`.
- **The operator's line edit does not take a category**, because the back office is out of scope.
- **The four routes document the 503** in the OpenAPI document, through a new `lineCategory` option of `ApiProblemResponses`.
- **`movesQuantityAlone` and `LineEdit` are exported** from `line.service.ts`, with the new `movesCategoryAlone`, so that a unit test can ask them directly.
- **The history row is one more kind of `list_line_changes`** (2026-12-22, D3). That table is where a rename, an amount and a decision already name who made them. Migration `1756005000000-LineChangeCategory` adds `"categoryIdBefore"`, `"categoryIdAfter"` and the kind `CATEGORY_CHANGED` to the check. The kind is the weakest: it names a row only when nothing else moved.
- **The history page of a line in velista reads the settlements and no change row.** The read that serves these rows is the history of a basket, `GET /v1/baskets/:id/changes`, as for a rename. No route was added.
- **An add writes no category row of its own.** Its `ADDED` row carries the category in `categoryIdAfter`, as it carries the name and the amount. A `DELETED` row carries it in `categoryIdBefore`, and a `MERGED` row carries that of the line that went and that of the line that stayed.
- **A category change marks the basket row as `CHANGED`** for every other viewer and counts as unseen, as each kind but the two of a buy does.
- **On the branch of this plan, a category edit on a line the basket does not cover marks no row and is not counted** (fixed on 2026-12-22). Backend `0298` replaces this rule on its own branch (its D8, 2026-12-23): there an edit also counts when the line was in the basket just before or just after it. A line at quantity 0 or a rejected line is no row, and the edit moved nothing in the row of the same name on another list. The marks and the count both ask it in SQL. The history page still lists the edit.
- **A `CATEGORY_CHANGED` row is swept after the retention**, because it sets no amount (plan `0294`).
- **The rows carry ids and no name.** Core holds none, and the client names an id from the tree.
- **A guest reads the tree and sets a category with no change to a route** (2026-12-22). `GET /v1/catalog/categories` needs an account and a guest of a zone has one. `line-category-guest.http.spec.ts` proves both calls with a signed guest token and the real guard.
- **Core proves the guest too** (2026-12-22). `line-category.integration.spec.ts` lets a guest join with an invite link: with WRITE the edit is stored and its history row names the guest, and with READ alone it is refused with `forbidden`. Core is never told the kind of an account, so for core a guest is an account id with a membership.
- **One velista spec changed**: `mappers.spec.ts` checks a line against the contract schema, which now requires `categoryId`. No velista code changed.
- **The rename rule is one function, `renameMeets`** in `line.service.ts` (2026-12-22, D7). The rename of a line and the rename of a basket row over several lines (`planListRename`) both ask it. The operator's rename goes the same way, so it is refused only for a line of the same category.
- **A rename looks at the category again after it locks the line it found** (2026-12-22). An edit of a category takes the lock of the line and not of the list. `line-category.integration.spec.ts` holds such an edit open on a second connection until the rename waits on the row.
- **A basket row rename that covers lines of several categories on one list folds each category by itself** (2026-12-22).
- **The usage of a category answers 0 for an id that no line stores**, and does not ask catalog whether the category exists.
- **A rename marks a row only when its line was in the basket** (the owner changed this on 2026-12-23, D9). The line counts when it is covered now, or was in the basket just before or just after the rename. "In the basket" is not rejected, and above zero or bought to zero in the six hours before the rename. The marks and the count both ask it in SQL. The function is `renameTouchedBasket` on the branch of this plan, and backend `0298` makes it `identityEditTouchedBasket`, which asks the same of a category edit.
- **What the line was at the time is read from its later changes** (2026-12-23). A change records only what it moved, so any other value is the `before` of the first later change that moved it, else the line's own. Changes the viewer is not shown are read too. No migration was needed: a `RENAMED` row already carries the old name in `contentBefore`.
- **The row that lost the line to a rename is marked `CHANGED`** (the owner changed this on 2026-12-23, D9), the kind a delete gives it. `ADDED` still wins on a row that has both. A line with a product stays in the row of its product, so its rename marks that row alone.
- **A rename that also takes the line off the basket marks both rows** (2026-12-23): the row of the new name, as before, and the row it stood in, which lost it.
- **A merge marks the row the absorbed line left** (2026-12-23, after a review). Its change is `MERGED`, and it carries the name, the amount, the unit and the approval of the line that went, as they stood before the write. No migration was needed. A merge of two lines by their ids follows the same rule, because it writes the same change.
- **"The amount moved by nothing" is read as "the absorbed line was at zero, and no purchase of it stood in the six hours before"** (2026-12-23). A rejected line is in no basket either, but the merge adds its units to the line that stays, so that row is marked and counted. A line at zero that gets an amount in the same rename joins the list anew, so it is above the other line and is the one that stays.
- **The purchases of an absorbed line are read from its `BOUGHT` and `BUY_REVERTED` changes** (2026-12-23). The purchases themselves move to the line that stays, where nothing says whose they were.
- **A merge where both lines have one name is marked and counted when the line that stays can have a row** (2026-12-23). A merge whose renamed line stays reads the same way in its change, and that one moved a row. A change written before the survivor columns cannot tell the two apart, and the rule is kept for newer changes too, because nobody asked to change it. The line that stays must have an amount after the merge or be covered now. The first build did not ask this, so a merge of two lines at zero was counted with no mark.
- **A merge into a line with a product marks no row that was left** (2026-12-23). That is the row of the line that went. No change records a product, and the products of that line are now on the line that stays, so the row it stood in cannot be told. The survivor is marked as before, and the row the survivor left is marked when it held no product.
- **The marks are also tested with changes that `LineService` writes** (2026-12-23), for two readers with a cursor each, up to the moment that both marks clear.
- **A merge records what the line that stayed was just before it** (the owner changed this on 2026-12-23, D9). Migration `1756005100000-LineChangeSurvivor` adds six nullable columns to `list_line_changes`: `survivorContentBefore`, `survivorQuantityBefore`, `survivorUnitBefore`, `survivorApprovalBefore`, `survivorCategoryIdBefore` and `survivorHeldProductBefore`. It fills in no row. The name, the unit and the category say which row the line stood in, and the amount and the approval say if it was in the basket.
- **The amount and the approval of the line that stayed have columns because nothing else says them** (2026-12-23). The amount after the merge less the amount of the line that went is wrong when the same rename set an amount and when the sum met the maximum. A rejected line that a rename merges is pending or approved after it.
- **The timestamp of that migration is above `1756005000000`** (2026-12-23), which `LineChangeCategory` and `LinePieceEstimate` of plan `0299` both have. The order is thus right whichever plan is merged first.
- **The three callers of a merge each say what the line that stays was**, because each one can give it a new name before the merge runs: the rename of a line, the rename of a basket row and the merge by id.
- **A name that the line that stays gets in a merge by id follows the same rule** (2026-12-23). That happens when nobody typed its own name and somebody typed the other.
- **A rename that merges and also changes the unit marks the row of the old unit** (2026-12-23), because the unit is part of a row.
- **`survivorHeldProductBefore` is a yes or no and not the hash of the product set** (2026-12-23). A line with no product before the merge stood in the row of its name, and that is all the key needs. The hash says no more: the product a line counts as also comes from its favourite, a buy of the trip and the prices the gateway reads, and a hash gives none of them back. The column was added to `1756005100000-LineChangeSurvivor` itself, which had run on no cluster.
- **A line that held a product before the merge did not move, except by its unit** (2026-12-23). Its name never decided its row. The merge can still make it count as another product, for example when it takes the favourite of the line that went. The code cannot tell that, so the row it left is not marked.
- **A product counts as given by the merge only when it was attached in that transaction or before it** (2026-12-23). A product attached later does not make an old merge count. An edit of the products after the merge writes all of them again, so the row the line left loses its mark then, unless the name or the unit moved too.
- **A line with no product that was bought as a product in this trip is keyed by that product on both sides** (2026-12-23), as before.
- **No view serves the new columns.** The marks read them, and `GET /v1/baskets/:id/changes` answers what it answered, so the OpenAPI document and the wire types did not change.
