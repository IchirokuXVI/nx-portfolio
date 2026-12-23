> **PR:** [#1227](https://github.com/IchirokuXVI/nx-portfolio/pull/1227)

# 0222: an old buy opens its own sheet

> Asked for by the owner on 2026-12-17: "Opening the sheet of a buy will open a different sheet
> than the line sheet. It will have details on the buy. Date, shop, amount, who bought it, who
> requested it." Also the product and the price "if available", a button to buy it again at an
> amount that can be changed, and "one single link to the line sheet".
>
> **The owner chose the story on 2026-12-17**: "the story is perfect". He had refused a list of
> labels and values ("way too plain"), and two other designs were dropped. He then asked for the
> link to leave its place under the buttons, where a finger can hit it by mistake, and chose
> the top right ("Keep it top right").
>
> Mock: `mocks/old-buys-and-line-sheet/`, the second row.
>
> **Needs three things first.** Velista `0220` (the row), and backend `0294` and `0295` (who
> asked, and the read). It does not need `0221`. If `0221` is not in, the link opens the line
> sheet of today.
>
> Every code fact below was read on `dev` at `5f67e8d0e`.
>
> Prerequisite reading: plan `0088` sections 5 and 8, plan `0089` sections 2 and 6 (a line
> raised from 0), plan `0184` (what a price is per), backend `0295`.

## Brief for the agent

Read the sections "Angular conventions" and "Sheets are addressed under a `sheet` segment" of
`CLAUDE.md` before you write code.

### Objective

A tap on an old row shows what is known about that buy, and one more tap puts the line back on
the list.

### Context

- `lib-trip-group` emits the line id, and `ListPage.openLine` opens the line sheet for it, as it
  does for every row of the page.
- The line sheet is about now. Opened from an old row it says "Pedido 0", and its solid button
  is "Lo he comprado".
- `addDueLine` in `list-page.ts` raises a line with `LineStore.addQuantity` and `reportDropped`,
  for a reader with `abilities.canDecide`. It is the model for the button here.
- The name of a person comes from the members of the zone, by id, as on a session row.

### Target state

**Where it opens**

1. A row of a trip opens `sheet/trips/:kind/:tripId/lines/:lineId` over the list page, through
   `sheet()` and `sheetSegments()`. Rows in To buy, in the search and in the suggestions still
   open the line sheet.
2. A live trip is the same, with the date of its start (decision D4).
3. A cold arrival at the URL works. A trip or a line that is gone says so, with the words and
   the button of `lib-line-gone-notice`, and closes onto the list.

**What it says**

4. **The top line** has the day of the trip in full, "Jueves, 10 de diciembre", with the year when
   it is not this one, and at its end "Ver la línea".
5. **The head** has the photo (104 by 104, `lib-product-picture`), and beside it the name of the
   line as the row draws it, in the display font, then the product (brand, name and format, as it
   was called that day), then the price. The name wraps and is never cut.
6. **The price** is the total, large, and beside it how it is made: "3 x 0,95 €", or "0,85 kg a
   1,99 €/kg". "precio aproximado" replaces that when no shop was recorded, or when the buy is
   marked `estimated`: with no shop, the price is the cheapest one the app knew that day. With
   more than one buy, beside the total is "4 / 6", as on the row, and each step has its own price. No total is
   drawn when a buy has no price or when two currencies meet. Nothing on the sheet says that a
   price comes from a receipt.
7. **The story** is an ordered list, the oldest step first, from `askChanges` and then `buys`.
   Each step has the initial of the person, what they did, and when. A step of an earlier day
   says the day ("mar 8"), and one of the day of the trip says the time.

   | Step                     | Words                  | Under it                       | Mark        |
   | ------------------------ | ---------------------- | ------------------------------ | ----------- |
   | The amount was set       | Luis pidió 4           |                                |             |
   | It was raised            | Ana lo subió de 4 a 6  |                                |             |
   | It was lowered           | Ana lo bajó a 3        |                                |             |
   | Two lines were merged    | Ana juntó otra línea   | ahora pide 5                   |             |
   | Bought                   | Ana compró 3           | the shop, with its logo        | green check |
   | The shop had none        | Ana no lo encontró     | the shop, with its logo        | red minus   |

   - A step of a buy has its product and price under it when there is more than one buy.
   - A first change that starts from an amount and not from 0 is a raise, "Ana lo subió de 2 a
     4" (D7). The record does not say who asked for the rest, so the sheet does not either.
   - With more than three changes, the three newest are drawn, and "y 2 cambios más" is above.
   - **What is not known has no step and no line.** Buys from before backend `0294` have no step
     for who asked. A line that nobody bought ends with "Nadie lo compró", with no person.
8. The reader is "Tú", and the verbs agree ("Tú lo bajaste a 3"). A person whose name is not
   served is "Alguien", with the person icon in place of the initial.
9. The mark is never the only sign: the words say the same. The line between two initials is
   decoration.
10. The avatar, the logo and the photo are hidden from a screen reader. The words carry it all.
11. The top line, the name, the stepper and the button are drawn at once from what the page
    holds. The rest has a placeholder of its own shape (a square, and two steps) until the read
    answers. A failed read draws "No se han podido cargar los detalles." with "Reintentar" in the
    place of the story, and the button works.

**Putting it back on the list**

12. At the bottom, on one line, the stepper of the app (`variant="sheet"`) and one solid button.
    The amount starts at what was bought on that trip, or at what was asked for when
    nothing was bought, in the unit of the line. With neither it starts at one step.
13. The lowest amount is one step, and there the minus is disabled. The stepper draws no bin,
    because nothing here is removed. The stepper writes nothing.
14. The button says "Añadir a la lista", and the stepper beside it has the number. Its accessible
    name is "Añadir 3 a la lista". When the line asks for something now, "Ya hay 2 en la lista"
    is above the stepper, and the button says "Añadir 3 más". Both follow
    the list while the sheet is open.
15. A press raises the line by that amount with `LineStore.addQuantity` and `reportDropped`. The
    button says "Añadido" with a check, and the sheet closes 600 ms after the press. The page says
    "Leche: 3 en la lista" in its polite region. The line is in To buy, and the old row does not
    change. A failure puts the amount back and says so on the page, as for a suggestion that
    failed.
16. From the first press until the sheet is gone, nothing on it answers a press. **This is also
    for what is under it.** The button sits over "Lista de la compra" of the navigation bar, so
    with a sheet that closes at once a double tap would leave the page.
17. The stepper and the button are drawn only for a reader with
    `abilities.canDecide`, and not for a rejected line. The rest is the same for everybody who
    can read the list.
18. "Ver la línea" is at the end of the top line, 44 px high, and nothing else that can be pressed
    is within 100 px of it, except the photo. It replaces this sheet with the line sheet, so
    closing that one lands on the list. There is no link to the line page: the line sheet has it.
19. **A double tap on it opens the line sheet and does nothing more.** The line sheet that opens
    from here ignores every press that starts in its first 400 ms. The place of the link alone
    does not solve it: the line sheet is taller, so the second tap falls on one of its controls.
    Keys are not ignored.

### Scope

In: the route, a `trip-buy-sheet/` in `libs/velista/feature-lists`, a presentational component in
`libs/velista/ui`, the models, the mapper (from `unknown`, rule D4) and the read on the trips
service with its memory class and shared spec, the second output of `lib-trip-group`, and
i18n. `lib-quantity-stepper` has a `min`; change it only if it draws the bin there.

Out: the line sheet except for target 19, the Bought tab, the history of the line page, taking a buy back from here,
and putting the bought product on a line that no longer has it.

### Constraints

- The words come from i18n keys with the name as a value. No sentence is joined from pieces.
- Dates, amounts and prices go through `Intl`, `formatAmount` and the price functions of plan
  `0184`.
- The story is an `ol`, and the sheet is labelled by the name of the line.

### Action boundaries

Build this plan only. If backend `0295` is not in `dev`, stop and say so. Open the PR against
`dev`, and do not merge it.

## 1. Verification

Unit tests:

1. Each step of the table in target 7, present and absent, and the order of a mixed story.
2. Price: for one, for a kilo, with no shop, `estimated`, several buys, and none.
3. Two buys, with one that has no price: no total.
4. Each case of targets 7 and 8, in Spanish and in English.
5. The amount at the start: bought, only asked, neither, and grams.
6. The line at 0, at 2, and changed by another person while the sheet is open: the button and
   the text follow.
7. One press: one `addQuantity` with the delta, and the sheet closes after 600 ms. Two fast
   presses: one write.
8. The write fails: the list is as before and the page says it.
9. A reader with no `canDecide`: no stepper and no button, and the link is there.
10. The read fails: the button still adds.
11. The line sheet ignores a press in its first 400 ms when it opens from here, and takes a key.
12. The mapper: a body with fields missing, and an outcome this build does not know.

The e2e test: finish a trip with one buy, open its row, read the person and the amount, lower
the amount, add, and the line is in To buy at that amount. Open the row again, and it says how
many are on the list. Follow the link, close, and the list page is there.

The browser walk at 360 by 640 with two buys: the story scrolls, and the stepper and the button stay
in view at the bottom. Then, with touch: a double tap on the link stays on the line sheet, and a
double tap on the button stays on the list.

Run the tests and the lint of the touched projects, and `npx nx build velista`.

## 2. Decisions

- **D1. The button is "Añadir a la lista", and not "Comprar otra vez".** In this app a buy is a
  thing that is recorded, and "Lo he comprado" is the button that does it. It also fits a row
  that nobody bought. Told to the owner on 2026-12-17, who said to go ahead.
- **D2. It adds, and it says what is there.** The alternative, to set the line to the amount,
  would lower what another person asked for.
- **D3. One link, at the top right.** Both are the owner's decisions.
  Measured on 2026-12-17 at 390 by 844, with the line sheet of today:

  | Place of the link              | From the buttons | A second tap would hit        |
  | ------------------------------ | ---------------- | ----------------------------- |
  | Under the buttons, as drawn first | 4 px          | "Ver más detalles"            |
  | **The top right**              | 200 px or more   | nothing, the stepper or Save  |
  | After the story                | 20 px            | "Comentarios", "Borrar línea" |
  | The bottom, with space         | 28 px            | "Ver más detalles"            |
  | The bottom, buttons higher up  | the whole story  | "Ver más detalles"            |

  To have every link at the bottom is a habit worth little here: "Ver más detalles" goes to a
  page and this one to a sheet. Target 19 covers the second tap for each place.
- **D4. A live trip opens it too.** One row, one meaning. The line sheet is one tap more.
- **D5. The product has its photo**, through `lib-product-picture`, with the app's icon when there
  is none. The shop has its `lib-chain-logo`, and each person an initial, as in the members of a
  group. The first design left the photo out, and the owner found it plain.
- **D6. The plus on each old row is dropped.** It was a proposal of these plans (it was backlog
  `0005`). With this sheet the same thing takes two taps, and shows what is being added.
- **D7. A raise says both amounts: "Ana lo subió de 4 a 5".** The owner's ruling of 2026-12-18.
  The server leaves the changes that buys make out of `askChanges`, so after a partial buy the
  story read "Luis pidió 6 · Ana compró 2 · Ana lo subió a 5". The 4 that was left was never
  shown, and a raise to 5 after a request for 6 read as a mistake. The reader's form is "Tú lo
  subiste de 4 a 5", and each amount is in its own unit ("de 500 g a 1 kg"), `before` in the
  change's `unitBefore` (backend `0295` D7). The owner ruled on raises only: a lowering is still
  "Ana lo bajó a 3", and a step from nothing or from 0 is still "Luis pidió 4". A change that
  moved the unit (2 units to 500 g) cannot be compared, so it is neither a raise nor a lowering
  and reads "Ana pidió 500 g"; a server that does not send `unitBefore` reads as one unit.

D4 and D5 were taken when this plan was written. The owner can reverse each one alone.
