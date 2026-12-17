# 0295: one old buy of a line is read whole

> Written on 2026-12-17 for velista `0222`, the sheet that opens from an old row of a list. The
> owner: "It will have details on the buy. Date, shop, amount, who bought it, who requested it
> [...] the product bought and the price will also be shown, if available".
>
> Needs `0294` for the people who asked. Without it, that part is complete for 30 days only.
>
> Every code fact below was read on `dev` at `5f67e8d0e`.
>
> Prerequisite reading: plan `0122` sections 3 to 5, plan `0134` section 4.3, plan `0151`
> section 5, plan `0202` section 4, plan `0259` section 1.

## Brief for the agent

### Objective

One read answers everything that one trip did to one line: each buy in it, and who asked for
the amount.

### Context

- A trip row (`TripRowView`) is a sum. Two people can buy the same line on one trip, at two
  shops, so one row can stand for several `line_settlements`.
- `GET /v1/lines/:id/settlements` serves each settlement with its price, shop and product. It
  does not say which trip it was on, and plan `0047` section 3.1 keeps it so. A client can thus
  not pick out the buys of one row.
- The shop is an id (`supermarketLocationId`). It is null when the buyer had picked no shop. The
  price is then the cheapest one that the catalog knew (`lookupCheapest` in
  `settle-price.service.ts`), and not the price of the place.

### Target state

**The route**

1. `GET /v1/lists/:id/trips/:kind/:tripId/lines/:lineId`, with `READ` on the list. It answers
   not found for a trip, a line or a pair that the rows read would not show. It is not paged: a
   line has a few buys on one trip. 50 is the limit, newest first.
2. The body has the head of the trip (`kind`, `startedAt`, `live`), the row as the rows read
   gives it (`asked`, `bought`, `left`, `outcome`), the unit, `buys` and `askChanges`. The row
   comes from the same SQL as the rows read, so the sheet and the row cannot disagree.

**`buys`**

3. Each settlement of the line on that trip that stands. One that was taken back is not here,
   as it is not in the sum. `NOT_AVAILABLE` is here, with the amount 0.
4. Each has `outcome`, `quantity`, `unit`, `settledAt`, `buyerUserId`, `itemId`, `itemSnapshot`,
   the price fields of `LineSettlementView` with `estimated`, and `shop`.
5. `buyerUserId` follows the rule of the session rows: the account behind the participant, and
   only while that person is an approved member of the zone. A guest reads as null.
6. `shop` is `{ id, name, address, supermarketName, supermarketLogoUrl }`, or null when no shop was recorded. The
   gateway reads the names from catalog, as the recent shops read does. When catalog does not
   answer, `shop` carries the id with null names and the rest is served. Each buy with an
   `itemId` also has `imageUrl`, the photo that catalog serves for the product today, or null.

**`askChanges`**

7. The changes that led to the amount asked for, oldest first. Each has `at`, `byUserId` (the
   rule of target 5), `before`, `after` and `unit`. `before` is null for a line that was added.
8. They are the rows of `list_line_changes` for the line, inside a window:
   - it ends at the last buy of the line on that trip. With no buy, it ends when the basket was
     finished, or now for a live trip;
   - it starts after the last time before the first buy of the trip that the line was at 0
     (`quantityAfter = 0`, of any kind), or at the moment the line was added.
9. `BOUGHT` and `BUY_REVERTED` move the window and are not served. A row whose amounts are equal
   is not served.
10. A line that absorbed another (`MERGED`) also answers the changes of the absorbed line from
    its own window, and the merge itself as a change by the person who merged.
11. Changes in a row by one person within 10 minutes are one change, from the first `before` to
    the last `after`. A stepper writes one row for each run of presses. One that ends where it
    started is left out.
12. 20 changes are the limit, the newest ones, with `askChangesTruncated`.

### Scope

In: `core` (`lists/trips`), `libs/luna-shopper/contracts`, the gateway (route, names of the
shops, docs), `openapi.json` and `wire-types.ts` through their two targets.

Out: velista, the two trip reads that exist, the events, and any change to what
`GET /v1/lines/:id/settlements` serves.

### Action boundaries

Build this plan only. No migration. Open the PR against `dev`, and do not merge it.

## 1. Verification

Against a real Postgres:

1. One buy, in full: one entry, and the row equal to the one of the rows read.
2. Two people, two shops, two products: two entries, and the sum is `bought`.
3. A buy taken back, and a product changed after the buy: only what stands.
4. `NOT_AVAILABLE` alone: one entry with no amount, and `askChanges` there.
5. A session buy: `asked` null, `askChanges` there.
6. Ana sets 4, Luis lowers it to 3, 3 are bought, Ana sets 2 for the next trip: the first trip
   answers two changes, the second answers Ana's alone.
7. Asked 6, bought 4 on one trip and 2 on the next: both trips name who asked for the 6.
8. A line lowered to 0 and raised again before the buy: only what came after the 0.
9. A merge; a guest; a person who left the zone; an amount in grams; three presses in a minute.
10. A reader with no access to the list, and a line of another list: not found or refused as the
    rows read does.
11. The gateway with catalog silent: the body is served with no shop names.

## 2. Decisions

- **D1. A read of its own, not more fields on each row.** A list draws dozens of rows, and one
  sheet opens at a time.
- **D2. This widens plan `0122` section 5.** A trip now says where a line was bought and what it
  cost. A reader of the list gets both today from the settlements of the line. What is new is
  that they are tied to the trip. Plan `0122` served the name of the trip for the same reason.
- **D3. The changes are served, not one name.** "Asked for by Luis" is false when Luis asked for
  4 and Ana lowered it to 3. The owner asked for the decrease to be tracked too.
- **D4. The window starts at 0, not at the trip before.** An amount that one trip left over is
  still the request of the person who made it.
