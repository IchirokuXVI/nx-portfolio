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
- The category tree route needs an account. A guest cannot load it.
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
8. **A guest sees the row with "No category" or with no name, and it does not open.** A guest
   cannot read the tree. Show the row as text for a guest, with the name left out when it
   cannot be resolved. Do not show a register link (the guest rule of velista).
9. **A category whose id the tree does not know is shown as "No category"**, and the sheet
   marks no row.
10. **A failed save puts the old value back** and says so with the page's existing failure
    notice.
11. **"Juntar" is not offered between two lines whose categories are both set and differ.**
    `linesWithSameName` leaves such a line out. A line with no category is still offered
    against any line of its name.
12. **The strings are keys** in `libs/velista/ui/assets/i18n/en.json` and `es.json`: the row's
    label, "No category" for the line (do not reuse `basket.group.noCategory`, which belongs to
    a heading), the sheet's title, and the tree's failure text.

### Scope

In: `libs/velista/models` (`domain.ts`, `requests.ts`, `line-same-name.ts`),
`libs/velista/data-access` (the line files, the mapper, the doubles), `libs/velista/feature-lists`
(the line page and the new sheet), `libs/velista/feature-shell` (`routes.ts` and its spec), the
i18n files, their specs, and one e2e test.

Out:

- The shopping list (basket). That is velista `0226`.
- The line sheet that opens from a row of the list (`line-detail-sheet`). It is a sheet, and a
  picker over it is a sheet over a sheet. See question 1.
- The list page's own category view (`compose-list-view.ts`, `lineCategories`). It filters by
  the leaf categories of a line's products, and a line with no product stays under "No
  category" there. See question 2.
- A suggested category, and the assistant setting one.
- Setting a category when a line is added. An add sends none.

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
5. `linesWithSameName`: two set and different categories are left out. One set and one empty
   are offered. Two equal are offered.
6. Line page: the row is drawn for a line with no product and not for one with a product. A
   reader gets text with no button. An unknown id reads "No category".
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
- **D2. A new small sheet, not the category picker of `0119`.** That picker is two pages that
  end in the catalog, and it picks a leaf. This one picks a root with one press.
- **D3. The row is hidden for a line with a product.** The product decides the heading there
  (backend `0297`, D4), so a control would change nothing a person can see.
- **D4. An add sends no category.** A person types a name and presses plus. A question at that
  moment slows every add for the few lines that need it.
- **D5. "Juntar" skips lines of two different categories** (target 11). The category is what
  says they are different things, and a merge would undo it.

## 3. Questions for the owner

1. Should the line sheet that opens from a list row (the one that saves by itself) also show
   the category? The plan sets it on the line page only.
2. Should the list page's category view put a line with no product under its root? Today that
   view filters by the leaf of a line's products.
3. Should the app suggest a category from the name (what was last chosen for that name in the
   group, or what the catalog search finds)? The plan sets it by hand only, as you said.

## What the build decided

- **A guest can read the category tree.** The context above says they cannot, and target 8
  rests on it. `GET /v1/catalog/categories` needs a session and not a registered account, and
  a guest who joined a group holds one: a guest token got 200 on a real stack. Target 8 is built
  as written, so a guest sees the row as text and it does not open, but the row names the
  category because the read answers. To let a guest who may write the list choose, remove
  `!this._session.isGuest()` from `_canSetCategory` in `line-page.ts`.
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
- **The category and supermarket sheets keep the focus.** A save disables every row, and "Try
  again" removes its own button, so the focus fell to the page and the sheet heard no Escape and
  no Tab. Both sheets put it on the panel first, with `SheetShell.focusPanel()`.
- **An arrow key only moves the focus in both sheets.** The browser checks a radio as an arrow
  reaches it, and a checked row saves and closes. `ChoiceKeys` (`choice-keys.ts`) moves the focus
  on the arrows, Home and End, and Space or Enter picks. The group is one tab stop: the checked
  row, else the first. `SheetShell` leaves a control with a negative tabindex out of its trap, so
  Tab from the open sheet goes to that row.
- **A spec states the approval rule of `LineMemory`**: a writer who does not decide changes the
  category of an approved line and it stays approved, and a new name makes it pending.
