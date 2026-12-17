# 0220: an old buy shows what was bought

> Asked for by the owner on 2026-12-16. People use the old trips of a list to write the next
> one, and an old row shows "0" in its largest text. In his words: "it will show the amount
> you bought and the amount you requested. The important amount is what you bought".
>
> **The owner chose design C on 2026-12-17: "both numbers on one line".**
>
> Mock: `mocks/old-buys-and-line-sheet/`, board C. Board A is the alternative that was not
> taken. A row opens the sheet of velista `0222`, which is a plan of its own.
>
> Every code fact below was read on `dev` at `5f67e8d0e`.
>
> Prerequisite reading: plan `0088` section 5 (what a trip row says), backend `0122` section 4
> (`asked`, `bought` and `left`), backend `0246` section 3.4 (a unit change rewrites the row).

## Brief for the agent

Read the section "Angular conventions" of `CLAUDE.md` before you write code.

### Objective

A trip row shows the amount bought on that trip and the amount asked for on one line, "3 / 6",
with the amount bought in bold. No trip row draws a 0.

### Context

- The row is `lib-trip-row` (`libs/velista/ui/src/lib/list/trip-row.ts`). Its large number is
  `left`, what the trip left unbought, so a line bought in full draws 0. The small text under
  it already says "3 de 3 comprados".
- The server already sends what is needed: `TripRowVm` has `asked`, `bought`, `left` and
  `unit`. There is no backend change.
- `asked` is null on a `SESSION` row. Those are the buys that were recorded on the list page,
  with no shopping list behind them, so nobody asked for an amount.
- `bought` can be 0 on a row marked `BOUGHT`. A buy made before the line changed its unit
  counts for nothing in the new unit (`trips.sql.ts`, the `bought` CTE).
- `asked` can be 0 with something bought, when the line left the shopping list before the buy.

### Target state

1. The numbers follow this table. Amounts go through `formatAmount` in the line's unit.

   | Case                                  | The row draws   |
   | ------------------------------------- | --------------- |
   | Bought 3, asked 3                     | **3** / 3       |
   | Bought 4, asked 6                     | **4** / 6       |
   | Bought 3, asked 2                     | **3** / 2       |
   | Bought 850 g, asked 1 kg              | **850 g** / 1 kg |
   | Bought nothing, asked 1               | Pedido: 1       |
   | Bought 2, `asked` is null or 0        | **2**           |
   | Bought nothing, `asked` is null or 0  | nothing         |

2. The amount bought uses the size of today's number, bold, in the primary text colour, on a
   past trip also. The slash and the amount asked for have the same size, the regular weight and
   the muted colour. "Pedido: 1" is small and muted. The pair never wraps. The name wraps.
3. The words beside it stay as they are ("Comprado", "Comprado en parte", "No había en la
   tienda"). They now carry what `left` carried.
4. The row's accessible name is the line, the outcome, then "3 comprados" when something was
   bought, then "Pedido: 3" when an amount was asked for. The slash is hidden from a screen
   reader. The name no longer says what is left.
5. A live trip uses the same table (decision D2).
6. In the line sheet, the label of the amount is "Por comprar" / "To buy" in place of "Pedido"
   / "Asked for". After this plan "Pedido" is a fact about a past day, on the row and in the
   sheet of velista `0222`. The line sheet opens from there and can show 0. One word for both
   reads as a contradiction.

### Scope

In: `trip-row.ts`, its style and its spec, the key `list.trips.row.asked` ("Pedido: {{count}}",
"Asked for: {{count}}"), the value of `list.detail.askedFor`, and the removal of
`list.trips.row.left` and `list.trips.row.boughtOf` when nothing reads them.

Out:

- `TripRow`, `TripRowVm`, `selectTripGroups` and the backend. `left` stays on the model.
- The count in the head of a trip ("3 de 7 comprados").
- A line at 0 in the search results, and a bought line that To buy draws when the trips did
  not load. Those are live rows with a stepper, and 0 is their real amount.

### Action boundaries

Build this plan only. Open the PR against `dev`, and do not merge it.

## 1. Verification

1. `trip-row.spec.ts`: one test for each row of the table, with the accessible name.
2. The same spec: no case of the table draws an element with the text "0".
3. `npx nx test velista/ui`, `npx nx test velista/feature-lists`, the lint of both, and
   `npx nx build velista`.
4. A browser walk at 360 by 800 in Spanish with a long name beside "850 g / 1 kg":
   the name wraps and the numbers do not.

## 2. Decisions

- **D1. Nothing bought draws no large number.** The alternative is "0 / 1". The owner asked
  for the 0 to go, so the row says "Pedido: 1" in words.
- **D2. A live trip follows the same rule.** The owner said "old buys". With two rules, the
  number on one row changes its meaning on the day the trip ends. What is still wanted during
  a live trip is on the shopping list itself.
- **D3. "Pedido: 3" and not "de 3 pedidos".** It needs no plural, and it works for "1 kg".

- **D4. One line, not two.** The owner's choice, on 2026-12-17.

D1 to D3 were taken when this plan was written. The owner can reverse each one alone.
