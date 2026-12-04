> **PR:** [#1153](https://github.com/IchirokuXVI/nx-portfolio/pull/1153)

# 0211: the basket's default row has a bar, and today's row is the compact view

> Decided on 2026-12-02. Velista `0202` put the view picker on the basket page (the tools row
> and the basket's menu), but the basket draws one row whatever the picker says. Only the
> buy reels of the row sheet follow it (velista `0204`). A person who chooses Compact on the
> basket sees nothing change, and the owner reported exactly that. The owner's decisions,
> reached over nine rounds of the mock and two reviews:
>
> - **Today's basket row becomes the compact view**, unchanged but for the row tint, the
>   contrast fix and the shared price rule below. A press on a compact row still opens the
>   row sheet.
> - **The default view is a new row**, and it stays the first view on a new device. A 64 px
>   photo beside one block of three lines: the name; the list names, then what happened;
>   the price of one pack with the chain's logo. On the right, the amount as plain text, and
>   at the bottom of the block a pencil button, the only way from this row to the row sheet.
>   The row itself opens nothing. Under the block, one bar of three parts: Bought, Not today
>   (or They had none), comments.
> - **Every default row has one height** at the normal text size: the photo is exactly as
>   tall as the three lines, and the third line is reserved even on a row with no price.
>   The height is a minimum, so larger text grows every row and the bar, and clips nothing.
> - **The list names come before the status**: on the second line the status is cut first.
> - **The price line opens a popover of prices** at each supermarket. It is a choice: a press
>   makes that supermarket the preferred one of every line of the row, for everyone in those
>   lists; a press on the chosen one clears it, and the row then shows the cheapest. No
>   "Any supermarket" row. The chosen row has a quiet amber background, its name in the
>   amber words, and the word "Selected", beside "Cheapest" when it is also the cheapest
>   ("Selected · Cheapest"). No tick. One visible line says the choice is for everyone on
>   the list. A notice under the row says what was chosen, with Undo when Undo can restore
>   it.
> - **Who may choose (temporary rule).** A person whose edit would send a line back for
>   approval cannot choose from the basket: for them, as for a reader and a guest, the popover
>   is read only, a plain list with no line about why. Backend `0283` says per entry who may.
> - **One price rule for both views**: the shop, else the preferred chain when the lines
>   agree, else the cheapest. The rows, the basket's total and the price a buy records all
>   use it.
> - **A row that is not wanted is tinted**, in both views: 5% green when bought, 5% amber in
>   any other state. Pressed parts have the 10% fills.
> - **From the row, anyone on the basket takes back any buy** (the owner, 2026-12-03, which
>   replaced velista `0151`). Guests included: on a row somebody else bought, or bought by
>   two people, Bought takes the buy back and Not today acts, as on a row I bought.
> - **Not today on a bought row removes the buy and marks it skipped. They had none on a
>   bought row, from the row sheet, removes the buy and marks it not available** (backend
>   `0282`), whoever made the buy. For the second, the row sheet draws They had none on a
>   bought row with nothing left (target state 9).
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
> **This plan owns every velista piece of the linked backend plans**: the model fields, the
> mapper, the store calls, the fold paths and `BasketMemory`. Linked plans, all needed before
> this one ships, or released with it:
>
> - velista `0212`: the comments sheet of a row. The comments part opens it.
> - backend `0281`: a basket row counts each line's comments, on the entries the basket
>   serves. Without it the comments part has no number.
> - backend `0282`: Not today and They had none on a bought row take the buy back, whoever made it.
>   Without it both are refused on a bought row.
> - backend `0283`: the basket read carries each line's preferred supermarket and whether
>   the person may choose it here, and one write sets it on all the lines of a row. Without
>   it the price line can only show the cheapest and the popover cannot choose.

## Brief for the agent

### Objective

Give `BasketRow` a `layout` input. In `'compact'` it draws today's row. In `'default'` it
draws the row of section 2: the three line block with the price line and its prices popover,
the amount and the pencil, and the bar. The basket page passes `ListRowsStore.layout()` to the
rows of its main list. Put the choice of a row's price in one function that both views, the
total and a buy's recorded price use. Tint a row that is not wanted in both views, and fix
the faded caption of a done row. Move the tests that press the row's circle to the controls
each view has.

### Context

- The picker exists (velista `0202`): `ListRowsStore` (`libs/velista/data-access`) holds the
  layout per device, `'default'` when nothing is stored, and the basket page already writes
  it (`basket-page.html`, the `lib-view-picker` in the tools row). The page draws
  `lib-basket-row` in two places, the typing results under the field and the main list, and
  passes neither a layout. Each row sits in an `li` that the page owns.
- `BasketRow` (`libs/velista/feature-shopping-lists/src/lib/basket-row/`) is plain values in,
  events out (rule D1). It emits `settle`, `revert`, `open`, `changeProduct`. Its status
  control (`statusIsButton`, `toggle`, `statusLabel`, `statusGlyph`) had three outcomes:
  `revert` on a row this person settled, `open` on a row somebody else settled (velista
  `0151`), `settle` otherwise. Since the owner's change of 2026-12-03 it has two: `revert`
  on any `DONE` or `NOT_AVAILABLE` row, whoever settled it, and `settle` otherwise. `statusGlyph` has five shapes: wanted (`CircleIcon`), partly
  (`HalfCircleIcon`), bought (`CheckFilledIcon`), unavailable (`SlashCircleIcon`), skipped
  (`ClockIcon`). `ownBoughtUnits(row, meId)` counted the bought units that were the person's;
  it went with the owner's change of 2026-12-03.
- **Static and crossed rows.** In code, only a finished trip draws the status as a static
  glyph (`role="img"`). A removed row and a row bought elsewhere are crossed rows
  (`isCrossedOutRow`, `BOUGHT_ELSEWHERE`): a crossed name and one note line, no status
  control.
- **What the body is today.** The row's text (name, caption, status lines) sits inside
  `button.body`, whose `aria-label` (`label()`) is the row's accessible name; a press on it
  opens the row sheet. The photo opens large since PR #1138.
- Inputs the default row must place: `busy`, `took`, the notices, the change mark, the
  search highlight, the approval state, `priceMark` (`cheaper` at another chain,
  `notSoldHere`, `noPriceHere`, each with the cheapest price elsewhere), `groupCheaper`
  (another product of the group costs less, velista `0183`), `canChange` (velista `0140`),
  and `entry` (set under the list grouping, where the row is drawn once per list and its
  numbers and state are that list's).
- `BasketStore` has `skip(rowKey)` and `unskip(rowKey)`, `settle` (with outcome `BOUGHT` or
  `NOT_AVAILABLE`) and `revert` (target `UNITS` or `CLOSE`). Every row write carries
  `lineIds`. The page's `settleRow`, `revertRow` and `openRow` act on the whole row, also
  under a list heading.
- **Two fold paths.** `BasketStore` changes rows from a room patch (`applyBasketPatch`) and
  from a write's answer (`foldBasketEntries`, `libs/velista/models/src/lib/basket-row-fold.ts`,
  which replaces a row's entries). The room patch carries ids and numbers only: its schema
  (`entryPatch`, `basket.schemas.ts`) leaves out every per reader field, because a room holds
  guests, and a chain edit announces ids only so clients read again.
- Prices: each `BasketProduct` carries `offer` (the cheapest), `offers` (one per price scope
  that lists it, cheapest first, with `price`, `unitPrice`, `unitPriceLabel`) and `atShop`
  (the price at the shop the basket is read at). The basket read's `scopes` name each
  scope's chain (`supermarketId`, `supermarketName`, `logoUrl`). One chain has several
  scopes; group by chain and keep the lowest price. Today `shownOffer` (`basket-view.ts`)
  picks the shop's price or the cheapest; `basketSettleShop` records the scope of that price
  on a buy; `basketTotal` (`basket-total.ts`) sums. Kilo pieces carry their price per kilo
  (velista `0179`).
- `lib-chain-logo` in `libs/velista/ui` draws a chain's logo, or its initial.
- The preferred supermarket: a chain id on the line (`preferredSupermarketId`, velista
  `0135`). `LineSupermarketSheet` writes it for one line from the zone list.
- "Change product": the compact row draws a swap control when `canChange` (a cheaper product
  of the group, velista `0140`); it opens the change sheet for every list at once
  (`openChange`). The row lists sheet offers a per list "Change product"
  (`row-lists-sheet.html`, `basket.lists.changeProduct`), two levels under the row sheet.
- The row sheet (`SettleSheet`) has no link to the product page today. Its They had none
  (`basket.settle.none`) is drawn only while something is left (`canSettle`).
- The product page link: `productPagePath` in `libs/velista/platform`. Every catalog read
  needs an account, so a guest has none.
- The popover: `AnchoredPopover` in `libs/velista/ui` and its choice frame, as the view
  picker uses it (`view-picker.ts`), including its `handleBackWhile` for Android's back.
- The tints: the status fills are `--app-status-success-bg` and `--app-action-quiet-bg`,
  both a 10% alpha (`$app-status-fill` in `_themes.scss`) over each theme's `-rgb` channel
  (on Day the success fill is over `--app-mint-600-rgb`, on Night `--app-mint-400-rgb`).
  Read the channel each theme uses; do not take it from the mock.
- The red of a shop that had none: `--app-status-danger-fg` (velista `0002`; the shelf note of
  `basket-row.scss` already uses it).
- Contrast, measured on the mock's live pages: `basket-row.scss` sets
  `.is-done .caption, .is-done .from { opacity: 0.7 }`, which gives 2.82:1 on Day for the
  caption of a bought or not available row, today too.
- **The e2e suite** that gates the staging deploy, `apps/velista-luna-e2e/src`:
  - `support/app.ts`: `row()` finds a row by filtering on `.content`; `amountCell` looks for
    a button named "Amount of"; `openSettleSheet` presses `button.body`, and six specs use
    it (buy steppers, guest, member, over bought controls, shop, stepper fit).
  - `shop.spec.ts` presses "Mark {name} as got" and reads `.caption-price` and
    `.caption-lists`; `guest.spec.ts` reads `.touched`, `.skipped` and `.caption`;
    `member.spec.ts` presses `.status`.

### Target state

1. **The layout.** `BasketRow` takes `layout: ListRowLayout` (default `'default'`). The basket
   page passes `listRows.layout()` to the rows of its main list. The typing results under
   the field pass `'compact'` whatever the picker says: they are a short list to pick from,
   not the basket. A new device starts on Default. A crossed row (removed, bought elsewhere)
   is the same in both views, as today: its name, its note and no bar.
2. **One price rule.** A new function in `libs/velista/models` (beside `shownOffer`, for
   example `rowPrice(product, entries, shop, atShop)`) answers the row's price and where it
   comes from, in this order of choice:
   - the shop the basket is read at, when there is one (`atShop`): you are standing in it;
     "Not sold here" or "No price here" (`priceMark`) when it has none;
   - else the preferred supermarket of the row's lines, when they all name the same one and
     it lists the product; "No price at {chain}" when it lists it without a price;
   - else the cheapest supermarket, with nothing marked (lines that disagree, O3, or none
     chosen, or a preferred chain that does not list it).
   `shownOffer`, the compact caption, the default price line, `basketTotal` and
   `basketSettleShop` all call it, so a row, the total and a buy's recorded price never
   disagree. The compact caption keeps its cheaper mark. The row sheet's hint without a shop
   (`basket.shopAsk.noShopHint`, "The cheapest price is recorded") becomes "The price shown is
   recorded" / "Se guarda el precio que ves".
3. **The compact view** is today's row with the tint of item 10, the fix of item 12 and the
   price of item 2. A press on the row still opens the row sheet, its price stays in the
   caption, and it keeps its swap control.
4. **The default block.** A 64 px photo beside three lines:
   - the name, one line, cut with an ellipsis, with the change mark and the search
     highlight as today;
   - the list names, then what happened: who got it ("Ana got 1 of 3"), who said they had
     none, skipped for now, waiting for approval, and the status lines that today sit under
     the caption (`section`, `shelf`, `usual`, `from`) in that order. One line: the status
     gives way first, and the list names only when they alone do not fit. The row's
     accessible name carries all of it;
   - the price line (item 6), or an empty line of the same height on a row with no product.
   The lines are 24, 20 and 20 px tall at the normal text size, so the block and the photo
   are both 64 px and every row is one height. The block's height is a **minimum**: the
   lines are sized relative to the text (`em` or `lh` units through the tokens), so a larger
   text size grows all three lines, the reserved third line included, and clips nothing. New
   tokens for the photo (a basket row token; the shared `--app-line-picture-size` stays 44),
   the three line heights, the 16 px gap and the bar's inset, in the token files and
   nowhere else. The block keeps the class `content`, so the e2e helper `row()` still finds
   it.
5. **The right column.** The amount as plain text at the top, in the short form it has
   today, and not a control; `took` flashes it as it flashes the amount today. At the
   bottom of the column, a pencil button, the one control of the column: it opens the row
   sheet, as the row's body does today, and emits `open`. Its accessible name is
   "Edit {name}" ("Editar {name}"). Its visible box is the column under the amount (40 px at
   the normal size); its 44 by 44 target extends 4 px below the block into the 16 px gap,
   which leaves 12 px clear above the bar. A new `PencilIcon` in
   `libs/velista/ui/src/lib/icons/icons.ts` (a stroked pencil at the 1.8 stroke of the other
   icons).
6. **The price line**, "€0.50 at [logo] Mercadona ▾" (`catalog.row.priceAt`): the price of
   one pack from item 2. The words it can show:
   - at a shop without the product: "Not sold here" (`basket.row.notSoldHere`) or "No price
     here" (`basket.row.noPriceHere`, with its Spanish "Aquí no tiene precio"), with the
     shop's chain logo;
   - "No price at Deza" / "Sin precio en Deza", a new key: `list.row.noPrice` takes no chain;
   - a kilo piece shows its price per kilo as velista `0179` draws it;
   - after the price, cut first when the line is short: the `priceMark` "cheaper at
     Mercadona €0.45" (`basket.price.cheaperAt`), then the `groupCheaper` words, as the
     compact caption says them. Both are in the line's accessible name whole.
   The chain's logo through `lib-chain-logo` at 16 px. Drawn 20 px tall with a 44 px target,
   a button with `aria-haspopup="dialog"` and `aria-expanded`: the popover is a dialog in
   both forms, holding either a radio menu or a plain list (item 7). Its `ChevronDownIcon`
   turns over while the popover is open. The amount is not multiplied into the line.
7. **The prices popover.** `AnchoredPopover` on its own surface, `role="dialog"`, its
   accessible name `catalog.product.pricesTitle`, no visible title, in its choice frame
   without hairlines and without a tick column, under the price line. One row per chain of
   the profile that lists the product, cheapest first: the logo, the chain's name, the price
   per unit (kg, L), and under it the marks, the pack price on the right, and under it the
   total when the amount is more than one ("€5.90 for 2").
   - **Marks.** "Selected" / "Elegido" (`--app-action-quiet-fg`, semibold) on the chosen
     chain, and "Cheapest" / "Más barato" (the success colour) on the lowest price when the
     prices differ. When one chain is both: "Selected · Cheapest". "No price" for a chain
     that lists it without one. The chosen row also has the quiet amber background
     (`--app-action-quiet-bg`) and its name semibold in `--app-action-quiet-fg`, so the
     choice is told by word, weight and colour. No tick.
   - **A choice** when every entry of the row has `canChooseSupermarket`: a
     `role="radiogroup"` inside the dialog, rows as `role="radio"` with `aria-checked`. A
     press on a chain emits `chooseSupermarket` with the chain's id and closes the popover;
     a press on the chosen chain emits it with null, and the row shows the cheapest. The
     page writes it on every line of the row (backend `0283`), also when the row is drawn
     under one list's heading. Under the rows, one visible line in `--app-text-secondary`:
     "Everyone on {lists} sees your choice" (the words of `list.supermarket.body`, as a new
     key with the row's list names). Hover and press are the neutral grey.
   - **A plain list** otherwise: `role="list"`, no hover, no press, the chosen chain still
     marked "Selected", and no line under it: the popover is read only, and it does not say
     why (the owner's decision, section 6, D1). This is the same for a writer whose choice
     would reopen approval, a reader and a guest.
   - **Keyboard and focus.** As a choice: focus goes to the chosen row, or the first; Up and
     Down move between rows, Home and End to the ends, Enter and Space choose. As a plain
     list: focus goes to the dialog itself (`tabindex="-1"`), and the rows are read, not
     focused. Escape and Android's back gesture close it (`handleBackWhile`, as the view
     picker). Focus returns to the price line.
   - **After a choice**, the row's notice slot says what happened: "El Jamón for everyone on
     Weekly shop" ("El Jamón para todos en Weekly shop"). **With Undo only when the row's
     lines had one value before the choice, null included**: Undo emits
     `undoSupermarket({ supermarketId, lineIds })` with that value and the lines, and the
     page writes it back. When the lines disagreed before, there is no one value to restore,
     and the notice has no Undo. The notice is an input the page sets (`supermarketNotice`,
     with the chain's name, the list names and the undo value or null), and its Undo is a
     button in the notice. A refusal (`basket_row_supermarket_locked`, or a
     `validation_failed` on `supermarketId`) is said in the same slot, with no Undo.
8. **The bar.** Under the block, inset 12 px on both sides, the same as the row's photo: one
   bordered container on the raised surface (`--app-surface-raised`), split into three parts
   by the same light line as its border (`--app-border-subtle`). Every part is at least
   44 px tall at the normal size and grows with the text (its height in text relative
   units); text is regular weight. Bought takes at least 35%, more when its label needs it
   (Spanish at 360 with the text 40% larger); comments its content; the second part the
   rest. A label wraps to a second line before it is cut. The row's notices sit under the bar, as they sit under the row today.
   - **What the bar acts on.** The whole row, as today's controls do, also when the row is
     drawn under a list heading (`entry` set): there the state and numbers the bar shows are
     that list's, and a press settles, skips or reverts the row.
   - **Whoever bought it.** The bar does not tell buyers apart (the owner, 2026-12-03): a
     row bought by me, by somebody else or by two people acts the same, for every reader
     who can buy, guests included.
   - **Bought and the second part, by the row's state:**

     | Row | Bought shows | A press on Bought | Second part | A press on it |
     |---|---|---|---|---|
     | Wanted | circle, "Bought", not pressed | buys all that is left | clock, "Not today" | skips |
     | Skipped | circle, "Bought", not pressed | buys all that is left, which ends the skip | filled clock, "Not today", pressed, amber fill | takes the skip back |
     | Bought in part | half circle, "Bought", `aria-pressed="mixed"` | buys the rest | clock, "Not today" | skips what is left; the part bought stays |
     | Bought, by anyone | filled tick, "Bought", pressed, success fill; who bought it is on the second line | takes the buy back | clock, "Not today" | takes the buy back and skips (backend `0282`), with a notice |
     | They had none | circle, "Bought", not pressed | buys all that is left; the buy replaces the close | slashed circle, "They had none", pressed, amber fill, red glyph and words | takes the close back, whoever set it |
     | Trip finished | the state's glyph and word, static | nothing | the skip or the close, static, when the row has one; else static "Not today" | nothing |

     On a finished trip the static parts have no fill and are drawn in the muted text
     colour, so they do not look like pressed ones; the comments part and the pencil still
     open, to read. A crossed row has no bar (item 1).

     "Bought in part" uses the app's half circle, and its name says how many of how many
     ("Bought 1 of 3, Strawberry yogurt. Buy the rest").
   - **Off** means `aria-disabled="true"`, drawn in the muted text colour, not the 50%
     disabled style. A press on an off part does nothing and emits nothing. Since the
     owner's change of 2026-12-03 only the guest's comments part is off; Not today is never
     off over a buy.
   - **Busy.** While the row is `busy`, the bar carries `aria-busy="true"` and every part is
     `aria-disabled`, not `disabled`, so focus stays where it was; a press does nothing.
   - **Over a buy**, Not today emits `skipOverBuy` with the units the person saw bought, and
     the page sends them as `bought` (backend `0282`). A notice under the row says what
     happened: "The buy was taken back. Skipped for now" ("Se quitó la compra. Hoy no").
     No Undo: Bought buys again. A stale answer shows today's stale notice
     (`basket.error.staleLine`) and the row reads again. Who made the buy changes nothing: anyone on the basket takes back any
     buy, and no sheet opens for it (the owner, 2026-12-03).
   - **A row bought only above the ask** (backend `0282`, item 6): the row cannot tell this
     from its own numbers, so Not today is drawn by the rule above. If the server refuses
     it, the stale notice is shown and the row reads again.
   - **Comments**: the comment icon and the row's count, the sum of its entries'
     `commentCount` that are not null (backend `0281`), with no number at 0 or when every
     count is null. Drawn in `--app-text-primary`, as the Bought label, so the muted off
     state reads as off. A press opens the row's comments sheet (velista `0212`). For a
     guest the part is drawn off: `aria-disabled="true"`, the muted colour, its name
     "Comments need an account" ("Los comentarios necesitan una cuenta"). No link to
     register (rule C2).
   - **Spacing**: 12 px above the block, 16 px between the block and the bar (so the price
     line's and the pencil's targets clear the bar), 12 px under the bar.
9. **The row sheet.**
   - **They had none over a buy.** `SettleSheet` draws They had none also on a bought row
     with nothing left, whoever made the buy (the owner, 2026-12-03), and sends `bought`
     with it (backend `0282`). The notice says "The buy was taken back. They had none" ("Se
     quitó la compra. No había").
   - **Change product.** The sheet gains "Change product" at its top level when the page's
     `canChange` is true: it opens the same change sheet as the compact swap, for every list
     at once (`openChange`). The default row draws no swap control; see section 6, D3.
   - **The product page.** A "Product page" / "Ficha del producto" link under its title,
     whose URL the sheet works out itself with `productPagePath`. Not for a guest.
10. **The tint.** Two theme tokens in `_themes.scss`, for both themes, a 5% alpha over the
    same channel as that theme's status fill: one for a bought row and one for any other
    state that is not wanted (skipped, not available, bought in part). Names are the
    builder's, for example `--app-row-done-bg` and `--app-row-held-bg`. The row's host takes
    the background by state, in both views. No component writes a colour (rule T1).
11. **The model, the fold paths and the fake.**
    - The entry model gains `commentCount` (number or null), `commentListId` (string or
      null), `preferredSupermarketId` (string or null) and `canChooseSupermarket` (boolean),
      and the basket view gains `commentLists` (backend `0281`), mapped from `unknown`
      (rule D4) with null, false and empty when absent.
    - `BasketStore` gains `chooseRowSupermarket(rowKey, supermarketId | null)`, and `skip`
      and the `NOT_AVAILABLE` settle take an optional `bought`.
    - **Both fold paths keep the last value of the three fields**: the room patch carries
      none of them (its schema does not change), so `applyBasketPatch` keeps each entry's
      last value; `foldBasketEntries` takes them from the write's answer, which carries them
      as the read does (backends `0281` and `0283`), and keeps the last value for an entry
      the answer leaves out. A chain choice by somebody else reaches the room as ids only,
      and the row reads again, as after a product change.
    - `BasketMemory` implements the new write, `bought` on the skip and the close, the two
      refusal codes and the three fields, so the specs and the routes marked
      `WORKS_WITHOUT_BACKEND` behave as the server does.
12. **Contrast.** Remove the 70% opacity of a done row's caption and `from` line in
    `basket-row.scss`; the muted name and the glyph already say the row is done. The bar's
    raised surface keeps a pressed fill off the tint. `contrast.spec.ts` covers the new
    pairs: the muted, secondary and primary text, the success and quiet amber text, each on
    the ground with each tint and on the pressed fills; `--app-status-danger-fg` on the
    amber pressed fill over the raised surface; and the muted text of an off part.
13. **Words.** Reuse `line.indicator.bought` (Bought / Comprado), `basket.skip.action` (Not
    today / Hoy no), `basket.settle.none` (They had none / No había), `catalog.row.priceAt`,
    `basket.row.noPriceHere`, `basket.row.notSoldHere`, `basket.price.cheaperAt`,
    `catalog.product.pricesTitle`, `basket.error.staleLine`. New keys in `en` and `es` for:
    "No price at {chain}", "Selected" / "Elegido", "Cheapest" / "Más barato"
    (`catalog.product.cheapest` is capitals, for a card), "{total} for {count}" / "{total}
    por {count}", the popover's line about everyone, the notices, the new `noShopHint`, the comments
    part's guest name, "Edit {name}", "Product page", and the accessible names.
14. **Accessible names.**
    - The row: in Default the block is a `role="group"` element in `basket-row.html` whose
      `aria-label` is today's `label()` (name, amount, lists, status, price), so a screen
      reader hears the row before its controls. The `li` stays the page's and takes no name.
    - Each bar part names the product ("Bought, Strawberry yogurt", "Not today, Strawberry
      yogurt", "They had none, Coffee granita", "3 comments on Strawberry yogurt").
    - A part whose press changes the row carries `aria-pressed` (`mixed` for a part bought).
      Since the owner's change of 2026-12-03 no part of the bar opens a sheet over somebody
      else's buy or close, so the names "Bought by Ana, Strawberry yogurt. Details" and
      "They had none, said by Ana, Coffee granita. Details" are gone. A bought row's part is
      "Bought, Strawberry yogurt. Take the buy back", whoever bought it.
    - The price line: "Price: €3.99 at El Jamón. Price at your supermarkets".
    - Logos are decorative; the chain's name is read.
15. **The tests that press the circle move** (the e2e suite gates the staging deploy):
    - each `BasketRow` spec states its layout; the existing ones take `'compact'`;
    - `support/app.ts`: `openSettleSheet` presses the pencil ("Edit {name}") in Default and
      `button.body` in Compact; `amountCell` reads the amount's text in Default and keeps
      the button in Compact; `row()` keeps filtering on `.content`, which both views keep;
      each helper takes the view or reads it from the page;
    - `shop.spec.ts` presses the Bought part in Default and reads the price line in place of
      `.caption-price` and the list names in place of `.caption-lists`; `guest.spec.ts`
      reads the bar's state in place of `.touched`, `.skipped` and `.caption`;
      `member.spec.ts` presses the Bought part in place of `.status`;
    - the suite runs in Default, the view a new device gets, and one member case and one
      guest case run in Compact.

### What differs between the two views

| | Compact | Default |
|---|---|---|
| A press on the row | opens the row sheet | nothing |
| The row sheet | the row's body | the pencil |
| The state and buying | the circle at the leading edge | the Bought part of the bar |
| Not today | in the row sheet | in the bar, also over a buy |
| They had none | in the row sheet; the circle shows it | in the row sheet; the bar shows it |
| The price | in the caption, by the shared rule, no popover | the price line, by the shared rule, and its popover |
| Choosing a supermarket | not here | the popover |
| Comments | not here | the bar's comments part |
| "Change product" for every list | the swap control on the row | the row sheet |
| The photo | 44 px, opens large | 64 px, opens large |
| The tint | yes | yes |

### Scope

- `feature-shopping-lists` (the row, the page, the row sheet's three changes, the prices
  popover), `feature-shell` (nothing beyond velista `0212`'s route), `ui` (the tokens in
  `_themes.scss` and the token files, `PencilIcon`, `ClockFilledIcon`, the contrast spec),
  `models` (the entry's fields, the mapper, the shared price function, `basketTotal`,
  `basketSettleShop`, `foldBasketEntries` and their specs), `data-access` (the store calls,
  the patch path and `BasketMemory`), `apps/velista-luna-e2e/src` (`support/app.ts`,
  `shop.spec.ts`, `guest.spec.ts`, `member.spec.ts`), and the i18n files.
- Do not change the zone list, the line row or the product page.

### Constraints

- Angular conventions of CLAUDE.md: standalone, `OnPush`, signals, `input()` and `output()`.
- Rule D1 for the row: values in, events out. The page owns every store call.
- Rule D4 for the new fields.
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
- Stop and ask if the shared price rule changes a recorded price in a case this plan does not
  name.

### Progress evidence

The specs of section 3; `npx nx affected -t lint test`; `npx nx build velista`; the e2e suite
on a slot; a walk on a slot at 390 by 844 and 360 by 800, Day and Night, English and Spanish,
with a profile that has prices: choose Default and Compact and see the rows change and the
typing results stay compact; press every part of the bar on a wanted row, a row bought by me,
by somebody else, by two people, in part, a row they had none of, and a row with no product;
choose and clear a supermarket in the popover, see the row's price and the total follow and
the notice's Undo put it back; choose on a row whose lines disagreed and see no Undo; as a
plain writer on an approved line, see the plain list; as a guest, see comments off; raise the
device's text size 40% and see the rows, the third line and the bar grow with no label cut;
check that no label in the bar is cut at 360.

## 1. The mock's boards

The boards of `apps/velista/plans/mocks/compact-basket-row/`:

1. `Default`, `DefaultEs`: the default view, Day, English and Spanish. The top rows: bought
   by me (green row, Bought pressed, three comments), skipped (amber row, Not today pressed
   with the filled clock, "No price at Deza"), a line with no product (an empty price line,
   two comments), they had none (amber row, "They had none" pressed in red).
2. `Default360`, `DefaultEs360`: English and Spanish at 360, the narrowest width, scrolled
   so the "They had none" / "No había" part shows whole.
3. `DefaultLargeText`: the text 30% larger; every row, its third line and the bar grow,
   nothing is cut.
4. `DefaultEs360Large`: Spanish at 360 with the text 40% larger.
5. `DefaultNight`, `DefaultEsNight`: Night.
6. `States`: bought by somebody else (Not today off until the owner's change of 2026-12-03;
   since then it acts as over one's own buy), a row of two lists with the notice and
   its Undo after a supermarket was chosen, bought in part ("Ana got 1 of 3", the half
   circle).
7. `NoticeNoUndo`: a choice on a row whose lists had different supermarkets: the notice
   without Undo.
8. `Finished`: a finished trip; the static parts muted with no fill; comments and the pencil
   still open.
9. `Guest`: a guest; comments off, and the prices popover read only, with no line under it.
10. `PricesSelected`, `PricesSelectedEsNight`: the popover on a Nocilla asked for twice, El
    Jamón selected, Mercadona cheapest, and the line about everyone.
11. `PricesBoth`: the chosen chain is also the cheapest ("Selected · Cheapest").
12. `PricesNone`: nothing chosen; the row shows Mercadona, the cheapest.
13. `Compact`, `CompactNight`: the compact view, today's row with the tint.
14. `RowComments`, `RowCommentsChosen`, `RowCommentsTyped`, `RowCommentsEarlier`,
    `RowCommentsGone`, `RowCommentsEsNight`: velista `0212`'s sheet.

Contrast measured on the boards' live pages: the text and glyph pairs pass in Day and Night,
among them "They had none" on the amber fill (5.94:1 Day, 5.30:1 Night) and an off part in
the muted text (5.33:1 Day, 6.66:1 Night). The normal comments part is in the primary text,
so the off part differs from it clearly.

The comment counts, the second list, the other person and El Jamón as the chosen supermarket
are sample values; the rest is real staging data for postal code 14013 and its nearby codes.

## 2. The default row

From the top: 12 px; the photo beside the three line block, the amount at the top of the
right column and the pencil at its bottom, beside the price line; 16 px; the bar, inset 12 px
on both sides like the photo; 12 px. A bought row's name is muted as today, its caption is not
faded.

## 3. Specs

1. `BasketRow` in `'compact'` draws today's row (the status circle, no bar), and a press on
   it opens the sheet.
2. In `'default'` it draws the block, the amount as text, the pencil and the bar, and no
   status circle; a press on the row's text opens nothing; the pencil opens the sheet; the
   block is a group named by the row's label.
3. The second line keeps the list names and cuts the status first; a row with no product
   keeps the third line's height; the three lines grow with the text size.
4. The shared price rule: the shop when the basket is read at one, the preferred chain when
   the lines agree, the cheapest otherwise; "No price at …", "Not sold here" and "No price
   here"; the price per kilo for a kilo piece; `basketTotal` and `basketSettleShop` follow
   the same answer; the compact caption keeps its cheaper mark.
5. The price line's accessible name, with the marks whole; `aria-haspopup="dialog"` and
   `aria-expanded`.
6. The popover lists the chains cheapest first, marks "Cheapest" only when the prices differ,
   "Selected" on the chosen chain and both together, shows a total only above one, emits a
   choice and a clear, and is a plain list with no line under it when
   any entry lacks `canChooseSupermarket`. Keyboard: focus, arrows, Escape, focus back to
   the price line; in the plain list, focus on the dialog.
7. The notice: after a choice on lines with one value, Undo emits `undoSupermarket` with that
   value and the lines; after a choice on lines that disagreed, no Undo; the two refusals
   say their words with no Undo.
8. Bought and the second part, one spec per row of the table in target state 8, including
   `aria-pressed` only where the press changes the row, and the event each press emits; a
   row bought by somebody else or by two people acts as one bought by me; an off part and a
   busy bar ignore the press.
9. Not today over a buy emits `skipOverBuy` with the units drawn, whoever bought it; the
   page sends `bought`; the success notice and the stale notice.
10. The row sheet: They had none drawn on a bought row with nothing left, whoever made the
    buy, sending `bought`; "Change product" when `canChange`;
    the product page link, absent for a guest.
11. Comments: the sum of the counts that are not null, no number at 0 or all null; a press
    opens velista `0212`'s sheet; off for a guest with its name.
12. The host carries the bought tint on a bought row and the held tint on skipped, not
    available and partly bought rows, in both layouts; none on a wanted row.
13. A done row's caption is not faded, in both layouts.
14. The basket page passes the store's layout to the main list, and a choice in the picker
    changes those rows; the typing results stay compact.
15. The basket total follows the price the rows show.
16. The token and contrast specs pass with the new tokens and pairs.
17. The mapper reads the three fields and defaults them; `applyBasketPatch` and
    `foldBasketEntries` keep their last values; `BasketMemory` answers the new write, the
    `bought` writes and the two refusal codes as the server does.

## 4. Acceptance criteria

- Choosing Compact or Default on the basket visibly changes the rows of the main list.
- Every default row is one height at the normal text size and grows with larger text.
- Every action of the bar works from the row without opening the sheet, and a press from
  the row takes back any buy, whoever made it (the owner, 2026-12-03).
- Choosing a supermarket in the popover changes the row's price line and the total for
  everyone, and nobody's choice from the basket sends a line back for approval.
- Not today on a bought row leaves it skipped, not bought.
- The e2e suite passes in Default, and its Compact cases pass in Compact.

## 5. Questions the owner answered

- **O1.** A row asked for by several lists: the comments part opens one sheet with every
  list's comments (velista `0212`).
- **O2.** A row bought in part: Bought shows the half circle, `mixed`, and buys the rest.
  Not today skips only what is left and keeps the part bought.
- **O3.** A row whose lines have different preferred supermarkets: the row shows the
  cheapest and marks none, and a press in the popover sets every line.

## 6. Choices after the second review, confirmed by the owner

- **D1. The plain popover says nothing about why.** Whoever cannot choose gets the read only
  list of prices with the chosen chain marked, and no line under it.
- **D2. They had none over my buy stays.** The newer act wins both ways: a buy removes They
  had none from the line (backend `0204`, as today), and They had none on a row I bought
  removes my buy (backend `0282`). Target state 9 makes the sheet draw it on such a row.
- **D3. Change product** moves from the compact swap to the row sheet's top level in
  Default, one level down, for every list at once. The alternative, a control in the prices
  popover, mixes a sheet into a choice menu.
- **D4. The recorded price follows the shown price.** With no shop chosen, a buy records the
  scope of the price the row shows, which is now the preferred chain's when the lines agree,
  not always the cheapest. The sheet's hint changes to say so.
- **2026-12-03, the owner:** "From now on, you can revert the buys of other users, without
  using the sheet." Anyone on the basket, guests included, takes back any buy from the row,
  and Not today and They had none over somebody else's buy work as over one's own. This
  replaces velista `0151` for the basket row.
- **2026-12-04, the owner:** with the basket drawn by list, a press under one list's heading
  acts on the whole row, the other lists' units included, as target state 8 says.

## Not in this plan

- A live comment count when somebody else comments: the count is the last basket read's.
- A menu in the pencil's place: a later plan.
- Similar products at other chains in the popover: most own brand products are sold by one
  chain, so their popover lists one supermarket.
- Choosing a supermarket from the basket for a person whose edit would reopen approval: the
  owner's temporary rule keeps it on the zone list.
