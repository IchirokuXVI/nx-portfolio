> **PR:** [#1241](https://github.com/IchirokuXVI/nx-portfolio/pull/1241)

# 0225: a line with no product has a category

> Asked for by the owner on 2026-12-20: "A line will have a category from the catalog, this is
> mostly for free text lines which currently don't have a category. The user will have to set it
> manually (the assistant might be able to do so in the future)."
>
> On 2026-12-22 he asked for the plans to be built unattended and said "take sensible defaults".
> Every decision in section 2 is such a default. He can reverse each one. **No mock was drawn
> for the screen of this plan.** It copies the supermarket row and the supermarket sheet of the
> line page, which exist and are his.
>
> **The owner changed target 8, D1 and D4 on 2026-12-22**, after he read the build. Each one
> says so where it stands. Section 4 holds the half of D4 that has no mock and is not built.
> **The owner changed target 11 and D5 on 2026-12-23**, and both say so too.
>
> Backend `0297` is the server half: a line carries `categoryId`, the id of a root category or
> null, and the add routes and `PATCH /v1/lines/:id` take it. Build `0297` first. Velista `0226`
> draws the category on the shopping list.
>
> Every code fact below was read on `dev` at `ac42dc848`.
>
> Prerequisite reading: backend `0297`, velista `0138` (the headings are root categories),
> `0221` targets 13 to 17 (the line sheet offers to merge lines of one name), and the section
> "Sheets are addressed under a `sheet` segment" of `CLAUDE.md`.

## Brief for the agent

Read the section "Angular conventions" of `CLAUDE.md` before you write code. Load the
`design-taste-frontend` and `antislop` skills (with `antislop-ui`) before you touch a template.

### Objective

A person who may write a list opens a line with no product, sees its category, and changes it
with one press in a sheet of the root categories.

### Context

- `Line` is in `libs/velista/models/src/lib/domain.ts` (the `named` flag is at `:244` and
  `:377`), and the requests are in `requests.ts` (`:139`, `:162`, `:196`).
- The line data access: `line-service.ts`, `line-api.ts` (`:211` to `:262`), `line-store.ts`
  (`:721`, `:889`, `:2450`, `:2487`, `:2518`), `line-memory.ts` (`:455`, `:578`) and
  `static-line-data.ts` (`:240`) under `libs/velista/data-access/src/lib/lines`. The mapper is
  `mapping/mappers.ts` (`:407`, `:456`). The testing doubles are in `store-doubles.ts`
  (`:1223`, `:1311`, `:1401`). Every place `named` or `preferredSupermarketId` passes is a
  place this field passes.
- The line page (`libs/velista/feature-lists/src/lib/line-page/line-page.html`) has a list of
  settings rows (`<ul class="rows">`, `:232`): supermarket (`:236` to `:250`), history, comments.
- The supermarket row opens `line-supermarket-sheet.ts`, which calls `updateLine` with one
  field. Its route is `path: 'supermarket'` under `zones/:zoneId/lists/:listId/lines/:lineId`
  in `libs/velista/feature-shell/src/lib/routes.ts` (about `:1044`), declared with `sheet()`.
- `CategoryStore` (`libs/velista/data-access/src/lib/catalog/category-store.ts:41`) has
  `ensure`, `roots`, `byId`, `loaded` and `state`. The category picker of plan `0119`
  (`categories-page`) is a pair of pages that end in the catalog. It cannot answer one root,
  so this plan does not use it.
- The category tree route needs a session. A guest holds one, so a guest reads the tree. (This
  plan first said that a guest cannot, which was wrong.)
- `linesWithSameName` (`libs/velista/models/src/lib/line-same-name.ts`) finds the lines the
  line sheet offers to merge ("Juntar"). It leaves out rejected lines and lines of another
  unit.
- `LineMemory` copies core's `lineIdentities` (`line-memory.ts:1384`).

### Target state

1. **`Line` gains `categoryId: string | null`.** The mapper reads it from `unknown`: a string
   is kept, anything else is null, and the line is never dropped for it.
2. **The add requests and the update request take an optional `categoryId`**, with the meaning
   of backend `0297`: on an update, absent changes nothing and null clears.
3. **`LineApi`, `LineStore` and `LineMemory` carry it**, and the line service shared spec
   states it for both implementations: set, clear, kept when not stated, kept when a product is
   added.
4. **The line page shows a "Category" row** in its settings rows, right after the supermarket
   row, **only for a line with no product**. Its value is the name of the root, or "No
   category". It copies the supermarket row's markup, classes and chevron exactly.
5. **A person who may not edit the line sees the row as text**, with no chevron and no press,
   by the same gate the supermarket row uses.
6. **A press opens a sheet at `…/lines/:lineId/sheet/category`**, declared with `sheet()` and
   opened with `sheetSegments()`. It copies `line-supermarket-sheet`: a title, then one row for
   "No category" and one for each root in the tree's order. The row of the current value is
   marked the way the supermarket sheet marks its choice. A press on a row saves that value
   through `updateLine` with the one field and closes the sheet. A press on the current value
   closes with no write. Cancel, the scrim and Escape go through `SheetNavigation.dismiss` with
   the line page as the fallback.
7. **The sheet shows the tree's states.** While the roots load it shows the loading state the
   supermarket sheet shows. When they cannot be read it says so with a retry and offers no
   rows.
8. **A guest who may write the list sets the category as a member does** (the owner changed
   this on 2026-12-22: "Why wouldn't a guest be able to read the category tree ? Fix it"). The
   row opens for a guest with write access, and it is text for a guest who may only read. No
   screen asks whether the reader is a guest. Before, the row was text for every guest.
9. **A category whose id the tree does not hold is shown as "Unknown category"**, and the sheet
   marks no row (the owner ruled this on 2026-12-22; this target first said "No category"). "No
   category" is for a line that stores none. The claim needs a tree that was read. While it
   loads, or when it cannot be read, the row shows no value.
10. **A failed save puts the old value back** and says so with the page's existing failure
    notice.
11. **"Juntar" is offered exactly for the lines that a rename to this name would meet** (the
    owner changed this on 2026-12-23). `linesWithSameName` asks `renameMeets`, the copy of the
    rename rule of backend `0297`, D7. Two lines with no product must store the same category,
    and none on both is the same. A line with none and a line with one are not offered to each
    other. With a product or a product group on either side the name decides alone. The unit
    rule of velista `0221` stays. (This target first left out only two lines whose categories
    were both set and differed, and offered a line with no category against any line of its
    name.)
12. **The strings are keys** in `libs/velista/ui/assets/i18n/en.json` and `es.json`: the row's
    label, "No category" for the line (do not reuse `basket.group.noCategory`, which belongs to
    a heading), the sheet's title, and the tree's failure text.
13. **The line sheet that opens from a list row shows the category too** (the owner changed this
    on 2026-12-22). A row under the amount, for a line with no product and a reader who may
    write the list, and for nobody else. A press opens the same category sheet over the list
    page, at `…/lists/:listId/sheet/lines/:lineId/category`. The sheet saves on a press, and
    back from it is the line sheet.
14. **The category sheet refuses for itself.** Its URL can be opened with no row pressed. It
    closes onto the page it covers for a line with a product and for a reader who may not write
    the list, by the one condition the two rows use (`canSetLineCategory`).
15. **The changes sheet of the shopping list says who moved a category, from what and to what**
    (the owner changed this on 2026-12-22, with backend `0297` D3). `BasketChangeKind` gains
    `CATEGORY_CHANGED`, and a change carries `categoryIdBefore` and `categoryIdAfter`, read from
    `unknown`. The sentence is “Soup” changed category from “Dairy” to “Pantry”, with "No
    category" for a side that had none.

### Scope

In: `libs/velista/models` (`domain.ts`, `requests.ts`, `line-same-name.ts`),
`libs/velista/data-access` (the line files, the mapper, the doubles), `libs/velista/feature-lists`
(the line page and the new sheet), `libs/velista/feature-shell` (`routes.ts` and its spec), the
i18n files, their specs, and one e2e test.

Out:

- The shopping list (basket). That is velista `0226`.
- The list page's own category view (`compose-list-view.ts`, `lineCategories`). It filters by
  the leaf categories of a line's products, and a line with no product stays under "No
  category" there. See question 2.
- A suggested category, and the assistant setting one.
- Setting a category when a line is added, which is now section 4: agreed, drafted, and not
  built.

### Constraints

- The value shown comes from `CategoryStore`. Do not copy category names into the line.
- Do not inline an `<svg>`. Use the icons of `libs/velista/ui/src/lib/icons/icons.ts`.
- No raw colour and no px length in a component stylesheet (`token-hygiene.spec.ts`).
- Do not use `@angular/core/rxjs-interop` in a service.
- Dates and numbers through `Intl`.

### Action boundaries

Build this plan only, on top of backend `0297`. Open the PR against `dev` and do not merge it.
Stop and report if the supermarket sheet turns out to be a poor model (for example it depends
on a shop picker this sheet has no use for): say what you copied in its place.

### Progress evidence

Report the tests of section 1 by name with their result, and the browser walk with a screenshot
of the row and of the sheet at 390 wide, Day and Night.

## 1. Verification

Unit tests, each of which fails on today's code or guards a trap above:

1. Mapper: `categoryId` is read. A number and a missing value map to null and keep the line.
2. Line service shared spec, for `LineMemory` and `LineApi`: set, clear, not stated, and kept
   through a product add.
3. `LineApi` sends `categoryId: null` on a clear and no key at all when the value is not
   stated.
4. Store: an optimistic set shows at once, and a failed write puts the old value back.
5. `linesWithSameName` (the owner changed this on 2026-12-23): two equal categories are
   offered, and so are two lines with none. Two different ones are left out, and so are one set
   and one empty. A product or a group on one side offers by the name alone. Another unit is
   left out in every case.
6. Line page: the row is drawn for a line with no product and not for one with a product. A
   reader gets text with no button. An id that the tree does not hold reads "Unknown category",
   and only once the tree is read.
7. Sheet: the rows are "No category" then the roots in order. The current one is marked. A
   press writes one field and dismisses. A press on the current one writes nothing. The
   failure state offers no rows.
8. `routes.spec.ts`: the new route is under the `sheet` marker and carries the fall guard.

The e2e test (`apps/velista-luna-e2e`): add a line by name, open its page, set a category,
reload, the row shows it. Clear it, reload, the row says "No category".

The browser walk, on a slot at 390 by 844:

1. Open a line with no product. The Category row says "No category".
2. Press it. The sheet lists the roots. Press one. The sheet closes and the row names it.
3. Reload the line page. The row still names it.
4. Open the sheet from a reload of its own URL. Cancel goes to the line page.
5. Add a product to the line. The Category row is gone. Remove the product. It is back with
   the value.
6. As a second account with no write on the list, open the line. The row is text.

Run `npx nx test velista/models`, `npx nx test velista/data-access`,
`npx nx test velista/feature-lists`, `npx nx test velista/feature-shell`, the lint of the
touched projects, and `npx nx build velista`, because only the build type checks the app.

## 2. Decisions

All taken when this plan was written, on the owner's "take sensible defaults".

- **D1. The category is set on the line page, in a sheet of its own.** It is one more setting
  of a line, beside the supermarket, and that row and that sheet already exist to copy.
  **The owner changed this on 2026-12-22**: the line sheet that opens from a list row offers it
  too (target 13). The line page keeps its row.
- **D2. A new small sheet, not the category picker of `0119`.** That picker is two pages that
  end in the catalog, and it picks a leaf. This one picks a root with one press.
- **D3. The row is hidden for a line with a product.** The product decides the heading there
  (backend `0297`, D4), so a control would change nothing a person can see.
- **D4. An add sends no category.** A person types a name and presses plus. A question at that
  moment slows every add for the few lines that need it.
  **The owner changed this on 2026-12-22**: when the typed name is already on the list, the
  add question offers the category, so a second "Sopa" in another category can be made at add
  time. An add of a name the list does not hold still asks nothing. No mock shows that
  question with a category, so section 4 drafts it and nothing of it is built.
- **D5. "Juntar" follows the rename rule** (target 11; the owner changed this on 2026-12-23).
  The category is what says two lines are different things, and a merge would undo it. One line
  with a category and one with none are different things as well, as they are for a rename. The
  first form of this decision skipped only lines of two different categories.

## 3. Questions for the owner

1. Should the line sheet that opens from a list row (the one that saves by itself) also show
   the category? **Answered on 2026-12-22: yes** (target 13).
2. Should the list page's category view put a line with no product under its root? Today that
   view filters by the leaf of a line's products.
3. Should the app suggest a category from the name (what was last chosen for that name in the
   group, or what the catalog search finds)? The plan sets it by hand only, as you said.

## 4. Draft: the category in the add question (not built)

> The owner asked for this on 2026-12-22 (the change to D4). **Nothing of this section is
> built.** No board under `apps/velista/plans/mocks` shows the add question with a category. The
> boards of `duplicate-line` (`ManyChoose`, `BasketAsk`) draw the question with a row for each
> line and "A new line". The boards of `split-rows` draw rows that exist already. It needs a mock
> first. The backend half exists: backend `0298` builds it.

What it must do: a person types "Sopa" on a list that holds "Sopa" with no product. The app
offers a second "Sopa" in another category, and the add that follows sends `categoryId`.

What the code does today, for velista on this branch and for the server on the branch of backend
`0298`:

- **The add contract takes `categoryId`.** `AddLineRequest` and `AddLinesItem` in
  `libs/luna-shopper/contracts` carry it, and so do the gateway DTOs of the list's add and of
  the basket's add. `AddLineRequest` of velista has the field. `LineApi.addLineResult`,
  `LineStore.addLine` and `LineMemory` have no way to pass one yet.
- **What the server does with an add that states a category** (backend `0298`, targets 14 to 16).
  A typed add with `categoryId` meets the line of that name with no product that stores that
  category. With none, it meets the one that stores no category, and sets the category on it. It
  creates a line only when every line of the name stores another category. A change of these rules
  was made on 2026-12-22, and the owner withdrew it the same day: "Do NOT create a new line if
  there is already one in the list, even if it has a category assigned." The server on this branch
  carries backend `0297` without `0298`, and finds the line by its name alone.
- **An add with no category meets every line of the name, whatever it stores.** The question comes
  with `newLineOffered: false` when two or more of those lines have no product, also when they are
  in two categories.
- **The add question is being redesigned in a mock.** The questions below wait for it.
- **The question does not open for one line.** Core asks (`line_add_needs_choice`) only when an
  add meets two or more lines. With one "Sopa" on the list an add with no category answers at
  once, and the page shows that line. The case the owner described is that case.

Questions for the owner:

1. **Where does the category sit in the question?** Three ways: "A new line" opens the category
   list in the same popover, "A new line in another category" is a row of its own, or the
   question shows the category as a value that a press changes.
2. **When does the question open?** Today one line of that name asks nothing. Must every repeat
   of a typed name now ask, also when the person only typed something that is on the list
   already? That adds a press to a common act.
3. **What is the default?** No category, or no default at all, so that a person must pick one to
   make a second line. With no category stated, the server meets the "Sopa" that is there. With
   one stated, it sets that category on a "Sopa" that has none, and makes no second line.
4. **What happens when the catalog cannot be read?** The tree does not load, and the gateway
   answers 503 to an add that states a category. One answer: the question offers the lines that
   exist and no new line in another category, and says why.
5. **Does the shopping list ask the same question?** Its add uses the same server code and
   passes `categoryId` on (backend `0298`, target 18), so nothing in the server stops it.

One question of the first draft is answered. The rows of the question name the category of each
line: a candidate carries its `categoryId` (backend `0298`, target 17), and velista `0226`
draws it.

## What the build decided

The first two points and the last three changed on 2026-12-22 with the owner's rulings, and the
point about "Juntar" changed again on 2026-12-23. The rest stand.

- **A guest can read the category tree.** The first text of this plan said they cannot.
  `GET /v1/catalog/categories` needs a session and not a registered account, and a guest who
  joined a group holds one: a guest token got 200 on a real stack. The first build still kept
  the row closed for a guest. The owner changed this on 2026-12-22, and target 8 is now that a
  guest with write access sets it.
- **One function decides who may set it**, `canSetLineCategory` in `line-page/line-category.ts`:
  the line has no product, and the reader holds `WRITE` or `MANAGE`. The row of the line page,
  the row of the line sheet and the category sheet all ask it.
- **The category sheet refuses by closing, not with a route guard.** No sheet over the list page
  or the line page has a guard, and `routes.spec.ts` asserts it for the list. The sheet waits
  until the line and the permissions are read, says it is loading meanwhile, and then closes
  with `SheetNavigation.dismiss`. It says no words about it, as the staff guards of a group say
  none. A line that gets a product while the sheet is open closes it too.
- **The row in the line sheet has no mock.** It is the amount's row: the same small label on
  the left, and on the right the value and a chevron. It is not drawn for a reader who may not
  write, where the line page draws text, because it sits among the fields that such a reader
  does not get. It adds no new string.
- **The category waits its turn behind the line sheet's other writes.** The line sheet sends its
  pending name and amount as it makes room for the category sheet, and `LineWriteQueue` (velista
  `0221`) sends one write of a line at a time. The category goes through that queue, so a failed
  name cannot put the old category back.
- **The row of the line sheet does not open while a buy, a unit change or a merge is out.** Each
  of those closes or moves the line sheet when it ends, which would pop the sheet above it.
- **One component, two routes.** The route under the line page carries `overLinePage: true`, as
  the comments sheet does, and the sheet reads it to know its fallback page.
- **The sheet has a footer that the supermarket sheet does not have**, with Cancel and the
  words of a refused save. Target 6 names Cancel and the supermarket sheet has none. That sheet
  also puts its failure under its last row, and here some thirty rows push it off the screen.
  The footer is the slot of `SheetShell` that the comments sheet of the same page uses.
- **The sheet has no body text.** The title asks the question and nothing else needed saying.
- **While the tree is not read, the row of a line that has a category shows no value.** "No
  category" would be false. A line with no category says so at once and reads no tree.
- **A refused save says so in the sheet**, which stays open, as the supermarket sheet does. The
  old value is back in the row and in the marked choice.
- **`LineMemory` keeps an approved line approved on an edit of the category alone**, and gives
  a merged line the survivor's category or else the other line's, as backend `0297` does.
- **The styles of the choice rows moved to `_choice-rows.scss`**, which both sheets use. The
  rules of the supermarket sheet did not change.
- **A save that lands after the sheet is gone closes nothing.** The browser's back button takes
  the category or supermarket sheet away while its save is out. The save still completes, and it
  does not pop the page underneath as well. The same holds while the panel still falls, and a
  second press on a row during the fall does nothing.
- **The category and supermarket sheets keep the focus.** A save disables every row, and "Try
  again" removes its own button, so the focus fell to the page and the sheet heard no Escape and
  no Tab. Both sheets put it on the panel first, with `SheetShell.focusPanel()`.
- **A sheet that closes by itself or by a save gives the focus back to what opened it** (the owner
  ordered this on 2026-12-22). Before, only Escape, the scrim, a drag and a native back press did,
  and after a save the focus was on the page itself. It is fixed one time, in `SheetShell`, for
  every sheet of the app: once the sheet is destroyed, the opener gets the focus when the app is
  still on the page the sheet covered (`OpenSheet.uncoveredItsPage`). That covers a save, the
  refusal of target 14, a replace that goes to the same page and the browser's back button. A
  sheet that leaves to another page moves no focus, and neither does one whose opener is gone,
  as on a dismiss. Focus that the page or the next sheet already took stays where it is.
- **The refusal of the category sheet often has no opener to go back to.** The line got a product
  or the reader lost the right to write, and each of those takes the row button away. The focus is
  then on the page itself, as after a dismiss with no opener.
- **From the category sheet over the list page the focus goes into the line sheet**, which opens
  again and takes it. Closing the line sheet then gives the focus to the row of the list. Before,
  the line sheet that came back did not know its opener.
- **An arrow key only moves the focus in both sheets.** The browser checks a radio as an arrow
  reaches it, and a checked row saves and closes. `ChoiceKeys` (`choice-keys.ts`) moves the focus
  on the arrows, Home and End, and Space or Enter picks. The group is one tab stop: the checked
  row, else the first. `SheetShell` leaves a control with a negative tabindex out of its trap, so
  Tab from the open sheet goes to that row.
- **A spec states the approval rule of `LineMemory`**: a writer who does not decide changes the
  category of an approved line and it stays approved, and a new name makes it pending.
- **Only a `CATEGORY_CHANGED` says a category in the changes sheet.** Every kind carries the two
  ids. An edit that also renamed the line, or moved its amount, keeps the one sentence of its own
  kind, and a new or removed line does not name its category.
- **The changes sheet reads the category tree only when an entry needs a name**, from the same
  `CategoryStore` as the row of the line page. It never waits for it.
- **A category that cannot be named is never "No category".** The line had one, and the tree is not
  read or no longer holds it. With the new one named, the sentence is “Soup” is now in the
  category “Pantry”. Otherwise it is “Soup” changed category.
- **A rename meets only a line of the same category** (the owner changed this on 2026-12-22; the
  rule is backend `0297`, D7). "Sopas" with no category renamed to "Sopa" beside a "Sopa" under
  dairy asks nothing, and two lines stay. One function, `renameMeets` in `line-same-name.ts`,
  copies the rule of core. `LineMemory` asks it, and so does `nameTakenOnList`, which decides
  the `allowSameName` flag of the line sheet. The shared line contract states every row of the
  rule for both implementations. The name sheet of the line page asks only what the server asks,
  so nothing in it changed.
- **"Juntar" follows that rule too** (the owner changed this on 2026-12-23).
  `linesWithSameName` asks `renameMeets`, so after the rename above the line sheet asks nothing
  and offers nothing. The merge by id of the server still compares no category and would accept
  those two lines. The offer hides that merge on purpose, and it never offers one that the
  server refuses for a category. To merge the two, a person first gives both lines the same
  category.
- **A category that left the tree reads "Unknown category"** in the row of the line page and in
  the row of the line sheet (the owner ruled this on 2026-12-22: "The orphan suggestion is fine,
  build it"). One function, `lineCategoryLabel` in `product-category.ts`, tells the cases apart:
  the line stores none, the tree names it, the tree was read and does not hold it, or the tree is
  not read. The last one shows no value, as before. The category sheet still opens with nothing
  selected for such a line. The changes sheet keeps its sentences, which name no category it
  cannot name.
- **`BasketMemory` marks a rename as backend `0297` does** (the owner changed this on 2026-12-23).
  A rename of a line that stands outside the shopping list on both sides of the change marks
  nothing and is not counted. A rename that takes a line out of a row marks that row `CHANGED`
  when it is still there. `getMarks` gives each line the mark of its row. The knob
  `renameOnList` writes the change for specs. The rows of this fake have no category in their key
  on this branch, so a category edit moves no row here. Plan `0226` adds that half.
  `renameOnList` onto the name of another line of the same list merges the two and marks as
  backend `0297` does (2026-12-23): the row of the line that stays and the row that the other line
  left, and nothing for a line that was outside the shopping list and brought no units. This fake
  holds no rejected line, so that half of the rule has no copy here. With both lines at zero and
  the line that stays outside the shopping list, the merge is not counted. The row that the
  renamed line left is marked too when that line is the one that stays, as backend `0297` D9
  does it (the owner asked for this on 2026-12-23). A line that stays and gets its first product
  from the merge left the row of its name, and a merge that takes the line that stays to zero is
  counted only when the row it left is still there (2026-12-23, after a review). This fake has no
  merge by id and no merge that changes the unit, so those cases have no copy here.

## Known defects

- The shared sheet shell can pop the history twice when Escape or the scrim is followed by
  browser back inside the exit animation, when motion is off, and from the Close button of the
  "line is gone" notice after a back. The owner said on 2026-12-23 "Record it as a known
  defect". It is older than this plan and is left alone.
