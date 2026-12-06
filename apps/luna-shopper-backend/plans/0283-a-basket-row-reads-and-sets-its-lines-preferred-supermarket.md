> **PR:** [#1154](https://github.com/IchirokuXVI/nx-portfolio/pull/1154)

# 0283 A basket row reads and sets its lines' preferred supermarket

> Decided on 2026-12-02 for velista `0211`. The default view of a basket row shows the price
> of one pack at the line's preferred supermarket (velista `0135`, a chain id on the line,
> null for any), and a popover of prices at each supermarket of the profile. A press on a
> supermarket in the popover makes it the preferred one of **every line of the row**, for
> everyone in those lists; a press on the chosen one clears it.
>
> **The owner's rule on approval (temporary, may change later): nothing changes in the
> approval rules.** An edit by a writer can send an approved line back for approval
> (`LineService.reopenAfterEdit`). A person whose choice would do that cannot choose the
> chain from the basket. They change it from the line page of the zone list, where the
> approval rules apply as they do today. So this route never reopens approval: it refuses
> where it would.
>
> Two things are missing. The basket read carries no preferred supermarket: its entries
> (`core/src/app/baskets/basket-rows.ts`) have no such field. And the only write is per line
> (`LineService` through the lists route), so a row of three lists would take three writes
> that can half fail.

## Brief for the agent

### Objective

Add `preferredSupermarketId` and `canChooseSupermarket` to each entry of a row in the basket
read. Add one route that sets the chain, or clears it, on every line of a row in one
transaction, refused unless every line allows it. Carry both through the contracts, the
gateway, the OpenAPI document and the admin wire types.

### Context

- The basket read: `core/src/app/baskets/basket-read.service.ts`, `basket-read.sql.ts`,
  `basket-rows.ts` (one entry per line a row covers; `canWrite` per entry, which is
  `served`).
- The closest row writes: the row rename (`basket-row-rename.service.ts`) and the product
  change (`basket-product-change.service.ts`). Both read the caller's permissions **before**
  the transaction, then lock and write. The product change writes each line through
  `LineService.keepProductWithin`, a line write that runs inside the caller's transaction,
  and announces through `BasketAnnouncer.linesChangedAcross`.
- The row routes: `gateway/src/app/baskets/basket.controller.ts`, with `PUT` and `DELETE`
  `:id/rows/:rowKey/skip` as the shape of a set and its undo (`SkipBasketRowDto` with
  `lineIds` in the body; `UnskipBasketRowQueryDto` with `lineIds` in the query, because a
  body on a `DELETE` is not delivered reliably).
