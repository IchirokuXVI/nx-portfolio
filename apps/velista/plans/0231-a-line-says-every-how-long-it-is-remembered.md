> **PR:** [#1258](https://github.com/IchirokuXVI/nx-portfolio/pull/1258)

# 0231: a line says every how long it is remembered

> Asked for by the owner on 2026-12-22: "In the sheet and line page you will see the time it
> takes for the app to suggest it again and you can change it. If you change it, it won't
> update by itself anymore. If the user removes the custom time, it goes back to the
> calculated time." He added a third state (never), and "the amount to buy on the suggestion
> also needs to be recorded, or left empty so the app sets it".
>
> Backend `0301` is the server half: a line is suggested by time alone, it carries
> `reminder` (on or off, chosen days, chosen amount), and one read says what the app
> calculated for a line. Build `0301` first.
>
> **The look is approved.** The owner picked it over three rounds, the last on 2026-12-23.
> The mock is `apps/velista/plans/mocks/suggest-again/`
> (https://claude.ai/artifact/46s3AD8BupBU6gUXZ5R3JT). Its first three rows are what to
> build. Its last two rows are what he did not pick. Every frame is a screenshot of the app
> with the design added to the live page, Day in Spanish.
>
> It replaces the fact "Lo compras más o menos cada N días" of velista `0047` section 5 in
> the line sheet, the client's own estimate of velista `0089` section 4, and the reason
> "in N of your last lists" of `0089` section 2.
>
> Every code fact below was read on `dev` at `59ec1d5a9`.
>
> Prerequisite reading: backend `0301` (all of it), velista `0089` (due lines), `0221` (the
> line sheet saves by itself), `0188` (the stepper and its quiet beat), `0135` (the line
> page). Code: `libs/velista/feature-lists/src/lib/line-detail-sheet/`,
> `line-page/`, `line-history-page/`, `select-due-lines.ts`,
> `libs/velista/data-access/src/lib/due-lines/`, `libs/velista/models/src/lib/due-lines.ts`,
> `libs/velista/ui/src/lib/list/quantity-stepper.ts`,
> `libs/velista/ui/src/lib/account/account-switch.ts`,
> `libs/velista/feature-shell/src/lib/routes.ts`.

## Brief for the agent

Read the section "Angular conventions" of `CLAUDE.md` before you write code, and load
`design-taste-frontend` for sections 2 and 3.

### Objective

Show on a line every how many days the list remembers it and with what amount. Let a person
change either one, give either one back to the app, and switch the reminder off.

### Context

- **The list suggests lines already.** `DueLineStore` reads `GET /v1/lists/:id/suggestions`
  and reads again on `list.tripsChanged`, `line.settled` and `line.claimChanged`
  (`due-line-store.ts:132`). `toDueLine` (`due-line-mappers.ts:27`) maps one. `DueLine`
  (`models/src/lib/due-lines.ts`) has `reason` (`PERIOD` or `STAPLE`), `tripsWith` and
  `tripsSeen`. `reasonOf` (`select-due-lines.ts:97`) picks `list.due.staple`,
  `list.due.period` or `list.due.periodOne`.
- **The client estimates the time by itself.** `estimateFrom`
  (`line-detail-sheet/select-line-detail.ts:317`) repeats the server's median with
  `ESTIMATE_MIN_PURCHASES` and `ESTIMATE_ROUGH_TO` (`models/src/lib/line-detail-view.ts`).
  The line sheet draws it as a fact (`line-detail-sheet.html:417`, keys `list.detail.rate`,
  `rateValue`, `rateRough`). The history page draws it too (`line-history-page.html:65`,
  `select-line-history.ts:152`).
- **The line page has rows that open things.** `line-page.html:269` is a `<ul class="rows">`
  with the supermarket, the history (`:259`) and the comments (`:276`), each a
  `button.row` with `row-name`, `row-value` and a chevron.
- **The line sheet saves by itself** since `0221`, and a stepper writes after
  `QUANTITY_STEP_QUIET_MS`. `LineStore.updateLine` (`line-store.ts:901`) is the one write of
  a line.
- **A switch exists once.** `lib-account-switch` (`ui/src/lib/account/account-switch.ts`)
  uses the `switch` mixin of `ui/src/lib/styles/_choice.scss`.
- **`lib-quantity-stepper`** takes `unit`, `step`, `min`, `max`, `disabled` and `readonly`.
  It draws the unit of a line. It has no way to count days today.
- The line sheet is the sheet `lines/:lineId/detail` over the list page (`routes.ts:591`).

### Target state

1. The line sheet and the line page each have a row "Recordar cada" with the time and the
   amount (section 2). The fact `list.detail.rate` leaves the line sheet.
2. The row opens the pane of section 3: a switch, a stepper for the time, a stepper for the
   amount, one word under each, the link "Cambiar a automático", and "¿Cómo se calcula?".
3. Every change in the pane saves by itself through `LineStore.updateLine`.
4. A due row with a chosen time says so (section 4). No copy and no model names `STAPLE`.
5. `estimateFrom`, `ESTIMATE_MIN_PURCHASES` and `ESTIMATE_ROUGH_TO` are gone. The history
   page reads the server's number.

### Scope

- Work in `libs/velista/models`, `data-access`, `feature-lists`, `ui`, `feature-shell`
  (two sheet routes) and the two i18n files.
- Do NOT touch the due row's stepper and Add button, the basket, the trips, or any backend
  code.
- Do NOT build any frame of the last two rows of the mock.

### Constraints

- Rule D4: map the new read and the new field from `unknown` into the app's own models.
- Rule E1: the pane is a child route under `sheet()`. Never write the `sheet` segment by
  hand.
- Tokens only, and `Intl` for numbers. `token-hygiene.spec.ts` and `contrast.spec.ts` stay
  green.
- One switch look. Use the `switch` mixin. If `lib-account-switch` cannot be used as it is,
  move it to a shared place in `libs/velista/ui` and keep one component.
- R1 to R4 of section 0 are the owner's. F1 to F6 are the writer's, and the PR body lists
  them for him.

### Action boundaries

- Check the pane in a browser on a slot against the mock, in Day and Night, Spanish and
  English, at 390 px wide. Take the slot down afterwards.
- Commit, push and open the PR against `dev` without asking. Do not merge.

### Progress evidence

- `npx nx test` green for `velista/models`, `velista/data-access`, `velista/feature-lists`
  and `velista/ui`, and `npx nx build velista` green.
- Screenshots of the five states of the pane in the PR body, beside the mock's frames.
- `velista-luna-e2e` run once at the end against a slot.

## 0. Decisions

The owner's:

- **R1.** The label is "Recordar cada", not "Sugerir otra vez".
- **R2.** One row in the line sheet and one on the line page (P1). It opens a pane with a
  stepper for the time and one for the amount (E1).
- **R3.** One word under each value says who decided it, and "¿Cómo se calcula?" unfolds
  the explanation (X2). A value changed by hand shows the link "Cambiar a automático", in
  English "Switch to automatic" (A1). There is no other control for automatic.
- **R4.** A switch at the top of the pane turns the reminder off. Off, the two values stay
  in place and are dimmed (O2). He refused a button "No recordar esta línea".

The writer's:

- **F1.** The pane is one component on two routes: over the list page and over the line
  page.
- **F2.** A person who may not edit the line sees the row and the pane with every control
  disabled.
- **F3.** The time steps by one day, from 1 to 365. The amount uses the line's own stepper
  rules (unit, step, limits).
- **F4.** The first press on a stepper of an automatic value starts from the calculated
  number. With no calculated time the stepper reads "Elegir" and the first press gives 7.
- **F5.** The hedge "cada pocas semanas" leaves. The row shows the server's days from three
  purchases on, because a person can now correct the number.
- **F6.** The words of section 5 that the mock does not show (the English, the stopped row,
  the due row with a chosen time).

## 1. Model and data access

- `Line` gains `reminder: { enabled: boolean; days: number | null; amount: number | null }`,
  mapped from `LineView.reminder`. An absent or malformed field maps to
  `{ enabled: true, days: null, amount: null }`, so an older gateway draws every line as
  automatic.
- `LineStore.updateLine` accepts `reminder` with any of its three keys and applies it
  optimistically as it applies the other fields.
- A new model `LineReminder` (`calculatedDays`, `calculatedAmount`, `purchases`,
  `daysSinceBought`, `stopped`) and a read of
  `GET /v1/lists/:id/lines/:lineId/reminder`, as an interface, a token, an API class and a
  memory class, with a mapper from `unknown` and a shared spec.
- `DueLine` loses `tripsWith` and `tripsSeen`, `DUE_LINE_REASONS` is `['PERIOD']` alone, and
  `DueLine` gains `chosen: boolean` (false when the wire has none). `toDueLine` drops a row
  whose reason it does not know, as it does today.
- `DueLineStore` also reads again when a line event of its list changes `reminder`.
- The read of one line is fetched when the row is first drawn and again after a
  `line.settled` of that line.

## 2. The row

Frames `R1a-SheetRow`, `R1b-PageRow` and the third row of the mock.

In the line sheet the row takes the place of the fact `list.detail.rate`, in the same list of
facts, with a chevron. On the line page it is a `button.row` between the supermarket and the
history. Both navigate to the pane.

| State                            | Value                    | Under it                          |
| -------------------------------- | ------------------------ | --------------------------------- |
| Automatic                        | `10 días · 2`            | nothing                           |
| Either value chosen              | `14 días · 3`            | `Elegido a mano`                  |
| Off                              | `Nunca`                  | nothing                           |
| Automatic and stopped            | `Ya no`                  | `Sin comprar desde hace 4 meses`  |
| Automatic, no calculated time    | `Elegir`                 | `Aún hay pocas compras`           |

The amount is drawn as the line draws its quantity, with its unit. A line that was never
bought has no amount, and the row then shows the time alone.

`select-line-detail.ts` and `select-line-page.ts` build the row from `Line.reminder` and the
`LineReminder` read through one pure function, `reminderRow`, with a spec for each state.
While the read is pending the row shows what `Line.reminder` alone can say.

## 3. The pane

Frames `R2a-FinAuto` to `R2e-FinNew`.

Routes, both through `sheet()`: `…/lists/:listId/sheet/lines/:lineId/reminder` over the list
page and `…/lines/:lineId/sheet/reminder` over the line page. The component is
`LineReminderSheet` in `feature-lists`. Opened from the line sheet it replaces that sheet,
and "Volver" returns to it with `SheetNavigation.dismiss` and the line sheet as fallback.
Over the line page the fallback is the line page.

From top to bottom:

1. The name of the line as the title.
2. The switch row "Recordar en la lista". On: "Vuelve a salir sola en la lista unos días
   antes de que toque." Off: "No vuelve a salir sola en la lista." It writes
   `reminder.enabled`.
3. "Recordar cada" with a stepper that counts days. Under it "Automático" or "Elegido a
   mano". When chosen, the link "Cambiar a automático" sits on the right of that word and
   writes `days: null`.
4. "Cantidad" with the line's own stepper. Under it "Automática" or "Elegida a mano", and
   the same link, which writes `amount: null`.
5. "¿Cómo se calcula?", a disclosure button with `aria-expanded`, closed at first. Open, it
   shows the two paragraphs of section 5.
6. "Volver".

Rules:

- A stepper shows the chosen value, else the calculated one. Moving it writes that value
  after `QUANTITY_STEP_QUIET_MS`, and the word under it changes at once.
- With no calculated time, the time stepper reads "Elegir" and the line under it reads "Aún
  hay pocas compras para calcularlo." (F4).
- Off, blocks 3 and 4 are dimmed and their controls are disabled and out of the tab order.
  The switch and the disclosure stay active. The values are kept and come back when the
  switch goes on.
- Off, the labels "Recordar cada" and "Cantidad" and the word under each value take the
  token `--app-text-disabled`, which sits below `--app-text-muted` in Day and in Night. It
  has its own entry in `contrast.spec.ts`, with a floor of 3:1 on the sheet. Write no opacity
  here. The switch row and the disclosure keep their full tone. **Ruled by the owner on
  2026-12-24.** It replaces the rule to use the token of the stepper's disabled state, which
  is the tone those words already have when the reminder is on.
- A failed write puts the control back and says why, as the line sheet does since `0221`
  and `0228`.
- `lib-quantity-stepper` learns to count days. Give it an optional suffix (the word and its
  plural from the translator), or add a small `lib-days-stepper` that reuses its styles.
  Choose the one that leaves the line's stepper untouched for every other caller.
- Focus goes to the title on open. The switch, the steppers, the links and the disclosure
  are reachable in that order with the keyboard.

## 4. The due row and the history page

- `reasonOf` has two outcomes. Not chosen: `list.due.period` and `periodOne`, as today.
  Chosen: `list.due.periodChosen` and `periodChosenOne`. `list.due.staple` is deleted from
  both i18n files.
- The due row starts its stepper at `DueLine.quantity`, as today. The server already put
  the chosen amount there.
- The history page reads `calculatedDays` from the `LineReminder` read and draws
  `list.detail.rateValue` when it is not null. `rateRough` is deleted.

## 5. Words

| Key                              | es                                                          | en                                                        |
| -------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------- |
| `list.reminder.row`              | Recordar cada                                               | Remind every                                              |
| `list.reminder.days_one`         | {{count}} día                                               | {{count}} day                                             |
| `list.reminder.days_other`       | {{count}} días                                              | {{count}} days                                            |
| `list.reminder.never`            | Nunca                                                       | Never                                                     |
| `list.reminder.stopped`          | Ya no                                                       | Not any more                                              |
| `list.reminder.stoppedSince`     | Sin comprar desde hace {{when}}                             | Not bought for {{when}}                                   |
| `list.reminder.choose`           | Elegir                                                      | Choose                                                    |
| `list.reminder.fewShort`         | Aún hay pocas compras                                       | Not enough buys yet                                       |
| `list.reminder.few`              | Aún hay pocas compras para calcularlo.                      | Not enough buys yet to calculate it.                      |
| `list.reminder.byHand`           | Elegido a mano                                              | Chosen by hand                                            |
| `list.reminder.switch`           | Recordar en la lista                                        | Remind on the list                                        |
| `list.reminder.switchOn`         | Vuelve a salir sola en la lista unos días antes de que toque. | It comes back on the list a few days before it is due.  |
| `list.reminder.switchOff`        | No vuelve a salir sola en la lista.                         | It does not come back on the list by itself.              |
| `list.reminder.amount`           | Cantidad                                                    | Amount                                                    |
| `list.reminder.autoTime`         | Automático                                                  | Automatic                                                 |
| `list.reminder.autoAmount`       | Automática                                                  | Automatic                                                 |
| `list.reminder.handAmount`       | Elegida a mano                                              | Chosen by hand                                            |
| `list.reminder.toAuto`           | Cambiar a automático                                        | Switch to automatic                                       |
| `list.reminder.how`              | ¿Cómo se calcula?                                           | How is it calculated?                                     |
| `list.reminder.back`             | Volver                                                      | Back                                                      |
| `list.due.periodChosen`          | Cada {{days}} días, elegido a mano · última compra {{when}} | Every {{days}} days, chosen by hand · last bought {{when}} |
| `list.due.periodChosenOne`       | Cada día, elegido a mano · última compra {{when}}           | Every day, chosen by hand · last bought {{when}}          |

`list.reminder.how1`, es: "El tiempo es lo que suele pasar entre una compra de esta línea y
la siguiente. La cantidad es la de la última compra. Los dos se ajustan solos cada vez que la
compras." en: "The time is what usually passes between one buy of this line and the next.
The amount is the one of the last buy. Both adjust by themselves each time you buy it."

`list.reminder.how2`, es: "Si cambias uno a mano, se queda como lo dejas hasta que lo
cambies a automático." en: "If you change one by hand, it stays as you leave it until you
switch it to automatic."

"Elegido a mano" and not "por ti", because everybody on the list shares the setting.
`{{when}}` of `stoppedSince` comes from `Intl.RelativeTimeFormat` without its "ago".

## 6. Questions for the owner

None blocks the build. Each has a default above.

1. Backend F2: the stop has a floor of 30 days, so a line bought every day is not dropped
   after four days.
2. Backend F3: a calculated time still needs three buys. Two would show a number sooner and
   be wrong more often.
3. F4: the first press on a time with no calculated value gives 7 days.

## 7. Acceptance criteria

1. The line sheet has the row and no `list.detail.rate` fact. The line page has the row
   between the supermarket and the history. `reminderRow` has a spec for each of the five
   states.
2. Both routes open the pane, and no page path contains the `sheet` marker
   (`routes.spec.ts`).
3. Moving the time stepper writes `reminder.days` once after the quiet beat, the word
   becomes "Elegido a mano" and the link appears. The link writes `days: null` and the
   stepper shows the calculated number again.
4. The same for the amount, with `amount`.
5. The switch off writes `enabled: false`, dims and disables both steppers, and keeps their
   values. The row then reads "Nunca".
6. A reader gets every control disabled and no write.
7. A due line with `chosen` true draws `list.due.periodChosen`. No file under
   `libs/velista` contains `STAPLE`, `tripsWith`, `estimateFrom` or `rateRough`.
8. Against a gateway without `reminder`, every line draws as automatic and nothing throws.
9. The pane matches frames `R2a` to `R2e` at 390 px in Day, and holds in Night and English.
