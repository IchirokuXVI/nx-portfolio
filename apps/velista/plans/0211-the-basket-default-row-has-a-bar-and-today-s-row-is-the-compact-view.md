# 0211: the basket's default row has a bar, and today's row is the compact view

> Decided on 2026-12-02. Velista `0202` put the view picker on the basket page (the tools row
> and the basket's menu), but the basket draws one row whatever the picker says. Only the
> buy reels of the row sheet follow it (velista `0204`). A person who chooses Compact on the
> basket sees nothing change, and the owner reported exactly that. The owner's decisions,
> reached over nine rounds of the mock and one review:
>
> - **Today's basket row becomes the compact view**, unchanged but for the row tint and the
>   contrast fix below. A press on a compact row still opens the row sheet.
> - **The default view is a new row**, and it stays the first view on a new device. A 64 px
>   photo beside one block of three lines: the name; the list names, then what happened;
>   the price of one pack at the line's preferred supermarket with the chain's logo. On the
>   right, the amount as plain text, and at the bottom of the block a pencil button, the
>   only way from this row to the row sheet. The row itself opens nothing. Under the block,
>   one bar of three parts: Bought, Not today (or They had none), comments.
> - **Every default row has one height** at the normal text size: the photo is exactly as
>   tall as the three lines, and the third line is reserved even on a row with no price.
>   The height is a minimum, so larger text grows every row and clips nothing.
> - **The list names come before the status**: on the second line the status is cut first.
> - **The price line opens a popover of prices** at each supermarket. It is a choice: a press
>   makes that supermarket the preferred one of every line of the row, for everyone in those
>   lists; a press on the chosen one clears it, and the row then shows the cheapest. No
>   "Any supermarket" row. The chosen row has a quiet amber background and the word
>   "Selected", beside "Cheapest" when it is also the cheapest ("Selected · Cheapest"). One
>   visible line says the choice is for everyone on the list. A notice under the row says
>   what was chosen, with Undo.
> - **Who may choose (temporary rule).** A person whose edit would send a line back for
>   approval cannot choose from the basket: for them the popover is a plain list with one
>   quiet line saying to change it from the list. Backend `0283` says per entry who may.
> - **A row that is not wanted is tinted**, in both views: 5% green when bought, 5% amber in
>   any other state. Pressed parts have the 10% fills.
> - **From the row, a person only takes back their own buy** (velista `0151`). On a row
>   somebody else bought, Bought shows it and opens the sheet, and Not today is off.
> - **Not today on a row I bought removes my buy and marks it skipped; They had none on it,
>   from the sheet, removes it and marks it not available** (backend `0282`).
> - **A row they had none of** shows "They had none" in place of Not today, pressed, in red
>   words on the amber fill. A press takes the close back. Bought stays unpressed there and
>   buys. "They had none" is still set only from the pencil's sheet.
> - **A row bought in part** shows the half circle on Bought, `aria-pressed="mixed"`; a
>   press buys the rest. Not today there skips only what is left and keeps the part bought.
> - **A guest** sees the comments part, off, so a person without an account learns that
>   comments exist.
> - **The comments part opens one sheet for the row** (velista `0212`).
> - The words are the app's own: Bought / Comprado, Not today / Hoy no, They had none / No
>   había. The bar's text is regular weight, its border and dividers one light line. No
>   "0" on comments.
>
> **The mock is approved**: `apps/velista/plans/mocks/compact-basket-row/`, published at
> https://claude.ai/artifact/B5zmNMPY2s42unE65AZZi5. Every frame is a screenshot of staging
> with the design applied, so the pixels and icons are the app's own. Take the look from
> its boards and the notes in its `canvas.json`; section 1 lists them.
>
> Linked plans, all needed before this one ships, or released with it:
>
> - velista `0212`: the comments sheet of a row. The comments part opens it.
> - backend `0281`: a basket row counts each line's comments. Without it the comments part
>   has no number.
> - backend `0282`: Not today and They had none on a bought row take the buy back. Without
>   it both are refused on a bought row.
> - backend `0283`: the basket read carries each line's preferred supermarket and whether
>   the person may choose it here, and one write sets it on all the lines of a row. Without
>   it the price line can only show the cheapest and the popover cannot choose.

## Brief for the agent

### Objective

Give `BasketRow` a `layout` input. In `'compact'` it draws today's row. In `'default'` it
draws the row of section 2: the three line block with the price line and its prices popover,
the amount and the pencil, and the bar. The basket page passes `ListRowsStore.layout()`, so
the picker the page already has changes the rows. Tint a row that is not wanted in both
views, and fix the faded caption of a done row. Move the tests that press the row's circle
to the controls each view has.

### Context

- The picker exists (velista `0202`): `ListRowsStore` (`libs/velista/data-access`) holds the
  layout per device, `'default'` when nothing is stored, and the basket page already writes
  it (`basket-page.html`, the `lib-view-picker` in the tools row). The page draws
  `lib-basket-row` in two places and passes it no layout.
- `BasketRow` (`libs/velista/feature-shopping-lists/src/lib/basket-row/`) is plain values in,
  events out (rule D1). It emits `settle`, `revert`, `open`, `changeProduct`. Its status
  control (`statusIsButton`, `toggle`, `statusLabel`, `statusGlyph`) has three outcomes:
  `revert` on a row this person settled, `open` on a row somebody else settled (velista
  `0151`), `settle` otherwise. `statusGlyph` has five shapes: wanted (`CircleIcon`), partly
  (`HalfCircleIcon`), bought (`CheckFilledIcon`), unavailable (`SlashCircleIcon`), skipped
  (`ClockIcon`). Three cases have nothing to press: the trip is finished, the row is
  removed, it was closed through another basket. Its photo opens large since PR #1138 (the
  text is not a control; the photo still is). Inputs it already takes and that the default
  row must place: `busy`, `took`, the notices, the change mark, the search highlight, the
  approval state.
