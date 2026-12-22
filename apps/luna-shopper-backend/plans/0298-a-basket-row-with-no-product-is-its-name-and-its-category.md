> **PR:** [#1242](https://github.com/IchirokuXVI/nx-portfolio/pull/1242)

# 0298: a basket row with no product is its name and its category

> Asked for by the owner on 2026-12-20: "On the basket list, two lines with same name and
> different category will be displayed separately." His example: "Sopa" for the cooked dish and
> "Sopa" for the ingredient, on lists of different groups, where neither author can know of the
> other line.
>
> On 2026-12-22 he asked for the plans to be built unattended and said "take sensible defaults".
> Every decision in section 2 is such a default. He can reverse each one.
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
line with no category joins the one category its name has in that basket. The read answers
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

**The category a line counts as**

1. One pure function, for example `effectiveCategories(lines)`, takes the covered lines of a
   basket that are not deleted and answers the category each line with no product counts as.
   For each normalized name, over every unit: collect the distinct stored categories that are
   not null. A line with a stored category counts as it. A line with none counts as the one
   category of its name when exactly one was collected, and as none otherwise. (Amended on
   2026-12-22 for the deleted lines of a finished trip: see "What the build decided".)
2. A line with a product has no category here, whatever it stores.

**The key**

3. `rowKeyOf` takes the category a line counts as. A row with no product and no category keeps
   today's key, `text:<name>:<UNIT>`. With a category the key is
   `text:<name>:<UNIT>:<categoryId>`. A product row's key does not change.
4. `BasketLineKeys` and `groupEntries` both key through the function of target 1. A line that
   left the basket (`keyDeparted`) is keyed by its own stored category, with the collection of
   target 1 made from the covered lines only, so a deleted line never changes how the others
   group.
5. Every place the context lists follows the new key: a row is alone, is renamed, is marked,
   is changed and is bought by its own key and never by its name alone. Read each one and say
   in the PR what it became.
6. The learned walk order stays keyed by name. Two rows of one name share one learned place.
   That is accepted.

**The read**

7. `BasketRowEntryView` gains `categoryId: string | null`, the stored value of that line.
8. `BasketRowView` gains `categoryId: string | null`, the category the row counts as. It is
   null for a product row.
9. `BasketView` gains `categories: { id: string; name: string }[]`: one entry for each distinct
   `categoryId` of its rows, with the name in the language of the request as the category tree
   route gives it. The gateway fills it in `compose`. An id the catalog does not know is left
   out. With the catalog down the list is empty and the read still answers. A guest's read
   carries it as an account's does.
10. A finished trip reads today's category of each line, as it reads today's name.

**Buying for another list (plan `0280`)**

11. A list can take a row with no product when it holds a line with no product of that name
    and unit whose stored category is empty or equals the row's.
12. A line that a buy for another list creates stores the row's category.

**The add**

13. The free text branch of `matchesOfAdd` collects **every** line with no product of the name,
    not the first one.
14. An add that states a `categoryId` meets the line with no product of that name and that
    category. With none, it meets one whose category is empty and sets the category on it.
    With none of those it creates a line, also when other lines of the name exist.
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
- The rule that a rename onto a taken name asks to merge (`line_merge_required`). It stays by
  name.
- The back office.

### Constraints

- One function decides the category a line counts as. Do not write the rule twice.
- The collection reads covered lines only. A deleted line, a line of a list the basket does
  not cover and a line with a product never count. (Amended on 2026-12-22 for the deleted
  lines of a finished trip: see "What the build decided".)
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

1. The function of target 1: one category for a name gives it to the lines with none. Two
   categories leave a line with none at none. A product line never counts and never receives.
   Units do not separate the collection.
2. `line-dedup.spec.ts`: the key with no category is unchanged. The key with a category has
   the fourth part. A product key ignores a category.
3. `basket-rows.spec.ts`: two lines of one name and two categories are two rows. With a third
   line of no category there are three rows. Two lines of one name, one with a category and
   one with none, are one row whose `categoryId` is that category.
4. `basket-line-keys` and `groupEntries` answer the same key for the same lines (one test that
   feeds both).
5. A deleted line with another category does not split the rows that remain. (Replaced on
   2026-12-22: see "What the build decided".)

Core integration (real Postgres):

6. `basket-read`: the three cases of test 3 over two lists of two zones, with `categoryId` on
   the row and on each entry.
7. `basket-changes` and the marks: a quantity change on one of two rows of one name marks that
   row only.
8. `basket-buy-for-list`: a row with a category is bought for a list that has the name with no
   category (it fits), for one that has the name under another category (it does not fit), and
   for one with no such line (the created line stores the category).
9. `line-add-typed-name`: two lines with no product of one name on one list. An add of the
   name with `askIfAmbiguous` answers the question with both, each with its `categoryId`. An
   add that states one of the categories raises that line. An add that states a third category
   creates a third line. `newLine: true` answers the question with no new line on offer.
10. A category edit on a line (backend `0297`) makes the next basket read split or join the
    rows.

Gateway:

11. `basket-read-answer.spec.ts`: `categories` names each category of the rows once, leaves
    out an unknown id, is empty with the catalog down, and is present on a guest's read. Record
    the answer again if the recorded file changes.
12. `line-add-choice.http.spec.ts`: the choice carries `categoryId`.
13. `openapi-document.spec.ts` and `wire-types.spec.ts` pass after the regeneration.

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
- **D2. A line with no category joins the only category of its name, and stays alone when
  there are two.** "Leche" with nothing set beside "Leche" under dairy is almost surely one
  thing. Beside two categories nothing says which one it is, and a guess is the wrong merge
  again.
- **D3. The collection runs over every unit of a name.** A unit already separates rows. The
  category of a name is the same thing in pieces and in grams.
- **D4. The add asks about one list.** When the two rows of a name sit on different lists, an
  add from the basket to a list that holds one of them raises that one, and an add to a list
  that holds neither creates a line with no category, which target 1 then places. Asking across
  lists would need the client to ask from the rows it holds. That is left for a later plan.
- **D5. The names of the categories ride on the read** (target 9). A guest cannot load the
  tree, and an account loads it only while it groups by category. A row must be able to say
  its category in every grouping.
- **D6. A category the catalog no longer has still separates rows.** The id is stored and the
  key uses it. The client draws such a row under "No category".
- **D7. `addMany` does not learn to ask.** It has no answer shape for a question.

## 3. Questions for the owner

1. D4: when you add "Sopa" from the shopping list and both rows are on other lists than the
   one you pick, the new line has no category and becomes a third row under "No category".
   Should the app ask which of the two you mean first?
2. Target 16: with two lines of one name and no product on one list, "A new line" is not
   offered from the question. Should a third line of that name be possible from there?

## What the build decided

- **An add that states a category goes by that category alone** (target 14). It ignores the product lines of the name, and asks only when two or more lines of the name store that category (or, with none of those, when two or more store none). Where a line stores another category, the add now creates a second line. The test of `0297` that said such an add leaves the met line alone was changed for both cases: a line with no category takes the stated one, and a line with another category is no longer met.
- **Setting the category on a met line is an edit of that line and not a new outcome.** The answer stays `ALREADY_ON_LIST` (or `RAISED`), the version rises, an approval is kept, `line.updated` goes out and no change row is written.
- **`newLineOffered: boolean` in the details of `line_add_needs_choice` says if a new line is on offer** (target 16). It is false when two or more lines of the name hold no product, and false for an add with a product or a group. It is true with one line with no product, as before, and that answer still meets that line.
- **An `intoLineId` answer must name one of the lines the add itself matches.** An answer that also states a category is thus checked against the lines of that category.
- **`addMany` ignores the category of an item that meets a line**, as `0297` says (target 19).
- **A deleted line of a finished trip still gives its category** (amended on 2026-12-22, after the review of the PR). Target 1, the second constraint and test 5 said that a deleted line never counts, and the first build did that. A deletion after a trip then changed the rows and the counts of that trip: three rows became two, or one became two. A finished trip now collects over every line it froze, deleted or not. An open basket is not affected, because it never covers a deleted line. A line that left an open basket still gives nothing (target 4).
- **`categories` is also on the two rows alone routes**, because a client that reads only the rows needs the names too. The gateway asks the catalog only when a row has a category.
- **`categories[].name` is one string in the language of the request**, in another language when that one is missing. The category tree route answers every language, so the two shapes differ.
- **A list that holds both a line of the row's category and one with none takes the first** (target 11). A line that another row of the basket draws is left out of the lists of a row, and a buy that names it answers 409 `conflict`.
- **A buy on a line with no category sets one on it only when the line would leave the row without it** (amended on 2026-12-22, after the review of the PR; the first build never set one). Beside one category of the name the line joins the row and keeps none. Beside two it counts as none, so the purchase showed as a third row and the row that was bought showed nothing. The buy then stores the row's category on the line, in the same save that raises its version, and the covering baskets read again. The next buy on that line is a settle, as for any entry.
- **An add or a buy looks at the category again after it locks the line** (2026-12-22). An edit of a category takes the lock of the line and not of the list, so a match can store another category by then. For an add that states a category such a line is no match: `intoLineId` answers 404, an answer over several lines leaves it out, and with no match left a line is created. A buy for another list answers 409 `conflict`.
- **The gateway writes a `categoryId` in lower case** (2026-12-22). A UUID in upper case is valid, and core compares ids as text, so the three DTO fields lower it before the check and before core.
- **The gateway keeps the names of the categories for 30 seconds, in process** (2026-12-22). The tree costs catalog a count over every product, and its answer is the same for every reader and every language. A read that fails is not kept. The check of a written category reads the tree each time.
- **A buy for another list of a row with no product reads the covered lines one more time**, to know what the row counts as.
- **A removed row carries the category it counted as.** The patch of `basket.linesChanged` carries none: an edit of a category already makes the covering baskets read again.
- **Two specs of other plans changed**: `settlement-applied.migration.integration.spec.ts` adds the column of `0297` to its probe database, because it runs today's read over an older schema, and `basket-patch.integration.spec.ts` lists the field a patch leaves out.
