> **PR:** [#1245](https://github.com/IchirokuXVI/nx-portfolio/pull/1245), built by Claude Opus

# 0299: a line counts in any unit and can state what one piece weighs

> Asked for by the owner on 2026-12-22, after a shopper in production could not put a product
> on a line. The line "CHOPER" counted pieces (`UNIT`, quantity 1). The product she ticked,
> Campofrío "Chopped pork", is sold by the kilo with no size and no weight, so it can be
> counted in grams only. The gateway answered 422 `line_unit_not_offered` five times in six
> minutes, and velista drew "could not save, retry" each time (velista `0228` is that half).
>
> The owner's words: "We will change the rule. The product will be added even if the units
> differs. You will be able to pick which unit to use for that line, and if no conversion is in
> place for that product (for example 10 units = 125g), no price will be shown. The user will
> be able to set their own estimated weight in the line, which will make it show a price again
> (the price will be amount \* user est. weight \* price/kg)."
>
> This plan is the server half. It removes the refusal, lets every line count in any of the
> three units, and gives a line one optional number: what one piece weighs or holds, as the
> shopper estimates it. Velista `0227` is the client half and needs this plan on a gateway.
>
> Amended the same day (the owner): an add that meets a line of another unit "will be only
> refused when no conversion can be done". Section 5 is that rule. It takes the add half of
> backlog `0024`.
>
> It replaces decisions W1, W2 and M3 of plan `0246` and section 4.2 of that plan. W3 (the
> cost of the line's amount decides between products) and W4 (the catalog has two bridges and
> no conversion table) stand. The estimate of this plan is not a third bridge of the catalog.
> It belongs to one line and one shopper's guess.
>
> Every code fact below was read on `dev` at `71ee50696`.
>
> Prerequisite reading: `0246` (sections 0, 1, 2, 3.2, 4.2, 4.3), `0244` (the four kinds),
> `0259` and `0274` (`paidFor` and `applied` on a settlement), `0260` (an add that meets a line
> of another unit), backlog `0024` (conversion at the add, still parked). Code:
> `gateway/src/app/lists/line-unit-check.ts`, `gateway/src/app/lists/list.controller.ts`,
> `gateway/src/app/baskets/basket.controller.ts`, `gateway/src/app/baskets/basket-picks.ts`,
> `gateway/src/app/baskets/settle-price.service.ts` (`paidOf`),
> `libs/luna-shopper/contracts/src/lib/units/line-amount.ts` and `line-unit.ts`,
> `libs/luna-shopper/basket-rules/src/lib/basket-rules.ts` (`cheapestOf`, `lineProductOf`),
> `core/src/app/entities/list-line.entity.ts`, `core/src/app/lists/line.service.ts`
> (`prepareEdit`, `authorizeEdit`, `followUnit`).

## Brief for the agent

### Objective

Stop refusing a line for the unit of its products. Store on a line the shopper's estimate of
what one piece weighs or holds. Make the amount rule, the basket's pick and the price a settle
records read that estimate, and record no price where neither the catalog nor the line can
convert.

### Context

- The whole refusal lives in the gateway. `LineUnitCheck.assertOffered`
  (`line-unit-check.ts:48`) has five callers: `POST :id/lines` (`list.controller.ts:503`), the
  batch add (`:551`), the line update (`:637`, only when `unit`, `itemIds` or `adoptItemIds` is
  sent), `buyForList` with no line (`basket.controller.ts:666`) and the basket's add (`:1155`).
  `basisOf` (`:81`) has one caller, the line update (`list.controller.ts:633`), and it asks core
  through `LINE_PATTERNS.unitBasis`.
- Core never refuses a unit for a product. It checks the enum, requires a quantity beside a
  unit change (`line.service.ts:3299`) and compares the unit of a delta, a settle and a demand
  with the line's (`line-unit-rules.ts:50`, `line_unit_mismatch`).
- One route already skips the check. The basket's "change product"
  (`basket.controller.ts:712`) reaches core's `keepProductWithin` and can leave a line with a
  product that does not serve its unit. So the state this plan allows exists today.
- `lineAmountOf(quantity, unit, product, offer)` (`line-amount.ts:47`) answers null for a
  `UNIT` line with a product sold by the kilo or the litre, for a `GRAM` or `MILLILITER` line
  with a pack that has no bridge in that unit, and for every weight against volume pairing.
  Its only callers outside specs are in `cheapestOf` (`basket-rules.ts:356`, `:367`).
- `cheapestOf` (`basket-rules.ts:326`) drops a candidate whose amount is null. With no
  candidate left it answers null, `basket-picks.ts:96` sends no pick, and core falls back to
  `lineProductOf` (`basket-rules.ts:252`): trip buy, favourite, pick, first product.
- The settle does not call `lineAmountOf`. `paidOf` (`settle-price.service.ts:618`) is its own
  table. For a `UNIT` line with a product sold by the kilo or the litre it records the price
  of one kilo or litre with `paidFor` 1. So three pieces are recorded as the price of three
  kilos. That is wrong today and this plan corrects it.
- `list_lines` has no column for a weight (`list-line.entity.ts`). Every edit of a line goes
  through `prepareEdit` and `reopenAfterEdit` (`line.service.ts:3375`, `:4926`), whatever
  field it names. `authorizeEdit` (`:5087`) holds the list of fields a person with DECIDE and
  no WRITE may not send on an approved line.
- The newest core migration is `1756004800000-LineJoinedAt`. Plan `0240` (one baseline per
  service) has not landed. `1756004100000-LineUnit` is the model for a column on `list_lines`.
- Velista before `0227` holds a rule named `legacyLineUnit`: a `UNIT` line with exactly one
  product sold by the kilo or the litre is rewritten to grams or millilitres by the next step
  a person makes. Section 7 says what that means for the deploy.
- A product add that meets only a line of another unit is refused by core with 409
  `line_unit_differs` (plan `0260`, `line.service.ts` `add` `:1249`, `matchesOfAdd` `:1479`,
  the refusal built at `:500`, `lineAtZeroWithin` `:1651`). A batch with one such item is
  refused whole. A line of the add's own unit that holds the product answers
  `ALREADY_ON_LIST` when it is wanted and `RAISED` when it is at 0. Core holds no product
  sizes, so it cannot tell today whether a conversion exists.

### Target state

1. No write is refused for the unit of a line's products. `line_unit_not_offered` leaves the
   code base. A line with products keeps the unit it has when its products change.
2. A line may state `pieceEstimate`: an amount and a unit, `GRAM` or `MILLILITER`. It is on
   `LineView`, on every line event, and it is written by the line update only.
3. `lineAmountOf` takes the estimate and prices the pairings of section 2 that had no amount.
   The catalog's own bridge wins where the product has one.
4. `cheapestOf` and the gateway's pick pass the estimate of the line.
5. A settle records the price of section 4 for a pairing the estimate converts, and no price
   for a pairing nothing converts.
6. An add that meets only a line of another unit joins that line when the product converts
   to the line's unit, through the catalog's bridge or the line's estimate. It is refused
   with `line_unit_differs` only when nothing converts (section 5).
7. The OpenAPI document and the wire types are regenerated and committed.

### Scope

- Work in `libs/luna-shopper/contracts`, `libs/luna-shopper/basket-rules`,
  `libs/luna-shopper/platform` (the error code), `apps/luna-shopper-backend/core` and
  `gateway`, and the two generated documents.
- Do NOT touch the catalog service, the harvester, the assistant's tools, velista or the back
  office beyond the regenerated wire types.
- Do NOT change `line_unit_mismatch`, any merge or rename across units, or any rule of the
  add of plan `0260` other than the one section 5 names. Section 8 names what stays.

### Constraints

- E1 to E5 of section 0 are the owner's and are settled. F1 to F10 are the writer's. The owner
  may overrule them before the build, and the PR body lists them for him.
- The amount functions stay framework free and take plain values, so velista can mirror them.
- A quantity and an estimate are integers in the base unit. Kilos and litres never reach a
  column or the wire.
- No dashes as punctuation in any prose.

### Action boundaries

- Proceed with everything in sections 1 to 7.
- Stop and ask if plan `0240` has landed in `dev`: the column then goes into the baseline by
  that plan's rules.
- Stop and ask before you raise `MIN_CLIENT_VERSION` in any cluster. Section 7 says what to
  set. The owner sets it at the deploy.
- Stop and ask if `paidOf` on `dev` no longer matches the table in "Context": section 4 is
  written against it.

### Progress evidence

Each criterion of section 9 with its spec output, the migration run on a copy of the
production core dump, and one walk on a slot: the request that failed in production
(`PATCH /v1/lines/:id` with `itemIds` naming one product sold by the kilo, on a `UNIT` line)
answers 200, the line reads `unit: 'UNIT'` with that product, a second update sets
`pieceEstimate` to 125 g, and a settle of 2 pieces at 9,95 € the kilo records 124 cents for
one piece with `estimated` true. Then one add of that product from the catalog, in grams,
onto the same list: with the line at 0 it answers `RAISED` and the line reads one piece, and
with the estimate cleared it answers 409 `line_unit_differs`.

## 0. Decisions

The owner's, 2026-12-22, not to reopen:

- **E1. A product is added to a line whatever unit the line counts in.** The write that
  names the products of a line is never refused for their unit.
- **E2. The shopper picks the unit of a line.** Any of `UNIT`, `GRAM` and `MILLILITER`, on
  any line. The kind of a product no longer decides it. This replaces W1 and W2 of `0246`.
- **E3. With no conversion between the line's unit and a product, that product has no price
  on that line.** A conversion is a bridge of the catalog (`unitSize`, `approxWeight`, plan
  `0246` W4) or the estimate of E4. A missing conversion is a missing price, never a guess.
- **E4. The shopper may state on the line what one piece weighs, and the price comes back.**
  For a count of pieces of a product sold by the kilo the cost is
  `quantity × estimate × price per kilo`.
- **E5. An add that meets a line of another unit is refused only when no conversion can be
  done.** With a conversion the add joins the line it met. This replaces U2 of plan `0260`
  for the add. A merge or a rename across units is not named by the owner and stays refused.

The writer's, open to the owner:

- **F1. The refusal is deleted, not switched off.** `assertOffered`, `basisOf`, the error
  code, its catalog entry, its exception class and `LINE_PATTERNS.unitBasis` with its handler
  all go. The catalog read of the class (`sizingOf`) stays, because section 5 needs it.
- **F2. The estimate is one value per line, an amount with its own unit.** Columns
  `pieceEstimate int NULL` and `pieceEstimateUnit line_unit NULL` on `list_lines`, both null or
  both set, the unit `GRAM` or `MILLILITER` only. On the wire it is one object,
  `pieceEstimate: { amount, unit } | null`. An explicit unit costs one column and means a
  line never reads grams as millilitres after its products change.
- **F3. The estimate also serves the reverse pairing.** A `GRAM` line with a counted pack (a
  box of eggs) has no price for the same reason. With an estimate in grams it costs as many
  whole packs as the amount needs, as a sized pack does. E4 names the count of pieces of a
  kilo product. The reverse is the same idea and one more row of the table.
- **F4. The catalog's bridge wins over the estimate.** A product with a size or an
  `approxWeight` in the line's direction is priced through it, and the estimate is not read
  for that product. The estimate fills a gap. It does not correct the catalog.
- **F5. The estimate is never cleared by the server.** It survives a change of unit and a
  change of products. A person clears it by sending `null`. A line that counts grams of a
  product sold by the kilo keeps an estimate it does not read, which costs nothing.
- **F6. Who may change the amount of a line may change its estimate.** In `authorizeEdit` the
  estimate follows the rule `quantity` follows today, and it is not added to the list of
  fields a person with DECIDE and no WRITE may not send. The edit reopens approval like any
  other edit.
- **F7. A basket row that holds several lines is priced line by line.** Each line of the row
  has its own estimate or none. The cost of the row is the sum of the cost of its lines, and
  a row with one line that has no amount has no cost. `rowKeyOf` does not gain the estimate:
  two lists that ask for the same pieces are one thing to pick up at the shop.
- **F8. A settle with an estimate records the price of one piece.** Section 4 has the
  figures. The price is rounded to the cent once per piece, so the spend of a row can differ
  from `quantity × estimate × price per kilo` by half a cent per piece at most.
- **F9. A converted add follows the rules of a same unit add.** It changes which lines an
  add can meet, and nothing else of plan `0260`: a wanted line answers `ALREADY_ON_LIST` and
  nothing is written, and a line at 0 is raised. Where both a line of the add's unit and a
  line of another unit hold the product, the line of the add's unit is met, as today.
- **F10. The gateway reads the sizes and core converts.** The gateway is the place that
  holds the catalog, and core is the place that knows which line an add meets. The gateway
  sends the size fields of the add's products with the add, and core calls one pure function
  of contracts. A catalog that does not answer sends no sizes, so nothing converts and the
  add is refused as it is today.

## 1. The refusal goes

- In `gateway/src/app/lists/line-unit-check.ts`, delete `assertOffered` with its five calls
  and `basisOf` with its one call. Rename the class and the file to what is left of it, a
  reader of product sizes (`LineSizing`, `sizingOf` made public). The line update sends what
  it is given to core and reads no catalog. The adds read the sizes for section 5.
- Delete `LINE_PATTERNS.unitBasis`, its request and result types in contracts, and its
  handler (`core/src/app/lists/list.controller.ts:168`, `line.service.ts:4855`).
- Delete `ERROR_CODES.LINE_UNIT_NOT_OFFERED` (`platform/src/lib/errors/error-codes.ts:234`,
  `:808`), `LineUnitNotOfferedException` (`domain-exception.ts:384`) and the catalog entry
  (`error-catalog.ts:167`). Delete the `lineUnitNotOffered` flag of
  `api-problem-responses.decorator.ts` and its use on the five routes.
- Rewrite the description of `unit` on `UpdateLineDto` (`list.dto.ts:51`): a unit change
  still needs `quantity`, and nothing about the products is checked.
- Rewrite the comments that name the refusal in `list.messages.ts:736`, `:996` and
  `basket.messages.ts:1104`.
- `line-unit.http.spec.ts` loses its three refusal cases (`:426`, `:715`, `:854`) and gains
  the cases of section 9.
- `lineUnitsOf`, `unitsServedBy` and `lineUnitOf` stay in contracts. They no longer guard a
  write. They say what a product converts to, which `lineAmountOf` and velista read.

Core's rules do not move: a unit change names the quantity it starts from, and `followUnit`
(`line.service.ts:3417`) rewrites the trip rows of the line.

## 2. The estimate in the amount rule

In `libs/luna-shopper/contracts/src/lib/units/line-amount.ts`:

```ts
/** What one piece weighs or holds, as the shopper of a line estimates it (plan 0299). */
export interface PieceEstimate {
  /** Integer, in the base unit, 1 to LINE_QUANTITY_MAX. */
  amount: number;
  unit: 'GRAM' | 'MILLILITER';
}

export function lineAmountOf(
  quantity: number,
  unit: LineUnit,
  product: LineAmountProduct,
  offer: LineAmountOffer,
  estimate?: PieceEstimate | null
): LineAmount | null;
```

Every row of the table of `0246` section 2 that answers an amount today is unchanged, and
the estimate is not read for it (F4). These rows are new. `e` is `estimate.amount`.

| Line unit | Kind | Estimate | Amount | `estimated` | `pieces` |
| --- | --- | --- | --- | --- | --- |
| `UNIT` | `BY_THE_KILO` | in `GRAM` | `price × q × e / 1000` | true | null |
| `UNIT` | `BY_THE_LITRE` | in `MILLILITER` | `price × q × e / 1000` | true | null |
| `GRAM` | `PACK` with no bridge in grams | in `GRAM` | `price × ⌈q / e⌉` | true | `⌈q / e⌉` |
| `MILLILITER` | `PACK` with no bridge in millilitres | in `MILLILITER` | `price × ⌈q / e⌉` | true | `⌈q / e⌉` |
| any pairing above | | absent, or in the other unit | none | | |
| weight against volume (`GRAM` with `BY_THE_LITRE`, `MILLILITER` with `BY_THE_KILO` or `KILO_PIECE`) | | any | none | | |

Three rules the table encodes:

- **An estimate is always an estimate.** Every amount it produces has `estimated` true.
- **The unit of the estimate must be the unit the pairing needs.** Grams do not price a
  product sold by the litre.
- **Cents are rounded half up once, at the end**, as in `0246`. Two pieces of 125 g at 9,95 €
  the kilo cost 249 cents, not twice 124.

`priceOfOne` does not change and takes no estimate: it is the price a product shows, and a
product sold by the kilo shows its kilo.

`cheapestOf` (`basket-rules.ts:326`) gains the line's estimate in its input and passes it to
both `lineAmountOf` calls. It keeps dropping a member with no amount. `basket-picks.ts` reads
the estimate from the line it already holds. When no member has an amount, nothing changes:
no pick is sent and core uses `lineProductOf`.

## 3. Core

### 3.1 The column

Migration `1756005200000-LinePieceEstimate`, added to `CORE_MIGRATIONS` in order. It was
`1756005000000` until plans `0297` and `0298` merged into `dev` first with `1756004900000`,
`1756005000000` and `1756005100000`, so it took the next free number after them on 2026-12-23. It
had run on no cluster:

```sql
ALTER TABLE "list_lines" ADD COLUMN "pieceEstimate" integer NULL;
ALTER TABLE "list_lines" ADD COLUMN "pieceEstimateUnit" "line_unit" NULL;
ALTER TABLE "list_lines" ADD CONSTRAINT "CHK_list_lines_piece_estimate" CHECK (
  ("pieceEstimate" IS NULL AND "pieceEstimateUnit" IS NULL)
  OR ("pieceEstimate" >= 1 AND "pieceEstimateUnit" IN ('GRAM', 'MILLILITER'))
);
COMMENT ON COLUMN "list_lines"."pieceEstimate" IS 'What one piece weighs or holds, as the shopper estimates it, in "pieceEstimateUnit" (plan 0299). Read only where the catalog has no conversion.';
```

No row is rewritten. No release task.

### 3.2 The view and the write

- `LineView` gains `pieceEstimate: PieceEstimate | null`. `toLineView` maps it, so
  `line.added` and `line.updated` carry it. The basket's entry view of a line gains it too,
  wherever that view carries the line's `unit` today, because velista prices a row line by
  line (F7).
- `UpdateLineRequest` gains `pieceEstimate?: PieceEstimate | null`. Absent leaves it alone,
  `null` clears it. Core checks an integer amount from 1 to `LINE_QUANTITY_MAX` and a unit of
  `GRAM` or `MILLILITER`, and answers a validation error otherwise.
- The add requests do not take it. A line is created, then told.
- `authorizeEdit` treats it as it treats `quantity` (F6). The edit goes through `prepareEdit`
  like every other.
- A merge keeps the estimate of the surviving line and ignores the absorbed line's.
- `list_line_changes` gains no column. The change is recorded as the edit it is.

## 4. The price a settle records

`paidOf` (`settle-price.service.ts:618`) takes the estimate of the line being settled, from
where it takes the line's unit today. Its table changes in these rows only:

| Unit and kind | Estimate | Price recorded | `paidFor` | whole | `estimated` |
| --- | --- | --- | --- | --- | --- |
| `UNIT`, by the kilo or litre | in the matching unit | `round(price × e / 1000)` | 1 | no | yes |
| `UNIT`, by the kilo or litre | none, or the other unit | none | | | |
| `GRAM` or `MILLILITER`, `PACK` with no bridge | in the line's unit | `price` | `e` | yes | yes |
| `GRAM` or `MILLILITER`, `PACK` with no bridge | none, or the other unit | none | | | |

The second row corrects today's record of a kilo price for each piece. A settle with no
price still succeeds and keeps its `itemSnapshot`, as a settle of a line with no product
does. `wholeQuantityOf` and `settleQuantityOf` read `paidFor`, so the third row rounds to
whole packs with no change of theirs.

## 5. An add that meets a line of another unit

### 5.1 The conversion

In `libs/luna-shopper/contracts/src/lib/units/line-convert.ts`, framework free:

```ts
/** An amount of a product in one line unit, said in another (plan 0299 E5). */
export function convertLineQuantity(
  quantity: number,
  from: LineUnit,
  to: LineUnit,
  product: ProductSizing,
  estimate: PieceEstimate | null
): { quantity: number; estimated: boolean } | null;
```

What one piece of the product weighs or holds, `w`, is the first of these that is in the
unit the conversion needs: the bridge of the catalog (`packBridgeOf`, and the `approxWeight`
of a kilo piece), then the line's estimate (F4). With no `w` there is no conversion.

| From | To | Result | `estimated` |
| --- | --- | --- | --- |
| a unit | the same unit | `q` | false |
| `UNIT` | `GRAM` or `MILLILITER` | `q × w` | false only for a pack with a stated size |
| `GRAM` or `MILLILITER` | `UNIT` | `⌈q / w⌉` | true |
| `GRAM` | `MILLILITER`, or the reverse | none | |

The result is capped at `LINE_QUANTITY_MAX` as every sum of a line is.

### 5.2 The add

- `AddLineRequest`, `AddLinesItem` and the basket's add gain
  `sizing?: Record<string, ProductSizing>`, the size fields of the products the add names, by
  item id. The gateway fills it from `LineSizing.sizingOf` on the three add routes and on
  `buyForList` with no line. It is not a field of any HTTP body.
- In core, where an add finds no line of its own unit that holds the product and finds one of
  another unit (`matchesOfAdd`, `lineAtZeroWithin`): the line is a match when
  `convertLineQuantity(amount, add.unit, line.unit, sizing[itemId], line.pieceEstimate)` is not
  null. A match is then handled as a same unit match is (F9):
  - the line is wanted: `ALREADY_ON_LIST`, nothing written;
  - the line is at 0: `RAISED`, by the converted amount when the add states one, and by one
    step of the line's unit when it states none, as `amountOnto` does today;
  - two or more matches: the rule of `0260` for several matches, unchanged.
- With no conversion the add is refused with `line_unit_differs` exactly as today, with the
  same `details`.
- An add with `intoLineId` onto a line of another unit raises by the converted amount when it
  states one, and 0 converts to 0. A product add that states no amount raises by one step of
  the line's unit, and so does a typed name, which converts nothing. When a product add states
  an amount and that amount no longer converts once the line is locked, it is refused with
  `line_unit_differs` and nothing is written (the owner, 2026-12-23, section 5.3).
- A batch is decided item by item. An item that converts no longer refuses the batch. An
  item that does not still does.
- A free text add is never refused for a unit, as today.
- The change row of a raise is in the line's unit, as every change row is. Nothing records
  that the amount was converted.

### 5.3 With the plans that merged first (2026-12-23)

Plans `0297`, `0298` and `0300` reached `dev` before this one. Where they meet this plan:

- **A chosen line takes the converted amount, also above 0.** Plan `0300` (rule 13, "The amount
  of a choice") says that a choice adds what `amountOnto` gives, this plan's adds included, and
  the question promises the same number. "The line is wanted: nothing written" stays for a line
  that nobody chose.
- **An edit of the category beside the estimate asks for approval again.** Only an edit of the
  category alone does not (`0297`, target 8).
- **A converted add writes no category** on the line it meets (`0300`, rule 11).
- **The gateway checks the category before it reads the sizes**, so a refused add reads none.

Decided by the owner on 2026-12-23, where this plan and `0300` did not agree:

- **Zero stays zero.** A product add that states an amount of 0 in another unit and names a
  line it converts to with `intoLineId` adds 0. It answers `ALREADY_ON_LIST` and writes
  nothing. 0 in any unit is 0.
- **A promised amount that no longer converts is refused.** The line "Jamón" counts pieces, has
  2 and states 125 g a piece. An add of 500 g names it, because the question promised 4 more.
  The estimate is cleared after the add read the line and before it locked it. The add answers
  `line_unit_differs` with the `details` of every other such refusal, and the line keeps its 2.
  The first build wrote one step when the line had another name than the add. A line of the
  add's own name is locked by the read that finds it, so it refused already, as the other adds
  that meet a line do in this race. The refusal is the same when another line of the product
  still converts, or counts in the unit of the add by then, where the first build answered 404
  for the chosen one.
  The single add of a list and the add of a basket are the two routes that take `intoLineId`,
  and both run the same code. An add that states no amount was promised one step and still adds
  it when the line is locked after the read that found it. On a line of the add's own name the
  read under the lock finds no conversion, and the add is refused as any add with none is.

## 6. The gateway

- `UpdateLineDto` gains `pieceEstimate`: a nested object validated as section 3.2 says, or
  `null`. `list.schemas.ts` gains the field on the line schema and on the update body, and
  `basket.schemas.ts` on the entry of a row.
- Regenerate and commit both documents:

  ```sh
  npx nx run luna-shopper-backend-gateway:openapi
  npx nx run luna-shopper-admin/models:wire-types
  ```

  The diff removes `line_unit_not_offered` from seven places of `openapi.json` and from
  `wire-types.ts`.

## 7. The deploy and older clients

- A velista bundle from before `0227` ignores `pieceEstimate` and still knows
  `line_unit_not_offered`, which it will no longer receive. Nothing breaks.
- The same bundle holds `legacyLineUnit`. Once this plan is on a gateway, a person can hold a
  `UNIT` line with one product sold by the kilo, on purpose. An old bundle rewrites that line
  to grams at the next step, as it does today for the three rows the migration of `0246`
  left. No data is lost and the person sees the amount change.
- So when the velista version that carries `0227` is released, the owner sets
  `MIN_CLIENT_VERSION` in `velista-staging` and `velista-production` to that version. The
  plan does not set the variable.

## 8. Known and not changed

- **A merge or a rename across units is still refused** with `line_unit_differs` (plan
  `0246` M5). The owner's E5 names the add. The merge half of backlog `0024` stays parked,
  with its question of which product converts when two lines hold different ones.
- **An add with no conversion is still refused**, with the sentence of plan `0260`: "this
  list already counts it in pieces, change the amount on that line". A product sold by the
  kilo added in grams to a list that counts it in pieces converts only when that line states
  an estimate.
- **The assistant** has no branch for `line_unit_not_offered` and needs none. It cannot set
  an estimate. A spoken "three pieces of about 200 g" stays a count.
- **The catalog learns nothing from an estimate.** It is one shopper's number on one line.
  Feeding `approxWeight` from what shoppers type is a separate idea and is not designed.
- **The estimate is not copied to a new line** when a list is repeated or a suggestion adds a
  line. Whether it should come back is a question for the owner.
- **The back office** prints a line's quantity with its unit (plan `0246` section 6). It
  gains the estimate in its regenerated types and draws nothing new.

## 9. Acceptance criteria

1. `line-amount.spec.ts`: every row of the table in section 2, each null row, the catalog's
   bridge winning over an estimate (a kilo piece on a `GRAM` line with an estimate of another
   weight is priced by `approxWeight`), and the rounding case of 249 cents.
2. `basket-rules.spec.ts`: on a `UNIT` line with an estimate of 125 g, a product sold by the
   kilo is a candidate and is ordered by `price × q × 0,125` against a pack. With no estimate
   it is dropped as today.
3. `line.service.spec.ts`: an update sets the estimate, `null` clears it, absent leaves it,
   an amount of 0 or a unit of `UNIT` is refused, a unit change and a product change keep it,
   a merge keeps the survivor's, and `authorizeEdit` answers for it what it answers for
   `quantity` in each of its cases.
4. `line-unit.http.spec.ts`: an add in `UNIT` with a product sold by the kilo answers 201. An
   update that names `itemIds` whose products do not serve the line's unit answers 200 and
   leaves the unit alone. A unit change to `MILLILITER` on a line of packs of eggs answers
   200. A batch with such an item is not refused. No route documents
   `line_unit_not_offered`.
5. `settle-price.service.spec.ts`: the four rows of section 4, with 124 cents for one piece
   of 125 g at 9,95 € the kilo and no price without an estimate.
6. The migration spec lists `LinePieceEstimate1756005200000` (section 3.1 says why that
   number), and the check constraint
   refuses an amount with no unit.
7. `line-convert.spec.ts`: every row of the table in section 5.1, a pack of 500 g (2 packs
   are 1000 g, exact; 750 g are 2 packs), a kilo piece, a product sold by the kilo with and
   without an estimate, the catalog's bridge winning over the estimate, and the cap.
8. `line.service.spec.ts`: an add in grams of a product sold by the kilo meets a `UNIT` line
   of that product. With an estimate and the line at 0 it answers `RAISED` and the line
   reads the converted pieces. With the line wanted it answers `ALREADY_ON_LIST` and writes
   nothing. With no estimate, or with no `sizing`, it answers `line_unit_differs`. A pack of
   500 g added in `UNIT` to a line at 0 that counts grams raises it by 500. A line of the
   add's own unit is preferred over a line that converts. A batch with one item that converts
   and one that does not is refused, and with two that convert it is not.
9. The gateway HTTP spec: the three add routes and `buyForList` send `sizing`, a catalog that
   fails sends none, and no HTTP body documents the field.
10. `openapi.json` and `wire-types.ts` are regenerated and `npx nx affected -t lint test` is
   green.
