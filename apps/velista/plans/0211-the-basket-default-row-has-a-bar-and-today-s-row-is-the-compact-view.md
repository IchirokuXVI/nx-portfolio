# 0211: the basket's default row has a bar, and today's row is the compact view

> Decided on 2026-12-02. Velista `0202` put the view picker on the basket page (the tools row
> and the basket's menu), but the basket draws one row whatever the picker says. Only the
> buy reels of the row sheet follow it (velista `0204`). A person who chooses Compact on the
> basket sees nothing change, and the owner reported exactly that. The owner's decisions,
> reached over nine rounds of the mock:
>
> - **Today's basket row becomes the compact view**, unchanged but for the row tint and the
>   contrast fix below. A press on a compact row still opens the row sheet.
> - **The default view is a new row.** A 64 px photo beside one block of three lines: the
>   name; the list name, then what happened (got it, skipped for now, they had none); the
>   price of one pack at the line's preferred supermarket with the chain's logo. On the
>   right, the amount as plain text on the name's line, and under it a pencil button, the
>   only way from this row to the row sheet. The row itself opens nothing. Under the block,
>   one bar of three parts: Bought, Not today, comments.
> - **Every default row has one height** at the normal text size: the photo is exactly as
>   tall as the three lines. The height is a minimum, so larger text grows every row and
>   clips nothing.
> - **The list name comes before the status**: on the second line the status is cut first.
> - **The price line opens a popover of prices** at each supermarket of the profile. It is a
>   choice: a press makes that supermarket the preferred one of every line of the row, for
>   everyone in those lists; a press on the chosen one clears it, and the row then shows the
>   cheapest. No "Any supermarket" row. The chosen row has a quiet amber background, no
>   tick. "Cheapest" marks the lowest price when the prices differ. The pack total shows
>   when the amount is more than one. The popover has no visible title; screen readers hear
>   one. The cheaper elsewhere marks leave the default row.
> - **A row that is not pending is tinted**, in both views: 5% green when bought, 5% amber in
>   any other state. Bought pressed has the 10% green fill; Not today pressed the 10% amber.
> - **Not today on a bought row removes the buy and marks it skipped. They had none on a
>   bought row removes the buy and marks it not available** (backend `0282`).
> - The words are the app's own: Bought / Comprado, Not today / Hoy no. The bar's text is
>   regular weight, its border and dividers one light line. No "0" on comments.
>
> **The mock is approved**: `apps/velista/plans/mocks/compact-basket-row/`, published at
> https://claude.ai/artifact/B5zmNMPY2s42unE65AZZi5 (version 13). Every frame is a
> screenshot of staging with the design applied, so the pixels and icons are the app's
> own. Take the look from its boards and the notes in its `canvas.json`; section 1 lists
> them.
>
> Linked plans, all three needed before this one ships, or released with it:
>
> - backend `0281`: a basket row counts each line's comments. Without it the comments part
>   has no number.
> - backend `0282`: Not today and They had none on a bought row take the buy back. Without
>   it both are refused on a bought row.
> - backend `0283`: the basket read carries each line's preferred supermarket, and one write
>   sets it on all the lines of a row. Without it the price line can only show the cheapest
>   and the popover cannot choose.

## Brief for the agent

### Objective

Give `BasketRow` a `layout` input. In `'compact'` it draws today's row. In `'default'` it
draws the row of section 2: the three line block with the price line and its prices popover,
the amount and the pencil, and the bar of Bought, Not today and comments. The basket page
passes `ListRowsStore.layout()`, so the picker the page already has changes the rows. Tint a
row that is not pending in both views, and fix the faded caption of a done row.

### Context

- The picker exists (velista `0202`): `ListRowsStore` (`libs/velista/data-access`) holds the
  layout per device, and the basket page already writes it (`basket-page.html`, the
  `lib-view-picker` in the tools row). The page draws `lib-basket-row` in two places and
  passes it no layout.
- `BasketRow` (`libs/velista/feature-shopping-lists/src/lib/basket-row/`) is plain values in,
  events out (rule D1). It already emits `settle`, `revert`, `open`, `changeProduct`. Its
  status control (`statusIsButton`, `toggle`, `statusLabel`, `statusGlyph`) is the logic the
  Bought part reuses, including the three cases where nothing is pressable (the trip is
  finished, the row is removed, it was closed through another basket). Its photo opens large
  since PR #1138, and a scroll never opens it; PR #1130 removed the dead strip before the
  amount. Both are on `dev`.
- `BasketStore` has `skip(rowKey)` and `unskip(rowKey)` (the settle sheet's Not today), and
  `settle` with outcome `NOT_AVAILABLE` (the sheet's They had none).
- Prices: each `BasketProduct` carries `offer` (the cheapest), `offers` (one per price scope
  that lists it, cheapest first, with `price`, `unitPrice`, `unitPriceLabel`) and `atShop`.
  The basket read's `scopes` name each scope's chain (`supermarketId`, `supermarketName`,
  `supermarketLogoUrl`). One chain has several scopes; group by chain and keep the lowest
  price. `shownOffer` in `basket-view.ts` is today's lookup.
- The preferred supermarket: a chain id on the line (`preferredSupermarketId`, velista
  `0135`), null for any. `LineSupermarketSheet` writes it for one line through
  `updateLine`. Backend `0283` adds it to each basket entry and adds one write for a row.
- The row sheet (`SettleSheet`) has no link to the product page today. The default row no
  longer offers one, so the sheet gains it (target state 9).
- The product page link: `productPagePath` in `libs/velista/platform`, and the page's
  `productLink`, null for a guest because every catalog read needs an account.
- The comments sheet: `CommentsSheet` in `libs/velista/feature-lists`, routed today as
  `lines/:lineId/comments` over the list page and the line page.
- The popover: `AnchoredPopover` in `libs/velista/ui` and its choice frame, as the view
  picker uses it (`view-picker.ts`).
- The tints: the status fills are `--app-status-success-bg` and `--app-action-quiet-bg`,
  both a 10% alpha (`$app-status-fill` in `_themes.scss`) over an `-rgb` channel set
  (`--app-mint-400-rgb` and `--app-amber-500-rgb`).
- Contrast, measured on the mock's live pages: `basket-row.scss` sets
  `.is-done .caption, .is-done .from { opacity: 0.7 }`, which gives 3.2:1 on Day for the
  caption of a bought or not available row, today too. A pressed fill stacked on the row
  tint gave 4.46:1. Both are fixed in target state 10.

### Target state

1. **The layout.** `BasketRow` takes `layout: ListRowLayout` (default `'default'`). The basket
   page passes `listRows.layout()` at both places it draws a row. A crossed row (left the
   list, bought elsewhere) is the same in both views, as today.
2. **The compact view** is today's row with the tint of item 8 and the fix of item 10. A
   press on the row still opens the row sheet, and its price stays in the caption.
3. **The default block.** A 64 px photo (`--app-line-picture-size`) beside three lines:
   - the name, one line, cut with an ellipsis;
   - the list names, then what happened (who got it, who said they had none, skipped for
     now). One line: the status gives way first, and the list names only when they alone do
     not fit;
   - the price line (item 5), or nothing on a row with no price at all (a line with no
     product).
   The lines are 24, 20 and 20 px tall at the normal text size, so the block and the photo
   are both 64 px and every row is one height. The block's height is a **minimum**: the
   lines are sized relative to the text, so a larger text size grows the row and clips
   nothing. The status lines that today sit under the caption (`section`, `shelf`, `usual`,
   `from`, `skipped`, `touched`) fold into the second line in that order of priority after
   the lists; any that do not fit are cut, and the row's accessible name carries all of
   them.
4. **The right column.** The amount as plain text on the name's line, in the short form it
   has today, and not a control. Under it, level with the price line, a pencil button, 44 by
   44, the one control of the column: it opens the row sheet, as the row's body does today.
   Its accessible name is "Edit {name}". A new `PencilIcon` in
   `libs/velista/ui/src/lib/icons/icons.ts` (a stroked pencil at the 1.8 stroke of the other
   icons; the filled `edit-icon` of `libs/shared/ui` does not match them). The rest of the
   row is not a control and opens nothing.
5. **The price line**, "€0.50 at [logo] Mercadona ▾" ("0,50 € en …"): the price of one pack
   at the preferred supermarket, or at the cheapest supermarket when the line has none
   chosen (or when the row's lines disagree, see O3). "No price at Deza" when that chain
   lists the product without a price. The chain's logo at 16 px, or its initial when it has
   no logo or the logo does not load. Drawn 20 px tall with a 44 px target. A press opens
   the prices popover. The amount is not multiplied into the line.
6. **The prices popover.** `AnchoredPopover` in its choice frame, under the price line. No
   visible title; its accessible name is "Price at each supermarket". One row per chain of
   the profile that lists the product, cheapest first: the logo, the chain's name, the price
   per unit (kg, L), "Cheapest" under it when the prices differ and this is the lowest, the
   pack price on the right, and under it the total when the amount is more than one
   ("€5.90 for 2"). "No price" for a chain that lists it without one.
   - **It is a choice** (`menuitemradio`, `aria-checked`). A press on a chain sets it as the
     preferred supermarket of every line of the row through backend `0283`, and closes the
     popover. A press on the chosen chain clears it (null), and the row shows the cheapest.
     Focus returns to the price line.
   - The chosen row has the quiet amber background (`--app-action-quiet-bg`, the bottom
     bar's current tab) and its name in `--app-action-quiet-fg`, semibold; no tick. Hover
     and press are the neutral grey. The selection is told by weight as well as colour.
   - When the caller may not write every line of the row (`canWrite` false on an entry, a
     guest), the popover is a plain list: no choice, no hover, the chosen row still marked.
7. **The bar.** Under the block, the row's padding on both sides: one bordered container on
   the raised surface (`--app-surface-raised`), split into three parts by the same light
   line as its border (`--app-border-subtle`). Every part is 44 px tall; text is regular
   weight.
   - **Bought**, 35% of the bar: the circle and "Bought" when not bought, the filled tick and
     "Bought" in the success colour on the 10% success fill when bought. A press does what
     the status circle does today (settle all, or take the buy back). Static, not a button,
     where the circle is static today.
   - **Not today**, the clock and "Not today" in the quiet amber, taking the space left.
     Pressed (the row is skipped) it has the 10% amber fill. A press skips, or takes the
     skip back. Off where Bought is static.
   - **Comments**, the comment icon and the row's total, the sum of its entries'
     `commentCount` (backend `0281`), with no number at 0 or unknown. A press opens the
     comments (item 11).
   - Spacing: 12 px above the block, 16 px between the block and the bar (so the price
     line's target clears the bar), 12 px under the bar.
8. **The tint.** Two theme tokens in `_themes.scss`, for both themes, a 5% alpha over the
   same channels as the status fills: one for a bought row (mint) and one for any other
   state that is not pending (amber: skipped, not available, partly bought). Names are the
   builder's, for example `--app-row-done-bg` and `--app-row-held-bg`. The row's host takes
   the background by state, in both views. No component writes a colour (rule T1).
9. **The product page** is reached from the row sheet: its product heading links to the
   product page through `productLink` (not for a guest).
10. **Contrast.** Remove the 70% opacity of a done row's caption and `from` line in
    `basket-row.scss`; the muted name and the glyph already say the row is done. The bar's
    raised surface keeps a pressed fill off the tint. `contrast.spec.ts` covers the new
    tokens: the muted, secondary and primary text, the success and quiet amber text, each on
    the ground with each tint, and on the pressed fills.
11. **The comments.** A row with one entry opens that line's `CommentsSheet` as a sheet over
    the basket (a new route in `basketSheetRoutes`, addressed under the row, for example
    `rows/:rowKey/comments/:lineId`, following the sheet rules of CLAUDE.md). A row with
    several entries opens a choice of its lists, each with its count, in the choice frame of
    `AnchoredPopover`, and a choice opens that line's sheet. See O1.
12. **Over a bought row**, Not today and They had none go through `BasketStore` as today;
    backend `0282` takes the buy back in the same write.
13. **Words.** Reuse `line.indicator.bought` (Bought / Comprado) and `basket.skip.action`
    (Not today / Hoy no). New keys in `en` and `es` for the price line ("{price} at {chain}"
    / "{price} en {chain}", "No price at {chain}" / "Sin precio en {chain}"), the popover
    ("Price at each supermarket" / "Precio por supermercado", "Cheapest" / "Más barato",
    "No price" / "Sin precio", "{total} for {count}" / "{total} por {count}"), and the
    accessible names.
14. **Accessible names.** Each bar part names the product ("Bought, Strawberry yogurt",
    "Not today, Strawberry yogurt", "3 comments on Strawberry yogurt"); Bought and Not today
    carry `aria-pressed`. The price line: "Price: 3.99 at El Jamón. Prices at each
    supermarket". The row is a list item whose name is the product, so a screen reader
    hears the row before its controls. Logos are decorative; the chain's name is read.

### Scope

- Work in `feature-shopping-lists` (the row, the page, the sheet's product link, the comments
  route and its choice popover, the prices popover), `feature-shell` (the route), `ui` (the
  two tokens in `_themes.scss`, `PencilIcon`, the contrast spec), `models` and `data-access`
  (the entry's `commentCount` and `preferredSupermarketId` from backend `0281` and `0283`,
  the store call for the row's supermarket), and the i18n files.
- Do not change the zone list, the line row or the product page.

### Constraints

- Angular conventions of CLAUDE.md: standalone, `OnPush`, signals, `input()` and `output()`.
- Rule D1 for the row: values in, events out. The page owns every store call.
- Rule T1 and the hygiene and contrast specs: colours only through tokens.
- The velista icon rule: icons are components in `icons.ts`. The row uses `CircleIcon`,
  `CheckFilledIcon`, `ClockIcon`, `CommentIcon`, `ChevronDownIcon` and the new `PencilIcon`.
- The sheet rules of CLAUDE.md: the comments sheet is addressed under the `sheet` segment
  through `sheet()`, and its back control names a fallback.
- Dates and money through `Intl`.
- No dashes as punctuation in copy or comments. Copy for people not at home with apps.

### Action boundaries

- Stop and ask if backend `0281`, `0282` or `0283` is not on `dev` and the owner has not said
  to build against a fake.
- Stop and ask if `CommentsSheet` cannot open over the basket without its list page, and say
  what it needs.
- Stop and ask if the mock shows anything this plan does not list.

### Progress evidence

The specs of section 3; `npx nx affected -t lint test`; `npx nx build velista`; a walk on a
slot at 390 by 844 and 360 by 800, Day and Night, English and Spanish, with a profile that
has prices: choose Default and Compact and see the rows change; press Bought, Not today,
comments, the pencil and the price line on a pending row, a bought row and a row with no
product; choose and clear a supermarket in the popover and see the row's price follow; raise
the device's text size and see the rows grow; check that no label in the bar is cut at 360.

## 1. The mock's boards

The boards of `apps/velista/plans/mocks/compact-basket-row/`:

1. `Default.dc.html`, `DefaultEs.dc.html`: the default view, Day, English and Spanish. The
   top rows show each state: bought (green row, Bought pressed, three comments), skipped
   for now (amber row, Not today pressed, "No price at Deza"), a line with no product (no
   price line, two comments), they had none (amber row).
2. `DefaultEs360.dc.html`: Spanish at 360, the narrowest width.
3. `DefaultLargeText.dc.html`: the text 30% larger; every row grows, nothing is cut.
4. `DefaultNight.dc.html`, `DefaultEsNight.dc.html`: Night.
5. `PricesSelected.dc.html`, `PricesSelectedEsNight.dc.html`: the popover on a Nocilla asked
   for twice, El Jamón chosen, Mercadona cheapest.
6. `PricesNone.dc.html`: the same with nothing chosen; the row shows Mercadona, the
   cheapest.
7. `Compact.dc.html`, `CompactNight.dc.html`: the compact view, today's row with the tint.

The comment counts and El Jamón as the chosen supermarket are sample values; the rest is
real staging data for postal code 14013 and its nearby codes.

## 2. The default row

From the top: 12 px; the photo beside the three line block, the amount on the name's line
and the pencil level with the price line; 16 px; the bar; 12 px. A bought row's name is
muted as today, its caption is not faded.

## 3. Specs

1. `BasketRow` in `'compact'` draws today's row (the status circle, no bar), and a press on
   it opens the sheet.
2. In `'default'` it draws the block, the amount as text, the pencil and the bar, and no
   status circle; a press on the row's text opens nothing; the pencil opens the sheet.
3. The second line keeps the list names and cuts the status first.
4. The price line shows the preferred chain's pack price, the cheapest with none chosen,
   "No price at …" for a listed chain without a price, and nothing on a row with no price.
5. The popover lists the chains cheapest first, marks "Cheapest" only when the prices
   differ, shows a total only above one, marks the chosen chain, emits a choice, emits a
   clear on the chosen chain, and is a plain list when the caller cannot write every line.
6. Bought: not pressed on a pending row, pressed on a bought row; a press emits `settle` or
   `revert` as the circle did; static where the circle is static today.
7. Not today: pressed on a skipped row; a press emits the skip or the unskip; off where
   Bought is static.
8. Comments: shows the sum of the entries' counts, no number at 0 or unknown; one entry
   opens its sheet, several open the choice.
9. The host carries the bought tint on a bought row and the held tint on skipped, not
   available and partly bought rows, in both layouts; none on a pending row.
10. A done row's caption is not faded, in both layouts.
11. The basket page passes the store's layout, and a choice in the picker changes the rows.
12. The token and contrast specs pass with the two new tokens.

## 4. Acceptance criteria

- Choosing Compact or Default on the basket visibly changes the rows.
- Every default row is one height at the normal text size and grows with larger text.
- Every action of the bar works from the row without opening the sheet.
- Choosing a supermarket in the popover changes the row's price line for everyone.
- Not today and They had none on a bought row leave it skipped or not available, not bought.

## 5. Open questions for the owner

- **O1.** A row asked for by several lists: the comments part opens a choice of the lists
  (as written in target state 11), or the row sheet?
- **O2.** A row bought in part: is Bought pressed, or only on a fully bought row (as
  written)? And does Not today on a row bought in part also remove the part that was
  bought? Backend `0282` asks the same question.
- **O3.** A row whose lines have different preferred supermarkets (two lists chose two
  chains): the row shows the cheapest and the popover marks none (as written), or the
  chain of the oldest line?

## Not in this plan

- A live comment count when somebody else comments: the count is the last basket read's.
- A menu in the pencil's place: a later plan.
- Similar products at other chains in the popover: most own brand products are sold by one
  chain, so their popover lists one supermarket.
