> **PR:** [#1242](https://github.com/IchirokuXVI/nx-portfolio/pull/1242)

# 0298: a basket row with no product is its name and its category

> Changed on 2026-12-23 by backend plan `0300` (`0300-a-typed-name-already-on-the-list-asks-and-a-choice-adds.md`): an add writes no category on a line that exists, `newLineOffered` is true for every typed name, and an add makes no second line unless it is asked for one.

> Asked for by the owner on 2026-12-20: "On the basket list, two lines with same name and
> different category will be displayed separately." His example: "Sopa" for the cooked dish and
> "Sopa" for the ingredient, on lists of different groups, where neither author can know of the
> other line.
>
> On 2026-12-22 he asked for the plans to be built unattended and said "take sensible defaults".
> Every decision in section 2 is such a default. He can reverse each one.
>
> **The owner changed D2 on 2026-12-22**: "the two lines aren't the same and shouldn't be
> merged." A line with no category is its own row and takes no category from another line. The
> targets, the tests and the decisions below state the new rule, and each one that changed says
> so. The add is not part of that change: see "What the build decided".
>
> Backend `0297` stores the category of a line. This plan makes the basket read it: the key of
> a row, the read, and the add that meets a line by its name. Velista `0226` draws the result.
> Build `0297` first.
>
> Every code fact below was read on `dev` at `ac42dc848`.
>
> Prerequisite reading: backend `0297`, `0136` and `0201` (the basket is a view and a row is a
> product), `0228` with `0260` (an add that meets a line, and the question it asks), `0280`
> (a row bought for another list), `0293` (lines of one name on one list).

## Brief for the agent

### Objective

Two lines with no product, the same name and different categories are two rows of a basket. A
line with no category is a row apart from both. The read answers
each row's category and the name of each category it uses. An add by name asks when a list
holds several lines of that name with no product.

### Context

- The key of a row is `rowKeyOf(content, productId, unit)`
  (`apps/luna-shopper-backend/core/src/app/baskets/line-dedup.ts:74`). It answers
  `item:<productId>:<UNIT>` or `text:<normalizeContent(content)>:<UNIT>`. The unit is part of
  the key, so one name in pieces and in grams is already two rows.
- **Core computes the key in two independent places.** `BasketLineKeys`
  (`baskets/basket-line-keys.ts:27`) and `groupEntries` (`baskets/basket-rows.ts:202`, which
  calls `rowKeyOf` at `:209`; its callers are `basket-read.service.ts:476` and `:679`). Both
  must apply this plan, from one function.
- `keyDeparted` (`basket-read.service.ts:238`) keys a line that left the basket.
- The key never leaves core. The `rowKey` on the wire is the id of the row's anchor line
  (`basket-rows.ts:686`), and a row write names its lines (`basket-row-resolver.ts:172`). No
  URL and no client parses the key.
- Code that depends on the key or on the fold by name: `basket-write.context.ts:141`
  (`aloneInItsRow`), `basket-product.service.ts:207` (it passes only id, content and unit),
  `changes/basket-changes.service.ts`, `changes/basket-marks.reader.ts`,
  `basket-buy-for-list.service.ts:401`, `lists/line.service.ts:1749` (`textLineFits`, plan
  `0280`), `basket-row-rename.service.ts` with `planListRename` (`line.service.ts:4035`).
- `basket-order.service.ts` keys the learned walk order by normalized text, not by the row key.
- The lines of a read come from `basket-read.sql.ts:170` (covered) and `:262` (frozen), are
  mapped in `basket-line-facts.ts:232`, and become `BasketEntry` (`basket-rows.ts:115`),
  `toEntryView` (`:627`) and `toRowView` (`:672`). `CHANGE_LINES_SQL`
  (`changes/basket-changes.sql.ts:359`) reads them for the changes.
- The wire types are `BasketRowEntryView`, `BasketRowView` and `BasketView`
  (`libs/luna-shopper/contracts/src/lib/messages/basket.messages.ts:146`, `:316`, `:430`), with
  schemas in `schemas/messages/basket.schemas.ts`.
- The gateway joins the catalog into the read in `compose`
  (`gateway/src/app/baskets/basket-catalog.service.ts:246`). Only a product carries categories
  today. The category tree route needs an account, so a guest cannot load it, and velista loads
  it only while the basket is grouped by category.
- The add: `LineService.add` (`core/src/app/lists/line.service.ts:1249`) calls `matchesOfAdd`
  (`:1479`). Its free text branch (`:1506`) finds **only the first** line with no product of
  that name (`findAddTarget` `:2772`, `findFirstLines` `:2802`), plus every product line of the
  name. More than one match answers 409 `line_add_needs_choice` when the request says
  `askIfAmbiguous` (`needsChoice` `:2672`), else `ALREADY_ON_LIST` naming all. `newLine: true`
  drops the product matches and still meets the line with no product. `LineAddChoice` is
  `list.messages.ts:817`.
- A list can already hold two lines with no product of one name, through a rename with
  `allowSameName` (plan `0293`).

### Target state

**The category of a line** (the owner changed this on 2026-12-22)

1. The category of a line with no product is the one it stores, or none. Nothing is read from
   the other lines of its name.
2. A line with a product has no category here, whatever it stores.

**The key**

3. `rowKeyOf` takes the category a line stores. A row with no product and no category keeps
   today's key, `text:<name>:<UNIT>`. With a category the key is
   `text:<name>:<UNIT>:<categoryId>`. A product row's key does not change.
4. `BasketLineKeys` and `groupEntries` both key through `rowKeyOf`. A line that left the basket
   (`keyDeparted`) is keyed by the same rule. A line is keyed from itself alone, so no line
   changes how the others group.
5. Every place the context lists follows the new key: a row is alone, is renamed, is marked,
   is changed and is bought by its own key and never by its name alone. Read each one and say
   in the PR what it became.
6. The learned walk order stays keyed by name. Two rows of one name share one learned place.
   That is accepted.

**The read**

7. `BasketRowEntryView` gains `categoryId: string | null`, the stored value of that line.
8. `BasketRowView` gains `categoryId: string | null`, the category that every line of the row
   stores. It is null when they store none, and for a product row.
9. `BasketView` gains `categories: { id: string; name: string }[]`: one entry for each distinct
   `categoryId` of its rows, with the name in the language of the request as the category tree
   route gives it. The gateway fills it in `compose`. An id the catalog does not know is left
   out. With the catalog down the list is empty and the read still answers. A guest's read
   carries it as an account's does.
10. A finished trip reads today's category of each line, as it reads today's name.

**Buying for another list (plan `0280`)**

(The owner changed 11 and 12 on 2026-12-22.)

11. The line of a list that a row with no product can take is the one with no product of that
    name and unit that stores the row's category, or none for a row with none. A line with no
    product of the name in another category, in any unit, is another thing. It is passed over
    and does not block: the list can take the row, and it is offered with no line. A line of
    the name that holds a product, or one of the row's category in another unit, blocks the list
    as before (plan `0280`).
12. A list with no such line gets one when the buy names it: a new line with the name, the unit
    and the category of the row, none for a row with none. This is so also when the list holds
    the name under another category only. A buy never writes a category on a line that exists.
    A `lineId` of a line that is the row's in all but its category answers 409 `conflict`.

**The add**

13. The free text branch of `matchesOfAdd` collects **every** line with no product of the name,
    not the first one.
14. An add that states a `categoryId` meets the line with no product of that name that stores
    it. With none, it meets one whose category is empty and sets the category on it. With none
    of those it creates a line, also when other lines of the name exist.
15. An add that states no category and finds more than one match answers as today: the
    question with `askIfAmbiguous`, else `ALREADY_ON_LIST` naming all.
16. `newLine: true` keeps its meaning (ignore the product lines of the name). When more than
    one line with no product of the name remains, the answer is the question of target 15 over
    those lines, and it says that a new line is not on offer.
17. `LineAddChoice` gains `categoryId: string | null`, the stored value, so two candidates of
    one name can be told apart.
18. `POST /v1/baskets/:id/lines` passes `categoryId` on, and the same rules apply.
19. `addMany` does not ask and meets the first line of the name, as today.

**Generated files**

20. The OpenAPI document and the admin wire types are regenerated and committed.

### Scope

In: `core/src/app/baskets` (the key, the rows, the read, the SQL, the changes, the marks, the
buy for another list, the rename), `core/src/app/lists/line.service.ts` (the add and
`textLineFits`), the contracts and their schemas, the gateway's `basket-catalog.service.ts` and
the add routes, `openapi.json`, `wire-types.ts`, and the specs of section 1.

Out:

- A route that sets the category of every line of a row from the basket. A person sets it on
  the line (velista `0225`).
- Asking "which row" when the two rows are on different lists. The basket adds to one list
  that the person picks first, and the question is about that list. See D4.
- The rule that a rename onto a taken name asks to merge (`line_merge_required`). Plan `0297`
  D7 holds it: a rename meets only a line of the same category, and none is the same as none
  (the owner changed this on 2026-12-22). The rename of a row follows it.
- The back office.

### Constraints

- One function makes the key. Do not write the rule twice.
- The key of a line reads that line alone. (The owner changed this on 2026-12-22.)
- Keep the key of a row with no category byte for byte, so marks and changes recorded before
  this plan still find their row.
- Core never calls the catalog. The names of target 9 are the gateway's.
- Never edit `openapi.json` or `wire-types.ts` by hand, and never format them.

### Action boundaries

Build this plan only, on top of backend `0297`. Open the PR against `dev` and do not merge it.
Stop and report if target 5 turns up a place where a row is found by its name with no line id
at hand and no key to use: say where, and what you chose.

### Progress evidence

Report the tests of section 1 by name with their result, what each place of target 5 became,
and the time of the basket read before and after on a basket of a few hundred lines.

## 1. Verification

Each test fails on today's code or guards a trap above.

Core unit:

1. `basket-line-keys`: a line with no category beside one with a category of its name keeps
   the key with no category, in every unit, covered or gone. (Changed on 2026-12-22 with D2.)
2. `line-dedup.spec.ts`: the key with no category is unchanged. The key with a category has
   the fourth part. A product key ignores a category.
3. `basket-rows.spec.ts`: two lines of one name and two categories are two rows. With a third
   line of no category there are three rows. Two lines of one name, one with a category and
   one with none, are two rows. (Changed on 2026-12-22 with D2.)
4. `basket-line-keys` and `groupEntries` answer the same key for the same lines (one test that
   feeds both).
5. Dropped on 2026-12-22. No line can split or join the rows of the others.

Core integration (real Postgres):

6. `basket-read`: the three cases of test 3 over two lists of two zones, with `categoryId` on
   the row and on each entry.
7. `basket-changes` and the marks: a quantity change on one of two rows of one name marks that
   row only. With a line with a category on one list and a line with none on the other, the
   first one deleted is drawn as a removed row of its own, and the row of the second one has no
   mark.
8. `basket-buy-for-list` (changed on 2026-12-22 with D2): a row with a category is bought on
   the line of its category. A row with a category, for a list that has the name with none or
   under another category, and a row with none, for a list that has the name under a category
   only, each succeed on a new line with the row's own category. The line that was there keeps
   its category, its version and its amount. A `lineId` of such a line answers 409 `conflict`.
9. `line-add-typed-name`: two lines with no product of one name on one list. An add of the
   name with `askIfAmbiguous` answers the question with both, each with its `categoryId`. An
   add that states one of the categories raises that line. An add that states a third category
   creates a third line. An add that states a category where the line stores none sets it on
   that line. `newLine: true` answers the question with no new line on offer.
10. A category edit on a line (backend `0297`) makes the next basket read split or join the
    rows.

Gateway:

11. `basket-read-answer.spec.ts`: `categories` names each category of the rows once, leaves
    out an unknown id, is empty with the catalog down, and is present on a guest's read. Record
    the answer again if the recorded file changes. A row whose category left the tree keeps its
    `categoryId`, stays apart from the others of its name and has no name in `categories`, and
    the check of a write refuses that id.
12. `line-add-choice.http.spec.ts`: the choice carries `categoryId`.
13. `openapi-document.spec.ts` and `wire-types.spec.ts` pass after the regeneration.

Catalog:

14. `root-ids.spec.ts` compares the root ids of the category tree with a list written in the
    spec. It fails with the rule of `0297` D6 when a root id leaves the tree, and asks for the
    new id in the list when a root joins it.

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

All taken when this plan was written, on the owner's "take sensible defaults", and argued with
him on 2026-12-20 and 2026-12-21.

- **D1. The category is part of what a row with no product is.** A wrong merge (two different
  things in one row) buys the wrong thing. A wrong split (one thing in two rows) costs one more
  row, and each row keeps its own amount and lists, so the total bought is right.
- **D2. A line with no category is its own row.** The owner changed this on 2026-12-22: "I
  agree with you, the two lines aren't the same and shouldn't be merged." The plan first said
  that such a line joins the only category of its name. "Leche" with nothing set beside "Leche"
  under dairy is now two rows, and they stay two until a person sets the category. A row thus
  never depends on a line of another household. A buy of one row never lands on a line of the
  other, and nothing writes a category that nobody chose. The app does not offer to join them:
  that was not asked for.
- **D3. Dropped on 2026-12-22 with the first D2.** Nothing is collected over the lines of a
  name.
- **D4. The add asks about one list.** When the two rows of a name sit on different lists, an
  add from the basket to a list that holds one of them raises that one, and an add to a list
  that holds neither creates a line with no category, which is a row of its own. Asking across
  lists would need the client to ask from the rows it holds. That is left for a later plan.
- **D5. The names of the categories ride on the read** (target 9). A guest cannot load the
  tree, and an account loads it only while it groups by category. A row must be able to say
  its category in every grouping.
- **D6. A category the catalog no longer has still separates rows.** The id is stored and the
  key uses it. The client draws such a row under "No category".
- **D7. `addMany` does not learn to ask.** It has no answer shape for a question.
- **D8. A row that loses a line to another row is marked.** The owner changed this on 2026-12-23.
  An edit of a category moves a line from one row to another, as a rename does (`0297` D9). The
  row it left is marked when it still exists, and the row it went to is marked as before.
  - The mark is `CHANGED`. A delete of the line gives the same row `CHANGED`, for the same
    reason: one of its entries went and its amount fell. Nothing asked for another kind.
  - When the row it left no longer exists, nothing is drawn for it. A delete draws a removed row
    only for a line that is not covered, and this line is covered in its new row.
  - An edit of a category follows the rule of a rename for a line outside the basket: it marks
    nothing when the line was in the basket neither before nor after it and is not covered now.
  - **An edit of a category counts as one whatever else it moved** (2026-12-23, after a review).
    The same write can change the amount, the unit or the approval, and the change then has the
    name of that. The two rules ask if the category moved, and not what the change is called.
  - **A merge follows the same rule for both of its lines**, as `0297` D9 states. The row the
    absorbed line stood in is marked, and so is the row that the line that stays left. Each row is
    found with the category its line stored.
  - **A merge that gives the line that stays a category marks the row it left** (the owner changed
    this on 2026-12-23: "Is it better to have a new column or a new history entry ? This should be
    done either way, with the best approach"). "Leche" under dairy at zero, merged by id into a
    "Milk" with no category, moves that "Milk" to the row of "Milk" under dairy. Both rows of "Milk"
    are marked, and the merge counts. The planner chose the columns of `0297` D9 and not a second
    history entry, for the reason given there.
  - **It marks nothing when the line that stays did not move**: it had a category of its own, or it
    held a product before the merge, and the line that went was at zero.
  - **A line that stays and gets its first product from the merge did move** (2026-12-23, after a
    third review, whose findings are read as inside the owner's "This should be done either way,
    with the best approach"). It left the row of its name and its category for the row of the
    product, and both are marked when they exist (`0297` D9).
  - **A merge that took the line that stays to zero counts only when the row it left is still
    there** (2026-12-23, after the same review). The same name under another category is not that
    row.

## 3. Questions for the owner

1. D4: when you add "Sopa" from the shopping list and both rows are on other lists than the
   one you pick, the new line has no category and becomes a third row under "No category".
   Should the app ask which of the two you mean first?
2. Target 16: with two lines of one name and no product on one list, "A new line" is not
   offered from the question. Should a third line of that name be possible from there?

## What the build decided

- **The key reads the stored category and nothing else** (the owner changed this on 2026-12-22). `effectiveCategories` is gone from `line-dedup.ts`, and `BasketLineKeys` has one `add` for the covered lines and the ones that left. The category of a row is the stored one of its lines, which is the same for all of them by the key.
- **A removed row carries the category its line stored.** With a line under dairy on one list and one with no category on another, the first one deleted is its own removed row, and the row of the second one says nothing: it lost nothing.
- **A finished trip draws each frozen line by the category it stores**, deleted or not. A deletion after the trip changes no row and no count.
- **A buy for another list never writes a category** (the owner changed this on 2026-12-22). The first build and its review fix let a row take a line with no category, and then stored the row's category on it. Both are gone. The buy takes the line of the row's own category or makes one.
- **A list that holds the name only in another category takes the buy on a new line**, in both directions: a row with none beside a line under dairy, and a row under dairy beside a line with none. `GET :id/rows/:rowKey/lists` names such a list with the three line fields null.
- **A line of another category does not block a list in any unit.** It is another thing, so its unit says nothing about the row. A line of the row's own category in another unit still blocks it, and so does a line of the name with a product.
- **An undo of such a buy leaves the made line on its list at zero** (tested on 2026-12-22, in the three directions). The basket draws what it drew before the buy, the line of the other category keeps its category, version and amount, and the next buy uses the made line again. An undo has never deleted a line.
- **A rename of a row merges only within one category** (the owner changed this on 2026-12-22). "Sopas" with no category, renamed to "Sopa" beside a "Sopa" under dairy on the same list, asks nothing and leaves two lines and two rows. The rule is D7 of plan `0297` and its code is `renameMeets` in `line.service.ts`, so `basket-row-rename.service.ts` changed only its comment. A line with a product that holds the name is still met by its name alone.
- **A buy that names a line of another category answers 409 `conflict`**, at zero or drawn, and also for a line with none against a row with one. The code answered 404 for a line that stores another category and 409 for one drawn in another row, and this plan said 409. A 404 says that the line is gone, and here the client only read an older answer, so it reads again. Every other `lineId` that is not the row's keeps its 404, and an entry of the row keeps `basket_line_already_in_row`.
- **The change of the add of 2026-12-22 was withdrawn the same day.** With the new D2, the build also changed what an add meets: an add that states a category, one of a batch included, made a new line where the list held the name with no category. The owner ruled against it: "the user just wants to add units most of the time to the line that already exists. Do NOT create a new line if there is already one in the list, even if it has a category assigned." The add meets again what it met before that change, as targets 13 to 19 say. The rows and the buy for another list keep the new D2. The question that an add asks is being redesigned in a mock, and nothing of it is built until the owner approves it.
- **An add that states a category goes by that category** (target 14). It ignores the product lines of the name, and asks only when two or more lines of the name store that category (or, with none of those, when two or more store none). Where every line of the name stores another category, the add still creates a second line, as it did before 2026-12-22. That case is open until the redesign.
- **The add sets its category on a line that stores none.** The person who adds states it, so it is not a category borrowed from another line, which D2 forbids. It is an edit of that line and not a new outcome: the answer stays `ALREADY_ON_LIST` (or `RAISED`), the version rises, an approval is kept, `line.updated` goes out and no change row is written. The line moves to the row of that category in every basket that draws it.
- **`newLineOffered: boolean` in the details of `line_add_needs_choice` says if a new line is on offer** (target 16). It is false when two or more of the lines the add meets hold no product, and false for an add with a product or a group. It is true with one line with no product, and that answer still meets that line.
- **An `intoLineId` answer must name one of the lines the add itself matches.** An answer that also states a category is thus checked against the lines of that category.
- **`addMany` ignores the category of an item that meets a line**, as `0297` says (target 19, D7). It meets the first line of the name whatever that line stores, because it has no way to ask. An item with a category can thus meet a line of another one.
- **`categories` is also on the two rows alone routes**, because a client that reads only the rows needs the names too. The gateway asks the catalog only when a row has a category.
- **`categories[].name` is one string in the language of the request**, in another language when that one is missing. The category tree route answers every language, so the two shapes differ.
- **An add or a buy looks at the category again after it locks the line** (2026-12-22). An edit of a category takes the lock of the line and not of the list, so a match can store another category by then. For an add that states a category such a line is no match: `intoLineId` answers 404, an answer over several lines leaves it out, and with no match left a line is created. A buy for another list answers 409 `conflict`.
- **The gateway writes a `categoryId` in lower case** (2026-12-22). A UUID in upper case is valid, and core compares ids as text, so the three DTO fields lower it before the check and before core.
- **The gateway keeps the names of the categories for 30 seconds, in process** (2026-12-22). The tree costs catalog a count over every product, and its answer is the same for every reader and every language. A read that fails is not kept. The check of a written category reads the tree each time.
- **A category that left the tree stays on its line until a plan moves it** (2026-12-22, `0297` D6). The row keeps the id, is a row of its own and has no name in `categories`. No write can state the id again.
- **The guard on the root ids fails for a root that joins the tree too**, with a message that asks for the id in the list. A root that is not in the list could leave later with nobody told.
- **The patch of `basket.linesChanged` carries no category**: an edit of a category already makes the covering baskets read again.
- **Two specs of other plans changed**: `settlement-applied.migration.integration.spec.ts` adds the column of `0297` to its probe database, because it runs today's read over an older schema, and `basket-patch.integration.spec.ts` lists the field a patch leaves out.
- **A category edit marks the row its line left as `CHANGED`** (the owner changed this on 2026-12-23, D8), the kind a delete gives that row. The key of the old row comes from `categoryIdBefore`, with the name and the unit the line had then. `ADDED` still wins on a row that has both. A line with a product stays in the row of its product.
- **The two rules ask the columns of a change and not its kind** (2026-12-23). A change is a rename or a category edit when it recorded an old name or its two category values differ. An `ADDED`, a `DELETED` and a `MERGED` fill the same columns and are left out. The check is `EDITS_IDENTITY` in `basket-changes.sql.ts`.
- **This plan replaces the rule of `0297` for a category edit of a line that is not covered** (2026-12-23). On the branch of `0297` such an edit never marks and never counts. Here it does when the line was in the basket just before or just after it.
- **A rename is keyed by the category the line stored at the time** (2026-12-23), and a category edit by the name of the time. Both are read from the later changes of the line, as `0297` says.
- **A category edit of a line that left the basket since is counted and marked again** (2026-12-23). `0297` left out every category edit of a line that is not covered now. An edit made while the line was in the basket did take it out of a row, so that row is marked, also when the line was deleted later. The row the line went to is marked too, as after a rename. A line at zero or rejected at the time of the edit still marks nothing.
- **An add that sets its category on a line with none still marks no row.** It writes no change row, as decided above, so there is nothing to mark from.
- **A merge moved the line that stays when its name, its unit or its category is another one after it** (2026-12-23, D8), or when the merge gave it its first product. A line that held a product before the merge moved only when its unit changed. The marks, the count and the newest unseen change ask this in one place, `mergeTouchedBasket` in `basket-changes.sql.ts`. Whether the line was in the basket is asked of the amount, the approval and the purchases it had just before the merge.
- **A merge of two lines of one name still counts when the line that went was at zero and nothing moved** (2026-12-23). A newer change could now tell that nothing moved. The rule stays as `0297` has it, because nobody asked to change it.
- **A change of the unit alone marks the new row only.** It moves a line to another row as well, but the owner named the category edit and the rename.

## Known

The reviewer said on 2026-12-23 that the mark rules are not extended further without the owner, because each further case needs a new column or history that is not recorded.

Findings of the reviewer of 2026-12-23. Each one is recorded and not built.

- **A count above zero can have no mark anywhere** (2026-12-23): another person changes the category of the only "Milk" line and the viewer then deletes it, so the count is 1 and no row has the key, and only the changes sheet clears the badge, not a look at the basket. Renames had this before, and category edits have it now.
- **The old name or category of a line is rebuilt wrong after a merge that keeps the line** (2026-12-23): the new name of the line that stays is on no change of its own, so a later look keys an earlier category edit under the new name, and the mark on the row it left disappears before anybody acknowledged it. The merge now records the old name and category (`0297` D9), and this read does not use them yet. An add that fills a category has the same effect until rule 11 of backend `0300` removes that write.
- **The product in the key is the one of today and not the one at the time of the change** (2026-12-23): when a product is attached to a line after a rename, the mark on the row it left disappears (`basket-line-keys.ts`, `keyAs`).
- **A rename made at zero starts to count when the viewer raises the line** (2026-12-23), because the line is covered from then on.
- **A change of the unit alone marks only the new row** (2026-12-23).
- **A line bought to zero more than six hours before an edit does not mark the row it left** (2026-12-23), also in a basket that still draws it.
- **The changes page still says `unseen: true` for a change that the marks leave out** (2026-12-23).
- **A chain of merges loses the row that the first line left** (2026-12-23). The line that stayed in the first merge is gone after the second, so `foldMarks` skips the first change, and the count still has it.
- **`BOUGHT` less `BUY_REVERTED` counts changes and not purchases that stand** (2026-12-23). A buy taken back in part reads as not in the basket, and two buys taken back by one revert read as in it. A buy of a line already at zero writes no change, and a purchase that came from an earlier merge has its change on another line. All four matter only when the line that went was at zero.
- **A line that stays at zero, whose recent purchase came from an earlier merge, reads as outside the basket** (2026-12-23). Its `BOUGHT` changes name the line that the earlier merge took away. The line that goes has the same limit.

Found while the fixes of 2026-12-23 were built, also not built:

- **A rename or a category edit of a line that a later merge took away marks no row it left** (2026-12-23), because the line is gone and nothing says if it held a product.
- **A merge into a line with a product does not mark the row that the line that went left** (2026-12-23), for the reason `0297` gives.
- **A merge that makes a line with a product count as another product marks no row it left** (2026-12-23). The line can take the favourite or a purchase of the line that went. The merge records that it held a product, and not which one. A line with no product that takes such a purchase is not marked either.
- **An edit of the products after a merge can remove the mark of the row the line left** (2026-12-23). The edit writes all products again with a new time, so nothing says that the merge gave the first one. A new name, category or unit from the merge is still seen.
- **A merge that takes the only line of a row to zero can count with no mark** (2026-12-23), when the renamed line is the one that goes: "Leche" 2 is renamed to "Milk" with the amount zero, and a "Milk" at zero stays. The line that went was in the basket, so the merge counts, and no removed row is drawn for a merge.
- **An approved line at zero that is merged into a pending line approves it, and the row says nothing** (2026-12-23), because the merge added no unit.