- `BasketStore` has `skip(rowKey)` and `unskip(rowKey)`, `settle` (with outcome `BOUGHT` or
  `NOT_AVAILABLE`) and `revert` (target `UNITS` or `CLOSE`). Every row write carries
  `lineIds`.
- Prices: each `BasketProduct` carries `offer` (the cheapest), `offers` (one per price scope
  that lists it, cheapest first, with `price`, `unitPrice`, `unitPriceLabel`) and `atShop`
  (the price at the shop the basket is read at). The basket read's `scopes` name each
  scope's chain (`supermarketId`, `supermarketName`, `logoUrl`). One chain has several
  scopes; group by chain and keep the lowest price. `shownOffer` in `basket-view.ts` is
  today's lookup. Kilo pieces carry their price per kilo (velista `0179`).
- `lib-chain-logo` in `libs/velista/ui` draws a chain's logo, or its initial.
- The preferred supermarket: a chain id on the line (`preferredSupermarketId`, velista
  `0135`). `LineSupermarketSheet` writes it for one line from the zone list. Backend `0283`
  adds it and `canChooseSupermarket` to each basket entry, and one write for a row.
- "Change product": the compact row draws a swap control on a row with a cheaper mark
  (velista `0140`, `canChange`). The row lists sheet already offers "Change product"
  (`row-lists-sheet.html`, `basket.lists.changeProduct`).
- The row sheet (`SettleSheet`) has no link to the product page today.
- The product page link: `productPagePath` in `libs/velista/platform`. Every catalog read
  needs an account, so a guest has none.
- The popover: `AnchoredPopover` in `libs/velista/ui` and its choice frame, as the view
  picker uses it (`view-picker.ts`), including its `handleBackWhile` for Android's back.
- The tints: the status fills are `--app-status-success-bg` and `--app-action-quiet-bg`,
  both a 10% alpha (`$app-status-fill` in `_themes.scss`) over each theme's `-rgb` channel
  (on Day the success fill is over `--app-mint-600-rgb`). Read the channel each theme uses;
  do not take it from the mock.
