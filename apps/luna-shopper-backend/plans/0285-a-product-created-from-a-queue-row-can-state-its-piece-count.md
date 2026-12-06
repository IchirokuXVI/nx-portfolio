> **PR:** [#1160](https://github.com/IchirokuXVI/nx-portfolio/pull/1160)

# 0285 A product created from a queue row can state its piece count

> Asked for by the owner on 2026-12-04 ("create a plan/s to fix it"), after a check of the
> suggestions curator against plans `0270`, `0271` and `0278`. Plan `0278` gave a product a
> `pieceCount` beside its `packCount`, and said that telling a pack from pieces is the curator's
> judgment (section 5). But the two routes the curator creates a product through take a
> `packCount` and no `pieceCount`. The curator can thus only drop the count of a bag of 50
> candies, or write it as a pack count, which is wrong. The owner's rule of the same day:
> "candy-style counts do not need review unless the curator deems it necessary". So the curator
> must be able to write the count where it belongs.
>
> This plan is the backend half. Curation suggestions plan
> `libs/luna-shopper/tools/curation/suggestions/plans/0007` is the caller, and it needs this plan
> merged and deployed to a cluster before a walk writes a piece count there.
>
> Every anchor below was read on `origin/dev` at `4271bb3ef` on 2026-12-04. Line numbers are of
> that commit.
>
> Prerequisite reading: plan `0278` sections 1, 2, 3 and 5 (the field, its rules, where it
> travels, and who may write it), plan `0162` (the pack count on a create from a row), plan
> `0100` (the bulk decisions route), plan `0277` (the `expect` of a decision), and the section
> "Luna Shopper backend" of `CLAUDE.md` (the OpenAPI document and the wire types).

## Brief for the agent

### Objective

Let the two routes that create a product from a queued source entry carry an optional
`pieceCount`: the per row route (`sourceEntry.createItem`) and the `createItem` operation of the
bulk decisions route. The harvester passes the value to catalog, and catalog checks it with the
rules plan `0278` already built. Absent means null. No run writes it, and no row gets a column
for it.

### Context

- **The field exists in catalog.** `CreateItemRequest.pieceCount?` and `CreateItemInput` carry
  it, and `requirePiecesOnSizedProduct` refuses a value outside the rules of plan `0278`
  section 2 with `item_piece_count_not_allowed`. The bounds are `PIECE_COUNT_MIN` and
  `PIECE_COUNT_MAX` in `libs/luna-shopper/contracts/src/lib/messages/catalog.messages.ts`, and
  the schema helper is `pieceCountOrNull` in
  `libs/luna-shopper/contracts/src/schemas/messages/catalog.schemas.ts` (line 414).
- **The per row request.** `CreateItemFromSourceEntryRequest`
  (`libs/luna-shopper/contracts/src/lib/messages/harvest.messages.ts` lines 2019 to 2036) has
  `packCount?: number | null` and no piece count. Its schema is in
  `libs/luna-shopper/contracts/src/schemas/messages/harvest.schemas.ts` near line 1827, and its
  gateway DTO in `apps/luna-shopper-backend/gateway/src/app/harvest/harvest.dto.ts` near line
  468.
- **The bulk operation.** `CreateItemFromSourceEntryOperation.item` (`harvest.messages.ts` lines
  2281 to 2296) and its schema (`harvest.schemas.ts` near line 1917). The gateway uses one DTO
  for both kinds of operation.
- **Where the harvester builds the product.** The per row path is `createItem` in
  `apps/luna-shopper-backend/harvester/src/app/harvest/source-entry.service.ts` (line 571, the
  catalog call at line 642, the pack count at lines 655 to 656). The bulk path is the builder
  near line 863 of `source-entry-batch.service.ts` (the pack count at lines 897 to 898), which
  feeds `catalog.createItems` (line 226).
- **The pack count falls back to the row.** An absent `packCount` takes `entry.packCount`. A
  piece count has no such fallback, because a source entry holds none (plan `0278` section 5).

### Target state

- Both requests accept `pieceCount?: number | null`, a whole number from `PIECE_COUNT_MIN` to
  `PIECE_COUNT_MAX`. Absent and null both create a product with none.
- The harvester sends the value to catalog on both paths. Catalog's own check decides. A value
  the rules refuse answers `item_piece_count_not_allowed`: on the per row route as the problem
  response, and on the bulk route as the refusal of that one operation, in the same shape a
  refused `packCount` or step has today.
- The check reads the product as it will be saved. So a `pieceCount` beside the pack count the
  row itself read (the fallback of plan `0162`) is checked against that count.
- `openapi.json` and `wire-types.ts` are regenerated.

### Scope

- `libs/luna-shopper/contracts`: the two request types, their schemas, and the schema specs.
- `apps/luna-shopper-backend/gateway`: the harvest DTO, the problem responses of the two routes,
  and `docs/openapi.json` through its generator.
- `apps/luna-shopper-backend/harvester`: the two builders and their specs.
- `libs/luna-shopper-admin/models`: `wire-types.ts` through its generator.

### Constraints

- No migration. No column on `source_catalog_entries`. No change to `SourceEntryObserved` or to
  the `expect` of plan `0277`.
- No adapter and no run reads or writes a piece count. Plan `0278` section 5 stands.
- No new rule and no new error code. Catalog's check is the one check.
- An accept (a bind to an existing product) takes no piece count. A count on an existing
  product is an item edit, with `expect`, as plan `0278` section 3 says.
- Never edit `openapi.json` or `wire-types.ts` by hand.

### Action boundaries

- Do not build curation suggestions plan `0007`, admin plan `0075` or velista plan `0209`.
- Do not change the back office queue screen. Its create form can gain the field in a plan of
  its own.

### Progress evidence

`npx nx test` and `npx nx lint` of `luna-shopper/contracts`, `luna-shopper-backend-harvester`,
`luna-shopper-backend-gateway` and `luna-shopper-admin/models`. One integration case on an
ephemeral Luna slot (the recipe in the memory entry on Luna backend spec traps). `git diff
--stat` of the two generated files.

## 1. Who writes the count

Plan `0278` says no run writes a piece count, and that stays true. A create from a queue row is
not a run. It is a decision made with the admin credential, by a person in the back office or by
the curator tool, and plan `0278` section 5 names that judgment as the curator's. The count is
stated in the request and nowhere else. A walk that sees the row again changes nothing on the
product.

## 2. The change

| Place | Change |
| --- | --- |
| `CreateItemFromSourceEntryRequest` | `pieceCount?: number | null`, documented: plan `0278`, no fallback to the row |
| `CreateItemFromSourceEntryOperation.item` | the same field |
| The two schemas in `harvest.schemas.ts` | `pieceCount: pieceCountOrNull()` (import or restate the helper, as `packCountOrNull` is restated at line 222) |
| The harvest DTO | `@IsOptional() @IsInt() @Min(PIECE_COUNT_MIN) @Max(PIECE_COUNT_MAX)`, described like `packCount` beside it |
| `source-entry.service.ts`, the catalog call | `pieceCount: req.pieceCount ?? null` |
| `source-entry-batch.service.ts`, the builder | `pieceCount: item.pieceCount ?? null` |
| The problem responses of both routes | list `item_piece_count_not_allowed` where `item_quantity_step_not_allowed` is listed |

Check how the bulk route reports a product catalog refused. If it copies catalog's code onto the
operation, nothing more is needed. If it maps codes by name, add the new one beside the step's.

## 3. Specs

- Contracts: both schemas accept `pieceCount` absent, null and in bounds, and refuse 1, 10001
  and 2.5.
- Gateway: a DTO case per bound, and `openapi-document.spec.ts` green after regeneration.
- Harvester, unit: each builder sends the stated count, and sends null when it is absent.
- Harvester, unit: a bulk file where one `createItem` states `pieceCount` 50 on a row of 35 g
  creates the product with it. One that states 50 on a row sized `50 UNIT` is refused on that
  operation with `item_piece_count_not_allowed`, and the other operations of the file follow the
  route's existing rule for a refused operation.
- Integration, one case on an ephemeral slot: a create from a row of 70 g whose own
  `packCount` is 2, with `pieceCount` 100 and no `packCount` in the request, stores pack 2 and
  pieces 100. The same with `pieceCount` 2 is refused.
- `luna-shopper-admin/models`: `wire-types.spec.ts` green after regeneration.

## 4. Acceptance criteria

- [ ] Both create routes accept `pieceCount` and store it on the product they create.
- [ ] A value the rules of plan `0278` refuse answers `item_piece_count_not_allowed` and creates
      nothing for that row.
- [ ] A request with no `pieceCount` behaves exactly as today.
- [ ] No migration, no entry column, no change to a run or to `expect`.
- [ ] `openapi.json` and `wire-types.ts` are current, written by their generators.
- [ ] The specs of section 3 pass, with lint.

## Not in this plan

- The curator's prompt and gate (curation suggestions plan `0007`).
- A piece count field on the queue screen of the back office.
- A count the chain stated, recorded on the source entry (plan `0278`, O1 option B).

## Decisions

**D1 (owner, answered 2026-12-04, was O1): a curator's create counts as "a person sets it"
under plan `0278` O1.** "Yes, it counts." Option A below is the answer. Plan `0278` left its O1
open and recommended that only a person sets a piece count.

- **A. Yes (chosen, and what this plan builds).** The curator decides with the admin
  credential, its decision is recorded and audited like a person's, and the owner's rule of
  2026-11-11 makes it the judge of what a printed count means. Example: the curator creates a
  bag of candies from "35 g, 50 ud" as 35 g with `pieceCount` 50.
- **B. No, only the item editor and the items batch write it.** This plan is then not built, and
  the curator creates such a product with no count. A person adds it later. Example: the same
  bag is created as 35 g, and the 50 is lost until someone edits the product.
