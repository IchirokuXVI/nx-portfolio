> **PR:** [#1213](https://github.com/IchirokuXVI/nx-portfolio/pull/1213)

# 0219: a changed amount is saved when the line sheet closes

> Asked for by the owner on 2026-12-16, after a shopper reported that she had to save some
> lines two times, and that one product was not on the list at the shop although she had put
> it there that morning.
>
> **What the production logs show (2026-12-11).** No write from her phone failed. Between
> 10:00 and 10:03 UTC she opened the sheets of seven lines that were already bought, from the
> trip history, and no write followed any of them. Later she changed several of the same lines
> again and those writes arrived. The missing product was one of the seven, and she did not
> open it a second time.
>
> **What was reproduced on a local slot the same day.** Open a bought line from the trip
> history, press the plus in the sheet, tap outside the sheet. No request leaves, nothing is
> said, and the line stays at 0. That she did exactly this is an inference: a request that was
> never made leaves no trace.
>
> Every code fact below was read on `dev` at `2317c2fa5`.
>
> Prerequisite reading: plan `0083` (the line sheet edits the line), plan `0188` sections 4
> and 5.3 (steppers, and the amount in a sheet as a form value), plan `0192` (a line that
> reaches 0), plan `0208` target state 11 (a Save that raises asks about the extra).

## Brief for the agent

Read the section "Angular conventions" of `CLAUDE.md` before you write code.

### Objective

A person who changes the amount in a line's sheet and then leaves the sheet gets that amount,
by whichever way the sheet closes. When the write fails, the list page says so where the
person can see it.

### Context

- **Two steppers that look the same behave differently.** The stepper of a row and of the
  line page writes by itself, and a page that goes away writes its open runs (`quantityRuns`,
  plan `0188`). The stepper in the sheet is a form value: `onAmountChanged` sets the signal
  `amount` and nothing else, and only `save()` sends it
  (`libs/velista/feature-lists/src/lib/line-detail-sheet/line-detail-sheet.ts`).
- **No exit looks at the change.** `dismiss()` calls `SheetNavigation.dismiss` and nothing
  else.
- **Not every exit goes through `dismiss()`.** The back button of the phone and of the browser
  pops the history, and the router destroys the component. `openPage`, `openComments` and
  `openDelete` navigate, and each of those routes replaces the sheet's component. The
  `DestroyRef` hook in the constructor is the one place that every exit reaches. Its comment
  says so.
- **The store outlives the sheet.** `LineStore.updateLine` patches the row at once, runs the
  request, and puts the row back on a failure.
- **A failure on a line at 0 is invisible today.** The store puts its note on the row, and a
  row at 0 is not drawn. The list page has a visible sentence under the add field:
  `_setNotice`, drawn by the composer's `notice`.
- `LineSheetEvents` is how the sheet tells the list page what it did (`lowered`, `closed`).

### Target state

1. **Leaving the sheet writes a changed amount.** This holds for a tap outside, a swipe down,
   Escape, the back button of the phone and the browser, "See more details", Comments and
   Delete line. It is one write, of the amount only, through `LineStore.updateLine`.
2. **One place decides it.** The write starts from the destroy hook, not from each exit. The
   decision (write or not, and which amount) is one function with its own tests.
3. **It writes nothing when** any of these is true:
   - the amount equals the line's amount as the store holds it now;
   - the scope is not `full`, so this reader may not set the amount;
   - a save, a settle or a unit change is in flight. The write that is out already speaks for
     the sheet, and two writes to one line never race (plan `0083`);
   - the line is gone, or the sheet is following the survivor of a merge;
   - the sheet has just recorded a purchase. See target 4.
4. **A recorded purchase drops the pending amount.** "I bought this" moves the line's amount
   on the server. A write of the old pending number after it puts back what was just bought.
   So a successful `BOUGHT` settle ends the pending change. "They did not have it" moves no
   amount, so the pending change is written as usual.
5. **Typed text counts.** An amount typed into the field and not committed yet is written too,
   parsed as a blur parses it. Check each exit, because the stepper is destroyed with the sheet
   and a destroyed input does not reliably blur. Text that does not parse writes nothing.
6. **A pending name is not written.** It is dropped, as today. Section 2 says why. When both
   changed, the amount is written and the name is not.
7. **The write does not ask about the extra.** It sends no `reportExtra`, because the sheet
   that holds the question is gone. The line holds the amount set, which is the rule of plan
   `0208` for a sheet that closed before the answer.
8. **A failure is visible.** When the write fails, the list page under the sheet shows a
   sentence under the add field that names the line: "Your change to {{name}} was not saved.
   Try again." It uses the name the page draws, and it is in every locale file of
   `libs/velista/ui/assets/i18n`. It is shown for a line at 0 also. The sheet tells the page
   through `LineSheetEvents`. With no list page alive, nothing is shown.
9. **Lowering to 0 by closing behaves as a Save to 0.** The page says the line left To buy one
   time, and focus goes where it goes for a row that left. Note the order: today `lowered`
   arrives before `closed`, and `_sheetClosed` forgets the line it opened. Here the answer
   arrives after the sheet is gone.
10. **Save stays.** It keeps its look, its "Saved" state, its merge question and its question
    about the extra. A Save followed by a close sends one write, not two.

### Scope

In: `line-detail-sheet.ts` and its spec, `line-sheet-events.ts`, the listener in
`list-page.ts` and its spec, the i18n files of `libs/velista/ui/assets/i18n`, and one e2e test
in `apps/velista-luna-e2e`.

The stepper in `libs/velista/ui/src/lib/list/quantity-stepper.ts` is in scope only if target 5
cannot be met without it. State the reason in the PR.

Out:

- The row steppers, the line page and the basket sheets. They already write by themselves.
- The wrong product added from the search results on 2026-12-10. It was not reproduced.
- The lines past the first 100, which `LineStore` drops for a moment on each reread. A write to
  one of them in that moment fails with no request. It is a defect of its own and it needs its
  own plan. Target 8 makes it visible here.
- The backend. No route, contract or OpenAPI change.

### Constraints

- `signal` reads in the destroy hook are allowed, but nothing there may schedule a render or
  open a question. `_closed` is the existing guard.
- The promise of the write settles after the component is destroyed. It may call
  `LineSheetEvents` and nothing of the component's view.
- Do not add a `canDeactivate` guard. The sheet route carries `sheetFallGuard` only, and
  `routes.spec.ts` asserts that.
- Do not await the write before the sheet closes. The store is optimistic, and a sheet that
  stays up on a slow connection reads as a press that did not work.
- Correct the class comment of `LineDetailSheet`. "Save is explicit. Nothing is written while
  typing or on blur" stays true of typing and blur, and closing is now a write of the amount.

### Action boundaries

Build this plan only. Stop and ask if target 4 or target 6 turns out to need a product
decision that section 2 does not cover. Open the PR against `dev`, and do not merge it.

### Progress evidence

Report the tests of section 1 by name with their result, and the browser walk with the request
that each exit sent.

## 1. Verification

Unit tests, each of which fails on today's code or guards a trap named above:

1. Change the amount, destroy the component: one `updateLine` with the amount and no name.
2. Change nothing, destroy: no write.
3. Change the amount and step back to the line's amount, destroy: no write.
4. Change the amount, Save, destroy: one write in total.
5. Destroy while a save is in flight: one write in total.
6. Change the amount, record a purchase: no amount write after the settle.
7. Change the amount, "They did not have it": the amount is written.
8. `content` scope: no write.
9. Change the name and the amount, destroy: the write carries the amount only.
10. An amount typed and not committed, destroy: the write carries the typed amount.
11. A line deleted by somebody else under the sheet: no write.
12. Another person set the same amount while the sheet was open: no write.
13. List page: a failed write on close of a line at 0 shows the sentence with the line's name.
14. List page: a write on close that lowers to 0 says it once and places the focus.

The e2e test: a bought line, opened from the trip history, raised to 1, closed with a tap
outside, is in To buy at 1 after a reload of the page.

The browser walk, on a slot at 375 by 812: repeat the reproduction at the top of this file for
the tap outside, Escape, the browser back button and "See more details". Wait at least one
second between presses. Automated presses 14 ms apart hit a Save button that is still disabled
and look like a defect that is not there.

Run `npx nx test velista/feature-lists`, the lint of the touched projects, and
`npx nx build velista`, because only the build type checks the app.

## 2. Decisions

- **D1. Write on close, and do not ask.** The alternative is a question, "Discard your
  change?". It adds a step to the common case to protect the rare one. A wrong amount is on
  screen in the list and is one press away from right. A lost one is found at the shop.
- **D2. The amount only.** A rename can meet a taken name, which the server answers with a
  question (plan `0083`, section 5), and a closed sheet cannot ask it. A rename by a writer who
  may not decide also sends an approved line back to approval. Half of a word is also a valid
  name, while a stepped amount is always a whole choice.
- **D3. A purchase wins over a pending amount** (target 4). A person who steps the amount and
  then presses "I bought this" states what happened last.
- **D4. Save stays.** It is the only way to save a name, and it confirms.

D1 is the owner's request. D2, D3 and D4 were taken when this plan was written, and the owner
can reverse each one without a change to the rest.
