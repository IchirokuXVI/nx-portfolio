> **PR:** [#1246](https://github.com/IchirokuXVI/nx-portfolio/pull/1246), built by Claude Opus

# 0228: a refusal says why and offers no retry

> Asked for by the owner on 2026-12-22: "any error that comes from the server and cannot be
> retried with the same info, cannot be a 'Couldn't save, retry'. It needs to show a specific
> error message, and only show a retry button when it makes sense."
>
> What started it: a shopper in production ticked a product for a line and the gateway
> answered 422 `line_unit_not_offered`. The picker drew "No se pudieron guardar los
> productos." with a "Reintentar" button, and she pressed it four times. Back on the list the
> row read "No se ha guardado. Toca para reintentar". Every press sent the same body and got
> the same answer. The words for that code existed in the app (`line.unit.notOffered`) and
> neither screen asked for them.
>
> Backend `0299` and velista `0227` remove that one refusal. This plan is the rule for every
> other one. It has no server half.
>
> Every code fact below was read on `dev` at `71ee50696`.
>
> Prerequisite reading: velista `0003` in the backlog (a write that was never sent is kept
> and sent again), `0168` and `0169` (dropped writes and the resend), `0221` (the line sheet
> saves by itself). Code: `libs/velista/data-access/src/lib/errors.ts`,
> `gateway-interceptor.ts`, `mutations.ts`, `lines/line-store.ts`,
> `libs/velista/feature-lists/src/lib/list-error-copy.ts` and its five siblings,
> `libs/velista/data-access/src/lib/shops/walk-entry-saver.ts` (`:430`, the one place that
> already tells a refusal from a failure), `libs/velista/ui/src/lib/auth/form-error.ts`.

## Brief for the agent

Read the section "Angular conventions" of `CLAUDE.md` before you write code.

### Objective

Make every failed write in velista say one of two things. A failure that the same request
can pass later says so and may offer to send it again. A refusal says why in its own words
and offers nothing that sends the same request again.

### Context

- **Two error classes reach a screen** (`data-access/src/lib/errors.ts`). `NetworkError`
  (`:89`) is no answer at all, with `neverApplied`. `GatewayError` (`:18`) is an answer, with
  `code`, `status`, `serverMessage`, `fieldErrors`, `retryAfterSeconds` and `details`.
  `gateway-interceptor.ts:150` makes them. Nothing in the app says whether a failure can be
  tried again. `walk-entry-saver.ts:430` has the only such rule: 400 to 499 except 401, 408
  and 429 is refused and not sent again.
- **A code the client does not know is read from the status** (`codeForStatus`, `errors.ts:293`):
  400, 401, 403, 404, 409, 429 and 501 have a code, and every other status reads `internal`.
  So an unknown 422 looks like a 500. The server has 88 codes and the client knows 43.
  `GatewayError.status` still holds the true status.
- **The server sends words with every refusal.** The problem body carries `message`, in the
  language of `Accept-Language`, from a catalog with a Spanish and an English text for each
  of the 88 codes (`libs/luna-shopper/platform/src/lib/errors/error-catalog.ts`). The client
  keeps it as `serverMessage`.
- **Six mappers turn a code into a key**: `listErrorKey` (`list-error-copy.ts:42`),
  `basketErrorKey` and `rowCommentErrorKey` (`basket-error-copy.ts:107`, `:344`),
  `zone-error-copy.ts:47`, `entry-error-copy.ts:23`, `account-error-copy.ts`,
  `auth-error-copy.ts`, and `optionErrorKey` (`invite-sheet.ts:544`). Each falls back to one
  generic key that says "try again" (`list.error.failed`: "No ha funcionado. Inténtalo de
  nuevo en un momento"), for a 500 and for an unmapped refusal alike. `listErrorKey` sends
  `validation_failed` there too.
- **Some stores drop the error before a screen can read it.** `LineStore._write`
  (`line-store.ts:1755`, behind `addQuantity`, `raiseReportingExtra`, `setApproval`) and
  `countExtra` (`:1139`) answer a bare `'failed'`. So do `BasketListStore.setStatus`
  (`basket-list-store.ts:397`), `BasketStore.addParticipant` and `leaveBasket`
  (`basket-store.ts:1897`, `:1920`), `ShoppingProfileStore` (`shopping-profile-store.ts:395`,
  `:609`, `:749`), `ShopStore` (`shop-store.ts:314`), `CatalogAddStore`
  (`catalog-add-store.ts:826`, which keeps only the unit refusal) and `TermsGate`
  (`terms-gate.ts:176`).
- **`LineStore.errorOf(listId)` is the error of the list's read**, set only by `load`. Two
  write paths read it as the write's error: `_afterWrite` (`list-page.ts:3724`) and
  `addDueLine` (`:3574`).
- **Five surfaces draw a control that retries a write**, and section 3 has the full list of
  the others, which only say "try again" in words:
  1. The picker: `catalog.pick.saveFailed` with "Reintentar" (`catalog-page.ts:1111`,
     `catalog-page.html:317`). `outcome.error` is in hand and not read.
  2. The zone list row: `list.line.failed`, "No se ha guardado. Toca para reintentar"
     (`line-row.html:495`). The note behind it is `{ outcome, byUserId }` with no error
     (`line-store.ts:125`, written at `:979`, `:1345`, `:1798`). The tap sends nothing: it
     clears the note and opens the line (`list-page.ts:3508`).
  3. The line sheet: `list.detail.amountNotSaved` and `list.detail.nameNotSaved` with
     `list.detail.retry` (`line-detail-sheet.html:217`, `retryWrite()` `:1160`), which does
     send again.
  4. The basket join page: `basket.join.failed` with `basket.join.retry` (`join-page.html:88`).
  5. The resend of a dropped write (`list-page.html:270`), drawn only for a write that never
     reached the server. It already follows the rule.
- `FormError` (`libs/velista/ui/src/lib/auth/form-error.ts`) is an inline alert whose action
  is optional: a null `actionLabel` hides the button.

### Target state

1. **One function says what a failure is.** `failureOf(error)` in `data-access/errors.ts`
   answers `'retry'` or `'refused'` by the table of section 1. Nothing else in velista decides
   it, and `walk-entry-saver.ts` calls it.
2. **Every mapper answers the words and the kind together.** Section 2 has the shape. The
   words of a refusal come, in this order, from the mapper's own key for the code, from the
   server's `message`, or from one generic key that says the change was not accepted and does
   not say "try again".
3. **No store answers a bare failure for a write.** Each store of "Context" hands out the
   error it caught, and the note of a line keeps it.
4. **A control that sends the same request again is drawn only for `'retry'`.** That holds
   for the five surfaces of "Context" and for any added later.
5. **Words that say "try again" are drawn only for `'retry'`.** Each surface of section 3
   draws the refusal's own words otherwise.
6. **A scanning spec holds the rule**, as `no-unguarded-history-back.spec.ts` holds its own.

### Scope

- Work in `libs/velista/data-access`, `libs/velista/models`, `libs/velista/ui`,
  `libs/velista/platform` and every `libs/velista/feature-*` library named in section 3, and
  the two i18n files.
- Failed **writes** only. A failed read keeps its page and its retry button: reading again is
  always a new request.
- Do NOT change the gateway, the problem body or any error code. Do NOT change the resend of
  a dropped write or the silent re-read after `stale_quantity` and `line_unit_mismatch`.

### Constraints

- Rule D4 holds for an error as for any answer: the server's `message` is read from
  `unknown` and drawn as text, never as markup, and never when it is empty.
- Copy through RokuTranslator keys in `es.json` and `en.json`. No dashes as punctuation.
- A refusal is announced as an alert, as today. It keeps what the person typed or ticked.
- The classifier reads `GatewayError.status`, not the code the client guessed from it.
- The app must still say something for a code it has never heard of.

### Action boundaries

- Proceed with everything in sections 1 to 4.
- Stop and ask before you write new Spanish or English words for more than the generic keys
  of section 2 and the surfaces of section 3: a new sentence for one code is copy the owner
  reads first. List the proposed sentences in the PR.
- Stop and ask if a surface of section 3 no longer exists on `dev`, or does something this
  plan does not describe.

### Progress evidence

Each criterion of section 5 with its spec output, `npx nx build velista`, and one walk on a
slot with the gateway made to answer a 409 `conflict`, then a 503, on the picker's save and
on a row step: the 409 draws its own words on both screens with no retry control, and the
503 draws the retry control and a press sends the request again.

## 0. Decisions

The owner's, 2026-12-22: the rule in the first paragraph of this file.

The writer's, open to the owner:

- **G1. The status decides, with two named exceptions.** Section 1. The server sends no
  "can retry" flag and this plan asks for none.
- **G2. The server's own sentence is the fallback for a refusal.** It exists for every code,
  in both languages, and it is more specific than any generic line. A mapper's own key still
  wins, because the app's words know the screen.
- **G3. The row on the zone list stops promising a retry it never made.** Its tap opens the
  line, for a refusal and for a failure alike, and the words say so. Sending again from the
  row would need the row to keep the request, which a line that changed since can make wrong.
- **G4. A failure that is not an answer of the server and not a lost connection** (a mapper
  that could not read an answer, a bug) is `'refused'`: sending again does not help, and the
  generic words are honest.

## 1. What can be tried again

```ts
/** Whether the same request can pass later (plan 0228). */
export type FailureKind = 'retry' | 'refused';
export function failureOf(error: unknown): FailureKind;
```

| Error | Kind |
| --- | --- |
| `NetworkError`, an rxjs `TimeoutError` | `retry` |
| `GatewayError`, status 408, 425, 429, 500, 502, 503, 504 | `retry` |
| `GatewayError`, code `assistant_allowance_reached` (a 429) | `refused` |
| `GatewayError`, status 501 (`not_configured`) | `refused` |
| `GatewayError`, any other status from 400 to 499 | `refused` |
| `GatewayError`, any other status | `retry` |
| anything else | `refused` (G4) |

A 401 never reaches a screen as a write failure: the interceptor refreshes and sends once
more, and a second 401 signs out. A 426 has its own prompt. Neither changes.

`codeForStatus` gains nothing. An unknown 422 still reads `internal` as a code, and the
classifier reads the status beside it, so it is `'refused'`.

## 2. The words

In `libs/velista/models`:

```ts
/** What a failed write says, and whether sending it again can work (plan 0228). */
export interface FailureCopy {
  /** A translation key, or null when `text` is the server's own sentence. */
  key: string | null;
  args?: Record<string, unknown>;
  /** The server's `message`, already in the person's language. Set only when `key` is null. */
  text: string | null;
  kind: FailureKind;
}
```

In `data-access`, one helper every mapper ends with:

```ts
export function failureCopy(
  error: unknown,
  own: { key: string; args?: Record<string, unknown> } | null,
  generic: { retry: string; refused: string }
): FailureCopy;
```

- `kind` is `failureOf(error)`.
- With `own`, the key is `own.key`.
- With no `own` and kind `'retry'`, the key is `generic.retry`.
- With no `own` and kind `'refused'`: the server's `serverMessage` as `text` when the error is
  a `GatewayError` that has one, and `generic.refused` as the key otherwise.

Each mapper keeps its `switch` on the code and returns `FailureCopy`. Its one generic key
becomes two. The retry key keeps the words of today. The refused key is new, one per mapper:

| Mapper | Retry key (kept) | Refused key (new), proposed Spanish |
| --- | --- | --- |
| list | `list.error.failed` | `list.error.refused`: "No se ha guardado porque el cambio no se puede hacer." |
| basket | `basket.error.failed` | `basket.error.refused`: the same sentence |
| zone | `zone.error.failed` | `zone.error.refused`: "No se ha podido hacer." |
| entry and auth | `entry.error.failed` | `entry.error.refused`: "No se ha podido enviar." |
| account | `account.error.failed` | `account.error.refused`: "No se pudo completar." |

A mapper's own key for a code is a refusal's words and must not say "try again". The builder
reads each own key of the six mappers in both languages and lists in the PR any that does,
with the sentence proposed in its place. `list.error.tooFast` (429) is `'retry'` and keeps
its words. `listErrorKey` stops sending `validation_failed` to the generic key: it has no own
key, so it reads the server's sentence.

The dead fallbacks after a mapper call (`?? 'list.detail.failed'`,
`?? 'list.supermarket.failed'`) go.

One component draws a `FailureCopy`: `FormError` moves to `libs/velista/ui/src/lib/` shared
ground (or gains a sibling there) with inputs `copy` and `actionLabel`. It draws `text` or the
translated `key`, and it draws the action only when `copy.kind === 'retry'` and a label is
given. A surface that offers a retry passes the label. A surface that never did passes none.

## 3. The surfaces

### 3.1 The error reaches the screen

- `LineStore._write` and `countExtra` answer the error with their failed outcome, as
  `updateLine` and `settle` do.
- `LineWriteNote` gains `error: unknown`, set where the note is written (`line-store.ts:979`,
  `:1345`, `:1798`). `select-list-state.ts:301` maps it to a `FailureCopy` on `LineRowVm`
  through `listErrorKey`, with the operation of the write.
- `_afterWrite` and `addDueLine` (`list-page.ts:3724`, `:3574`) read the error of the write
  they follow, not `errorOf(listId)`.
- `BasketListStore.setStatus`, `BasketStore.addParticipant` and `leaveBasket`,
  `ShoppingProfileStore` (save, remove, the postal code write), `ShopStore` (the toggle),
  `CatalogAddStore` (every error, not only the unit refusal) and `TermsGate` hand out the
  error they caught. A bare `catch` that drops one (`get-list-sheet.ts:711`,
  `terms-gate.ts:176`, `share-sheet.ts:460`) keeps it.

### 3.2 The five controls

| Surface | Target |
| --- | --- |
| The picker (`catalog-page`) | The alert draws `listErrorKey(outcome.error, 'lines.update')`. "Reintentar" is drawn only for `'retry'`. A refusal keeps the page and the ticks, so the person can change them |
| The zone list row | The row draws the note's copy. Its words no longer say "tap to retry": for `'retry'` it reads "No se ha guardado. Toca para abrirla", and for `'refused'` the refusal's own words. The tap opens the line as today (G3). `list.line.failed` is rewritten in both languages |
| The line sheet, amount and name | `retryWrite()` and its button are for `'retry'` only. A refusal draws its words under the field it refused and puts the field back |
| The basket join page | `basket.join.retry` is drawn only for `'retry'` |
| The resend of a dropped write | No change |

Two writes ignore their outcome today: the favourite star (`line-page.ts:608`) and the
product chosen from a row (`list-page.ts:1579`). Their failure shows only as the row's note,
which now carries the words. Nothing more is asked of them.

### 3.3 The surfaces that say "try again" in words

Each one draws a `FailureCopy` through its library's mapper, so a refusal reads its own
words. The fixed key of today stays as that surface's words for `'retry'`.

- **feature-catalog**: `catalog.add.failed` (`catalog-page.ts:875`, `product-page.ts:495`,
  `row-adds.ts:130`).
- **feature-lists**: `list.detail.notSavedOnClose` (`list-page.ts:2031`), the chosen line
  that is gone (`:2607`), the due line (`:3574`), `list.extra.countFailed`
  (`ui/.../extra-ask-host.ts:394`), and every caller of `listErrorKey`: `line-page.ts:584`,
  `rename-line-sheet.ts:254`, `line-supermarket-sheet.ts:247`, `delete-line-sheet.ts:115`,
  `list-settings-sheet.ts:525`, `:570`, `:672`, `:726`, `comments-sheet.ts:408` to `:469`,
  `line-detail-sheet.ts:1027`, `:1501`, `:1564`, `list-page.ts:3742`.
- **feature-shopping-lists**: `basket.finish.failed` (`finish-sheet.ts:120`,
  `basket-page.ts:1949`), `basket.people.keepFailed` and `leaveFailed` (`people-sheet.ts:298`,
  `:382`), `share.people.failed` (`share-sheet.ts:447`, `:460`), and every caller of
  `basketErrorKey` and `rowCommentErrorKey`.
- **feature-account and feature-setup**: `profiles.error.save` (`profiles-page.html:89`,
  `:156`, `postal-code-list.html:176`, `chain-preference-list.html:33`, `place-step.ts:265`,
  `:280`, `shops-step.ts:218`), `profiles.error.delete` (`delete-profile-sheet.ts:120`),
  `shops.error.save` (`ui/.../shop-list.html:137`), `name-step.ts:177`, and the callers of the
  account mapper.
- **feature-zones, feature-entry, feature-auth**: every caller of the three mappers,
  `invite.options.newFailed` (`invite-sheet.ts:415`) and `invite.revoke.failed` (`:456`).
- **feature-shop-map**: `shopWalks.delete.failed`, `shopWalks.new.failed`,
  `shopWalks.settings.notice.renameFailed` and `showFailed`, `shopWalks.rewind.notice.failed`.
  These screens have no mapper. They call `failureCopy` with no own key and the surface's
  key as the retry words.
- **feature-home and platform**: `getList.error` (`get-list-sheet.ts:711`),
  `legal.prompt.failed` (`terms-gate.ts:176`, `ui/.../terms-prompt.ts:68`).

Not changed: the voice add (`voiceFailureCopy` already tells its cases apart), the map editor
and the walk recorder (they already split a refusal), the assistant page, and the walk lab
(device storage, no server).

`basket.settle.failed` is named only in comments. Delete the key if no code reads it.

## 4. The scanning spec

`libs/velista/platform/src/lib/no-blind-retry.spec.ts`, copied in shape from
`no-unguarded-history-back.spec.ts`:

- It reads `es.json` and collects every key whose text matches "inténtalo", "reintentar" or
  "otra vez", case ignored. Those are the retry words.
- It scans every `.ts` and `.html` under `libs/velista` and `apps/velista`, comments
  stripped, and fails on a file that names one of those keys unless the file also calls
  `failureCopy(`, or a mapper that returns `FailureCopy`, or is on the allow list.
- The allow list is in the spec, with one reason per entry: the read failures with their
  retry buttons, the resend of a dropped write, the voice copy. A test asserts that every
  file on the list exists.
- It fails on a template that draws a retry control for a write outside the shared component,
  by the keys of the retry labels (`catalog.error.retry`, `list.detail.retry`,
  `list.row.retry`, `basket.join.retry`) beside an `@if` that does not read `kind`.

## 5. Acceptance criteria

1. `errors.spec.ts`: every row of the table in section 1, with an unknown 422 that reads
   `internal` as a code and `'refused'` as a kind.
2. `failure-copy.spec.ts`: the four branches of section 2, an empty `serverMessage` falling
   to the refused key, and a `NetworkError` never reading a server sentence.
3. Each mapper's spec: its own keys, both generic keys, and `validation_failed` reading the
   server's sentence in `listErrorKey`.
4. `line-store.spec.ts`: `_write`, `countExtra`, `updateLine` and `settle` hand out the
   error, and the note of a failed write holds it.
5. `catalog-page-pick-set.spec.ts`: a 409 draws its words and no "Reintentar" and keeps the
   ticks. A 503 draws "Reintentar", and a press sends the same set again.
6. The zone list row's spec: a refused note draws the refusal's words, a retry note draws the
   new `list.line.failed`, and neither text contains "reintentar".
7. `line-detail-sheet.spec.ts`: the retry button is drawn for a 503 on the amount and on the
   name, and not for a 409.
8. One spec per store of section 3.1 that a refusal's code reaches the screen's copy.
9. `no-blind-retry.spec.ts` is green, and red when a retry key is drawn from a fixed string
   in a file off the allow list (the spec carries that case as a fixture string).
10. `copy-rulings.spec.ts` knows the new keys in both languages.
11. `npx nx build velista` and `npx nx affected -t lint test` are green.
