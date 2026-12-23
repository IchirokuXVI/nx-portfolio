> **PR:** [#1251](https://github.com/IchirokuXVI/nx-portfolio/pull/1251)

# 0300: a typed name that is already on the list asks, and a choice adds

> Asked for by the owner on 2026-12-22, relayed by the review session of pull requests 1240 to 1243. His words: "the user just wants to add units most of the time to the line that already
> exists. Do NOT create a new line if there is already one in the list, even if it has a category
> assigned." and "Whenever you add a new line, if it already exists with that name, it will ask
> you if you want a new line or add a unit to the old one with the same name. Show the category,
> or 'Uncategorized'."
>
> He approved the mock `apps/velista/plans/mocks/add-asks` (canvas
> https://claude.ai/artifact/9HW5p4UrPhxBceCCDdv5Gn) with: "I like 4A more, but make sure the
> popover doesn't get too big and has scroll (with an arrow indicating that it has more content
> at the bottom)" and "Accept all four". On 2026-12-23 he answered "Go with all seven" to seven
> recommendations of the reviewer, four of which are decisions D2 to D5 below.
>
> **This plan reverses rulings.** Section 3 lists each one with its plan and its date.
>
> Velista `0230` draws the question. Build this plan first.
>
> The code facts below were read on `feat/velista-0226-row-shows-its-category` at `7c9641683`.
> `LS` is `apps/luna-shopper-backend/core/src/app/lists/line.service.ts`, `LM` is
> `libs/luna-shopper/contracts/src/lib/messages/list.messages.ts`. Line numbers are near, not
> exact, after the fixes of 2026-12-22 and 2026-12-23.
>
> Prerequisite reading: backend `0297` and `0298` (a line stores a category, a basket row is its
> name and its category), `0228` and `0260` (an add that meets a line, and the question), `0293`
> (lines of one name on one list), `0276` (the extra of a raise).

## Brief for the agent

### Objective

A typed name that a line with no product already holds makes the add ask, also when one line
holds it. Choosing a line adds one step to it. A new line of that name is made only on request
and only in a category that no line of that name stores. An add never writes a category on a
line that exists.

### Context

- "Typed" means an add with no `itemIds` and no `productGroupId` (`freeText`, LS:1433). A
  "plain" line is a line with no product. A "match" is a line of the list that is not REJECTED
  and whose folded name is the folded typed name (`namedIn`, LS:649), in list order.
- A typed add sends no quantity and no unit. The step is `defaultQuantityOf`: 1 in pieces, 25 in
  grams or millilitres, in the unit of the line it lands on (`amountOnto`, LS:580).
- `add` is LS:1385 to 1641. `matchesOfName` (LS:1728 to 1747) picks the matches, `meet`
  (LS:1481 to 1500) acts on one, `needsChoice` (LS:2891 to 2930) builds the refusal,
  `validateAddChoice` (LS:2667 to 2691) checks the flags, `raiseForAdd` (LS:3162 to 3193) raises.
- The one place where an add writes a category on a line that exists is `meet` with
  `fillsCategory` (LS:514 to 519) and its announcement near LS:1591.
- The quantity route is `POST /v1/lines/:id/quantity`. Near LS:4796 to 4808 it calls
  `authorizeEdit({ quantity }, line, permissions)` and then `reopenAfterEdit(line, list,
permissions)`. `raiseForAdd` calls neither, and its comment near LS:3124 says why for a line
  at 0.
- The batch is `addMany` (LS:2162 to 2554) with `findAddTarget` (LS:3011) and `findFirstLines`
  (LS:3041). The assistant adds only through the batch
  (`apps/luna-shopper-backend/assistant/src/app/assistant/tools.ts`, near :439).
- The basket add is `apps/luna-shopper-backend/core/src/app/baskets/basket-line-add.service.ts`
  (:66 to :146). It calls `LineService.add` with the same fields.
- The gateway checks `categoryId` against the catalog roots before core sees the add
  (`list.controller.ts` near :511, `categories.assertRoots`). A catalog that cannot answer is a
  503 there. That stays.
- The refusal code is `line_add_needs_choice`, 409, in
  `libs/luna-shopper/platform/src/lib/errors/` (`error-codes.ts`, `error-catalog.ts`,
  `domain-exception.ts`). Its sentence says "more than one line", which this plan makes false.
- The released client is `velista-v0.21.1`. It reads neither `newLineOffered` nor a candidate's
  `categoryId`. It draws "from → to" for a candidate whose `outcome` is `RAISED`, and the words
  "Already on the list. Choose it to see it." for `ALREADY_ON_LIST`. Its "A new line" sends
  `{ content, newLine: true }` with no `categoryId` field. A refusal code it does not know is
  said only to a screen reader.

### Target state

The single add, `LineService.add`, for a typed name:

1. **No match.** The add creates the line, with the category it states if it states one. As
   today.
2. **The caller can ask** (`askIfAmbiguous: true`, no `intoLineId`, no `newLine`).
   - The only match holds a product: today's behaviour, and no question. A wanted line answers
     `ALREADY_ON_LIST` and nothing is written. A line at 0 is raised.
   - Every other case with one match or more answers `line_add_needs_choice`: one plain line,
     or two or more matches of any kind.
3. **The refusal.** `details.lines` holds the matches, 10 at most (`LINE_ADD_CHOICE_MAX`), in
   list order. When more than 10 match, the plain line with no category is among the 10. Each
   candidate carries its `categoryId`. Each candidate says `outcome: 'RAISED'` and a
   `resultingQuantity` of its quantity plus one step, capped at `LINE_QUANTITY_MAX`, whether
   the line is wanted or at 0. A line that is already at the cap says `ALREADY_ON_LIST` and its
   own quantity, and so does a line that rule 5 keeps this caller from raising. No new outcome
   value is added. `details.newLineOffered` is true for every typed name.
4. **A choice adds.** `intoLineId` names one of the matches, whatever category it stores and
   whether or not it holds a product. The add puts one step on it and answers `RAISED` with
   `merged: true`. A line at the cap, and a line that rule 5 keeps this caller from raising,
   answer `ALREADY_ON_LIST` and nothing is written. A line that is not a match, is on
   another list, is deleted or is REJECTED answers 404 as today. The stated `categoryId`, if any, is not read.
5. **The approval of a choice.** A choice that lands on a line with a quantity above 0 is a
   quantity edit. Where the quantity route lets this caller edit the quantity of this line, the
   choice adds, and the approval moves exactly as that route moves it (`reopenAfterEdit`
   included). Where the quantity route answers 403, the choice writes nothing and answers
   `ALREADY_ON_LIST`, and the candidate in the question says `ALREADY_ON_LIST` with the line's own
   quantity. A choice never answers 403 for this reason. A choice that lands on a line at 0 or
   below stays as today: `WRITE` alone raises it. The owner changed this on 2026-12-23 (D5):
   before, the rule passed the 403 on. A chosen line that a stated amount no longer converts to
   is refused with `line_unit_differs` (`0299`, section 5.3), also where the choice would have
   answered `ALREADY_ON_LIST`.
6. **A new line is explicit.** `newLine: true` with a `categoryId` field (a root id, or null for
   no category) creates a plain line that stores it, when no plain line of the name stores that
   same value. A line that holds a product never takes a category for this test. When a plain
   line of the name stores that value, the add is refused with the new code
   `line_category_taken`, 409, with `details: { lineId, categoryId }`. That includes an explicit
   null when a plain line with no category exists.
7. **`newLine: true` with no `categoryId` field** never fails. It creates a plain line with no
   category when no plain line of the name has none. Otherwise it answers that line as rule 9
   does. This is what a released client sends.
8. **`newLine` wins over `askIfAmbiguous`.** The two together never ask.
9. **A caller that cannot ask** (no `askIfAmbiguous`, no `intoLineId`, no `newLine`) lands on
   one line and never creates a line while a match exists. The line is, in this order: the plain
   line that stores the stated category, if a category is stated; the plain line with no
   category; the first plain line in list order; the first match in list order. On that line the
   outcome is today's: a wanted line answers `ALREADY_ON_LIST` and nothing is written, a line
   at 0 is raised. `line` in the result is that line. `alreadyOnList` keeps the content it has
   today.
10. **The batch** (`addMany`) applies rule 9 to each typed item. The category of an item picks
    the line and is stored only on a line the item creates.
11. **No add writes a category on a line that exists.** `fillsCategory`, the `categorized`
    branch of `meet` and its announcement go.
12. **The basket add** passes the same fields and gets the same rules. Its `addOutcome` follows.
13. **A chosen product** (an add with `itemIds`) keeps its rules: one wanted line answers
    `ALREADY_ON_LIST`, two or more ask, never with "A new line". Its choice goes through the
    same `intoLineId` code, so it adds one step too (rule 4), and its candidates say `RAISED`
    (rule 3).
    **The amount of a choice** is what `amountOnto` gives for the request on that line. A typed
    name states no amount, so it is one step. An add that states a quantity and a unit (a chosen
    product today, more adds with backend `0299`) adds that amount. The `resultingQuantity` of a
    candidate is computed by the same call, so what a row promises is what its choice writes.
    "One step" in rules 3 and 4 means this. When a product add states an amount that no longer
    converts to the unit of the chosen line once the line is locked, the choice is refused with
    `line_unit_differs` and writes nothing (the owner, 2026-12-23; `0299`, section 5.3).
14. **The words.** `line_add_needs_choice` reads: 'This list already has a line called
    "{content}". Choose the line to add to, or add a new line.' and 'Esta lista ya tiene una
    línea llamada "{content}". Elige la línea a la que sumar, o añade una línea nueva.'
    `line_category_taken` reads: 'This list already has a line called "{content}" in that
    category.' and 'Esta lista ya tiene una línea llamada "{content}" en esa categoría.' No
    sentence tells the person to try again.
15. **The documents.** The doc text of `quantity`, `categoryId`, `askIfAmbiguous`, `intoLineId`,
    `newLine`, `LineAddChoice.outcome`, `resultingQuantity`, `newLineOffered` and
    `AddLineOutcome` in `LM`, `ADD_CHOICE_DOCS` and the DTO descriptions in the gateway, and the
    basket's copies state the new rules. `openapi.json` and the admin wire types are
    regenerated.

### Scope

- Core: `lists/line.service.ts`, `baskets/basket-line-add.service.ts`, and their specs:
  `lists/line-add-merge.spec.ts`, `line-add-typed-name.integration.spec.ts`,
  `line-category.integration.spec.ts`, `line-same-name.integration.spec.ts`,
  `baskets/basket-line-add.service.spec.ts`, `basket-writes.integration.spec.ts`.
- Contracts: `list.messages.ts`, `basket.messages.ts`, `schemas/messages/list.schemas.ts`,
  `basket.schemas.ts`. The request must tell an absent `categoryId` from a null one all the way
  from the gateway DTO to core, because rules 6 and 7 differ on it. Check every hop.
- Platform errors: the new code in `error-codes.ts` with its status, `error-catalog.ts`,
  `domain-exception.ts`.
- Gateway: `lists/list.dto.ts`, `baskets/basket.dto.ts`,
  `docs/api-problem-responses.decorator.ts`, the specs `line-add-choice.http.spec.ts` and
  `line-same-name.http.spec.ts`, then the two generated files.
- The assistant: no code change is expected. Read `tools.ts` and say what rule 9 changes for
  `upsert_lines`, with a test if an outcome moves.
- Not in scope: velista, the e2e project, the rename rules, the basket row key.

### Constraints

- Nothing is written before the caller has answered, as today: a refusal writes nothing.
- The list is locked before the matches are read, as today. The test of rule 6 runs after the
  lock, so two adds of one name and one category cannot both create.
- A change of an existing outcome value, or a new one, breaks the released client. Use only
  `CREATED`, `RAISED` and `ALREADY_ON_LIST`.
- `minClientVersion` does not change.
- A refusal never says "retry" or "try again" (the owner, 2026-12-22).
- No dashes as punctuation in any file.

### Action boundaries

- Push only to `feat/luna-0300-typed-name-asks`. No merge of a pull request, no push to `dev` or
  `main`.
- `openapi.json` and `wire-types.ts` are written by their nx targets only.
- Ask before you build a part that this plan leaves ambiguous. Do not pick silently.
- Rule 5 asks what `authorizeEdit({ quantity })` asks. Check whether any role may add a line today
  and may not edit a quantity. Write the answer in "What the build decided". If such a role exists,
  stop that rule and report before you choose. (Done: it exists, and the owner answered on
  2026-12-23, D5.)

### Progress evidence

- The unit specs of core, contracts and the gateway that the change touches, with counts.
- The integration specs named in Scope against a real Postgres on an ephemeral Luna slot.
- A table in "What the build decided": each row of section 1 with the test that proves it.

## 1. Verification

Each row is a test. "Sopa" is a plain line unless the row says otherwise.

| The list holds                              | The add                                                          | Answer                                                     | Written           |
| ------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------- | ----------------- |
| nothing of the name                         | typed, can ask                                                   | `CREATED`                                                  | a line            |
| one Sopa, no category, 1                    | typed, can ask                                                   | 409, one candidate `RAISED` 1 to 2, `newLineOffered` true  | nothing           |
| one Sopa in Soups, 1                        | typed, can ask                                                   | 409, one candidate with `categoryId`                       | nothing           |
| one line that holds a product named Sopa, 1 | typed, can ask                                                   | `ALREADY_ON_LIST`                                          | nothing           |
| the same at 0                               | typed, can ask                                                   | `RAISED`                                                   | the quantity      |
| a product line and a plain line             | typed, can ask                                                   | 409, two candidates                                        | nothing           |
| Sopa 1000 g                                 | typed, can ask                                                   | 409, candidate 1000 to 1025                                | nothing           |
| Sopa, 1, approved                           | `intoLineId`, by a caller with `DECIDE` or `MANAGE`              | `RAISED`, 2, still approved                                | quantity, version |
| the same                                    | `intoLineId`, by a caller with `WRITE` alone                     | `ALREADY_ON_LIST`, 1, no 403                               | nothing           |
| the same                                    | typed, can ask, `WRITE` alone                                    | 409, candidate `ALREADY_ON_LIST` 1, `newLineOffered` true  | nothing           |
| Sopa, 1, pending                            | `intoLineId`, by any caller with `WRITE`                         | `RAISED`, 2, still pending                                 | quantity, version |
| Sopa at 0, approved                         | `intoLineId`, by a caller with `WRITE` alone                     | `RAISED`, still approved                                   | as today          |
| Sopa at the cap                             | `intoLineId`                                                     | `ALREADY_ON_LIST`                                          | nothing           |
| Sopa at 0                                   | `intoLineId`                                                     | `RAISED` as today                                          | as today          |
| a product line, 1                           | `intoLineId` from a typed question                               | `RAISED`, 2                                                | quantity          |
| two lines of one product, 1 each            | an add of that product that states quantity 3, then `intoLineId` | the candidate says `RAISED` to 4, and the choice answers 4 | quantity          |
| Sopa in Soups                               | `intoLineId` with another `categoryId` stated                    | `RAISED`, the category unchanged                           | quantity only     |
| Sopa, no category                           | `newLine`, `categoryId` Soups                                    | `CREATED`, a second line in Soups                          | a line            |
| Sopa, no category                           | `newLine`, `categoryId` null                                     | 409 `line_category_taken`                                  | nothing           |
| Sopa in Soups                               | `newLine`, `categoryId` Soups                                    | 409 `line_category_taken`                                  | nothing           |
| Sopa in Soups                               | `newLine`, `categoryId` null                                     | `CREATED`, a line with no category                         | a line            |
| Sopa in Soups                               | `newLine`, no field                                              | `CREATED`, a line with no category                         | a line            |
| Sopa, no category, 1                        | `newLine`, no field                                              | `ALREADY_ON_LIST` on that line                             | nothing           |
| Sopa, no category, 0                        | `newLine`, no field                                              | `RAISED`                                                   | the quantity      |
| only a product line                         | `newLine`, no field                                              | `CREATED`                                                  | a line            |
| Sopa in Soups, and Sopa with none           | typed, cannot ask                                                | `ALREADY_ON_LIST` on the one with none                     | nothing           |
| Sopa in Soups, and Sopa in Pasta            | typed, cannot ask                                                | the first in list order                                    | nothing           |
| the same, the first at 0                    | typed, cannot ask                                                | `RAISED` on the first                                      | the quantity      |
| Sopa in Soups, and Sopa with none           | typed, cannot ask, `categoryId` Soups                            | lands on the one in Soups                                  | nothing           |
| Sopa with none                              | typed, cannot ask, `categoryId` Soups                            | `ALREADY_ON_LIST`, the category still none                 | nothing           |
| Sopa with none                              | batch item with `categoryId` Soups                               | the same                                                   | nothing           |
| two adds at once                            | both `newLine`, `categoryId` Soups                               | one `CREATED`, one 409                                     | one line          |
| any of the above                            | through the basket add                                           | the same outcome in `addOutcome`                           | the same          |

## 2. Decisions

- **D1. A choice adds.** The owner, 2026-12-22, accepted with the mock ("Accept all four",
  point 1). It replaces his ruling of 2026-11-16.
- **D2. One product line asks nothing.** The owner, 2026-12-23 ("Go with all seven", point 1).
  A typed name that only a product holds keeps the behaviour of backend `0228` and `0260`.
- **D3. A product row chosen inside the question adds one step.** The owner, 2026-12-23
  (point 2).
- **D4. A category that the name already stores on the list is refused for a new line**, an
  explicit "no category" included. The owner, 2026-12-23 (point 3).
- **D5. An add onto a wanted line follows the quantity route for approval.** The owner,
  2026-12-23 (point 4). The build then found that a member who can write but not approve is refused
  by that route on an approved line. The proposal put to him: for such a member the row shows the
  amount with no arrow, and choosing it only shows the line. The owner, 2026-12-23: "Go with the
  proposal".
- **D6. A caller that cannot ask stays idempotent, and only the line it lands on changes.** The
  reviewer's reading of "Do NOT create a new line if there is already one in the list", told to
  the owner, who did not overrule it. The other reading is that such a caller adds a step each
  time. That reading doubles an amount when a batch or an assistant turn is sent twice, which is
  why it was not taken. With two or more matches such a caller now raises the line it lands on
  when that line is at 0. Before, it raised nothing.
- **D7. An unanswered add lands on the line with no category, else the first in list order.**
  The owner, 2026-12-22, with the mock (point 3 of "Accept all four").
- **D8. `newLine: true` with no `categoryId` field never fails.** Proposed by the planner,
  accepted by the reviewer, shown to the owner and not asked as a question of its own. It keeps
  the released client working with no change of `minClientVersion`: its "A new line" makes a
  line with no category when none exists, and otherwise shows the one that exists.
- **D9. A candidate of a wanted line says `RAISED`.** Same standing as D8. A released client
  then draws "1 → 2" and not "Choose it to see it", which would be false.
- **D10. A stated category picks the line for a caller that cannot ask** (rule 9, first step).
  The planner's choice. No ruling states it. The alternative is to ignore the category when a
  match exists.
- **D11. The question of a chosen product adds too** (rule 13). The reviewer's reading of D3:
  "every row, product rows included". The catalog plus that meets one wanted line still adds
  nothing (backend `0260`, A1, for products).
- **D12. `newLineOffered` is true for every typed name.** Core cannot know that every root is
  taken, because the roots live in catalog. Velista decides what it offers.
- **D13. A caller that cannot ask prefers a plain line to an earlier line that holds a product**
  (rule 9, the third step before the fourth). The planner's choice, accepted by the reviewer.
  The owner's words were the line with no category, else the first of the name in list order.
  The alternative is the first match in list order whatever it holds. A typed name is a name
  with no product, so the plain line is the closer one, and backend `0228` D3 already says that
  a line with no product of that name wins.

## 3. Rulings this plan reverses

| Plan                                                               | What it said                                                                                                               | Now                                                      |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| backend `0260`, section 0 A1, M3, M6, and the ruling of 2026-11-16 | a typed name on the list adds nothing, a chosen wanted line is only shown                                                  | one plain line asks (rule 2), a choice adds (rule 4)     |
| backend `0260`, M5 and M8                                          | two or more matches with no way to ask: nothing is written                                                                 | the line it lands on is raised if it is at 0 (rule 9)    |
| backend `0260`, M7, and `0298` target 16                           | `newLine` drops only the product lines                                                                                     | rules 6 and 7                                            |
| backend `0228`, D4                                                 | one candidate answers at once                                                                                              | one plain candidate asks, one product candidate does not |
| backend `0298`, "What the build decided"                           | the add sets its category on a line that stores none, the `newLineOffered` rule, an add whose category no line has creates | rules 11, 3 and 9                                        |
| velista `0185` A1 and 46, velista `0170` header                    | the same rules on the client                                                                                               | velista `0230`                                           |

Each of those files gets one line under its heading that points here, with the date 2026-12-23.
Their text is otherwise left as the record of what was decided then.

## 4. Old builds and the other branches

- `velista-v0.21.1` against this server: the question opens for one plain line and draws
  "1 → 2" (D9). A choice adds and the client marks the row. "A new line" follows D8. Two lines
  of one name in two categories look alike there, because that build reads no category.
- A new client against an older gateway, during a rollback: `newLine` and `categoryId` together
  are fields that the gateway of backend `0297` knows. The gateway of `velista-v0.21.1` refuses
  `categoryId` with a 400. Velista `0230` says what it shows then.
- Backend `0299` (pull request 1245, not merged) rewrites `amountOnto`, `meet`'s raise and
  `needsChoice`'s argument. This plan is built on `0298` without it. Whichever merges second
  resolves the conflict. A typed add states no amount, so with `0299` it is still one step of
  the unit of the line.

## 5. Known and open

- The shared sheet shell of velista can pop the history twice (the owner, 2026-12-23: "Record
  it as a known defect"). Nothing here touches it.
- The assistant does not learn to ask through the batch (backend `0298`, D7). It matches names
  itself before it adds.

The rest are the reviewer's findings of 2026-12-23. None of them is built.
The reviewer's finding on rule 5 left this list when the owner answered it (D5).

- **A choice is not idempotent.** When its answer is lost and the client sends it again, it adds
  twice. The add has no `expect`, which the quantity route has, so the server cannot tell the
  second request from a second wish.
- **With two or more matches the promise can be stale.** The question then names lines from a read
  with no lock on them, and an edit of a line can commit before the answer is drawn. The choice
  adds to what the line holds then, not to the number that the person saw.
- **The assistant can land on a line of two without asking**, against the owner's "a question,
  never a guess". "300 g of queso" that no line named "queso" meets becomes the name "queso
  300 g". Two lines of that name that hold a product are not found by the tool, which takes the
  amount off the name of a line with no product only. Core meets both. When the line that rule 9
  picks is at 0 it is raised, and the tool says `increased`. When that line is above 0 nothing is
  written and the tool asks.
- **The sentence of `line_add_needs_choice` is wrong for a product add.** It offers a new line,
  and `newLine` is refused there (`newLineOffered` is false).
- **The basket judges two people.** A change of the demand on a basket row asks what the **owner
  of the basket** may do (`ownerMayChange` in `basket-demand.service.ts`), and an add asks what the
  actor may do. So a writer without `DECIDE`, in the basket of somebody who has it, can press the
  plus on the row of an approved line, and the question tells the same person that the line is
  already on the list and adds nothing.
- **An add of 0 that nobody chose still writes.** On a line at 0 it answers `RAISED`, takes a
  version and announces, and the quantity stays 0. It is older than this plan (backend `0260`).
  The build decided only the choice, below.

## What the build decided

### Rule 5: who raises a chosen line

**A role exists that may add a line and may not edit a quantity**: a member who holds `WRITE` on
the list and neither `DECIDE` nor `MANAGE`. `add` asks for `WRITE` alone, and `authorizeEdit`
refuses that member the quantity of an `APPROVED` line. The first build stopped rule 5 there and
asked. The owner answered on 2026-12-23 (D5).

The check of the quantity route is one function, `editRefusal` in `line.service.ts`.
`authorizeEdit` throws what it answers, and `choiceAddsNothing` asks the same function for the same
edit, so the two cannot disagree. The question and the choice both call `choiceAddsNothing`. The
choice judges the row that its own lock read.

The four cases, for a caller who holds `WRITE` and a line above 0:

- With `DECIDE` or `MANAGE`, on an `APPROVED` line: the choice adds, and the line stays approved.
- With `DECIDE` or `MANAGE`, on a `PENDING` line: the choice adds, and the line stays pending.
- With neither, on an `APPROVED` line: the choice writes nothing and answers `ALREADY_ON_LIST`, and
  the candidate says `ALREADY_ON_LIST` with the quantity of the line.
- With neither, on a `PENDING` line: the choice adds, and the line stays pending.

`autoApproveLines` changes none of the four, because the quantity route does not read it for this.
Every line added on such a list is approved from the start, so a member with neither permission can
raise almost no line of it. A line at 0 is raised with `WRITE` alone, whatever its approval, as
before. A choice of a wanted line calls `reopenAfterEdit` as the quantity route does. It changes no
approval on either path: whoever may edit the quantity of an approved line is exempt from it, and a
rejected line is no match.

### Choices of the build

- **A choice that adds 0 answers `ALREADY_ON_LIST` and writes nothing** (review of 2026-12-23): no
  quantity, no version, no change record and no event, on a line above 0 and on a line at 0. It
  applies when the add states quantity 0 and the unit of the add, `UNIT` when absent, is the unit
  of the chosen line. On a line of another unit a product add of 0 converts to 0 and adds nothing
  too (the owner, 2026-12-23; `0299`, section 5.3). A typed name converts nothing, so there it
  still is one step of that unit, whatever it states. The candidate of the question says the
  same, with the quantity the line has. Only the list route can send 0: the basket's add takes 1 or
  more. Before, it answered `RAISED`.
- **A question about one line reads that line again under its lock.** A line deleted between the
  two reads is no match, and the add creates. With two or more matches the question names what the
  first read found, as before.
- **A stated category does not make `alreadyOnList` shorter.** A typed add that cannot ask names
  every line of the name there, 10 at most, whichever category it states. The line it landed on is
  always one of them, also past the cap. `line` is no longer always the first of them.
- **`line_category_taken` names the first line in list order**, and a line at 0 holds its category
  too: rule 6 says "no plain line", whatever its amount.
- **In a batch, a line that the same batch raised or created comes first in list order**, because
  that is where a single add after it would find it (backend `0296`). Two typed items of one name
  in two categories thus make one line, in the category of the first.
- **An edit of a category takes the lock of the line and not of the list.** The add reads each line
  it lands on again under its lock and picks again if it changed. An edit that gives a second line
  a taken category, before or after the add, is not refused: only the add keeps rule 6.

- **A new line with no category needs no catalog** (checked on 2026-12-23, velista `0230` D7).
  `assertRoots` in the gateway asks the catalog only for a category that is stated, and null states
  none, so `newLine: true` with `categoryId: null` passes while the catalog is down, on the list and
  on the basket. Nothing had to change. `line-category.http.spec.ts` holds it: "takes a new line
  with no category while the catalog is down, with no catalog call". A choice that states a category
  still needs the catalog, although core does not read that category.

### The assistant

No code changed. `upsert_lines` matches names itself before it adds, so rule 9 reaches it when its
read of the list is stale, and when it folds an amount into the name of a new line and two lines
that hold a product have that name (section 5). One outcome moves there: a typed item that meets two lines or
more, and lands on one at 0, now answers `RAISED`, and the tool says `increased` where it asked
which line. `assistant.service.spec.ts` already proves that a `RAISED` slot reads `increased`. A
slot that answers `ALREADY_ON_LIST` with two lines or more still makes the tool ask.

### The rows of section 1 and their tests

Unit is `core/src/app/lists/line-add-merge.spec.ts`, describe "a typed name that is on the list
asks, and a choice adds (plan 0300)". Typed is `line-add-typed-name.integration.spec.ts`, describe
"a typed name asks, and a choice adds (plan 0300)", against a real Postgres.

| Row                                            | Unit                                                                                                         | Integration                                                                                                    |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| nothing of the name, can ask                   | "creates a line when none has the name"                                                                      |                                                                                                                |
| one Sopa, no category                          | "is asked about one line with no category"                                                                   | same name: "asks between two plain lines"                                                                      |
| one Sopa in Soups                              | "is asked about one line in a category"                                                                      | typed: "asks about one line"                                                                                   |
| one product line, 1                            | "is not asked about one line that holds a product, wanted"                                                   | typed: "asks nothing about one line that holds a product"                                                      |
| the same at 0                                  | "is not asked about one line that holds a product, at zero"                                                  | the same test                                                                                                  |
| a product line and a plain line                | "is asked about a product line and a plain line"                                                             | typed: "asks about a product line and plain ones"                                                              |
| Sopa 1000 g                                    | "is told one step of the unit of the line"                                                                   |                                                                                                                |
| Sopa, 1, approved, chosen with `DECIDE`        | "adds one step to a wanted line and records it as an edit" and "of a wanted line follows the quantity route" | typed: "raises the chosen line for a DECIDE holder, on an approved line, and its approval stays (rule 5)"      |
| the same with `WRITE` alone, asked and chosen  | "of a wanted line follows the quantity route", which asks the quantity route the same                        | typed: "writes nothing for a writer who chooses an approved line, as the quantity route refuses them (rule 5)" |
| Sopa, 1, pending, chosen                       | "of a wanted line follows the quantity route"                                                                | typed: "raises the chosen line for a writer, on a pending line, and its approval stays (rule 5)"               |
| at the cap, chosen                             | "writes nothing on a full line"                                                                              | typed: "raises a chosen product line and a chosen line at zero, and leaves a full one"                         |
| at 0, chosen                                   | "raises a line at zero, approved, for a writer who cannot approve"                                           | the same test, and "raises an approved line at zero for a writer, asked and chosen (rule 5)"                   |
| a product line, chosen                         | "adds a step to the wanted product line the person chose"                                                    | the same test                                                                                                  |
| two lines of one product, quantity 3           | "adds the amount a product add states, as its candidate said"                                                | typed: "takes intoLineId on a product add"                                                                     |
| chosen, another category stated                | "leaves the category as it is, and does not read the one stated"                                             | typed: "raises a chosen line, and leaves its category"                                                         |
| `newLine`, Soups, beside none                  | "is made beside a line that stores none"                                                                     | typed: "makes a new line in a category beside a line with none"                                                |
| `newLine`, null, beside none                   | "is refused where a line of the name already stores none"                                                    | typed: "refuses a new line in a category the name already stores"                                              |
| `newLine`, Soups, beside Soups                 | "is refused where a line of the name already stores a category"                                              | the same test                                                                                                  |
| `newLine`, null, beside Soups                  | "is made beside a line that stores a category"                                                               | typed: "makes a new line in none beside a line in a category"                                                  |
| `newLine`, no field, beside Soups              | "with no category field is made with none"                                                                   | typed: "never refuses a new line that states no category field"                                                |
| `newLine`, no field, beside none at 1 and at 0 | "with no category field meets the line with none"                                                            | the same test                                                                                                  |
| only a product line, `newLine`                 | "creates a line on a newLine answer, beside the one product line"                                            | the same test                                                                                                  |
| cannot ask, Soups and none                     | "lands on the line with no category"                                                                         | typed: "lands on one line when nobody can be asked"                                                            |
| cannot ask, Soups and Pasta                    | "lands on the first in list order"                                                                           | the same test                                                                                                  |
| the same, the first at 0                       | "raises that first line when it is at zero"                                                                  | the same test                                                                                                  |
| cannot ask, Soups stated                       | "lands on the line of the category it states"                                                                | the same test                                                                                                  |
| Sopa with none, Soups stated                   | "never writes its category on a line"                                                                        | category: "writes no category on a line that stores none"                                                      |
| the same as a batch item                       | the last five rows run for a single add and for a batch item                                                 | typed, both                                                                                                    |
| two adds at once                               |                                                                                                              | typed: "makes one line of two racing new lines"                                                                |
| through the basket add                         | `basket-line-add.service.spec.ts`: the fields and the refusal pass as they arrived                           | `basket-writes.integration.spec.ts`: "a typed name added from the basket (plan 0300)"                          |

An add that cannot ask and is sent again meets the line it raised, with several matches too: unit
"meets that line and writes nothing when the same add is sent again", and the typed test "lands on
one line when nobody can be asked".

An absent `categoryId` and a null one stay apart on every hop: the two DTOs of the gateway, its two
controllers over HTTP, the JSON message, and the basket's add (`line-add-choice.http.spec.ts` and
`basket-line-add.service.spec.ts`).
