> **PR:** [#1247](https://github.com/IchirokuXVI/nx-portfolio/pull/1247), built by Claude Opus

# 0227: a line counts in the unit its shopper picks

> Asked for by the owner on 2026-12-22: "We will change the rule. The product will be added
> even if the units differs. You will be able to pick which unit to use for that line, and if
> no conversion is in place for that product (for example 10 units = 125g), no price will be
> shown. The user will be able to set their own estimated weight in the line, which will make
> it show a price again (the price will be amount \* user est. weight \* price/kg)."
>
> What started it: a shopper in production ticked a ham sold by the kilo for a line that counts
> pieces, and the save was refused five times (backend `0299` has the account).
>
> Backend `0299` is the server half: no write is refused for the unit of a line's products any
> more, and a line carries `pieceEstimate`, the shopper's estimate of what one piece weighs or
> holds. Build `0299` first. This plan draws the choice of unit on every line with a product,
> the missing price, and the field for the estimate.
>
> It replaces velista `0183` target states 2 and 4 (the chip only on a line with several
> kinds, a member that cannot serve the unit) and removes the legacy rule of velista `0182`.
> The order of the members of a line (W3, the cost of the line's amount) stands.
>
> **Mock first.** Sections 3 and 4 put a new field on two sheets and new words on four rows.
> No part of them is built before the owner approves a mock in
> `apps/velista/plans/mocks/piece-estimate/`. Sections 1 and 2 have no new look and can be
> built at once.
>
> **Picked by the owner on 2026-12-22**, word for word: "Row C. Field A, but "por comprar"
> will be the label of just the stepper, not the unit selector (for the sheet and the page).
> On the line page, the stepper sizes must be the same". So:
>
> - Every row takes letter C: "Sin precio", and the whole question on a line of its own under
>   the row ("¿Cuánto pesa una unidad?"). A row that no weight helps says only "Sin precio".
> - The field is letter A: a second row like "Por comprar" with the same stepper, and under
>   its label what the weight gives. "Por comprar" stands beside its stepper alone, and the
>   choice of unit has a row of its own above both.
> - On the line page the mock drew the amount at 155 px and the weight at 191 px. Both are
>   191 px now, because the weight has to be typed and the smaller stepper takes no typing.
>
> These picks win over the words of sections 3 and 4 where the two differ. The frames of
> field A in the mock are redrawn from the built app with both changes.
>
> Every code fact below was read on `dev` at `71ee50696`.
>
> Prerequisite reading: backend `0299` (sections 0, 2, 5 and 7), backend `0246` section 2,
> velista `0182`, `0183`, `0188` (the stepper and the typed amount of a sheet), `0179` (the
> tilde and the small "/ kg"), `0221` (the line sheet saves by itself).

## Brief for the agent

Read the section "Angular conventions" of `CLAUDE.md` before you write code, and load
`design-taste-frontend` for sections 3 and 4.

### Objective

Let a person pick pieces, weight or volume on any line that has a product. Show no price
where nothing converts between the line's unit and its product. Let the person type what one
piece weighs, and show the price that estimate gives, marked as an estimate.

### Context

- **Velista rewrites some lines by itself.** `legacyLineUnit`
  (`libs/velista/models/src/lib/line-unit.ts:69`) reads a `UNIT` line with exactly one product
  sold by the kilo or the litre as a line the migration of `0246` left. `shownLineUnit`
  (`:93`) draws it in grams at 0. `LineStore.updateLine` (`line-store.ts:917`, `:927`),
  `_addQuantity` (`:1230`) and `_correctUnit` (`:2193`) turn it into grams at the next write,
  and `CatalogAddStore` does the same (`catalog-add-store.ts:301`, `:545`, `_correctLegacy`
  `:1097`, `_correctUnit` `:1118`, `_legacyUnit` `:1194`). Under the new rule that line is a
  choice a person made, and this code would undo it.
- **The chip is drawn only for a line of two or more products.** `offeredUnits`
  (`libs/velista/feature-lists/src/lib/select-line-page.ts:194`, also read at
  `select-line-detail.ts:143`) answers the line's own unit alone for fewer than two products,
  and the union of what the products serve otherwise. `LineUnitChip`
  (`libs/velista/ui/src/lib/list/line-unit-chip.ts:62`) draws nothing for one unit. It sits in
  `line-page.html:122` and `line-detail-sheet.html:184`. Both handlers send
  `{ unit, quantity: defaultQuantity(unit) }` (`line-page.ts:566`,
  `line-detail-sheet.ts:1479`) and put the chip back on `line_unit_not_offered`.
- **The amount rule is mirrored.** `lineAmount` (`libs/velista/models/src/lib/line-amount.ts:64`)
  is the copy of the server's `lineAmountOf`, and `cheaperForLine`
  (`line-products.ts:87`) the copy of `cheapestOf`. Its callers: `select-list-state.ts:446`,
  `basket-row.ts:1564`, `settle-sheet.ts:735`, `basket-total.ts:171`, `line-products.ts:51`,
  `:62`, `:292`, `:614`, `product-change.ts:150`.
- **Most rows draw the price of one and ignore the unit.** With no amount for the line:
  the zone list row still draws the price of one and leaves the total cell empty
  (`line-row.html:166`), its compact layout draws the price of one (`:285`), the basket row
  draws the price of one (`basket-row.ts:901`, `:1297`), and `basketTotal` skips the row
  (`basket-total.ts:173`). So a kilo price reads beside a count of pieces today.
- **A member that cannot serve the unit says so**, on the line page's cards and in the change
  sheet, with `line.unit.cannot.<UNIT>` ("no se vende por unidades"), only on a line of two or
  more products.
- **The picker sends no unit.** `_saveSet` (`catalog-page.ts:1076`) and the choice from a row
  (`list-page.ts:1579`) send `{ itemIds }`. Backend `0299` accepts both as they are.
- `defaultQuantity` (`line-unit.ts:109`) answers 1, 1000 and 1000, and `addAmount` (`:127`)
  one step of 25.

### Target state

1. **`Line` gains `pieceEstimate: { amount: number; unit: 'GRAM' | 'MILLILITER' } | null`.**
   `toLine` reads it from `unknown`: anything but a positive integer with one of the two units
   maps to `null` and keeps the line. The entry of a basket row gains the same field. The
   update request gains `pieceEstimate`, sent only when it changes, `null` to clear.
   `LineMemory` stores it.
2. **The legacy rule is deleted.** `legacyLineUnit`, `shownLineUnit`, both `_legacyUnit`,
   both `_correctUnit` and `_correctLegacy` go, with their specs. A line is drawn and written
   in the unit it stores. Grep for each name and say in the PR what each caller became.
3. **Every line with a product offers the three units.** `offeredUnits` answers `UNIT`,
   `GRAM`, `MILLILITER` for a line with one product or more, and the line's own unit for a
   free text line. The chip is thus drawn on every line with a product, on the line page and
   the line detail sheet. The write is the one of today. `line_unit_not_offered` leaves
   `ERROR_CODES`, `listErrorKey`, both handlers and the two i18n files (`line.unit.notOffered`).
4. **`lineAmount` takes the estimate** and mirrors the table of backend `0299` section 2 row
   for row, with the same rounding. Its spec and the server's name each other. Every caller
   named in "Context" passes the estimate of the line it prices. `cheaperForLine` and
   `orderLineCards` pass it too, so a member priced through the estimate is ordered by its
   cost and can be the cheapest.
5. **A line with no amount shows no price.** Where a row or a card prices a line and
   `lineAmount` is null because nothing converts, no money is drawn for that line: not the
   price of one, not a total. Section 3 says what is drawn in its place on each surface.
6. **A person can type the estimate.** The line detail sheet and the line page gain one
   field, "what one weighs", shown by the rule of section 4. It writes `pieceEstimate` through
   `updateLine`, and the line sheet saves it with its other changes (velista `0221`).
7. **A price that comes from an estimate is marked as one**, with the tilde and the words
   the app already uses for an estimate (`line.unit.costAbout`, velista `0179`).
8. **A basket row is priced line by line** (backend `0299` F7): the cost of a row is the sum
   of `lineAmount` over its lines, each with its own estimate, and a row with one line that
   has no amount has no cost and stays out of `basketTotal`'s priced count, as today.

### Scope

- Work in `libs/velista/models`, `libs/velista/data-access` (the mapper, the requests, the
  two stores, `LineMemory`), `libs/velista/feature-lists`, `libs/velista/feature-shopping-lists`,
  `libs/velista/feature-catalog` (only what the legacy rule touched), `libs/velista/ui` and
  the i18n files.
- Do NOT change how an add picks the unit of a new line (`lineUnitOfProduct`), the stepper,
  or the catalog tab's prices. An add that meets a line of another unit now joins it when the
  product converts (backend `0299` section 5). The server decides that, and velista already
  draws both answers, `ALREADY_ON_LIST` and `RAISED` (velista `0185`). The one change here is
  `LineMemory`, which mirrors the server's rule with its own copy of the conversion. The
  refusal for an add with no conversion keeps its words (`list.error.addUnitDiffers.*`). Do NOT build the error handling of the picker: that is velista `0228`.

### Constraints

- Rule D4: own models. `lineAmount` stays velista's own copy with its own spec.
- The estimate is typed in grams or millilitres, an integer, through the typed amount field
  the sheets already have (`lib-quantity-stepper`, variant `sheet`, velista `0188`). It is
  drawn with `Intl`, never `DatePipe` or a hand built unit string.
- Copy through RokuTranslator keys in `es.json` and `en.json`. No number inside a key. No
  dashes as punctuation.
- Tokens only (`token-hygiene.spec.ts`, `contrast.spec.ts`). No raw `<svg>`.
- The product name never appears in a key or a class (rule N1).

### Action boundaries

- Proceed with target states 1 to 4 and 8.
- Target states 5 to 7 waited for the owner's approval of a mock in
  `apps/velista/plans/mocks/piece-estimate/`. It came on 2026-12-22: row C and field A, with
  the two changes stated at the top of this file.
- Stop and ask if backend `0299` is not on the slot's gateway.
- Stop and ask if `lineAmount` and the server's `lineAmountOf` disagree on a line of the
  slot's seed.

### Progress evidence

Each criterion of section 6 with its spec output, `npx nx build velista`, and one walk on a
slot through the phone viewport: a free text line that counts pieces takes a product sold by
the kilo from the picker and saves; the row shows no price; the line sheet shows the field;
125 g typed there gives the row "≈ 1,24 €" at 9,95 € the kilo; the chip moved to weight
starts the line at its default amount with the kilo price times the amount; the shopping
list total follows each step.

## 1. The model and the writes

- `PieceEstimate` in `libs/velista/models/src/lib/domain.ts`, beside `LineUnit`.
- `toLine` (`libs/velista/data-access/src/lib/mapping/mappers.ts`) and the mapper of a basket
  row's entries read it from `unknown` as target state 1 says. A spec feeds each bad shape.
- `LineStore.updateLine` takes `pieceEstimate` in its `changes`, patches the line at once and
  puts it back on a failure, as every other field does. `applyLineChanges` and `claimedBy`
  know the field.
- With the legacy rule gone, `updateLine` keeps one rule about units: an absolute quantity
  with no unit is sent with the line's own unit (`line-store.ts:878`).

## 2. The unit of a line

- `offeredUnits` as target state 3 says. A line still loading its products answers its own
  unit, as today.
- The chip's place and its write do not change. Choosing a unit still resets the amount to
  `defaultQuantity(unit)`, because a number of pieces is not a number of grams.
- A free text line keeps its unit and shows no chip. The API lets it count in any unit since
  2026-11-17 and velista creates it in pieces. Whether a free text line gets the chip is a
  question for the owner (section 5).

## 3. What is drawn when nothing converts

`lineAmount(...) === null` has two causes, and a pure `pricedBy(line, product)` in `models`
names them so that no template derives them again:

- `'needsEstimate'`: the pairing is one the estimate converts (backend `0299` section 2) and
  the line has none, or has one in the other unit.
- `'never'`: weight against volume, or the offer has no price. No estimate helps.

What each surface draws for a line whose shown product has no amount. The words are proposals
for the mock, in Spanish as the app is read:

| Surface | Today | Target |
| --- | --- | --- |
| Zone list row, both layouts | the price of one | `needsEstimate`: "Sin precio" and, under it, the action "Añade el peso de una unidad", which opens the line sheet at the field. `never`: "Sin precio" |
| Line page, a member card | the price of one, and `line.unit.cannot.*` on a line of several | the product's own price stays, with its "/ kg" (it is the product's price, not the line's). The cost caption reads "sin precio para esta línea". `line.unit.cannot.*` leaves |
| Line detail sheet | the price of one in "which one" | the same as the card |
| Shopping list row | the price of one | "Sin precio", as a row with no product. The row stays out of the total |
| Settle sheet | no amount | no amount, and the field of section 4 |
| Change sheet | `line.unit.cannot.*` | "sin precio para esta línea" |

The price of one of a product is never drawn as if it were the price of a line.

## 4. The field for the estimate

- It is drawn on the line detail sheet and the line page, under the amount, when
  `pricedBy` answers `'needsEstimate'` for a product of the line, or when the line holds an
  estimate. On the settle sheet it is drawn by the same rule and writes the line's estimate.
- The label says what is asked, by the unit the pairing needs: "Peso aproximado de una
  unidad" for grams, "Contenido aproximado de una unidad" for millilitres. The field reads
  and writes whole grams or millilitres.
- The unit of the estimate is not chosen by the person. It is the unit the line's products
  need: grams when a product is sold by the kilo or the line counts grams, millilitres when a
  product is sold by the litre or the line counts millilitres. A line whose products need
  both takes grams, and the product sold by the litre stays with no price.
- Emptying the field sends `null`.
- An estimate the line holds and no product reads (the line moved to weight of a kilo
  product) is still drawn, so a person can clear it.
- With an estimate, the cost of the line reads with the tilde: "3 × ~125 g · ≈ 3,73 €" on a
  member card (`line.unit.pieces` and `line.unit.costAbout` exist), "≈ 3,73 €" on a row.

## 5. Questions for the owner

1. Does a free text line get the chip too? This plan leaves it without one.
2. A person with no right to change the amount of an approved line cannot set the estimate
   (backend `0299` F6), and setting it reopens approval like any edit. Is that right for a
   number that only changes a price?
3. Should an estimate come back when the same product is added to a new line later? Nothing
   remembers it today.
4. Should the estimate be allowed to correct a weight the catalog states ("~700 g")? This
   plan says no: the catalog's figure wins (backend `0299` F4).
5. The shopping list row for several lists shows no price when one of its lines has no
   estimate. Should the estimate of one line serve the others of the row?

## 6. Acceptance criteria

1. `line-amount.spec.ts`: every row of backend `0299` section 2, the catalog's bridge winning
   over an estimate, and 249 cents for two pieces of 125 g at 9,95 €.
2. `mappers.spec.ts`: a line with a good estimate, with none, with an amount of 0, a decimal,
   a string and a unit of `UNIT`: the last four read `null` and keep the line.
3. No file under `libs/velista` or `apps/velista` names `legacyLineUnit`, `shownLineUnit`,
   `_correctUnit` or `line_unit_not_offered`. A `UNIT` line with one product sold by the kilo
   takes a step of one piece and stays in `UNIT` (`line-store.spec.ts`,
   `catalog-add-store.spec.ts`).
4. `select-line-page.spec.ts`: one product offers the three units, a free text line its own,
   a loading line its own.
5. `pricedBy.spec.ts`: each cause of section 3.
6. The specs of the zone list row, the basket row, the member card and the change sheet draw
   the table of section 3, and none draws a price of one for a line with no amount.
7. `basket-total.spec.ts`: a row of two lines, one with an estimate and one without, is not
   priced. With both estimates it is the sum of the two.
8. The line sheet and the line page set, change and clear the estimate, and a failed write
   puts the old value back.
9. `line-memory.spec.ts`: an add in grams of a product sold by the kilo onto a `UNIT` line at
   0 with an estimate raises it, and with no estimate is refused, as the server's spec says.
10. `npx nx build velista` and `npx nx affected -t lint test` are green.

## 7. With the plans that merged first (2026-12-23)

Plans `0225`, `0226`, `0230` and backend `0297`, `0298`, `0300` reached `dev` before this one.
Where they meet this plan:

- **The add question promises the converted amount.** A chosen product that meets lines of
  another unit is asked about with "from → to" in the unit of each line, and the choice adds that
  number, also on a line above 0 (backend `0299`, section 5.3). `memory-add.ts` computes both with
  one function, as core does. A typed name states no amount, so it adds one step.
- **`BasketMemory` still refuses a product add between units.** `LineMemory` converts.
- **A shopping list row counts in one unit.** velista's copy of the row rule
  (`basket-row-fold.ts`) compares the unit too. Without that, 500 g and 2 pieces of one product
  were one row of 502 after an add or a product chosen on this device.
- **A category and a price never stand on one row.** Only a row with no product has a category on
  the shopping list, and only a row with a product has a price, so the new row key moves no
  amount of `askAmount` or `basketTotal`.
- **On the line sheet** the unit, the amount and the weight come first and the category after
  them. A line shows both only when it lost its products and still holds a weight.
