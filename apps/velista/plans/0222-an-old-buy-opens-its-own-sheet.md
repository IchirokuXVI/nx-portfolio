# 0222: an old buy opens its own sheet

> Asked for by the owner on 2026-12-17: "Opening the sheet of a buy will open a different sheet
> than the line sheet. It will have details on the buy. Date, shop, amount, who bought it, who
> requested it." Also the product and the price "if available", a button to buy it again at an
> amount that can be changed, and "one single link to the line sheet".
>
> **The look waits for the owner. Do not build this plan before he picks one.** On 2026-12-17 he
> refused the first design, a list of labels and values: "it's way too plain, it's just a bunch of
> text". The mock has three designs in its place: 1 the story (recommended), 2 the photo and the
> numbers, 3 the units. The facts, the rules and the words below hold for each of them. The table
> of target 5 and targets 7 and 8 say **what** is shown and when, and no longer **how**.
>
> Mock: `mocks/old-buys-and-line-sheet/`, the second and third rows.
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

4. The title is the name of the line, as the row draws it. Under it, the day of the trip in
   full: "Jueves, 10 de diciembre", with the year when it is not this one.
5. One buy draws a list of facts. **A fact that is not known has no row.** No dash, no
   "desconocido".

   | Fact        | Value                                              | Under it, small       |
   | ----------- | -------------------------------------------------- | --------------------- |
   | Comprado    | the amount                                         | Pedido: N, when asked |
   | Producto    | name, brand and format, as it was called that day  |                       |
   | Tienda      | the chain and the street                           |                       |
   | Precio      | the price of one, or of a kilo or a litre          | the total             |
   | Lo compró   | the person and the time                            |                       |
   | Lo pidió    | see 8                                              | see 8                 |

6. **"Precio aprox."** replaces "Precio" when no shop was recorded, or when the buy is marked
   `estimated`. With no shop, the price is the cheapest one the app knew that day. No price on
   this sheet comes from a receipt, and nothing on it says so.
7. With more than one buy, "Comprado" is first. Then each buy is an entry: its amount, the person
   and the time, then product, shop and price in small text. Then the total, and who asked. The
   total is left out when a buy has no price or when two currencies meet. Today's rule for a
   partial total (`PurchaseSpend`) needs a count beside it, and here the entries show it.
8. "Lo pidió" reads `askChanges`:
   - one person who set the amount and nothing after it: "Luis";
   - more than one change: "Luis, 4", and under it one line for each later change, "Ana lo bajó
     de 4 a 3", "Ana lo subió de 4 a 6", "Ana juntó otra línea, de 2 a 5";
   - three lines at most, the newest, and "y 2 cambios más" above them;
   - a first change that starts from an amount and not from 0 is drawn as a change, "Ana lo subió
     de 3 a 4". The record does not say who asked for the 3, so the sheet does not either;
   - no changes: no row. Buys from before backend `0294` are like this.
9. The reader is "Tú", and the verbs agree ("Tú lo bajaste de 4 a 3"). A person whose name is
   not served is "Alguien".
10. Nothing bought: "Pedido", then "Resultado" with the words of the row ("No había en la
    tienda", "Nadie lo compró"), the person and the time when known, the shop, and who asked.
11. The title, the day, the amounts and the controls are drawn at once from what the page
    holds. The other facts have a placeholder for two lines until the read answers. A failed
    read draws "No se han podido cargar los detalles." with "Reintentar" in that place, and the
    button below it works.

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
15. A press raises the line by that amount with `LineStore.addQuantity` and `reportDropped`, and
    closes the sheet. The page says "Leche: 3 en la lista" in its polite region. The line is in
    To buy, and the old row does not change. A failure puts the amount back and says so on the
    page, as for a suggestion that failed.
16. A second press while the first is out does nothing.
17. The stepper and the button are drawn only for a reader with
    `abilities.canDecide`, and not for a rejected line. The rest is the same for everybody who
    can read the list.
18. "Ver la línea" is the last thing on the sheet. It replaces this sheet with the line sheet,
    so closing that one lands on the list. There is no link to the line page: the line sheet has
    it, as "Ver más detalles".

### Scope

In: the route, a `trip-buy-sheet/` in `libs/velista/feature-lists`, a presentational component in
`libs/velista/ui`, the models, the mapper (from `unknown`, rule D4) and the read on the trips
service with its memory class and shared spec, the second output of `lib-trip-group`, and
i18n. `lib-quantity-stepper` has a `min`; change it only if it draws the bin there.

Out: the line sheet, the Bought tab, the history of the line page, taking a buy back from here,
and putting the bought product on a line that no longer has it.

### Constraints

- The words come from i18n keys with the name as a value. No sentence is joined from pieces.
- Dates, amounts and prices go through `Intl`, `formatAmount` and the price functions of plan
  `0184`.
- The facts are a `dl`, the buys are a `ul`, and the sheet is labelled by its title.

### Action boundaries

Build this plan only. If backend `0295` is not in `dev`, stop and say so. Open the PR against
`dev`, and do not merge it.

## 1. Verification

Unit tests:

1. Each row of the table in target 5, present and absent.
2. Price: for one, for a kilo, with no shop, `estimated`, and none.
3. Two buys, with one that has no price: no total.
4. Each case of target 8 and 9, in Spanish and in English.
5. The amount at the start: bought, only asked, neither, and grams.
6. The line at 0, at 2, and changed by another person while the sheet is open: the button and
   the text follow.
7. One press: one `addQuantity` with the delta, and the sheet closes. Two fast presses: one.
8. The write fails: the list is as before and the page says it.
9. A reader with no `canDecide`: no stepper and no button, and the link is there.
10. The read fails: the button still adds.
11. The mapper: a body with fields missing, and an outcome this build does not know.

The e2e test: finish a trip with one buy, open its row, read the person and the amount, lower
the amount, add, and the line is in To buy at that amount. Open the row again, and it says how
many are on the list. Follow the link, close, and the list page is there.

The browser walk at 360 by 640 with two buys: the sheet scrolls, and the button can be reached.

Run the tests and the lint of the touched projects, and `npx nx build velista`.

## 2. Decisions

- **D1. The button is "Añadir a la lista", and not "Comprar otra vez".** In this app a buy is a
  thing that is recorded, and "Lo he comprado" is the button that does it. It also fits a row
  that nobody bought. Told to the owner on 2026-12-17, who said to go ahead.
- **D2. It adds, and it says what is there.** The alternative, to set the line to the amount,
  would lower what another person asked for.
- **D3. One link.** The owner's decision, after a first idea of two.
- **D4. A live trip opens it too.** One row, one meaning. The line sheet is one tap more.
- **D5. The product has its photo**, through `lib-product-picture`, with the app's icon when there
  is none. The shop has its `lib-chain-logo`, and each person an initial, as in the members of a
  group. The first design left the photo out, and the owner found it plain.
- **D6. The plus on each old row is dropped.** It was a proposal of these plans (it was backlog
  `0005`). With this sheet the same thing takes two taps, and shows what is being added.

D4 and D5 were taken when this plan was written. The owner can reverse each one alone.
