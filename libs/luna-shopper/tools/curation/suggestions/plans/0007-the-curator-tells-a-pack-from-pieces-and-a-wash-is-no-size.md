> **PR:** [#1161](https://github.com/IchirokuXVI/nx-portfolio/pull/1161)

# 0007 The curator tells a pack from pieces, and a wash is no size

> Asked for by the owner on 2026-12-04 ("create a plan/s to fix it"), after a check of this
> decider against backend plans `0270`, `0271` and `0278`. Two things in the prompt and the gate
> are older than those plans:
>
> 1. The prompt calls `packCount` "the number of pieces in the pack" and tells the model to
>    write any count of pieces there. Since backend plan `0278` a product has two counts. A bag
>    printed "35 g, 50 ud" would become a pack of 50 units of 0.7 g, where it is 35 g with 50
>    pieces.
> 2. Nothing says that a wash count is no size and no pack count (backend plan `0270`, decisions
>    D1 and the owner's rule of 2026-11-11). A create can thus write `40 UNIT` for "40 lavados"
>    again, which is the defect the release task of backend plan `0271` removed.
>
> The owner's decision of 2026-12-04: "candy-style counts do not need review unless the curator
> deems it necessary". So a count of small pieces is an ordinary `CREATE` with a piece count,
> not a `REVIEW`.
>
> Needs backend plan `0285` (a product created from a queue row can state its piece count)
> merged first, and deployed to a cluster before a walk writes there. Section 6 says what is
> built without it.
>
> Every anchor below was read on `origin/dev` at `4271bb3ef` on 2026-12-04. Line numbers are of
> that commit.
>
> Prerequisite reading: backend plan `0278` sections 1, 2 and 5 (the two counts and their
> rules), backend plan `0270` (D1: `2x40 lavados` states no size and no pack count), backend
> plan `0271` section 1 (what the wash task corrects), backend plan `0162` (the pack count),
> plan `0006` of this directory (the gate and its base units), and curation CLI plan `0006`
> (the replay, which already carries `pieceCount` on an item edit).

## Brief for the agent

### Objective

Bring the suggestions decider in line with the catalog's count rules. The prompt gives
`packCount` and the new `pieceCount` the meanings of backend plan `0278`. The decision can state
`item.pieceCount`, the gate checks it before any write, and both writes carry it. The prompt and
the gate both say that a wash count is no size, no pack count and no piece count.

### Context

- **The prompt.** `src/prompt.md` line 102 (`entry.packCount` is "the number of pieces in the
  pack"), lines 146 to 149 (a candidate's `packCount`, the capsule example), lines 206 to 208
  (`item.packCount`: "If the entry states the number of pieces ... write it"), lines 209 to 210
  (a name never says `pack`), and lines 202 to 205 (a dimension or a capacity is never the
  size). No line names a wash, a serving or a sheet.
- **The packet.** `src/packet.mjs` line 69 shows a candidate's `packCount` and line 151 the
  entry's. `ItemView.pieceCount` is on every catalog read since backend plan `0278`, and the
  packet drops it.
- **The decision.** `checkDecisionShape` in `src/decision.mjs` lines 194 to 229 reads
  `item.packCount` and its bounds. The format comparison at lines 296 to 350 joins a side sized
  by weight to a side sized by count through `packCount` only. The reply schema is
  `buildDecisionSchema` in `src/rules.mjs` (line 811, `packCount` at line 871), and the bounds
  are copies at lines 416 to 417.
- **The writes.** The rehearsal creates through the admin catalog route with `toCreateItemBody`
  (`src/gateway.mjs` line 202), which already accepts `pieceCount` on the server. The main
  write is the bulk decisions route through `toBulkCreateItem` (`src/gateway.mjs` lines 227 to
  245), whose `item` takes no `pieceCount` until backend plan `0285`.
- **A wash row today.** Since backend plan `0270` a row printed `40 lavados` or `2x40 lavados`
  has `unitSize` null, `sizeUnit` null and `packCount` null, and the text stays in
  `sizeFormat`. The shared table that refuses the wash words is `printedSizeUnit` in
  `libs/luna-shopper/contracts/src/lib/units/source-size.ts` (`measuresContent`, line 201).
  `PRINTED_UNITS` in `src/rules.mjs` (line 310) is this library's own table and holds no wash
  word, so the gate reads a wash row as a row with no unit.
- **The rules, in the catalog's words** (backend plan `0278` sections 1 and 2):
  - The pack count counts units a shopper uses one at a time, whose own weight is worth
    knowing: a burger, a carton, a bag, a capsule. 2 to 1000.
  - The piece count counts small pieces whose number matters more than their weight: candies,
    treats. It is the total of the whole product. 2 to 10000.
  - A piece count needs a fixed size, a unit of `GRAM` or `MILLILITER`, and a value greater
    than the pack count when both are set.
  - Not a piece count: a wash count, a serving count, the sheets of a roll, or anything only a
    name says.
- The model stays blind, and the user runs every live model test. This plan makes no model
  call.

### Target state

- A candy bag printed "35 g, 50 ud" is a `CREATE` of 35 `GRAM` with `pieceCount` 50 and no pack
  count. A product of 2 bags of 35 g with 100 candies is 70 `GRAM`, `packCount` 2, `pieceCount`
  100. A tray of 4 burgers stays 360 `GRAM` with `packCount` 4.
- The curator answers `REVIEW` for a count only when it cannot tell which of the two it is. The
  tool forces no review for a piece count.
- A detergent printed "40 lavados" is a `CREATE` with `unitSize` null, `defaultUnit` `UNIT`, no
  pack count and no piece count. "2x40 lavados" is the same.
- The gate refuses a decision that breaks either rule before the rehearsal and before the main
  write, with a code the prompt names.
- An entry sized by count links onto a candidate sized by weight whose `pieceCount` is that
  count, as it does today through `packCount`.

### Scope

`libs/luna-shopper/tools/curation/suggestions/src`: `prompt.md`, `packet.mjs`, `decision.mjs`,
`rules.mjs`, `gateway.mjs`, `commands.mjs` where a recorded item is carried, `test-fakes.mjs`,
and the tests beside them. The README of the curation CLI where it describes the decision file.

### Constraints

- Plain `.mjs`, no import from the TypeScript libraries. A copied constant or table is pinned
  by a test against its source, as `toBaseUnit` and the pack bounds are.
- The three pinned prompt strings (`Brand never separates items`, `groupRef`, `rule`) stay.
- Every packet field and every gate code the prompt mentions must exist, and every new one must
  be named in the prompt.
- A decision file recorded before this plan has no `pieceCount` and must still be read, resumed
  and replayed as it was decided.
- No model call in any test.

### Action boundaries

- Do not build backend plan `0285`. If it is not on `dev`, build section 6 only and say so.
- Do not change the groups decider, the walk, the engines or the replay's item edits.
- Do not run a walk. The owner's rule is one harvest walk after the whole round is built.

### Progress evidence

`npx nx test luna-shopper/curation-suggestions` and `npx nx lint` of it, and of
`luna-shopper/curation-cli` if its README or tests change. The full text of the changed prompt
sections in the pull request description, because the prompt is the behavior.

## 1. The prompt

Rewrite the count lines. The wording below is the meaning to keep, not the final text.

- **`entry.packCount`** is the number of units the pack holds, as the chain's own field stated
  it, or null. It is a pack count, never a count of small pieces.
- **A candidate's `packCount` and `pieceCount`.** Keep the capsule example. Add: a candidate of
  35 g with `pieceCount` 50 is the same bag as an entry of 50 units, and a candidate of 35 g
  with neither count is not.
- **`item.packCount`** is optional, a whole number from 2 to 1000: the units a shopper uses one
  at a time, each with a weight worth knowing. Write it when the entry states such a count and
  `entry.packCount` is null or wrong. In every other case leave it out. Never guess one.
- **`item.pieceCount`** is optional, a whole number from 2 to 10000: small pieces whose number
  matters more than their weight, counted across the whole product. Only on a product with a
  `unitSize` in `GRAM` or `MILLILITER`, and greater than the pack count when both are stated.
  Leave it out in every other case. Never guess one, and never read one out of a name alone.
- **Which count is it.** State the test of backend plan `0278` in two lines with the four rows
  of its table (burgers, candies, two bags of candies, six cartons). When `entry.packCount`
  holds a number that is plainly a count of pieces, write `item.packCount` null and the number
  in `item.pieceCount`. Confirm first that a null `item.packCount` reaches both writes as "no
  pack count" and not as "take the row's" (`toCreateItemBody` reads `??`, so today a null falls
  back to the row: section 3 fixes that).
- **No forced review.** Say that a count the model can place is an ordinary answer. `REVIEW` is
  for a count it cannot place.
- **A wash is no size.** Beside the dimension and capacity rule: a count of washes, servings or
  sheets says what the maker claims, not how much the product holds. Such a product is `UNIT`
  with `unitSize` null, no `packCount` and no `pieceCount`, and the count stays out of the name.
  `2x40 lavados` is not a pack of 2.
- Name the two new gate codes of section 2.

## 2. The gate

Two new codes in `decision.mjs`, each beside the check it is closest to, and each handled as the
existing codes of its kind are (the same path a `packCount` out of bounds takes today).

**`PIECE_COUNT_NOT_ALLOWED`.** In `checkDecisionShape`, after the pack count:

- `item.pieceCount` absent, null or 1 states nothing. 1 is stored as absent, as a pack count of
  1 is.
- Otherwise it must be a whole number from `PIECE_COUNT_MIN` = 2 to `PIECE_COUNT_MAX` = 10000,
  `item.unitSize` must be set, `item.defaultUnit` must be `GRAM` or `MILLILITER`, and it must be
  greater than the pack count the product will be saved with. That pack count is
  `item.packCount` when the decision states one (null included), else `entry.packCount`.
- The bounds are copies in `rules.mjs` beside the pack bounds, pinned by `rules.test.mjs`
  against `catalog.messages.ts` the way the pack bounds are.

**`WASH_AS_SIZE`.** On a `CREATE` whose `entry.sizeFormat` ends in a wash word: refuse a
decision that writes a `unitSize`, a `packCount` or a `pieceCount`.

- The wash words are a closed list in `rules.mjs`, copied from the words
  `printedSizeUnit` refuses as a wash in `source-size.ts` (backend plan `0270`), and pinned by a
  test that reads that file or its table of cases.
- The gate covers washes only. Servings and sheets stay with the prompt, because a serving word
  also appears on products with a real printed weight, and the gate cannot tell.
- `entry.packCount` on a wash row is null since backend plan `0270`. If a row from before that
  plan still holds one, the gate does not let it through as the product's pack count: the
  create is sent with `packCount` null.

**The format comparison.** Where a side sized by weight joins a side sized by count (lines 296
to 350), accept the measured side's `pieceCount` as well as its `packCount`. The error text of
`describeSize` names the pieces when there are some.

## 3. The packet and the writes

- `packet.mjs`: a candidate carries `pieceCount: item.pieceCount ?? null`. The entry gets no
  such field, because a source entry holds none.
- `rules.mjs`, `buildDecisionSchema`: `item.pieceCount` as an optional integer with the bounds,
  in every shape of the `anyOf` that describes a `CREATE`.
- `decision.mjs`: the normalized item carries `pieceCount` only when stated, as `packCount`
  does.
- `gateway.mjs`:
  - `toCreateItemBody` and `toBulkCreateItem` send `pieceCount` only when the decision states
    one. Absent stays absent, so a decision file from before this plan produces the same
    request as before.
  - A stated `packCount: null` must mean "no pack count" on both writes. `toBulkCreateItem`
    today drops a null (lines 238 to 240), and `toCreateItemBody` falls back to the row. Carry
    the difference between "absent" and "null" from the decision to both bodies, and cover the
    recorded item of a resume (`rowPackCount`, `commands.mjs` line 967).
- `commands.mjs`: wherever a decided item is recorded, resumed or compared to what the rehearsal
  created, `pieceCount` travels with `packCount`.
- The replay of the curation CLI forwards a decisions file. Check that it sends `item` as
  recorded, and add one test with a `pieceCount` in it.

## 4. Specs

- `decision.test.mjs`: each rule of `PIECE_COUNT_NOT_ALLOWED` accepts and refuses (bounds, no
  size, `UNIT`, equal to the pack count, equal to the row's pack count with none stated, 1
  treated as absent). `WASH_AS_SIZE` refuses a size, a pack count and a piece count on
  `40 lavados`, `2x40 lavados` and `44 Lavados.`, and passes a sizeless create. A wash word in
  the middle of a format that ends in a real unit is not a wash row.
- `decision.test.mjs`: an entry of 50 `UNIT` links onto a candidate of 35 g with `pieceCount`
  50, and not onto one with neither count.
- `packet.test.mjs`: the candidate's `pieceCount`.
- `rules.test.mjs`: the schema accepts and bounds `pieceCount`, the bounds equal the contract's,
  the wash list equals its source, and the prompt names both new codes and `pieceCount`.
- `gateway.test.mjs`: both bodies with a piece count, with none, with a stated null pack count,
  and from an item recorded before this plan.
- `commands.test.mjs`: one row decided as pack 2 and pieces 100 goes through the rehearsal and
  the main write with both counts, and a resume sends the same.

## 5. Acceptance criteria

- [ ] The prompt gives both counts the meaning of backend plan `0278`, says a wash is no size,
      and forces no review for a piece count.
- [ ] A decision can state `item.pieceCount`, and both writes carry it.
- [ ] The gate refuses a piece count the catalog would refuse, and a size or a count on a wash
      row, before any write.
- [ ] A stated null pack count creates a product with none on both writes.
- [ ] A decision file from before this plan reads, resumes and replays unchanged.
- [ ] The specs of section 4 pass with lint, and no test calls a model.

## 6. Without backend plan `0285`

Everything here builds without it except the main write of a piece count. If `0285` is not on
`dev`, build the prompt's wash rule, `WASH_AS_SIZE`, the null pack count, the packet field and
the format comparison, and leave `item.pieceCount` out of the prompt, the schema and the writes.
State that in the pull request, and do not tell the model to send a piece count the bulk route
would refuse.

A walk against a cluster that does not run `0285` yet has the same limit: the bulk route there
refuses an `item` with a `pieceCount`. Deploy `0285` to the cluster first.

## Not in this plan

- The route change itself (backend plan `0285`).
- A second pass over products the curator already created with a piece count in `packCount`.
  If the owner wants one, the audit trail names every create of the curator, and the fix is an
  items batch with `expect`, carried by the replay.
- The groups decider, which reads no count.
- A count the chain stated, shown on the entry (backend plan `0278`, O1 option B).
