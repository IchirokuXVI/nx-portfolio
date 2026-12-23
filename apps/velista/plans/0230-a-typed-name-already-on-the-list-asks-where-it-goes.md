> **PR:** [#1252](https://github.com/IchirokuXVI/nx-portfolio/pull/1252)

# 0230: a typed name that is already on the list asks where it goes

> Asked for by the owner on 2026-12-22, relayed by the review session of pull requests 1240 to
> 1243: "Whenever you add a new line, if it already exists with that name, it will ask you if
> you want a new line or add a unit to the old one with the same name. Show the category, or
> 'Uncategorized'."
>
> He approved the mock `apps/velista/plans/mocks/add-asks` (canvas
> https://claude.ai/artifact/9HW5p4UrPhxBceCCDdv5Gn): "I like 4A more, but make sure the popover
> doesn't get too big and has scroll (with an arrow indicating that it has more content at the
> bottom)" and "Accept all four". The four: a chosen line gets the amount added, the label stays
> "No category", an unanswered add lands on a line and never makes one, and a list row shows its
> category when another line of the list shares its name.
>
> Backend `0300` holds the rules of the add and the list of rulings that both plans reverse.
> Build it first. This plan replaces section 4 of velista `0225` (the draft) and targets 21 to
> 23 of velista `0226`.
>
> The code facts were read on `feat/velista-0226-row-shows-its-category` at `7c9641683`. `LP` is
> `libs/velista/feature-lists/src/lib/list-page/list-page.ts`, `BP` is
> `libs/velista/feature-shopping-lists/src/lib/basket-page/basket-page.ts`.
>
> Load the `nx-portfolio-angular-developer` skill (the section "Angular conventions" of
> CLAUDE.md) and `design-taste-frontend`. The mock boards are the design. Do not invent a layout
> that no board shows. Ask.

## Brief for the agent

### Objective

A person types a name that a line with no product already holds, and presses the plus. The
popover asks: add to that line, or make a new line. Each row names its category or says "No
category". "A new line" opens the root categories inside the same popover, and one press there
makes the line. The same on the list page and on the shopping list.

### Context

- The question is `lib-add-choice` (`libs/velista/ui/src/lib/list/add-choice.ts`, `.scss`),
  inside `lib-anchored-popover`. On the shopping list it sits inside `lib-list-picker`
  (`libs/velista/ui/src/lib/list/list-picker.ts`), after the person picked a list.
- Models: `libs/velista/models/src/lib/add-choice.ts` (`AddLineOptions`, `AddChoiceLine`,
  `AddChoice`, `AddChoiceRow`, `addChoiceRows`, `addMayMeetLine`). Mapper:
  `libs/velista/data-access/src/lib/mapping/add-choice-mappers.ts`. For `ALREADY_ON_LIST` the
  mapper sets `resultingQuantity` to the quantity (:98 to :103).
- `addChoiceRows` writes the category into `product`, and only when another candidate with no
  product has the same name (:143 to :153).
- The list page: `add` LP:2515, `_send` LP:2532 to 2758, `_openChoice` LP:2887, `chooseLine`
  LP:2846, `chooseNewLine` LP:2860. Both choices close the popover before the request.
- The shopping list: `askWhere` BP:2668, `pickList` BP:2681, `chooseLine` BP:2695,
  `chooseNewLine` BP:2709, `backToLists` BP:2735, `_addTo` BP:3352 to 3591. The popover stays
  open during the request.
- Data access: `LineApi.addLineResult` and `addLineOptionsRequest`
  (`libs/velista/data-access/src/lib/lines/line-api.ts:54` to :205) send one of `intoLineId`,
  `newLine`, `askIfAmbiguous`, and no `categoryId`. `LineStore.addLine` (`line-store.ts:678`),
  `LineMemory` (`line-memory.ts:159`, `_typedAddTargets` :351), `BasketApi.addLine`
  (`baskets/basket-api.ts:538`), `BasketStore.addLine` (`basket-store.ts:1672`), `BasketMemory`
  (`basket-memory.ts:2057`), and the doubles in `testing/store-doubles.ts`.
- Categories: `CategoryStore` (`libs/velista/data-access/src/lib/catalog/category-store.ts`:
  `state`, `roots`, `ensure()`), `lineCategoryLabel`
  (`libs/velista/models/src/lib/product-category.ts:179`, kinds `none`, `named`, `unknown`,
  `unread`).
- `ChoiceKeys` (`libs/velista/feature-lists/src/lib/choice-keys.ts`) gives a list of options one
  tab stop, arrow keys, Home and End. It lives in a feature library, and `lib-add-choice` lives
  in `ui`, which cannot import it.
- The popover is 276 px wide with rows of 48 px (`_semantic.scss:541` to :546). Only `.rows` of
  the add choice scrolls inside. No "more below" fade exists anywhere in velista.
- The list row is `libs/velista/ui/src/lib/list/line-row.html`, `.ts`, `.scss`. Neither view
  draws a category. The basket row's category text is `.category-name` in
  `libs/velista/feature-shopping-lists/src/lib/basket-row/basket-row.scss` (:192 to :231).
- The strings are in `libs/velista/ui/assets/i18n/en.json` and `es.json` under `list.add`,
  `list.addChoice`, `basket.add`, `basket.addChoice`.

### Target state

The question (boards `One`, `OneCategory`, `Two`):

1. The plus sends the typed name with `askIfAmbiguous`. The server asks for one line with no
   product, and for two or more lines of any kind (backend `0300`, rule 2). The page opens the
   popover in both cases. One line that holds a product still answers at once, and the page
   shows it as today.
2. The title stays "{{name}} is already on your list" (on the shopping list, "on this list").
3. Each row shows the name, under it the category through `lineCategoryLabel` (a product row
   keeps its brand and size there), and at the end "from → to". A line with no product always
   shows its category line: "No category", the root's name, or "Unknown category". While the
   tree is not read, the line of a row with a category is empty and nothing claims a name.
4. The row of the line with no category comes first and takes the focus. The others follow in
   list order. "A new line" is last.
5. A press on a row sends `intoLineId`. The server adds one step. The page closes the popover,
   clears the field, scrolls to the row, marks it, and says "{{name}}, {{quantity}}" to the live
   region, as a raise does today. The words "Already on the list. Choose it to see it." and
   their two row labels go, for a chosen product's question too.
6. A row whose line is at the cap shows its amount with no arrow. A press shows the line as
   today.

The category step (boards `Step`, `StepEnd`):

7. A press on "A new line" swaps the content of the same popover. On top, a back control with
   the words of the title ("{{name}} is already on your list"). Under it the heading "A new
   {{name}} line in". Then one option for "No category" and one for each root of the catalog,
   in the order `CategoryStore.roots` gives.
8. The list of options is five rows high and scrolls inside the popover
   (`overscroll-behavior: contain`). The popover does not grow. While more options are below,
   a fade lies over the last visible row with a down arrow on it. At the end of the list the
   fade and the arrow go. The arrow is not a control and is hidden from assistive technology.
   The list scrolls by touch, wheel and the arrow keys.
9. A category that a line of this name with no product already stores is shown, says "On your
   list" at the end of its row, and cannot be chosen (`aria-disabled`, still reachable by the
   arrow keys so that a screen reader hears why). "No category" is such an option when a line
   with no category exists.