- The column: `ListLine.preferredSupermarketId`, written by `LineService`
  (`validateReference`, which checks the id's form only). The line's own route stays as it
  is.
- When an edit reopens approval: `LineService.reopenAfterEdit`. A `REJECTED` line goes back
  to `PENDING` on any edit. An `APPROVED` line goes back to `PENDING` unless the list has
  `autoApproveLines` or the caller holds `DECIDE` or `MANAGE`.
- Permissions of one account on many lists in one query:
  `ListAccessService.permissionsAmong(userId, listIds)`.
- The chains: catalog owns them. The gateway already reads catalog for the basket
  (`basket-catalog.service.ts`). Core never reads catalog. An unknown reference elsewhere is
  refused as `validation_failed` naming the field.
- Error codes: `ERROR_CODES` and their statuses in
  `libs/luna-shopper/platform/src/lib/errors/error-codes.ts`, the en and es text in
  `error-catalog.ts`, the exception classes in `domain-exception.ts`, the gateway's
  `ApiProblemResponses`, velista's list in `libs/velista/models/src/lib/problem.ts`.
- The room patch (`entryPatch` in `basket.schemas.ts`) leaves out every per reader field.
- The gateway route rules of this repo: no 204; every `POST` answers 201 with a body.

### Target state

1. **Read: the preference.** Each entry carries `preferredSupermarketId`, the line's chain id
   or null, **for every reader, guests included**: it names a chain, never a list or a
   person, so it is not redacted.
2. **Read: the flag.** Each entry carries `canChooseSupermarket`, true only when all hold:
   - the caller is an account with `WRITE` on the entry's list (the entry is served); a
     guest participant: false;
   - the edit would not reopen approval: the line is not `REJECTED`, and it is not `APPROVED`
     unless the list has `autoApproveLines` or the caller holds `DECIDE` or `MANAGE`. Write
     this as one function beside `reopenAfterEdit` that both call, so the two rules cannot
     drift;
   - the basket is not finished.
   **No query per list.** The read already loads the served lists and the lines: it adds
   `approvalStatus` to the lines it reads and `autoApproveLines` to the lists it reads, and
   takes `DECIDE` and `MANAGE` from the one `permissionsAmong` call for the caller that
   backend `0281` adds (none for a guest).
3. **Set.** `PUT /v1/baskets/:id/rows/:rowKey/supermarket` with `{ lineIds, supermarketId }`
   sets that chain on every named line; `DELETE` on the same path with `?lineIds=a,b` sets
   null on every named line. `rowKey` must be one of `lineIds`, as on every row write.
   `supermarketId` is checked as a UUID by the DTO. Both answer 200 with the row as the write
   leaves it, in the shape the other row writes answer, carrying the new fields as the read
   does.
4. **Who may.**
   - A guest participant is refused with `forbidden` by core, before the transaction, as the
     rename refuses a guest.
   - Before the transaction, as the rename and the product change do, the caller's
     permissions on the named lines' lists are read (`permissionsAmong`); a line on a list
     without `WRITE` is refused with `forbidden`.
   - Inside the transaction, with the lines locked, each line's `approvalStatus` and its
     list's `autoApproveLines` are read and the rule of item 2 is applied with the
     permissions read before. If one line fails, the write is refused with
     `basket_row_supermarket_locked` (409) and changes nothing. This catches an approval that
     changed between the read and the write.
   - It never reopens approval: no line this path writes can be one that rule would move, and
     `reopenAfterEdit` is not called.
5. **The write.** A new `LineService` method that sets `preferredSupermarketId` on lines
   inside the caller's transaction (as `keepProductWithin` does for the product), saving and
   bumping the version of each line that changes. It does not reuse `prepareEdit`.
6. **What may be chosen.** Any chain catalog knows. The gateway checks the id against catalog
   before it sends the write; an unknown one is refused as `validation_failed` naming
   `supermarketId`, the existing precedent. A catalog that does not answer is answered as
   `basket-catalog.service.ts` answers a catalog failure today, and nothing is written; the
   PR names that answer. The route does not require that the chain lists the product.
7. **Same value.** A line that already holds the value is not saved, not bumped and not
   announced. A write where every line already holds it answers the row and announces
   nothing.
8. **Announcements.** After the commit, the changed lines through
   `BasketAnnouncer.linesChangedAcross`, as the product change announces, which reaches the
   zone lists and the baskets that cover them. The basket's room patch carries ids and numbers
   only; readers read the row again for the new preference, as they do after a product
   change. The patch schema does not change.
9. **The new code, registered everywhere a code is:** `BASKET_ROW_SUPERMARKET_LOCKED:
   'basket_row_supermarket_locked'` in `ERROR_CODES`, status 409, en and es text in the
   error catalog ("This line needs approval again if it changes. Change the supermarket from
   the list" / "Si cambia, esta línea necesita aprobarse otra vez. Cambia el supermercado
   desde la lista"), an exception class in `domain-exception.ts`, both routes'
   `ApiProblemResponses`, and velista's `ERROR_CODES` list.
10. **Contract and documents.** The entry schema, the two request schemas, the gateway DTOs,
    `apps/luna-shopper-backend/gateway/docs/openapi.json` and
    `libs/luna-shopper-admin/models/src/lib/wire/wire-types.ts` are regenerated and committed.
    The recorded read answer's fixture gains the fields and is recorded again. The other
    entry builders (admin, history, the frozen finished read) carry the preference and answer
    `canChooseSupermarket` false.

velista reads and writes these through velista `0211`, which owns the mapper, model, store
and fake.

### Scope

- `core/src/app/baskets/` (the read, a small service for the write and its specs),
  `core/src/app/lists/` for the shared approval rule and the in transaction line write, the
  gateway controller, DTOs and catalog check, `libs/luna-shopper/contracts`,
  `libs/luna-shopper/platform` (the code), `libs/velista/models` (the code's entry), the
  recorded answer, the two generated files.

### Constraints

- No migration: the column exists.
- Reuse the announcer rather than writing events by hand.

### Action boundaries

- Stop and ask if setting the column needs a migration.
- Stop and ask if the approval rule of item 2 cannot be shared with `reopenAfterEdit`
  without changing what `reopenAfterEdit` does.

### Progress evidence

Integration specs against real Postgres:
- a row of two lines reads both preferences and both flags; `PUT` sets the chain on both and
  the read shows it; `DELETE` clears both;
- a plain writer on an approved line of a list without auto approval reads the flag false,
  and the write is refused with `basket_row_supermarket_locked`, both lines unchanged and
  still approved;
- the same on a list with `autoApproveLines`: the flag is true and the write passes;
- a `PENDING` line: the flag is true and the line stays pending;
- a `REJECTED` line: the flag is false;
- a `DECIDE` holder on an approved line may write;
- approval set on a line between the read and the write: the write is refused;
- a guest reads the preferences, reads every flag false, and is refused with `forbidden`;
- a `lineIds` that does not include `rowKey` is refused;
- a finished basket is refused;
- an unknown chain is refused at the gateway as `validation_failed`;
- the same value writes nothing and announces nothing;
- the announcements: `linesChangedAcross` once, with the changed lines only.

`npx nx affected -t lint test`; the two generate targets leave no diff.

## Not in this plan

- Which chain the row shows when its lines disagree (velista `0211`, O3): the read carries
  each line's value and the client decides.
- A preferred supermarket per profile or per person.
- A change to the approval rules. The owner may revisit the basket rule later.
