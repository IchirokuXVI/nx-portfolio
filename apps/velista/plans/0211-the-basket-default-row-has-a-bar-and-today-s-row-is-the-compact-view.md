# 0211: the basket's default row has a bar, and today's row is the compact view

> Decided on 2026-12-02. Velista `0202` put the view picker on the basket page (the tools row
> and the basket's menu), but the basket draws one row whatever the picker says. Only the
> buy reels of the row sheet follow it (velista `0204`). A person who chooses Compact on the
> basket sees nothing change, and the owner reported exactly that. The owner's decisions:
>
> - **Today's basket row becomes the compact view**, unchanged but for the row tint below:
>   the status circle, the photo, the name, the caption lines and the amount.
> - **The default view is a new, bigger row**: the photo (the same 44 px), the product
>   (the name may take two lines), the amount at the top right, the caption lines, and under
>   them **one bar the full width of the row, split into four parts**: Bought (35% of the
>   bar), Not today, comments with how many there are, and info.
> - Bought replaces the status circle in the default view. Pressed, it is green with a
>   filled tick. Not today, pressed, is amber. Comments shows the total number of comments
>   (all of them, not only unread ones), and no number when there are none. Info opens the
>   product page and is off when the row has no product; it may become a menu button later,
>   so it keeps its own square at the end.
> - **A row that is not pending is tinted**, in both views: slightly green when bought,
>   slightly yellow in any other state (skipped for now, they had none, bought in part).
>   The tint is half the strength of the status fills.
> - **Not today on a bought row removes the buy and marks the row skipped. They had none on
>   a bought row removes the buy and marks it not available.** Backend `0282` makes that
>   possible: today both writes are refused on a row with nothing left.
> - The words are the app's own: Bought / Comprado, Not today / Hoy no. The bar's text is
>   regular weight, not bold. The bar's border and its three dividers are the same light
>   line.
>
> **The mock is approved**: `apps/velista/plans/mocks/compact-basket-row/`, published at
> https://claude.ai/artifact/B5zmNMPY2s42unE65AZZi5 (version 7). Every frame is a screenshot
> of staging with the design applied, so the pixels and icons are the app's own. Take the
> look from its boards and the notes in its `canvas.json`; section 1 lists them.
>
> Linked plans: backend `0281` (a basket row counts each line's comments) and backend `0282`
> (not today or they had none on a bought row takes the buy back). **Build both before this
> one, or release all three together.** Without `0281` the comments part has no number to
> show; without `0282` Not today and They had none on a bought row are refused.

## Brief for the agent

### Objective

Give `BasketRow` a `layout` input. In `'compact'` it draws today's row. In `'default'` it
draws the row of section 2 with the bar of Bought, Not today, comments and info. The basket
page passes `ListRowsStore.layout()`, so the picker the page already has changes the rows.
Tint a row that is not pending in both views through two new theme tokens.

### Context

- The picker exists (velista `0202`): `ListRowsStore` (`libs/velista/data-access`) holds the
  layout per device, and the basket page already writes it (`basket-page.html`, the
  `lib-view-picker` in the tools row). The page draws `lib-basket-row` in two places and
  passes it no layout.
- `BasketRow` (`libs/velista/feature-shopping-lists/src/lib/basket-row/`) is plain values in,
  events out (rule D1). It already emits `settle`, `revert`, `open`, `changeProduct`. Its
  status control (`statusIsButton`, `toggle`, `statusLabel`, `statusGlyph`) is the logic the
  Bought part reuses, including the three cases where nothing is pressable (the trip is
  finished, the row is removed, it was closed through another basket).
- `BasketStore` has `skip(rowKey)` and `unskip(rowKey)` (the settle sheet's Not today), and
  `settle` with outcome `NOT_AVAILABLE` (the sheet's They had none).
- The row model (`BasketRow` in `libs/velista/models/src/lib/basket-view.ts`) has
  `productId` and `entries`, one per line. Backend `0281` adds `commentCount` to each entry.
- The product page link: `productPagePath` in `libs/velista/platform`, and the page's
  `productLink`, which is null for a guest because every catalog read needs an account.
- The comments sheet: `CommentsSheet` in `libs/velista/feature-lists`, routed today as
  `lines/:lineId/comments` over the list page and the line page.
- The row tints: the status fills are `--app-status-success-bg` and
  `--app-action-quiet-bg`, both a 10% alpha (`$app-status-fill` in `_themes.scss`) over an
  `-rgb` channel set (`--app-mint-400-rgb` and `--app-amber-500-rgb`).
- Two open PRs change `basket-row` and land first: #1138 (the photo opens large) and #1130
  (no dead strip before the amount). Rebase on them.

### Target state

1. **The layout.** `BasketRow` takes `layout: ListRowLayout` (default `'default'`). The basket
   page passes `listRows.layout()` at both places it draws a row. A crossed row (left the
   list, bought elsewhere) is the same in both views, as today.
2. **The compact view** is today's row, with the row tint of item 6 and nothing else changed.
3. **The default view** is the row of section 2: the photo, the name on up to two lines, the
   caption lines as today, the amount at the top right (it still opens the row sheet), and
   the bar. No status circle.
4. **The bar.** One bordered container, the full width of the row, split into four parts
   with the same light divider between them and the same light border around them
   (`--app-border-subtle`). Every part is 44 px tall; text is regular weight.
   - **Bought**, 35% of the bar: the circle and "Bought" when not bought, the filled tick
     and "Bought" in the success colour on a 10% success fill when bought. A press does what
     the status circle does today (settle all, or take the buy back). Static, not a button,
     in the three cases where the circle is static today.
   - **Not today**, the clock icon and "Not today" in the quiet amber, taking the space
     left. Pressed (the row is skipped) it has the 10% amber fill. A press skips, or takes
     the skip back. Off where Bought is static.
   - **Comments**, the comment icon and the row's total count, the sum of its entries'
     `commentCount`, with no number when the sum is 0 or unknown. A press opens the comments
     (item 5).
   - **Info**, the info icon in a square. A press opens the product page through
     `productLink`. Off when `productId` is null or `productLink` is null (a guest).
   - The accessible names say the row: "Mark {name} as bought" or the current revert label,
     "Not today for {name}", "Comments on {name}, {count}", "About {name}". Bought and Not
     today carry `aria-pressed`.
5. **The comments.** A row with one entry opens that line's `CommentsSheet` as a sheet over
   the basket (a new route in `basketSheetRoutes`, addressed under the row, for example
   `rows/:rowKey/comments/:lineId`, following the sheet rules of CLAUDE.md). A row with
   several entries opens a choice of its lists, each with its count, in the choice frame of
   `AnchoredPopover`, and a choice opens that line's sheet. See open question O1.
6. **The tint.** Two theme tokens in `_themes.scss`, for both themes, a 5% alpha over the
   same channels as the status fills: one for a bought row (mint) and one for any other
   state that is not pending (amber: skipped, they had none, bought in part). Names are the
   builder's, for example `--app-row-done-bg` and `--app-row-held-bg`. The row's host takes
   the background by state. No component writes a colour (rule T1).
7. **Over a bought row**, Not today and They had none go through `BasketStore` as today;
   backend `0282` takes the buy back in the same write. The row then reads skipped or not
   available and takes the amber tint.
8. **Words.** Reuse the app's strings: `line.indicator.bought` (Bought / Comprado) and
   `basket.skip.action` (Not today / Hoy no), or add keys under the basket row's own
   namespace with the same words in `en` and `es`. New accessible names in both.

### Scope

- Work in `feature-shopping-lists` (the row, the page, the new sheet route and the choice
  popover), `feature-shell` (the route), `ui` (the two tokens in `_themes.scss`, any icon
  the bar needs from `icons.ts`), `models` (the entry's `commentCount` if backend `0281`'s
  mapper does not add it), `data-access` (the mapper reads `commentCount`), and the i18n
  files.
- Do not change the zone list, the line row, the product page or the row sheet.

### Constraints

- Angular conventions of CLAUDE.md: standalone, `OnPush`, signals, `input()` and `output()`.
- Rule D1 for the row: values in, events out. The page owns every store call.
- Rule T1 and the hygiene and contrast specs: colours only through tokens.
- The velista icon rule: icons are components in `icons.ts`. The bar uses `CircleIcon`,
  `CheckFilledIcon`, `ClockIcon`, `CommentIcon` and `InfoIcon`.
- The sheet rules of CLAUDE.md: the comments sheet is addressed under the `sheet` segment
  through `sheet()`, and its back control names a fallback.
- No dashes as punctuation in copy or comments. Copy for people not at home with apps.

### Action boundaries

- Stop and ask if backend `0281` or `0282` is not on `dev` and the owner has not said to
  build against a fake.
- Stop and ask if `CommentsSheet` cannot open over the basket without its list page (for
  example, it needs the list's route data), and say what it needs.
- Stop and ask if the mock shows anything this plan does not list.

### Progress evidence

The specs of section 3; `npx nx affected -t lint test`; `npx nx build velista`; a walk on a
slot at 390 by 844 and 360 by 800, Day and Night, English and Spanish: choose Default and
Compact from the tools row and see the rows change; press Bought, Not today, comments and
info on a pending row, a bought row and a row with no product; see the tints; check that no
label in the bar is cut at 360 in either language.

## 1. The mock's boards

The boards of `apps/velista/plans/mocks/compact-basket-row/`:

1. `Default.dc.html`, `DefaultEs.dc.html`: the default view, Day, English and Spanish, at
   390. The top rows show each state: bought (green row, Bought pressed, a comment count),
   skipped for now (amber row, Not today pressed), pending with no product (info off, two
   comments), and they had none (amber row).
2. `Default360.dc.html`, `DefaultEs360.dc.html`: the same at 360, where "Not today" is the
   longest label and fits.
3. `DefaultNight.dc.html`, `DefaultEsNight.dc.html`: the default view, Night.
4. `Compact0.dc.html`, `Compact0Night.dc.html`: the compact view, today's row with the tint.

The comment counts on the boards are sample values; the rest is real staging data.

## 2. The default row

From the top: the photo (44 px, `--app-line-picture-size`) with the name beside it (up to two
lines, then cut) and the amount at the top right; the caption lines under the name as today
(the lists, who got it or who said they had none, skipped for now); then the bar, with the
row's horizontal padding on both sides and a gap above it. A bought row's name and caption
are muted as today.

## 3. Specs

1. `BasketRow` in `'compact'` draws today's row (the status circle, no bar).
2. In `'default'` it draws the bar and no status circle; the name may take two lines.
3. Bought: not pressed on a pending row, pressed on a bought row; a press emits `settle` or
   `revert` as the circle did; static where the circle is static today.
4. Not today: pressed on a skipped row; a press emits the skip or the unskip; off where
   Bought is static.
5. Comments: shows the sum of the entries' counts, no number at 0 or unknown; one entry
   opens its sheet, several open the choice.
6. Info: emits with the product id; off with no product and for a guest.
7. The host carries the bought tint on a bought row and the held tint on skipped, not
   available and partly bought rows, in both layouts; none on a pending row.
8. The basket page passes the store's layout, and a choice in the picker changes the rows.
9. The token specs pass with the two new tokens.

## 4. Acceptance criteria

- Choosing Compact or Default on the basket visibly changes the rows.
- Every action of the bar works from the row without opening the sheet.
- Not today and They had none on a bought row leave it skipped or not available, not bought.

## 5. Open questions for the owner

- **O1.** A row asked for by several lists: the comments part opens a choice of the lists
  (as written in target state 5), or the row sheet, where each list could show its count?
- **O2.** A row bought in part: is Bought pressed, or only on a fully bought row (as
  written)? And does Not today on a row bought in part also remove the part that was
  bought? Backend `0282` asks the same question.

## Not in this plan

- A live comment count when somebody else comments: the count is the last basket read's.
- Info as a menu: a later plan.