- The red of a shop that had none: `--app-status-danger-fg` (velista `0002`; the shelf note of
  `basket-row.scss` already uses it).
- Contrast, measured on the mock's live pages: `basket-row.scss` sets
  `.is-done .caption, .is-done .from { opacity: 0.7 }`, which gives 2.82:1 on Day for the
  caption of a bought or not available row, today too.
- The e2e suite that gates the staging deploy, `velista-luna-e2e`, presses the row's circle
  by its name ("Mark {name} as got") and by `.status` (`guest.spec.ts`, `member.spec.ts`).

### Target state

1. **The layout.** `BasketRow` takes `layout: ListRowLayout` (default `'default'`). The basket
   page passes `listRows.layout()` at both places it draws a row. A new device starts on
   Default. A crossed row (left the list, bought elsewhere) is the same in both views, as
   today. The typing results under the field always draw the compact row.
2. **The compact view** is today's row with the tint of item 8 and the fix of item 10. A
   press on the row still opens the row sheet, its price stays in the caption, and it keeps
   its swap control.
3. **The default block.** A 64 px photo beside three lines:
   - the name, one line, cut with an ellipsis, with the change mark and the search
     highlight as today;
   - the list names, then what happened: who got it, who said they had none, skipped for
     now, waiting for approval, and the status lines that today sit under the caption
     (`section`, `shelf`, `usual`, `from`) in that order. One line: the status gives way
     first, and the list names only when they alone do not fit. The row's accessible name
     carries all of it;
   - the price line (item 5), or an empty line of the same height on a row with no price.
   The lines are 24, 20 and 20 px tall at the normal text size, so the block and the photo
   are both 64 px and every row is one height. The block's height is a **minimum**: the
   lines are sized relative to the text, so a larger text size grows the row and clips
   nothing. New tokens for the photo (a basket row token; the shared
   `--app-line-picture-size` stays 44), the three line heights and the 16 px gap, in the
   token files and nowhere else.
4. **The right column.** The amount as plain text at the top, in the short form it has
   today, and not a control; `took` flashes it as it flashes the amount today. At the
   bottom of the block, a pencil button, 44 by 44, the one control of the column: it opens
   the row sheet, as the row's body does today. Its accessible name is "Edit {name}". A new
   `PencilIcon` in `libs/velista/ui/src/lib/icons/icons.ts` (a stroked pencil at the 1.8
   stroke of the other icons). The default row draws no swap control: "Change product" is
   reached from the pencil's sheet. Check that it is reachable from there; if it is not, add
   it to the row sheet and say so in the PR.
5. **The price line**, "€0.50 at [logo] Mercadona ▾" (`catalog.row.priceAt`): the price of
   one pack, in this order of choice:
   - the shop the basket is read at, when there is one (`atShop`): you are standing in it.
     "No price here" when that shop has none;
   - else the preferred supermarket of the row's lines, when they all agree;
   - else the cheapest supermarket, with nothing marked (lines that disagree, O3, or none
     chosen).
   "No price at Deza" (`list.row.noPrice` with the chain) when that chain lists the product
   without a price. A kilo piece shows its price per kilo as velista `0179` does. The chain's
   logo through `lib-chain-logo` at 16 px. Drawn 20 px tall with a 44 px target, a button
   with `aria-haspopup` and `aria-expanded`. Its `ChevronDownIcon` turns over while the
   popover is open. A press opens the prices popover. The amount is not multiplied into the
   line. The basket's total follows the prices the rows show.