10. A press on an option sends `{ newLine: true, categoryId }` (null for "No category"). On
    `CREATED` the popover closes and the page does what a new line does today.
11. The step keeps the popover open while the request runs, on both pages. The options do not
    take a second press meanwhile.
12. If the answer is `line_category_taken`, the popover stays on the step, that option turns
    into a taken one, and the popover says "{{name}} is already on your list in that category."
    Nothing tells the person to try again.
13. Keys: the options use `ChoiceKeys`, which moves to `libs/velista/ui` with its styles. Focus
    goes to the first option that can be chosen. Escape on the step goes back to the question,
    with focus on "A new line". Escape on the question closes the popover and returns focus to
    the plus. The Android back gesture does the same as Escape (`handleBackWhile`).
14. On the shopping list the question's own back control still means "back to the lists". The
    step's back control goes to the question, never to the lists.

When the catalog cannot be read:

15. The page calls `CategoryStore.ensure()` when the question opens. While the state is
    `loading`, "A new line" waits with the row drawn and not pressable. When it is `failed`, "A
    new line" is not offered and the popover says under the rows: "A new line needs the
    categories, and they could not be loaded." The rows of the lines still work.
16. A 503 or a 400 from an add that states a category (a catalog that fails later, or an older
    gateway during a rollback) leaves the popover on the step with the same sentence.

