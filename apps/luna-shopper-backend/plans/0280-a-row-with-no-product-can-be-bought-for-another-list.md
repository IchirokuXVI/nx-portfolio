> **PR:** [#1221](https://github.com/IchirokuXVI/nx-portfolio/pull/1221)

# 0280: a row with no product can be bought for another list

> Decided on 2026-11-30. In the basket's line sheet, "Comprado para otra lista" records a buy
> of the row's product for a list that does not ask for it (backend `0273`, velista `0201`).
> A row whose lines hold no product cannot use it: the velista sheet hides the section, and
> `POST /v1/baskets/:id/rows/:rowKey/buy-for-list` answers 409 `basket_row_has_no_product`.
> The owner ruled:
>
> - A row with no product can be bought for another list. When the list has no line of that
>   name, the line is made with **the row's name and nothing else**: quantity 0, the row's
>   unit, no product, no favourite, no group, no preferred supermarket. The row is already
>   grouped by name, so which of its lines the name comes from does not matter.
> - **Rows with a product do not change.** Their read, their write and the line they make
>   stay as backend `0273` built them. The one addition they get is the empty reason below.
> - The asked amount starts at 0. A shopper who wants the list to ask for more raises it from
>   "Listas y cantidades".
> - A buy is recorded on a line that waits for approval. It does not raise what the list
>   asks for, so there is nothing to approve.
> - When no list can take the row, the server says why, and velista says it in the section.
> - A list that holds the name in another unit, or under another spelling, can get a second
>   line that the basket does not merge with the first. There is no way to avoid this, and it
>   is accepted.
> - The new line puts a name that one household typed on another household's list. That is a
>   decision, not a leak: the section offers only lists the shopper may write to, where they
>   could type the same name themselves. It reverses, for rows with no product only, the rule
>   of backend `0273` that a made line's text is never another list's text.
>
> This is the backend half of velista `0210`, which is of no use without it. Release this
> first, or together. A velista older than `0210` never calls the new route and never sends a
> row with no product to `buy-for-list`, so the change is backward compatible.
>
> Code anchors, on `dev` at `ce5d51b90`, under `apps/luna-shopper-backend/`:
> `core/src/app/baskets/basket-buy-for-list.service.ts:97` to `:300` (the write; the refusal
> of a row with no product at `:135` to `:140`; `lockNamedLine` at `:306`);
> `core/src/app/baskets/basket-product.service.ts:101` to `:159` (`productLists`);
> `core/src/app/lists/line.service.ts:1435` (`matchesOfAdd`, whose free text branch meets a
> line of the name in any unit and the lines holding a product under the name), `:1505`
> (`createAddedLine`), `:1561` (`prepareLineAtZero`), `:1603` (`lineAtZeroWithin`), and the
> announcement after it; `core/src/app/lists/line-content.ts:36` (`normalizeContent`) and
> `:86` (`lineIdentities`); `core/src/app/baskets/line-dedup.ts:74` (`rowKeyOf`, which keys a
> row with no product as `text:<normalized name>:<unit>`);
> `core/src/app/baskets/basket-read.sql.ts:141` (a `PENDING` line is covered and buyable);
> `gateway/src/app/baskets/basket.controller.ts:337` (the product read) and `:549` to `:620`
> (the write); `libs/luna-shopper/contracts/src/lib/messages/basket.messages.ts`.

## Brief for the agent

### Objective

Let a participant with an account buy a basket row that holds no product for a covered
list that does not ask for it: a read that names the lists that can take the row, and the
existing `buy-for-list` write accepting such a row, with the line made from the row's name
alone. Add to both reads the reason the answer is empty.

### Context

- A basket row with no product groups its lines by normalized name and unit
  (`rowKeyOf`). Its `rowKey` is the anchor line's id, and the row's name is the anchor's
  content.
- `buy-for-list` (backend `0273`) reads the row's product, prices it in the gateway, finds
  or makes the target list's line through `LineService.lineAtZeroWithin`, and records one
  `BOUGHT` settlement with `applied` 0. It refuses a row with no product.
- The list's own free text add meets a line of the same normalized name **in any unit**,
  and lines holding a product under that name (plan 0260 R4, plan 0228). The basket keys a
  row with no product by name **and unit**, and only over lines with no product. The two
  rules are wider and narrower than each other, so this plan must not reuse the free text
  match as the target line rule.
- `line_settlements.itemId` is nullable: null is already the record of a free text line.
- A `PENDING` line is covered and buyable today (plan 0136, section 5.4). Only `REJECTED` is
  left out.

### Target state

1. **A read of the lists that can take a row with no product**,
   `GET /v1/baskets/:id/rows/:rowKey/lists`, answering `BasketProductListsView` (the shape
   of the product read). Account participants only; a guest is refused with the same 403
   the product read uses. A row that holds a product answers 409 `conflict`: the client
   thought it held none, so it reads the basket again and uses the product read.
2. **Which lists the read names.** Of the covered lists the actor may write themselves,
   each list that is not already an entry of the row, sorted as the product read sorts them,
   and for each one exactly one of these:
   - It holds a line with no product, not deleted and not `REJECTED`, whose normalized name
     is the row's and whose unit is the row's: named, with that line's `lineId`, `lineName`
     and `quantity`. It is a line at 0 with no buy in this trip, or it would be an entry.
   - The list's free text add would meet no line of the name there: named, with the three
     line fields null.
   - The free text add would meet another line (the name in another unit, or a line holding
     a product under the name): **left out**. A buy there would land on a line of another
     basket row, or make a second line of a name the list's own add never makes twice. It
     counts as "every list has it" for the reason below.
3. **The empty reason, on both reads.** `BasketProductListsView` gains an optional
   `reason`, set only when `lists` is empty, and on the product read too:
   - `NO_OTHER_LIST`: every covered list is already an entry of the row.
   - `NO_WRITABLE_LIST`: other covered lists exist, and the actor may write none of them.
   - `ON_EVERY_LIST`: the actor may write other covered lists, and each already has it.
   The server answers a code and never a sentence: velista owns its copy and its
   languages, as for every other code of this surface.
4. **The write accepts a row with no product.** `POST …/rows/:rowKey/buy-for-list` keeps
   its body. For a row with no product:
   - The gateway prices nothing, reads no catalog and asks no unit check, and sends
     `expectedItemId: null`, as it already does when its read finds no product.
   - Core reads the row and its name itself; **the body never carries the text**. The
     expected product check of `0273` stays: a row that holds a product by now answers
     409 `conflict`.
   - With `lineId`: lock the line; it must be on `targetListId`, not deleted, not
     `REJECTED`, hold no product, carry the row's normalized name and the row's unit, and
     not be an entry of the row. An entry answers 409 `basket_line_already_in_row`, as
     today; any other mismatch answers 404 "Line not found", as `lockNamedLine` does.
   - Without `lineId`: under the list lock, apply the rule of point 2 again. A same unit
     line with no product is used. A line the point leaves out answers 409 `conflict` (the
     list changed since the read; the client reads again). No match makes the line through
     `createAddedLine`: content the row's name as the anchor holds it, quantity 0, the row's
     unit, no items, no group, `named` as the free text add sets it, approval as the add
     decides it for this actor. No catalog is read, so neither `basket_product_has_no_name`
     nor `catalog_unavailable` can come from this path.
   - One `BOUGHT` settlement, `itemId` null, `applied` 0, no price columns, no item
     snapshot, the line's quantity left at 0. The change rows, `line.added`, `line.settled`
     and the basket patches are those of `0273`; the `line.added` of a line with no product
     carries an empty item set.
   - `basket_row_has_no_product` is no longer answered by this route. Keep the code in the
     contracts' list: velista builds up to `0210` know it, and removing a code is a wire
     change for nothing.
5. **Approval.** A buy on a `PENDING` line, made here or found here, is recorded. Nothing in
   this write reads or changes the approval of a line it did not make.
6. The contract messages, the gateway DTOs and the route docs name every field.
   `apps/luna-shopper-backend/gateway/docs/openapi.json` and
   `libs/luna-shopper-admin/models/src/lib/wire/wire-types.ts` are regenerated and committed.

### Scope

- Work in the gateway (the new route, the write's branch for a row with no product, docs),
  core (`baskets`, and `lists` only to expose a line at zero with no product through the
  add's own create), the contracts and the generated files.
- Do NOT change what the product read names, or what the write does for a row with a
  product. The `reason` is the one addition to the product read.
- Do NOT change the list's own add, its merge rules, or the basket's row grouping.

### Constraints

- Every POST is 201 with a body; the new GET follows the product read's decorators.
- The made line goes through the add's own create, so its position, its `ADDED` change row
  and its `line.added` are any added line's.
- The row's name is read by core from the row. Never trust a text from the body here.
- No dashes as punctuation in comments.

### Action boundaries

- Stop and ask if making a line at zero with no product needs a change to
  `LineService.add` that other callers would see.
- Stop and ask if `named` for the made line would make the list's own add treat it
  differently from a line a person typed with that name.
- Stop and ask if the row's name, as the anchor holds it, could differ in normalized form
  from the row key (it should not: the key is built from it).

### Progress evidence

The specs of section 1; `npx nx affected -t lint test`; the gateway's
`openapi-document.spec.ts` and `wire-types.spec.ts` green after regeneration; an ephemeral
luna slot run of section 2.

## 1. Specs

1. The row read of a row with no product names a covered writable list with no line of the
   name with null line fields, and a list holding a same unit line of the name at 0 with that
   line.
2. It leaves out a list that holds the name in another unit, and a list holding a product
   line under the name.
3. A guest is refused 403; a row with a product answers 409 `conflict`.
4. Each `reason` is answered in its case on the row read and on the product read, and is
   absent when `lists` is not empty.
5. A buy for a list with no line of the name makes one line with the row's name, quantity 0,
   the row's unit, no items and no group, and one `BOUGHT` settlement with `itemId` null and
   `applied` 0. The next basket read names it as an entry of the same row with `asked` 0.
6. The made line's text is the anchor's content even when another entry of the row spells it
   differently; a `content` in the body is ignored.
7. A buy with the `lineId` of a same unit line at 0 records on it and makes no line; a
   `lineId` that is an entry answers 409 `basket_line_already_in_row`; a `lineId` of a line
   with a product, of another name or of another unit answers 404.
8. Without `lineId`, a list that gained a line of the name in another unit since the read
   answers 409 `conflict` and writes nothing.
9. A buy on a `PENDING` line is recorded and leaves it `PENDING`. A line made for an actor
   without `DECIDE` on a list that does not approve by itself is `PENDING`.
10. A failure after the line was made rolls back both, as `0273` spec 6.
11. A row with a product behaves exactly as before: the `0273` specs pass unchanged.

## 2. Slot check

On an ephemeral luna slot: a basket covering lists A and B, where A asks for "Bananas" with
no product. Read the row's lists (B is named, null line). Buy 2 for B. Read the basket: the
row has two entries and B's asks 0. Revert 1 through the existing route with
`lineIds: [newLineId]`. Add a "bananas" line in grams to a list C, and read again: C is left
out. With A as the only covered list, the read answers `reason: NO_OTHER_LIST`.

## 3. Acceptance criteria

- A row with no product can be bought for another list in one call, or nothing is written.
- The made line holds the row's name and nothing else.
- Rows with a product are unchanged apart from the empty reason.
- The committed OpenAPI document and wire types match the generator.

## Not in this plan

- The velista sheet (velista `0210`).
- Merging lines of one thing under two spellings or two units: accepted as is.
