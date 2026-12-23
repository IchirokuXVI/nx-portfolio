> **PR:** [#1243](https://github.com/IchirokuXVI/nx-portfolio/pull/1243)

# 0226: a shopping list row that shares its name shows its category

> Asked for by the owner on 2026-12-20: "On the basket list, two lines with same name and
> different category will be displayed separately. In this case, the category will be displayed
> in the line too."
>
> On 2026-12-21 he chose the row from the mock: the row's own category ("D") with a mark that
> opens the other lines ("C"). "Show the category when more than one line has the same name,
> and also an icon next to the category to check the other lines without having to search for
> them." Then: "the icon will be a sort of warning", and "the popover has to come from the
> correct place, which would be the icon or the line category, not the line container".
>
> On 2026-12-22 he asked for the plans to be built unattended and said "take sensible defaults".
> He had not yet chosen among the lettered options of round 3 of the mock. Section 2 takes the
> ones the mock recommends, and he can reverse each one.
>
> Mock: `apps/velista/plans/mocks/split-rows/`, published at
> https://claude.ai/artifact/1HDJFKuYUrxLr2kj3unauU. Every frame is the app with the design
> added to the live page. The boards named below are files of that folder.
>
> Backend `0298` is the server half: a row with no product is keyed by its name and its
> category, the read answers `categoryId` on each row and each entry, and `categories` with the
> name of each category the rows use. Velista `0225` sets the category of a line. Build both
> first.
>
> Every code fact below was read on `dev` at `ac42dc848`.
>
> Prerequisite reading: backend `0297` and `0298`, velista `0225`, `0138` (headings are root
> categories), `0170` (the question when a typed name is already on the list), `0206` (a
> popover about one control points at it), `0211` (the default row and the compact row).

## Brief for the agent

Read the section "Angular conventions" of `CLAUDE.md` before you write code. Load the
`design-taste-frontend` and `antislop` skills (with `antislop-ui`) before you touch a template.
Open the mock's boards beside the code and match them.

### Objective

On the shopping list, a row with no product is drawn under the heading of its category. When
another row has the same name under another category, each of them names its own category with
a warning mark, and a press on that line lists the other rows.

### Context

- `composeBasketView` (`libs/velista/models/src/lib/compose-basket-view.ts:422`) groups rows.
  `byCategory` (`:874`) takes the roots of the row's product and sends a row with no product to
  "No category" (`:911`, key `NO_CATEGORY_SECTION_KEY`). `byAisle` (`:1006`) sends the rows no
  aisle holds to `byCategory` (`:1060`).
- The names of the roots come from `parents` in `BasketViewContext` (`:165`), which
  `basket-view-store.ts` (`:320` to `:331`) fills from the category tree, and it asks for the
  tree only while the grouping is by category (`:374`). A guest cannot read the tree.
- `BasketRow` (`libs/velista/models/src/lib/basket-view.ts:689`), `BasketRowEntry` (`:546`) and
  `BasketListRef` (`:795`, with `name`, `zoneId`, `zoneName`). The mapper is
  `libs/velista/data-access/src/lib/mapping/basket-mappers.ts` (`:255`).
- **velista keeps its own copies of how lines group into rows.** `foldBasketEntries`
  (`libs/velista/models/src/lib/basket-row-fold.ts:48`) matches an entry with no product to a
  row by name only (`:85` to `:92`). `BasketMemory._rows()`
  (`libs/velista/data-access/src/lib/baskets/basket-memory.ts:2582`) builds a fake key.
- The row is `lib-basket-row`
  (`libs/velista/feature-shopping-lists/src/lib/basket-row/basket-row.{ts,html,scss}`).
  - Default layout (`#defaultRow`, html `:432`): `.lines` holds the name and the facts, and
    `.price-line` is the third line. **For a row with no product it is empty and keeps its
    height** (`:481` to `:486`). The price button (`.price-button`, `:489` to `:510`) opens
    `lib-row-prices` through `lib-anchored-popover`.
  - Compact layout (html `:67`): the words are inside one `button.body`, with `.caption` under
    the name. A second control must be a sibling of that button, as `.change-product` is.
  - The spoken label of a row is `label` (ts `:1106`).
- `lib-anchored-popover` (`libs/velista/ui/src/lib/list/anchored-popover.ts:240`) takes
  `origin`, `side`, `align`, `frame`, `push`, `pointer` (`:342`) and `keepInSight` (`:349`).
  `row-lists-sheet.html:147` and `extra-ask-popover.ts` use the pointer. The prices popover
  uses none.
- The row sheet is `settle-sheet`
  (`libs/velista/feature-shopping-lists/src/lib/settle-sheet/settle-sheet.html`).
- The question of `0170` is `lib-add-choice` (`libs/velista/ui/src/lib/list/add-choice.ts`),
  with rows from `addChoiceRows` in `libs/velista/models` and the mapper
  `mapping/add-choice-mappers.ts`.
- `WarningIcon` (`lib-warning-icon`, `libs/velista/ui/src/lib/icons/icons.ts:621`) is a
  triangle. Amber as text or as a glyph is `--app-action-quiet-fg`
  (`libs/velista/ui/src/lib/styles/_themes.scss:130` and `:242`), which the Skip clock of the
  row already uses. `--app-status-attention-*` is violet, and `_semantic.scss:26` says the
  system has no warning role on purpose.
- The hint under "No category" says "lines with no product"
  (`basket.group.noCategoryHint`, `libs/velista/ui/assets/i18n/*.json`).

### Target state

**Data**

1. `BasketRow` gains `categoryId: string | null` and `BasketRowEntry` gains
   `categoryId: string | null`, read from `unknown`. The view gains the category names of the
   read as a map of id to name. A missing list maps to an empty map.
2. **The fold follows the server.** An entry with no product joins a row only when the name
   matches **and** the row's `categoryId` equals the category the entry **stores**. An
   entry that stores none joins only a row with none. A line that leaves or stays is folded in
   place, because it moves no other row. A line that joins, and a change of a `categoryId`,
   read the first page again (coalesced, as a store summary is read today). State the rule in
   one place. (Changed: the owner changed this on 2026-12-22. Before, a line with none counted as the only
   category of its name.)
3. `BasketMemory` keys a row with no product by name, unit and category, with the rule of
   backend `0298` (the category is the one the line stores, and a line with none is a row of
   its own; the owner changed this on 2026-12-22). The basket service shared spec states it for both
   implementations.

**Grouping**

4. In `byCategory`, a row with no product and a `categoryId` goes under the heading of that
   root. The heading's name comes from `parents`, and from the read's category names when
   `parents` does not have it, so a guest and a basket grouped another way both get it.
5. A row whose category no source can name goes to "No category".
6. **In `byAisle` such a row goes inside the shop's aisle that covers its category**, among the
   rows of that aisle, in the order the rows came in, as every row of an aisle does (the owner
   changed this on 2026-12-22: before, it stood under its root after the aisles). The rule is
   `aisleOfCategory` in `shop-section.ts`:
   - An aisle covers a root when it names the root, or any leaf of it. The line stores a root and
     nobody knows its leaf.
   - It is one aisle. An aisle that names the root wins over one that names a leaf, because it
     holds the whole category. Among equals the first one walked wins, so a person reads the line
     before walking past it.
   - Only when no aisle covers its category does the row stand under its root after the aisles. It
     does not raise the band "Categories we could not find in this shop", which is about products.
     A category that only such lines are in comes before the band, and the band goes on the first
     category that holds a product no aisle holds.
   - A row with no category stays under "No category".
7. The hint of "No category" no longer says that it holds the lines with no product. Reword
   both languages to say it holds what has no category.

**The category line** (boards `Grouped`, `Flat`, `Warn2`, `Narrow`, `OneBought`)

8. A pure function in `libs/velista/models` answers, for each row with no product, the other
   rows of the basket with the same name (the fold of the name that the store already uses for
   a name match), no product, and a different `categoryId`. A row with no category counts as a
   different category from a row with one. Rows that differ only by unit are not in the answer.
9. **A row with at least one such namesake shows its own category on its third line**, in the
   secondary text colour and at the size of the price line, followed by `lib-warning-icon` in
   `--app-row-namesake-mark-fg`, an alias of `--app-action-quiet-fg`. A row with no category says
   "No category", and a row that stores a category that left the tree says "Unknown category" (the
   owner ruled this on 2026-12-22). A row with no namesake shows nothing there, as today (board
   `Merged`).
10. **The category and the icon are one button**, in the place of the price button, with the
    44 px target and the focus ring the price button has. `aria-haspopup="dialog"` and
    `aria-expanded` as on the price button. Its accessible name says that another line has
    this name under another category.
11. A long category is cut with an ellipsis. The icon is never cut and never shrinks (board
    `Narrow`, 360 px).
12. The row's spoken label (`label`) says the category when the line is drawn.
13. The colours hold on a bought row and on a tinted row (board `OneBought`). The mock measured
    the icon at 5.24:1 and the text at 6.02:1 on the bought tint.

**The popover** (boards `Open`, `Many`)

14. A press opens a `lib-anchored-popover` whose `origin` is that button, `side="below"`, with
    the pointer, in the frame of the prices popover. The pointer's tip touches the button. It
    never opens from the row.
15. Its title is "Also under other categories" (a real title, read by a screen reader as the
    dialog's name). Under it, one row for each namesake: the category's name (or "No
    category", or "Unknown category" as in target 9), then the list and the group ("Mum's
    list · Mum's flat") from `BasketListRef`,
    and the amount at the end, which is the amount the page draws on that row. A namesake with
    several lists names them as the row names its lists. When the page is grouped by list, a
    row is drawn once for each of its lines, and the popover has one row for each of those,
    with its own list and its own amount. An entry of a list the reader may not see shows no list name, as the row does.
16. **A press on a row of the popover closes it, scrolls that row of the page into view
    (`block: 'nearest'`), and marks it for 2.5 s** with the mark the row already has for a
    raised line (`.took`, velista `0170`). In the default layout, where the amount has no edge
    style, put the same mark on the category button of the row that was reached.
17. Escape, a press outside and a second press on the button close it, and focus returns to
    the button.
18. Start the popover so it does not cut through the text of the rows beside it. The mock moved
    its start 12 px to the left of the category text and added 4 px under its last row. Use
    the popover's own inputs for that where they exist, and say in the PR what you added.

**The compact row** (boards `CompactC`, `OpenCompact`)

19. In the compact layout the category and the icon are on a second caption line, whole, under
    the lists. Only a row with a namesake grows, by one caption line. The control is a sibling
    button of `button.body`, laid where that second line is, and the popover opens from it as
    in target 14.

**The row sheet** (board `Sheet`)

20. The row sheet of a row with a namesake has a section "Also under other categories" before
    its actions: one row for each namesake with the category, the amount, and the list and the
    group, with a chevron. A press closes the sheet and does what target 16 does.

**The question of `0170`**

> The owner changed this on 2026-12-22: velista `0230`
> (`0230-a-typed-name-already-on-the-list-asks-where-it-goes.md`) replaces targets 21 to 23.

21. `toAddChoiceLine` reads `categoryId`, and a candidate with no product shows its category's
    name (or "No category", or "Unknown category" as in target 9) as its second line when two
    candidates share a name. The names come from the category names the page holds.
22. When the answer says a new line is not on offer (backend `0298`, target 16), the question
    shows no "A new line" row. That is so when two or more lines of the name have no product,
    also when they are in two categories. The question of the list page follows targets 21 and 22
    too. (On 2026-12-22 this target said for some hours that "A new line" is on offer over lines
    of two categories. The owner withdrew that change of the add the same day: "Do NOT create a
    new line if there is already one in the list, even if it has a category assigned." The add
    question is being redesigned in a mock.)

**Strings**

23. Keys in `en.json` and `es.json`: the popover and section title, "No category" and "Unknown
    category" for a row, the button's accessible name, and the reworded hint. Spanish for the title: "También en
    otras categorías".

### Scope

In: `libs/velista/models` (`basket-view.ts`, `compose-basket-view.ts`, `basket-row-fold.ts`,
the namesake function, the add choice rows), `libs/velista/data-access` (the basket mappers,
`basket-view-store.ts`, `basket-memory.ts`, the add choice mapper, the doubles),
`libs/velista/feature-shopping-lists` (the row, the row sheet, the page's question),
`libs/velista/ui` (the popover only if target 18 needs an input, the i18n files, a size token
if one is needed), their specs, and the e2e tests of section 1.

Out:

- Setting a category from the shopping list. A person sets it on the line page (velista
  `0225`).
- A warning for two rows that differ only by unit. The unit is already on the row.
- Colours per category (backend backlog `0018`).
- The list page, except its question of `0170` (targets 21 and 22).

### Constraints

- **Amber, not violet, and say why in a comment where the colour is set.** The owner asked for
  a warning. The design system gives violet to "awaits a decision" and has no warning role,
  and on this row violet already means "cheaper elsewhere". The mark uses
  `--app-row-namesake-mark-fg`, an alias in `_semantic.scss` that records the exception by name
  and has the colour of the Skip clock, `--app-action-quiet-fg`. No fill, no pill and
  no border behind the icon.
- `token-hygiene.spec.ts`: no hex, no colour function, no primitive ramp and no px length but
  `0px` and `1px` in a component stylesheet. A new size is a token in `_semantic.scss`.
- `basket-row.scss` is large already. Check the component style budget in `nx build velista`
  (warning at 12 kB, error at 20 kB).
- No inline `<svg>`. No button inside a button.
- The namesake rule and the fold are pure functions with their own specs. The component only
  draws.
- Nothing is cut at 360 px, and at the larger text size the row grows and does not clip.

### Action boundaries

Build this plan only, on top of backend `0298` and velista `0225`. Open the PR against `dev`
and do not merge it. Stop and report if target 2 cannot be met without a change to an event of
the backend: say which event lacks what.

### Progress evidence

Report the tests of section 1 by name with their result, and the browser walk with a
screenshot for each board named above, at 390 wide in Day and Night and at 360 wide, beside the
board it matches.

## 1. Verification

Unit tests, each of which fails on today's code or guards a trap above:

1. Mapper: `categoryId` on a row and on an entry, and the category names. Unreadable values
   map to null and to an empty map, and the row is kept.
2. `composeBasketView`: a row with no product and a category is under its root's heading, by
   `parents` and, without `parents`, by the read's names. An unknown category is under "No
   category". The aisle grouping puts it inside the aisle that covers its category, in the
   incoming order. With two such aisles it is in the one that names the root, else in the first
   one walked. With none it is after the aisles, with no band of its own.
3. The namesake function: two categories answer each other. A category and none answer each
   other. The same category in two units answers nothing. A product row is never in an answer.
   Three rows answer two each.
4. The fold: an entry with no product joins the row of the category it stores and not the row
   of its name alone, and one with none is a row of its own (the owner changed this on 2026-12-22). An event that changes a category asks for a read.
5. `BasketMemory` and `BasketApi` through the shared spec: the cases of backend `0298`, with two
   rows for a line with a category and a line with none (the owner changed this on 2026-12-22),
   and a category id that left the tree.
6. Row, default: with a namesake the third line is a button with the category and the warning
   icon. With none it is empty. A product row keeps its price button. The label says the
   category. A category that left the tree reads "Unknown category" once the tree is read.
7. Row, compact: the control is a sibling of `button.body`, on a second caption line.
8. Popover: its origin is the button, it has the pointer, it lists the namesakes with list,
   group and amount, and a press on one emits the row to go to. Escape returns focus.
9. Page: going to a row scrolls it into view and marks it, and the mark goes after 2.5 s (Jest
   fake timers).
10. Row sheet: the section is drawn with a namesake and not without.
11. Add choice: two candidates of one name show their categories. No "A new line" row when the
    answer says so.
12. `token-hygiene.spec.ts` and `contrast.spec.ts` pass.

The e2e tests (`apps/velista-luna-e2e`, a new file):

- Two lists in two groups each hold "Soup". With no category there is one row. Set two
  different categories (through the gateway): there are two rows, under two headings when
  grouped by category, each with its category and the mark. A press on the mark lists the
  other, and a press there reaches it.
- Set a category on one of them only: two rows, and the other says "No category" (the owner changed this on 2026-12-22).
- Set the same category on both: one row, no mark.
- Grouped by list, the popover says the amount of each line and goes to that one.
- Buy one of two rows: the other stays to buy.
- Grep the suite for "No category" (`aisles.spec.ts` expects that heading) and for the hint's
  words, and fix what this plan changes.

The browser walk, on a slot at 390 by 844 and at 360 by 800, Day and Night: one step for each
board named in the target state, plus the larger text size on the default row.

Run `npx nx test velista/models`, `npx nx test velista/data-access`,
`npx nx test velista/feature-shopping-lists`, `npx nx test velista/ui`, the lint of the touched
projects, and `npx nx build velista`, because only the build type checks the app.

## 2. Decisions

The row itself (its own category, a warning mark beside it, the popover from that control) is
the owner's. The rest was taken when this plan was written, from round 3 of the mock.

- **D1. W2: the warning triangle after the category, in amber** (boards `Warn1` to `Warn4`).
  In grey it fades into the line. The info glyph says "more information", not "careful".
  Before the category it pushes the text out of line with the name and the list above it.
- **D2. Compact C: a second caption line** (boards `CompactA` to `CompactC`). The category is
  the thing the mark asks a person to check, so it stays whole. Only a row with a namesake
  grows.
- **D3. The popover opens below its control.** Above, it would cover the name and the list of
  the row it is about.
- **D4. Amber against the design system's written rule** (see Constraints). The owner asked
  for a warning, and violet on this row already says something else. He kept it on 2026-12-22,
  and the exception has a token of its own, `--app-row-namesake-mark-fg`.
- **D5. Only a different category raises the mark** (target 8). Two rows of one name in two
  units already show their units.
- **D6. A category change reads the basket again** (target 2). Its event carries the ids and no
  lines, so there is nothing to fold. The rule itself looks at one line only, the category it
  stores (the owner changed this on 2026-12-22: before, it looked at every line of a name).
- **D7. The row reached from the popover is marked for 2.5 s**, the time of `0170`.

## 3. Questions for the owner

1. D1: which warning, W1 to W4? The plan builds W2.
2. D2: which compact row, A to C? The plan builds C.
3. D4: amber here, or the violet the design system uses for "check this"? Answered on
   2026-12-22: amber.
4. Should the mark also show for two rows of one name that differ only by unit?
5. A reader whose category tree cannot be read sees the shopping list with no headings when
   grouped by category. Should the names on the read draw the headings in that case?

## What the build decided

- **Target 2 needed no change to an event of the backend.** An edit of a category sends
  `basket.linesChanged` with the ids and no lines, and velista already answers that with a
  coalesced read of the first page.
- **A line that leaves a shared name asks for no read** (the owner changed this on 2026-12-22). Each
  line is in the row of the category it stores, so the other rows of the name stay as they are.
  The first build read the first page there, because a line with none counted as the only
  category of its name, and `movesRowCategories` found those cases. That function and the count
  behind it are gone. The rule is `rowCategoryOf` in `basket-row-category.ts`.
- **A crossed out row is not a namesake and has no mark.** It is a removed row or one bought in
  another basket, and there is nothing left to mix up with it. A bought row of this trip still
  counts (board `OneBought`).
- **Namesakes are read over every row of the basket, not over the filtered ones.** A filter
  hides a row and does not remove it from the shop trip. When the list filter or the filter of
  usual products hides the row a person goes to, those two filters are put back first.
- **`lib-anchored-popover` gained two inputs**: `startOffset`, where the popover starts from its
  anchor (12 px by default, as before, and 12 px to the left here), and `pointAt`, the element
  inside the anchor that the pointer aims at. The pointer aims at the icon. A popover with
  `pointAt` also moves back to stay 8 px from the edge of the screen: in the compact row at
  360 px it would leave it. The other popovers are not affected.
- **Going to a row moves the focus to its category button**, so a person with a keyboard or a
  screen reader arrives too. From the row sheet the page waits until the sheet has gone.
- **In the default row the mark of target 16 stands 4 px clear of the words on each side.** On
  the box of the button itself the ring touched the text.
- **The page sees its own names first.** A category is named by the tree when the page has it
  and by the names of the read otherwise, so the heading and the row never disagree.
- **The question of the list page is the same question.** It shows "A new line" when the answer
  offers one, and it names the category of each line with no product from the category tree,
  which it asks for when the question opens. Over two lines with no product the answer offers
  none, so the rows are the lines and their categories.
- **The memory lines and the memory basket answer a typed add as backend `0298` does since the
  owner withdrew the change of the add on 2026-12-22.** One line of the name is met, whatever it
  stores. Two or more are the question, with no new line on offer. No add of velista sends a
  category today, so the fakes take none, and no spec states what an add with a category does.
- **A buy for another list never writes a category** (the owner changed this on 2026-12-22). A list that
  has the name only under another category, or with none, takes the row on a new line with the
  row's category. The memory basket follows it, with the 409 for a line that no longer matches.
- **A category that left the tree keeps its row apart and reads "Unknown category"** (the owner
  ruled this on 2026-12-22: "The orphan suggestion is fine, build it"). The row keeps the id. The
  row, the popover, the row sheet and both add questions say it, and "No category" is for a line
  that stores none. The category sheet opens with nothing selected. The heading of the group stays
  "No category", because it is a place for every row that no category heads.
- **"Unknown category" needs a tree that was read.** `lineCategoryLabel` in `product-category.ts`
  decides it for every screen: the tree or the read names the category, or the tree was read and
  neither does, or the tree is not read. In the last case every screen says nothing about the
  category (the owner ordered this on 2026-12-22: before, the row, the popover and the row sheet
  said "No category", which is false). The gateway leaves an
  id out of the names of the read both when it is gone and when the catalog is down, so the names
  of the read alone prove nothing.
- **A row with no words for its category keeps its mark and its popover.** A person sees the
  warning triangle alone on the category line. When two rows of one name both have no words, each
  has the triangle, and the popover of each tells the other by its list, its group and its amount.
  The button is then called “Another line called Soup is under another category”
  (`basket.category.labelUnnamed`).
- **A tree that could not be read is asked for again when the basket changes**, which a read and a
  live event both do, and when a basket opens, as before. It never asks because of the failure
  itself. `CategoryStore.ensure` already starts a new read after a failed one.
- **The aisles are drawn only when the read says what aisle a product is in**, as before
  (`basketGroupsByAisle`). A basket that holds typed lines alone has no such product, so it is
  grouped by category also at a shop with a map.
- **The shopping list asks for the tree in every grouping when a row beside a namesake has a
  category that the read did not name.** Before, it asked only when grouped by category. The tree
  is read once for each session, and a basket with no such row asks for nothing.
- **A rename of a row asks to merge only with a line of the same category on the same list** (the
  owner changed this on 2026-12-22; the rule is backend `0297`, D7). "Sopas" with no category
  renamed to "Sopa" beside a "Sopa" under dairy asks nothing, and two rows stay. A line with a
  product is met by its name alone, as before. The memory basket follows it with `renameMeets`,
  the function the memory lines use. An earlier build of this plan made the fake ask across
  categories, and it also asked for a name on another list, which core never does: those two
  are one row on the next read. No screen changed, because the row sheet asks only what the
  server asks.
- **The memory basket has two knobs for specs**, `categorize` and `holdTyped`, because no
  basket write sets a category.
- **The memory basket marks a category edit as backend `0298` does** (the owner changed this on
  2026-12-23). `categorize` writes the change. The row that the line left gets `CHANGED` when it
  is still there, beside the mark of the row that the line went to. An edit of a line that stands
  outside the shopping list on both sides of the change marks nothing and is not counted. Plan
  `0225` built the same for a rename. An edit that also moves the amount follows the same rule,
  because the fake asks what a change recorded and not its kind (2026-12-23).
- **The memory basket cannot show a merge that gives a line a category** (2026-12-23). Its only
  merge is a rename, which meets a line of its own category alone, and it has no merge by id.
  Backend `0298` D8 has that rule and its tests.
  Its rename also merges a line that holds a product only when both lines store one category,
  and backend `0298` lets a product meet the name alone.
- **A local run of `velista-luna-e2e` keeps the trace of a failed test** (the owner, 2026-12-23:
  "Fine"), under `dist/.playwright`, which git ignores, and a CI run keeps what it kept.
- **A row that is reached stops below the pinned field.** The page measures the field and hands
  its height to the rows as `--basket-dock-size`, which is their `scroll-margin-block-start`
  with 4 px more. A row behind the field counts as out of view. The same holds for a row that an
  add raised, which goes to the centre of what shows under the field. A reader with no field
  keeps nothing clear.
- **The question never says "No category" for a line that has one.** It also names lines kept at
  0, which the shopping list does not hold, so the read may not name their category. The page
  asks for the category tree when the question opens. Until the tree is read, a line that nothing
  names has no second line.
- **A namesake shows the amount its own row shows**: what was asked, when it is bought or the
  shop had none. The row, the popover and the row sheet call one function, `drawnAmount`.
  Grouped by list the page draws a row once for each line, so the popover and the row sheet
  list each line alone, with its own list and amount, and a press reaches and marks that one.