The list row (the owner's fourth point):

17. A row of the list page whose line has no product shows its category when another line of
    the same list with no product has the same name (`sameRowName`). It is drawn like the
    category line of the basket row without the mark: plain text, secondary colour, the
    smallest text size, one line with an ellipsis. Default view: a fact in `.facts.free`.
    Compact view: on `.line-2`. "No category" is drawn for the line that has none. While the
    tree is not read, nothing is drawn.
18. The list page calls `CategoryStore.ensure()` only when such a pair exists.
19. Send a screenshot of both views, in English and in Spanish, to the reviewer before this
    part is called done. No board shows the list row.

Data access and models:

20. `AddLineOptions` gets `categoryId?: string | null`, read only beside `newLine`. `LineApi`
    and `BasketApi` send it. `LineStore`, `BasketStore` and the doubles pass it.
21. The mapper reads the candidates as the server sends them: `RAISED` with
    `resultingQuantity` for a wanted line. An `ALREADY_ON_LIST` candidate is a line at the cap.
22. `LineMemory` and `BasketMemory` follow backend `0300`, rules 1 to 13, with the same
    outcomes, the refusal `line_category_taken` included. A shared spec proves the memory and
    the API classes agree where one exists today.
23. `line_category_taken` joins `ERROR_CODES` (`libs/velista/models/src/lib/problem.ts`) and
    the two copy files (`list-error-copy.ts`, `basket-error-copy.ts`).

Words, in every locale file the app ships:

| Key                                 | English                                                         | Spanish                                                             |
| ----------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------- |
| `list.addChoice.step.title`         | A new {{name}} line in                                          | Una línea nueva de {{name}} en                                      |
| `list.addChoice.step.back`          | Back to the lines called {{name}}                               | Volver a las líneas llamadas {{name}}                               |
| `list.addChoice.step.taken`         | On your list                                                    | En tu lista                                                         |
| `list.addChoice.step.takenLabel`    | {{category}}: {{name}} is already on your list in this category | {{category}}: {{name}} ya está en tu lista en esta categoría        |
| `list.addChoice.step.categoryTaken` | {{name}} is already on your list in that category.              | {{name}} ya está en tu lista en esa categoría.                      |
| `list.addChoice.noCatalog`          | A new line needs the categories, and they could not be loaded.  | Una línea nueva necesita las categorías, y no se han podido cargar. |

The shopping list uses the same keys unless a sentence names "this list". `list.addChoice.onList`,
`rowOnList` and `rowOnListNoProduct` are removed.

### Scope

- `libs/velista/ui`: `add-choice` (the step, the fade, the taken option), `list-picker` (passes
  the new inputs and outputs through), `line-row` (target 17), `ChoiceKeys` and its styles moved
  here and exported, tokens in `_semantic.scss` for the height of the step and the fade.
- `libs/velista/models`, `libs/velista/data-access`: targets 20 to 23.
- `libs/velista/feature-lists` (the list page, the imports of `ChoiceKeys`),
  `libs/velista/feature-shopping-lists` (the shopping list).
- `apps/velista-luna-e2e`: `shop.spec.ts` near :718 stays as it is (one product line asks
  nothing). `shop.spec.ts` near :810 changes: no state words, and the chosen text line goes from
  1 to 2. `row-category.spec.ts` near :226: its setup add needs `newLine: true`, and its comment
  is corrected. A new `add-asks.spec.ts`: one line asks, a choice adds, a new line in a
  category, a taken category cannot be chosen, the list rows then show their categories.
- Plans: section 4 of velista `0225` becomes two lines that point here. Targets 21 to 23 of
  velista `0226` get one line that points here. Both say "the owner changed this on
  2026-12-22".
- Not in scope: the backend, the line sheet, the basket row, the assistant.

### Constraints

- Rule D4: wire data is mapped from `unknown`. Rule D5: no `providedIn: 'root'`.
- Tokens only. `token-hygiene.spec.ts` and `contrast.spec.ts` pass. The fade uses the surface
  colour of the popover through a token, not a literal.
- No new icon if `libs/velista/ui/src/lib/icons/icons.ts` has the down chevron. The board uses
  the chevron the app already draws.
- The popover keeps its width. The step is never taller than the question with five rows.
- With reduced motion the swap between the question and the step has no animation.
- No sentence says "try again" or "retry".
- No dashes as punctuation in any file.
- The shared sheet shell's double pop is a known defect that the owner chose to record
  (2026-12-23). This plan uses a popover, not a sheet. Do not touch `sheet-shell.ts`.

### Action boundaries

- Push only to `feat/velista-0230-typed-name-asks`. No merge of a pull request, no push to
  `dev` or `main`.
- The mock folder is committed as it is. Never edit its `index.html` by hand.
- Ask before you build a part that no board shows and this plan does not state.

### Progress evidence

- The specs of the libraries you touched, with counts, and `npx nx build velista`.
- The full `velista-luna-e2e` on the committed Playwright config, two runs in a row.
- A browser walk on a local slot: boards `One`, `OneCategory`, `Two`, `Step`, `StepEnd` side by
  side with the page, the keyboard path of target 13, the catalog down (targets 15 and 16), the
  shopping list path of target 14, and the list rows of target 17.

## 1. Verification

1. One "Cream" with no category: the plus opens the question with one row "Cream, No category,
   1 → 2" and "A new line". Enter adds to the row.
2. One "Cream" in a category: the row names the category.
3. Two lines of the name: the one with no category is first and focused.
4. One line that holds a product named as typed: no question, the line is shown.
5. A press on a row: the amount goes up by one step, the row is marked, the field is empty.
6. "A new line", then a free category: a second line. Both list rows now show their category.
7. The option of a category that the name has says "On your list" and takes no press.
8. The step with more roots than five rows shows the fade and the arrow, and neither at the end.
9. Escape on the step shows the question again. Escape there closes and focus is on the plus.
10. The catalog fails: the rows work, "A new line" is not offered, the sentence shows.
11. A second person makes the same line first: the option turns taken and the sentence shows.
12. The shopping list: pick a list, the same question, the step, back to the question, back to
    the lists.
13. Spanish: every string of the table.
14. A screen reader: the row label says the category and "from to", the taken option says why,
    the arrow is silent.

## 2. Decisions

- **D1. The category step lives in the popover** (the owner, 2026-12-22, board 4A).
- **D2. The label is "No category"**, not "Uncategorized" (the owner, with the mock).
- **D3. The row of the line with no category is first and focused** (the mock, accepted).
- **D4. One product line asks nothing** (the owner, 2026-12-23).
- **D5. The step stays open during its request, on both pages.** The planner's choice. The list
  page closes the popover before a request today. A refusal of the step would then be said only
  to a screen reader.
- **D6. A taken option is reachable by keys and not pressable.** The planner's choice, so that
  the reason is heard.
- **D7. With the catalog down, "A new line" is not offered at all**, also when "No category" is
  free. The reviewer's brief. The simpler rule was taken over the complete one.
- **D8. The list row's category is plain text with no mark and no popover.** The owner's fourth
  point names the category only. The basket row's mark answers "where are the others", and on a
  list the others are on the same screen.

## 3. Questions for the owner

1. With the catalog down and no line without a category, should "A new line" make a line with
   no category at once (D7 says no)?
2. Should the list row's category also show on a line that holds a product, when a line with no
   product shares its name? This plan says no: a product row shows its brand and size there.

## 4. The other branches

- Velista `0228` (pull request 1246, not merged) adds `platform/no-blind-retry.spec.ts`, which
  refuses "try again" copy. The sentences of this plan pass it.
- Velista `0229` (a pushed branch) reworks `line-row.html`, `.scss` and `.ts`, where target 17
  draws. Whichever merges second resolves it.
- Velista `0227` and backend `0299` change the amount of an add. A typed name still states no
  amount.

## What the build decided

Built on 2026-12-23. Each point below is a choice of the build, unless it names a ruling.

- **The step is as tall as a question with five lines and "A new line"** (330 px both). Board `Step`
  draws the list of options 264 px high, and target 8 says five rows, which is 240 px. The build
  uses 252 px: five rows and the edge of a sixth. Read as four lines and "A new line", the limit
  of the constraints would be 282 px, which the way back, the title and five rows do not fit in.
- **The arrow lies over the foot of the fifth row**, as target 8 says. The board draws it in a
  part of a sixth row.
- **The step draws no radio mark**, as the boards draw none. Each option is a radio to a screen
  reader. A press sends it and leaves nothing checked, so the same option can answer again.
- **`ChoiceKeys` moved to `libs/velista/ui` without `_choice-rows.scss`.** A Sass mixin does not
  cross a library boundary here (`_sheet-form.scss` says why), and the boards draw the options of
  the step differently from the rows of the two sheets, so the step could not use it.
- **The two sentences of targets 12, 15 and 16 stand under the rows**, small, in a live region.
  On the step the list of options gives up the height of the sentence, however long the name in
  it is, so the popover does not grow.
- **"A new line" also waits while the tree was never asked for** (`idle`), as while it loads.
- **The rows of a line at the cap have no label of their own.** The table gives no words for one, so
  a screen reader reads the row: the name, the category and the amount.
- **The list page keeps the question open only for "A new line".** A press on a line still closes
  it first, as before.
- **A question waved away while its new line is sent** gets the sentence of a refusal under the
  field. If the line was made, the page does what a new line does.
- **A chosen line that the server answers with 403** closes the question and marks nothing. The list page
  says `list.error.readOnly`, which a refused change of an amount says there. The shopping list
  says `basket.demand.refused`, for the same reason. Whether a member who may write and not
  decide can add onto an approved line is still open with the owner. The first sentence would be
  wrong for that member, who can change the list.
- **The list row draws the category over "Choose a product" in the default view and before it in
  the compact view.** It gives way with an ellipsis. No row is taller than before. It is part of
  the row's accessible name, right after the name of the line. No board shows this. The four
  screenshots are in `shots/0230/`.
- **The list page read the category tree before this plan.** `ListViewStore.open` asks for it on
  every visit, for the order of the categories. The page still asks again when a pair of target 17
  exists, which only matters when that first read failed.
- **The two memories share one function for the rules of the add**, `landMemoryAdd` in
  `memory-add.ts`. `describeLineTypedAddContract` states the rules for `LineMemory` and `LineApi`.
  The basket has no shared contract today, so `BasketMemory` and `BasketApi` have specs of their
  own.
- **A new line is never drawn before its answer.** The server can refuse it, and the row would
  appear and go.
- **Tab leaves the popover**, on the step as on the question before this plan. Neither traps it.

### After the review (2026-12-23)

- **The step waits for its answer.** While a new line is sent, Escape, the back gesture and the way
  back do nothing, and the way back and every option are disabled. The other way was to let the
  person go back and to say the refusal on the question. Then a sentence about a category stands on
  a screen with no categories. The question on the shopping list waits in the same way while a
  chosen line is sent. For this, `AnchoredPopover` turns off the Escape of the CDK overlay, which
  closed the popover whatever its owner decided. A press outside still closes the popover, so a slow network traps nobody.
- **The pressed row is drawn as waiting**: the sunken ground, the opacity 0.6 and the progress
  pointer that a pending row of the people picker and of the buy sheet has.
- **Every other failure of a new line also stays on the step**, on both pages, with "The new Cream
  line could not be saved." (`list.addChoice.step.failed`). This holds for a 403 of a new line too.
  One failure closes the question: a shopping list that is finished, because the field goes with it.
- **The sentence of the step goes** when a next press is sent and when the step is left. Which
  categories are taken stays known.
- **A chosen line that is gone has its own sentence**, "That line is no longer on the list."
  (`list.addChoice.lineGone`), under the field on both pages.
- **Focus goes back to the plus** on the list page when a chosen line is refused, but only when
  nothing else took it. When the category tree cannot be read while "A new line" has the focus, the
  focus moves to the first row, because "A new line" goes.
- **The list page asks for a failed category tree once more on each visit**, not at each event of a
  line.
- **The popover is placed again when its size changes**, and it is pushed onto the screen when no
  side has room for it. It can then lie over the plus. It never grows past the height of the screen
  less a margin of 16 px above and below.
- **"Choose a product" is 44 px high beside a category too.** Its box reaches 8 px up over the
  foot of the category, which is no control. On a
  screen 320 px wide the words were three lines and ended below the row, so beside a category they
  stop after two. The words and the height of the row did not move, so the four screenshots
  stay as they are.
- **Both memories name the matches in the order of the list**, the newest join first (backend 0296).
  Before this, `BasketMemory` used the order in which the lines were made. A choice of the quantity
  0 writes nothing in both, as core does (backend 0300).
- **Three cases have specs and no e2e**: the fade of a merged row, the race that answers 409, and a
  catalog that is down. The seeded stack cannot be put in the last two from outside, and a fade is
  too short to assert against a real network.
- **Two holes in the hold of the step are known and left.** The hold starts at the next render, so
  an Escape within one frame of the press can get through. A press outside still closes the
  popover, and after that a refusal is said under the field.
- **An observation, not a task.** The row of a line that holds two products shows one name and then
  another when the product lookups answer. Step 7 of `generated.spec.ts` compared that name and now
  compares the numbers.
