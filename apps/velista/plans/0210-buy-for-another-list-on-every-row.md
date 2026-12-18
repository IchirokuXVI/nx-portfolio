> **PR:** [#1222](https://github.com/IchirokuXVI/nx-portfolio/pull/1222)

# 0210: buy for another list on every row

> Decided on 2026-11-30. The basket's line sheet draws "Comprado para otra lista" only for a
> row with a product, and only when some list can take it (velista `0201`). On a row with no
> product, such as a typed "Bananas", there is no way to record a buy for a list that does
> not ask for it. The owner ruled:
>
> - The section is renamed "Comprar para otra lista" / "Buy for another list". This amends
>   the words velista `0201` called final.
> - It is drawn on every sheet of a person with an account, on a trip that is not finished,
>   **including rows with no product**. A guest still never sees it, and a finished trip
>   still hides it.
> - When no list can take the row, the section is still drawn, and says why inside it. The
>   server decides the reason (backend `0280`).
> - On a row with no product, a buy for a list with no line of that name makes the line with
>   the row's name and nothing else, asking 0 (backend `0280`). A shopper who wants the list
>   to ask for more raises it from "Listas y cantidades".
> - Rows with a product keep their read and their write unchanged.
>
> Needs backend `0280`: release it first, or together.
>
> Code anchors, on `dev` at `ce5d51b90`, under `libs/velista/`:
> `feature-shopping-lists/src/lib/settle-sheet/settle-sheet.ts:806` to `:834` (`others`,
> which returns null for a row with no product, a reader served no list, and the other
> gates), `:842` (`_readOthers`), `:874` (`_rereadOthers`), `:903` (`_loadOthers`), `:952`
> (`retryOthers`), `:1030` (`buyOther`);
> `feature-shopping-lists/src/lib/row-entries/row-entries.ts:267` (`showsOthers`, which hides
> the disclosure on an empty answer) and `row-entries.html:95` to `:181`;
> `data-access/src/lib/baskets/basket-store.ts:1174` (`buyForList`) and `:1502`
> (`productLists`); `data-access/src/lib/baskets/basket-api.ts:451`, `:530`;
> `data-access/src/lib/baskets/basket-memory.ts:1665`, `:1889`;
> `models/src/lib/basket-view.ts:1557` (`BasketProductList`);
> `feature-shopping-lists/src/lib/basket-error-copy.ts:265`;
> `ui/assets/i18n/es.json` and `en.json` (`basket.entries.otherHeading`,
> `basket.entries.buyNoProduct`, `basket.sheet.othersLoading`).

## Brief for the agent

Load the "Angular conventions" section of `CLAUDE.md` first.

### Objective

Draw "Comprar para otra lista" on every line sheet of an account holder on an open trip,
read the lists of a row with no product through backend `0280`'s row read, buy for them
through the existing `buyForList`, and say inside the section why it is empty when it is.

### Context

- `others` in the settle sheet is the section's state: null hides it. It is null today for a
  guest, a row with no product, a `BOUGHT_ELSEWHERE` row, a finished trip, and a reader
  served no list. The read is keyed by the row's product.
- `showsOthers` in `row-entries` also hides the section when the read answers no list.
- `buyOther` already sends `targetListId`, `lineId` and `quantity` for the row; the store
  adds the unit. The server reads the product, or now the name, from the row.
- After a buy the list becomes an entry of the row, and `_rereadOthers` reads again when a
  list leaves the row. Both stay right for a row with no product once they are keyed by row.

### Target state

1. **The words.** `basket.entries.otherHeading` reads "Comprar para otra lista" in `es`
   and "Buy for another list" in `en`.
2. **Who sees it.** `others` is null only for a guest, a finished trip and a
   `BOUGHT_ELSEWHERE` row (unchanged), and while there is no row. The gates on
   `row.productId === null` and on `lists().size === 0` go: the server answers the reader
   who may write nothing with `NO_WRITABLE_LIST`.
3. **One read per row.** A row with a product reads the product read, as today. A row with
   no product reads `GET /v1/baskets/:id/rows/:rowKey/lists`. The sheet's read is keyed by
   what it was asked for (the product id, or the row key for a row with no product), so a row
   that gains or loses its product while open reads again; `_readOthers`, `_rereadOthers`,
   `_loadOthers` and `retryOthers` follow that key. A 409 `conflict` from the row read
   reads the basket again, as the store already does after a refused buy.
4. **The empty state.** The model `BasketProductLists` (or the read's answer type) carries
   the optional `reason`, mapped from `unknown` (rule D4): one of the three codes, else
   absent. `showsOthers` no longer hides an empty answer. An open section with no list draws
   one `others-note` line for the reason:
   - `NO_OTHER_LIST`: "Esta compra no lleva otras listas." / "This trip has no other list."
   - `NO_WRITABLE_LIST`: "No puedes añadir a las otras listas de esta compra." / "You cannot
     add to the other lists of this trip."
   - `ON_EVERY_LIST`: "Ya está en todas tus listas de esta compra." / "It is already on all
     your lists in this trip."
   An absent or unknown reason, and an answer the client emptied by leaving out the lists the
   row already draws, read as `ON_EVERY_LIST`. The copy above is a proposal; the owner may
   change it.
5. **The buy.** `buyOther` needs no new field. On a row with no product it sends no
   `supermarketLocationId` (there is no price to scope). `basket_row_has_no_product` keeps
   its copy for a server older than `0280`.
6. **The fake.** `basket-memory.ts` answers the row read and the reasons by the rules of
   backend `0280`, and its `buyForList` makes a line with the row's name and no product
   instead of refusing.

### Scope

- `libs/velista/feature-shopping-lists` (the settle sheet, `row-entries`), `data-access`
  (service, API, memory, store, mapper), `models`, and the two i18n files.
- Do NOT change the product read's use for rows with a product, the buy steppers of the
  row's own entries, or "Listas y cantidades".

### Constraints

- Zoneless, `OnPush`, signals, as the rest of the sheet. No `rxjs-interop`.
- The empty note is the `others-note` paragraph the loading state already draws: no new
  component, no new colour, no tinted container (velista plan 0002 tokens).
- Not a live region: the note is the section's content when it opens.
- No dashes as punctuation in comments.

### Action boundaries

- Stop and ask if backend `0280` is not on `dev` yet: build against the fake, and say which
  specs could not run against the real route.
- Stop and ask if "Listas y cantidades" cannot raise the ask of a line with no product that
  a buy just made.

### Progress evidence

The specs of section 1; `npx nx affected -t lint test`; a browser walk on a slot against a
backend with `0280`: buy for another list on a typed row, open the section on a basket with
one list, and on a row every list already has.

## 1. Specs

1. A row with no product draws the section for an account holder, reads the row read, and
   a buy for a named list calls `buyForList` with the row key.
2. A guest, a finished trip and a `BOUGHT_ELSEWHERE` row draw no section.
3. A reader served no list draws the section, and the server's `NO_WRITABLE_LIST` note.
4. Each reason draws its note; an absent reason on an empty answer draws `ON_EVERY_LIST`; an
   answer emptied by the row's own entries draws `ON_EVERY_LIST`.
5. A row with a product still reads the product read, and its specs from velista `0201`
   pass with only the heading's text changed.
6. A row that gains a product while the sheet is open reads the product read.
7. The mapper drops an unknown reason.
8. The heading reads "Comprar para otra lista" and "Buy for another list".

## 2. Acceptance criteria

- Every sheet of an account holder on an open trip has "Comprar para otra lista".
- A typed row can be bought for another list, which gets a line of that name asking 0.
- An empty section says why.

## Not in this plan

- The backend (backend `0280`).
- Any change to what a row with a product makes on another list.