6. **The prices popover.** `AnchoredPopover` on its own surface, in its choice frame without
   hairlines and without a tick column, under the price line. No visible title; its
   accessible name is `catalog.product.pricesTitle`. One row per chain of the profile that
   lists the product, cheapest first: the logo, the chain's name, the price per unit (kg,
   L), and under it the marks, the pack price on the right, and under it the total when the
   amount is more than one ("€5.90 for 2").
   - **Marks.** "Selected" (`--app-action-quiet-fg`, semibold) on the chosen chain, and
     "Cheapest" (the success colour) on the lowest price when the prices differ. When one
     chain is both: "Selected · Cheapest". "No price" for a chain that lists it without
     one. The chosen row also has the quiet amber background (`--app-action-quiet-bg`) and
     its name semibold, so the choice is told by word, weight and colour.
   - **A choice** when every entry of the row has `canChooseSupermarket`: `menuitemradio`
     rows with `aria-checked`. A press on a chain sets it on every line of the row (backend
     `0283`) and closes the popover; a press on the chosen chain clears it, and the row
     shows the cheapest. Under the rows, one visible line in the muted colour: "Everyone on
     {lists} sees your choice" (the words of `list.supermarket.body`, as a new key with the
     row's list names). Hover and press are the neutral grey.
   - **A plain list** otherwise (a writer whose choice would reopen approval, a reader, a
     guest): `role="list"`, no hover, no press, the chosen chain still marked "Selected",
     and one quiet line in its place: "You can change the supermarket from the list" ("Puedes
     cambiar el supermercado desde la lista").
   - **Keyboard and focus.** Focus goes to the chosen row, or the first. Up and Down move
     between rows, Home and End to the ends, Enter and Space choose. Escape and Android's
     back gesture close it (`handleBackWhile`, as the view picker). Focus returns to the
     price line.
   - **After a choice**, the row's notice slot says what happened, with Undo: "El Jamón for
     everyone on Weekly shop. Undo" ("El Jamón para todos en Weekly shop. Deshacer"). Undo
     writes back the value the lines had. A refusal (`basket_row_supermarket_locked`,
     `supermarket_not_found`) is said in the same slot, with no Undo.
7. **The bar.** Under the block, the row's padding on both sides: one bordered container on
   the raised surface (`--app-surface-raised`), split into three parts by the same light
   line as its border (`--app-border-subtle`). Every part is at least 44 px tall and grows
   with the text; text is regular weight. Bought takes 35%, comments its content, the
   second part the rest. While the row is `busy`, the bar carries `aria-busy` and its parts
   are off. The row's notices sit under the bar, as they sit under the row today.
   - **Bought and the second part, by the row's state:**

     | Row | Bought shows | A press on Bought | Second part | A press on it |
     |---|---|---|---|---|
     | Wanted | circle, "Bought", not pressed | buys all that is left | clock, "Not today" | skips |
     | Skipped | circle, "Bought", not pressed | buys all that is left, which ends the skip | filled clock, "Not today", pressed, amber fill | takes the skip back |
     | Bought in part | half circle, "Bought", `aria-pressed="mixed"` | buys the rest | clock, "Not today" | skips what is left; the part bought stays |
     | Bought by me | filled tick, "Bought", pressed, success fill | takes my buy back | clock, "Not today" | takes my buy back and skips (backend `0282`), with a notice |
     | Bought by somebody else | filled tick, "Bought", pressed, success fill | opens the row sheet | off | nothing |
     | They had none | circle, "Bought", not pressed | buys all that is left; the buy replaces the close | slashed circle, "They had none", pressed, amber fill, red glyph and words | takes the close back; on somebody else's close it opens the row sheet (velista `0151`) |
     | Trip finished, removed, or closed through another basket | the state's glyph and word, static (off on a wanted row) | nothing | the skip or the close, static, when the row has one; else off | nothing |

     On those rows the comments part and the pencil still open, to read.

     "Bought in part" uses the app's half circle, and its name says how many of how many
     ("Bought 1 of 3, Strawberry yogurt. Buy the rest").
   - **Off** means `aria-disabled="true"` with a name that says why ("Not today is off: Ana
     bought it"), drawn in the muted text colour, not the 50% disabled style.
   - **Over a buy**, Not today sends the units the person saw bought (`bought`, backend
     `0282`). A notice under the row says what happened: "Your buy was taken back. Skipped
     for now" ("Se quitó tu compra. Hoy no"). No Undo. A stale answer uses today's stale
     notice; `basket_row_bought_by_other` opens the row sheet.
   - **Comments**: the comment icon and the row's count, the sum of its entries'
     `commentCount` that are not null (backend `0281`), with no number at 0 or when every
     count is null. A press opens the row's comments sheet (velista `0212`). For a guest the
     part is drawn, off: `aria-disabled="true"`, the muted colour, its name "Comments need
     an account" ("Los comentarios necesitan una cuenta"). No link to register (rule C2).
   - **Spacing**: 12 px above the block, 16 px between the block and the bar (so the price
     line's target clears the bar), 12 px under the bar.
8. **The tint.** Two theme tokens in `_themes.scss`, for both themes, a 5% alpha over the
   same channel as that theme's status fill: one for a bought row and one for any other
   state that is not wanted (skipped, not available, bought in part). Names are the
   builder's, for example `--app-row-done-bg` and `--app-row-held-bg`. The row's host takes
   the background by state, in both views. No component writes a colour (rule T1).
9. **The product page** is reached from the row sheet: a "Product page" link under its title,
   whose URL the sheet works out itself with `productPagePath`. Not for a guest.
10. **Contrast.** Remove the 70% opacity of a done row's caption and `from` line in
    `basket-row.scss`; the muted name and the glyph already say the row is done. The bar's
    raised surface keeps a pressed fill off the tint. `contrast.spec.ts` covers the new
    pairs: the muted, secondary and primary text, the success and quiet amber text, each on
    the ground with each tint and on the pressed fills; `--app-status-danger-fg` on the
    amber pressed fill over the raised surface; and the muted text of an off part.
11. **Words.** Reuse `line.indicator.bought` (Bought / Comprado), `basket.skip.action` (Not
    today / Hoy no), `basket.settle.none` (They had none / No había), `catalog.row.priceAt`,
    `list.row.noPrice`, `catalog.product.pricesTitle`. New keys in `en` and `es` for:
    "Selected" / "Elegido", "Cheapest" / "Más barato" (`catalog.product.cheapest` is
    capitals, for a card), "{total} for {count}" / "{total} por {count}", "No price here" /
    "Sin precio aquí", the popover's two lines, the notices, the comments part's guest name,
    "Product page" / "Ficha del producto", and the accessible names.
12. **Accessible names.** Each bar part names the product ("Bought, Strawberry yogurt",
    "Not today, Strawberry yogurt", "They had none, Coffee granita", "3 comments on
    Strawberry yogurt"); Bought and the second part carry `aria-pressed` (`mixed` for a
    part bought); a part that opens the sheet says so ("Bought by Ana, Strawberry yogurt.
    Details"). The price line: "Price: €3.99 at El Jamón. Price at your supermarkets". The
    row is a list item whose name is the product, so a screen reader hears the row before
    its controls. Logos are decorative; the chain's name is read.
13. **Live updates and the fake.** `applyBasketPatch` carries the entry's
    `preferredSupermarketId` and `canChooseSupermarket` and keeps the last `commentCount`.
    `BasketMemory` implements the new writes (the row's supermarket, `bought` on the skip
    and the close) and the new fields, so the specs and the routes marked
    `WORKS_WITHOUT_BACKEND` behave as the server does.
14. **The tests that press the circle move** (the e2e suite gates the staging deploy):
    - each `BasketRow` spec states its layout; the existing ones take `'compact'`;
    - `velista-luna-e2e` presses the controls by the names each view has: in Default, the
      Bought part and the pencil ("Edit {name}"), not "Mark {name} as got" and not
      `.status`;
    - one e2e case per view: the guest suite in Default, one member case in Compact.

### What differs between the two views

| | Compact | Default |
|---|---|---|
| A press on the row | opens the row sheet | nothing |
| The row sheet | the row's body, or the amount | the pencil |
| The state and buying | the circle at the leading edge | the Bought part of the bar |
| Not today | in the row sheet | in the bar |
| They had none | in the row sheet; the circle shows it | in the row sheet; the bar shows it |
| The price | in the caption, no popover | the price line and its popover |
| Choosing a supermarket | not here | the popover |
| Comments | not here | the bar's comments part |
| "Change product" | the swap control on the row | in the row sheet |
| The photo | 44 px, opens large | 64 px, opens large |
| The tint | yes | yes |

### Scope

- Work in `feature-shopping-lists` (the row, the page, the sheet's product link, the prices
  popover), `feature-shell` (nothing beyond velista `0212`'s route), `ui` (the tokens in
  `_themes.scss` and the token files, `PencilIcon`, the contrast spec), `models` and
  `data-access` (the entry's fields from backend `0281` and `0283`, the store calls, the
  patch path and `BasketMemory`), `velista-luna-e2e`, and the i18n files.
- Do not change the zone list, the line row or the product page.

### Constraints

- Angular conventions of CLAUDE.md: standalone, `OnPush`, signals, `input()` and `output()`.
- Rule D1 for the row: values in, events out. The page owns every store call.
- Rule T1 and the hygiene and contrast specs: colours and sizes only through tokens.
- The velista icon rule: icons are components in `icons.ts`. The row uses `CircleIcon`,
  `HalfCircleIcon`, `CheckFilledIcon`, `SlashCircleIcon`, `ClockIcon`, a new
  `ClockFilledIcon` (the pressed Not today, so the press is told by shape as well as fill),
  `CommentIcon`, `ChevronDownIcon` and the new `PencilIcon`.
- Dates and money through `Intl`.
- No dashes as punctuation in copy or comments. Copy for people not at home with apps.

### Action boundaries

- Stop and ask if velista `0212` or backend `0281`, `0282` or `0283` is not on `dev` and the
  owner has not said to build against a fake.
- Stop and ask if the mock shows anything this plan does not list.

### Progress evidence

The specs of section 3; `npx nx affected -t lint test`; `npx nx build velista`; the e2e suite
on a slot; a walk on a slot at 390 by 844 and 360 by 800, Day and Night, English and Spanish,
with a profile that has prices: choose Default and Compact and see the rows change; press
every part of the bar on a wanted row, a row bought by me, by somebody else, in part, a row
they had none of, and a row with no product; choose and clear a supermarket in the popover,
see the row's price follow and the notice's Undo put it back; as a plain writer on an
approved line, see the plain list; as a guest, see comments off; raise the device's text
size 40% and see the rows and the bar grow with no label cut; check that no label in the bar
is cut at 360.

## 1. The mock's boards

The boards of `apps/velista/plans/mocks/compact-basket-row/`:

1. `Default`, `DefaultEs`: the default view, Day, English and Spanish. The top rows: bought
   by me (green row, Bought pressed, three comments), skipped (amber row, Not today pressed
   with the filled clock, "No price at Deza"), a line with no product (an empty price line,
   two comments), they had none (amber row, "They had none" pressed in red).
2. `Default360`, `DefaultEs360`: English and Spanish at 360, the narrowest width, scrolled
   so the "They had none" / "No había" part shows whole.
3. `DefaultLargeText`: the text 30% larger; every row grows, nothing is cut.
4. `DefaultNight`, `DefaultEsNight`: Night.
5. `States`: bought by somebody else (Not today off), a row of two lists with the notice and
   its Undo after a supermarket was chosen, bought in part (the half circle).
6. `Finished`: a finished trip; nothing on the bar can be pressed.
7. `Guest`: a guest; comments off, and the prices popover as the plain list with its line.
8. `PricesSelected`, `PricesSelectedEsNight`: the popover on a Nocilla asked for twice, El
   Jamón selected, Mercadona cheapest, and the line about everyone.
9. `PricesBoth`: the chosen chain is also the cheapest ("Selected · Cheapest").
10. `PricesNone`: nothing chosen; the row shows Mercadona, the cheapest.
11. `Compact`, `CompactNight`: the compact view, today's row with the tint.
12. `RowComments`, `RowCommentsChosen`, `RowCommentsEsNight`: velista `0212`'s sheet.

Contrast measured on the boards' live pages: 21 text and glyph pairs pass in Day and Night,
among them "They had none" on the amber fill (5.94:1 Day, 5.30:1 Night) and an off part in
the muted text (5.33:1 Day, 6.66:1 Night).

The comment counts, the second list, the other person and El Jamón as the chosen supermarket
are sample values; the rest is real staging data for postal code 14013 and its nearby codes.

## 2. The default row

From the top: 12 px; the photo beside the three line block, the amount at the top of the
right column and the pencil at its bottom, beside the price line; 16 px; the bar; 12 px. A
bought row's name is muted as today, its caption is not faded.

## 3. Specs

1. `BasketRow` in `'compact'` draws today's row (the status circle, no bar), and a press on
   it opens the sheet.
2. In `'default'` it draws the block, the amount as text, the pencil and the bar, and no
   status circle; a press on the row's text opens nothing; the pencil opens the sheet.
3. The second line keeps the list names and cuts the status first; a row with no price keeps
   the third line's height.
4. The price line: the shop when the basket is read at one, the preferred chain when the
   lines agree, the cheapest otherwise; "No price at …" and "No price here"; the price per
   kilo for a kilo piece.
5. The popover lists the chains cheapest first, marks "Cheapest" only when the prices differ,
   "Selected" on the chosen chain and both together, shows a total only above one, emits a
   choice and a clear, and is a plain list with its line when any entry lacks
   `canChooseSupermarket`. Keyboard: focus, arrows, Escape, focus back to the price line.
6. Bought and the second part, one spec per row of the table in target state 7, including
   `aria-pressed` and the event each press emits.
7. Comments: the sum of the counts that are not null, no number at 0 or all null; a press
   opens velista `0212`'s sheet; off for a guest with its name.
8. The host carries the bought tint on a bought row and the held tint on skipped, not
   available and partly bought rows, in both layouts; none on a wanted row.
9. A done row's caption is not faded, in both layouts.
10. The basket page passes the store's layout, and a choice in the picker changes the rows;
    the typing results stay compact.
11. The token and contrast specs pass with the new tokens and pairs.
12. `applyBasketPatch` keeps the count and carries the two new fields; `BasketMemory`
    answers the new writes as the server does.

## 4. Acceptance criteria

- Choosing Compact or Default on the basket visibly changes the rows.
- Every default row is one height at the normal text size and grows with larger text.
- Every action of the bar works from the row without opening the sheet, and no press from
  the row undoes somebody else's buy.
- Choosing a supermarket in the popover changes the row's price line for everyone, and
  nobody's choice from the basket sends a line back for approval.
- Not today on a row I bought leaves it skipped, not bought.
- The e2e suite passes in both views.

## 5. Questions the owner answered

- **O1.** A row asked for by several lists: the comments part opens one sheet with every
  list's comments (velista `0212`).
- **O2.** A row bought in part: Bought shows the half circle, `mixed`, and buys the rest.
  Not today skips only what is left and keeps the part bought.
- **O3.** A row whose lines have different preferred supermarkets: the row shows the
  cheapest and marks none, and a press in the popover sets every line.

## Not in this plan

- A live comment count when somebody else comments: the count is the last basket read's.
- A menu in the pencil's place: a later plan.
- Similar products at other chains in the popover: most own brand products are sold by one
  chain, so their popover lists one supermarket.
- Choosing a supermarket from the basket for a person whose edit would reopen approval: the
  owner's temporary rule keeps it on the zone list.
