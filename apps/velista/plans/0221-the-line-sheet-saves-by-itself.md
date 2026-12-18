> **PR:** [#1226](https://github.com/IchirokuXVI/nx-portfolio/pull/1226)

# 0221: the line sheet saves by itself

> Asked for by the owner on 2026-12-16: "The zone list line sheet won't have a save button
> anymore. The amount saves just like in the list. The name saves on a debounce too."
>
> On a name that is taken, the line is not merged by default, and the sheet offers the merge
> each time it opens while another line has the same name.
>
> Mock: `mocks/old-buys-and-line-sheet/`, the second and third rows.
>
> **Needs two things first.** Velista `0219` (PR #1213), which writes the amount when the sheet
> closes, and backend `0293`, which lets a rename keep a taken name and merges two lines by id.
> This plan replaces targets 6 and 10 and decisions D2 to D4 of `0219`.
>
> Every code fact below was read on `dev` at `5f67e8d0e`, and for `0219` on its branch.
>
> Prerequisite reading: plan `0083` sections 4, 5 and 7, plan `0188` section 4
> (`quantityRuns`), plan `0208` target states 2, 4 and 11, plan `0144` section 4
> (`lineNameChange`), plan `0219`.

## Brief for the agent

Read the section "Angular conventions" of `CLAUDE.md` before you write code.

### Objective

The line sheet has no Save button. What a person changes in it is saved, whichever way the
sheet closes. A taken name never blocks the save and never merges by itself.

### Context

- The sheet is `libs/velista/feature-lists/src/lib/line-detail-sheet/`. Today `save()` sends
  the name and the amount in one `PATCH`, and `saving` disables the fields, the other buttons
  and the dismiss of the shell.
- The list writes an amount through `quantityRuns`, 800 ms after the last step
  (`QUANTITY_STEP_QUIET_MS`), as a delta with `raiseReportingExtra` or `addQuantity`. It also
  writes an open run when the page is hidden or destroyed.
- **Two writes to one line must not overlap.** `LineStore.updateLine` and `_write` put the
  whole line back as it was before the write when it fails, so a failed rename would also undo
  an amount that was saved meanwhile. They also read a version two steps ahead as a change by
  somebody else, and then the row says that another person changed it.
- The server refuses a rename onto a taken name with `line_merge_required` and writes nothing.
  Backend `0293` adds `allowSameName` to the `PATCH` and `POST /v1/lines/:id/merge`.
- `LineStore` holds every line of the list, so "is there another line with this name" needs no
  request.
- `editScopeFor` answers `content` for a writer on an approved line who may not decide. A
  rename by that reader puts the line back to pending.

### Target state

**The amount**

1. The stepper of the sheet writes through its own `quantityRuns`, keyed by the line id, with
   the same two store calls the list uses and `reportDropped: true`. A raise asks about the
   extra as the list does, on the sheet's stepper, only while the sheet is open.
2. A closing sheet writes its open run and its typed draft (`0219`, target 5). It sends no
   `reportExtra`, and a failure shows the sentence of `0219`, target 8.
3. A unit change, "I bought this", "They did not have it" and a merge first write the open run
   and wait for the writes that are out. So a buy is always taken off the amount the person saw.
4. The page is told that the line left To buy one time, when the sheet closes with the line at
   0 and it was above 0 when the sheet opened. A person who passes through 0 is told nothing.

**The name**

5. The name is written 1500 ms after the last key (`NAME_QUIET_MS`, in `limits.ts`), on Enter,
   on leaving the field, and when the sheet closes. It sends what `lineNameChange` answers,
   with `allowSameName: true`.
6. **An empty field is never written by the timer.** A person who clears the field to type a
   new name pauses with it empty, and on a line with a product an empty name means "use the
   name of the product". Leaving the field or closing writes it. On a line with no product an
   empty name is refused, and leaving the field puts the last name back.
7. **In `content` scope the timer does not write the name**, when the save would put the line
   back to pending. Enter, leaving the field and closing write it. The sentence about approval
   is under the field from the first key, in these words: "Al cambiar el nombre, la línea
   vuelve a estar pendiente de aprobación."
8. An answer changes the field only while the field still holds what was sent.

**One write at a time**

9. The sheet has one queue for the line. The next write starts after the answer of the one
   before it, and reads the line at that moment. The queue outlives the component, so a close
   with a name and an amount pending sends both, the amount first.
10. A write of the name or the amount disables nothing and does not hold the sheet open. A
    buy, a unit change and a merge still do.

**What the sheet says**

11. The Save button goes. At the end of the line of the label "Nombre", "Guardado" with its
    check appears after an accepted write and leaves at the next change. After one second with
    no answer it says "Guardando". It is the sheet's one polite region for saving.
12. A failed amount goes back to what the list holds, and a sentence says which change was
    lost: "No se ha guardado el cambio a 3." with "Reintentar", which sends it again. A failed
    name stays in the field, with "No se ha guardado el nombre." and the same button.

**Lines with the same name**

13. Under the name field there is one line for each other line of the list with the same name,
    three at most, the earliest first: "Otra línea se llama «Leche» y pide 2.", its product in
    small text, and "Juntar". It covers nothing and takes no focus. It is there when the sheet
    opens, and it follows the list while the sheet is open.
14. A pure function in `@portfolio/velista/models` decides which lines those are, from the
    lines in the store. It compares the names as the app draws them (`lineName().text`), folded
    with `foldName`. It leaves out the line itself, a rejected line and a line of another unit.
    Two lines that only show the name of their product are offered too (the owner reversed D4
    on 2026-12-18).
15. The offer is drawn for a reader whose scope is not null. It compares the saved name of the
    line, never the text that is being typed.
16. "Juntar" opens today's question in place of the sheet's content, with the total. Its button
    calls `LineStore.mergeLines(lineId, otherLineId)`, and the sheet follows the survivor with
    `leaveTo`, as today. "Seguir editando" goes back to the sheet.
17. Nothing merges without that button. A sheet that closes merges nothing.

### Scope

In: `line-detail-sheet/`, `line-merge-question.ts`, `LineStore` with the `lines` service (API,
memory and the shared spec), the function of target 14 with its spec, `limits.ts`, the i18n
files, the listener in `list-page.ts`, and the e2e specs that press Save in this sheet.

Out:

- `rename-line-sheet` of the line page and the sheets of the shopping list. They keep their
  button and their question.
- The list page's own rows.
- The big "I bought this" button on a line that is at 0 (section 3).

### Constraints

- Do not send the name on each key with a shorter wait. Each saved name is a row of history,
  moves the row of everybody who is looking, and is announced to a person in the shop as a
  rename.
- `saving` must not reach the `disabled` of the fields. A stepper that dims between two
  presses is the defect that plan `0197` removed from the rows.
- Correct the class comment of `LineDetailSheet`. "Save is explicit" is no longer true.

### Action boundaries

Build this plan only. If backend `0293` is not in `dev`, stop and say so. Open the PR against
`dev`, and do not merge it.

## 1. Verification

Unit tests, each of which fails on today's code or guards a trap named above:

1. Three presses in the beat: one write, with the sum as its delta.
2. A name and an amount changed together: two writes, the second after the answer of the first.
3. The rename fails after the amount was saved: the amount stays.
4. Two writes of this sheet in a row: no note that somebody else changed the line.
5. Close with a name and an amount pending: both are sent, and neither asks anything.
6. Clear the field, wait 5 seconds: no write. Leave the field on a line with a product: one
   write with `named: false`. On a line with no product: no write, and the old name is back.
7. Type, get the answer, with more typed meanwhile: the field keeps the newer text.
8. `content` scope on a list that does not approve by itself: no write from the timer, one on
   leaving the field.
9. Raise the amount, press "I bought this" inside the beat: the amount is written before the
   buy.
10. Step to 0 and back to 2, close: the page says nothing. Close at 0: it says it one time.
11. A taken name: the write carries `allowSameName`, no question opens, and the offer appears.
12. The function of target 14: accents and case, a rejected line, another unit, more than three,
    and two lines named only by their product offer the merge (D4, reversed on 2026-12-18).
13. Somebody else renames or deletes the other line: the offer goes.
14. Merge from the offer: one call with both ids, and the sheet is on the survivor.

The e2e test: open a line at 0 (from a trip, through "Ver la línea" once velista `0222` is in),
raise it to 3, close with a tap outside, reload, and it is in To buy at 3. Then give a line the name of another, close, reload: two lines with
that name are there. Open one, merge, and one line is left with the sum.

The browser walk at 375 by 812 with the keyboard open: the offer appears under the field and
the field stays in view.

Run the tests and the lint of the touched projects, and `npx nx build velista`.

## 2. Decisions

- **D1. A taken name is saved, and the two lines stay.** The alternative is to leave the old
  name until the person answers. Then a person who closes the sheet loses the name with no
  word, which is the report that started `0219`. The owner's own sentence, that the merge is
  offered whenever a sheet opens, also needs the two lines to exist.
- **D2. The offer is worked out from the store, not requested and not cached on the line.** The
  owner asked which of the two. A flag kept on a line goes wrong when *another* line is
  renamed, added or deleted, so each of those writes would have to update every line of that
  name. A request for each opened sheet asks for what the app already holds.
- **D3. 1500 ms for the name, with Enter, blur and close.** At the 800 ms of the amount, a
  pause in the middle of a word saves half of it.
- **D4. No offer between two lines that only show the name of their product.** Two products
  can share a name, because the brand is never in it, and somebody chose two lines on purpose.
  An offer there would stand on both lines for ever. This is narrower than the owner's words.
- **D5. The merge still asks one question.** Nothing undoes a merge.
- **D6. A buy no longer wins over a pending amount** (`0219`, D3). The amount is saved first,
  so there is nothing left to choose between.

D1 to D6 were taken when this plan was written. The owner can reverse each one alone, except
D1, which backend `0293` is built on.

**The owner's rulings of 2026-12-18**, which replace the text above where they differ:

- **D1 and D3 are confirmed.** A taken name is saved and both lines stay; the name waits
  1500 ms.
- **D4 is reversed.** The merge is offered between two lines that only show the name of their
  product, as between any two lines of one name. Target 14 leaves out only the line itself, a
  rejected line and a line of another unit.
- **D6 is replaced by the owner's rule.** The press on "Lo he comprado" sends the amount that
  waits for its beat at once, and the "how many" step opens only once the line has no write
  out, filled from the saved amount. The pressed button shows a spinner meanwhile, so the wait
  reads as loading and not as stuck. With nothing pending the step opens at once and nothing
  spins. The edges:
  - the save fails: the step does not open, the spinner stops, and the sheet shows the sentence
    of target 12 with "Reintentar";
  - the button ignores presses while it spins, and carries `aria-busy`;
  - the sheet closes during the wait: the amount is still saved through the queue, and no step
    opens;
  - this write sends no `reportExtra` and asks nothing, as the write on close does;
  - "No lo tenían" follows the same rule, with the spinner in its own button. A unit change and
    a merge wait too, as target 3 says.
- **An older gateway.** The gateway's validation refuses a field it does not know, so a gateway
  one release older answers 400 to any rename that carries `allowSameName`. The sheet therefore
  sends the flag only when the store holds another line of the list with that name (any unit,
  not rejected, as the server counts it), which overrides target 5. A rename without the flag
  that is still answered `line_merge_required` is sent once more with it. A merge by id on an
  older gateway is a 404, which the merge question shows as its ordinary failure.

## 3. Seen and left out

On a line at 0 the one solid button is "Lo he comprado". With Save gone it is the only button
that looks like "done", and a press starts a second buy. The step after it asks how many, so one
press records nothing. Velista `0222` makes this rare: an old row opens its own sheet, and the
line is put back on the list there. A quieter button at 0 would remove the rest of the risk. It
is the owner's decision.
