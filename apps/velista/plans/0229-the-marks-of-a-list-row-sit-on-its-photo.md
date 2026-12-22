# 0229: the marks of a list row sit on its photo

> Asked for by the owner on 2026-12-22: "'Not available' or skipped take too much space from
> lines in the zone list, making their name very short. For example, 'Queso de oveja viejo' with
> brand 'Arquespal', marked as not available in the shop, was showing up as 'Q...', Arquespal,
> Not available. The name needs more space, move the not available warning and other warnings
> that are in the product name to another place. The name will exclusively be product/line name
> and brand."
>
> The same day he said it is about the default view, saw the mock `mocks/row-marks/` (today and
> four places, A to D) and chose **D, on the photo, with no words**. He also chose that the
> favourite star and "+N" stay beside the brand.
>
> Amends velista `0191` decision F (the editor's initial, the comment count and the status word
> end line 1 and never crop). It changes the default view only. The compact view of velista
> `0202` keeps its row.
>
> Every code fact below was read on `dev` at `59ec1d5a9`.
>
> Prerequisite reading: velista `0191` (the row of the default view, sections 2 and 3), `0145`
> section 4 (the status words and their order), `0164` (the picture of a row), and the board
> `mocks/row-marks/Photo.dc.html` beside `Today.dc.html`.

## Brief for the agent

Read the section "Angular conventions" of `CLAUDE.md` before you write code. Load the
`design-taste-frontend` and `antislop` skills (with `antislop-ui`) before you touch the styles.

### Objective

In the default view of a zone list, line 1 of a row holds the name of the line and the brand,
and nothing else takes room from them. The status of the line, its comment count and the
initial of the person who is editing it are drawn as small discs on the corners of the row's
picture. Every row keeps its height of 99 px.

### Context

- The row is `LineRow` (`libs/velista/ui/src/lib/list/line-row.ts`, `.html`, `.scss`). The
  default view is the branch `@if (!compact())` at `line-row.html:39`.
- Line 1 is `.facts-line-1` (`line-row.html:80`). It holds the label, the brand (with the
  favourite star and "+N" on a line of several products) and `.marks` (`line-row.html:125` to
  `146`): the editor's initial, the comment count and one status word.
- `.marks` is `flex: none` (`line-row.scss:651`). The label is `flex: 1 1 0` with
  `max-inline-size: max-content` (`line-row.scss:605`), so it is the first to give way. A long
  status word thus leaves the label a few letters. The longest words are "Not in the shop last
  time" and "{{name}} is buying this" (`line.indicator.*` in
  `libs/velista/ui/assets/i18n/en.json`).
- The statuses are `awaiting`, `rejected`, `claimed`, `notAvailable` and `bought`
  (`LineStatus`, `libs/velista/models/src/lib/list-view.ts:87`). `lineStatuses` returns every
  one that applies in `LINE_STATUS_ORDER`, and the row draws the first (`status()`,
  `line-row.ts:313`). The list row has no "skipped" word. That word belongs to the basket row.
- A screen reader already hears every status word: the visually hidden span `st-<id>`
  (`line-row.html:219`) is what `aria-describedby` names. `.marks` is `aria-hidden`.
- The picture is one of five elements in the `@switch` at `line-row.html:40`: a
  `lib-product-picture`, a bone while the product loads, or the dashed choose button of a line
  with no product. Each carries the class `picture` and is a direct child of the row's grid
  (`.row.facts-row > .picture`, `line-row.scss:575`). A picture with a photo is a button that
  opens the photo large (`product-picture.ts`).
- The line sheet says the status in words (`line-detail-sheet.html:247`), so a sighted reader
  who does not know a glyph finds the words one tap away.
- `token-hygiene.spec.ts` and `contrast.spec.ts` in `libs/velista/ui` refuse a literal colour
  or size in a component stylesheet.

### Target state

Draw what `mocks/row-marks/Photo.dc.html` draws. Where this text and the board disagree, the
text wins.

1. **Line 1 is the label and the brand.** The star and "+N" stay in the brand's room, as today.
   `.marks` is gone from the default branch. The label keeps its rule: it gives way first, and
   now only to the brand.
2. **The picture gets a slot.** One positioned wrapper takes the grid area `picture` and holds
   the picture and the discs. The five picture elements move inside it unchanged.
3. **A disc is 22 px** (`--app-avatar-sm`), round, on the raised surface with a subtle hairline,
   and overhangs the picture's corner by about 5 px as on the board. Use the nearest spacing
   token for the overhang. If the list clips a disc at the start edge of the page, keep the
   discs inside the picture instead.
4. **The status disc sits at the bottom end corner.** It draws the first status that applies,
   as the word did. It carries `data-status` and the class `status-<status>`, so the specs that
   find the mark by them still do.

   | Status         | Glyph                                                                   | Colour role                 |
   | -------------- | ----------------------------------------------------------------------- | --------------------------- |
   | `notAvailable` | `SlashCircleIcon`                                                       | `--app-status-danger-fg`    |
   | `bought`       | `CheckIcon`                                                             | `--app-status-success-fg`   |
   | `claimed`      | the initial of `claimedBy`, or `PersonIcon` when the name is not known  | `--app-status-info-fg`      |
   | `awaiting`     | `ClockIcon`                                                             | `--app-status-attention-fg` |
   | `rejected`     | `CloseIcon`                                                             | `--app-status-attention-fg` |

   The colours are the ones the words have today (`line-row.scss:368` to `383`). The initial is
   taken by code point and upper cased, as `editorInitial` does (`line-row.ts:591`).

5. **The comment disc sits at the bottom start corner**: the comment glyph and the count, in
   the muted text role. It is as wide as its count needs and never narrower than a disc. It is
   drawn only for a count above 0.
6. **The editor disc sits at the top end corner**: the initial on the attention fill, as
   `.editor-avatar` is today, with a ring of the page ground so it reads over a photo.
7. **The discs are decoration over a control.** They are `aria-hidden` and take no pointer
   events, so a press on a disc reaches the picture under it: the photo still opens large and
   the choose button still chooses. The visually hidden status words and `aria-describedby`
   stay as they are. The accessible name of the row does not change.
8. **Every kind of picture carries them**: a photo, the product icon, the bone of a loading
   product and the dashed choose button.
9. **The row is 99 px in every state.** No status, comment or editor changes its height.
10. **The compact view does not change**: its status word at the end of line 2, its editor
    label and its comment count stay where they are.

### Scope

- `libs/velista/ui/src/lib/list/line-row.html`, `.scss`, `.ts` and `.spec.ts`.
- `libs/velista/feature-lists/src/lib/list-page/list-page.spec.ts` where it finds
  `.comment-count` (line 1016) or a status mark in the default view.
- `apps/velista/plans/mocks/README.md`: add the row for `row-marks/` (see Constraints).
- Not in scope: the compact view, the due row, the basket row, the line sheet, the models, the
  translations and the tokens. No new string and no new token are needed.

### Constraints

- **Open pull requests touch the same files.** [#1247](https://github.com/IchirokuXVI/nx-portfolio/pull/1247)
  (velista `0227`, which contains #1246, velista `0228`, and #1245, backend `0299`) changes
  `line-row.html`, `line-row.ts`, `line-row.spec.ts` and `list-page.spec.ts`. In the template
  and the class its hunks are the failure notice under the row and one import, away from the
  default branch and the picture. The two spec files are the likely place for a conflict.
  - If #1246 and #1247 are merged when you start, branch from `dev`.
  - If they are still open, branch from `feat/velista-0227-line-unit-shopper-picks` and say so
    in the pull request. Open it against `dev` only after they merge, because a stacked pull
    request gets no checks.
- [#1243](https://github.com/IchirokuXVI/nx-portfolio/pull/1243) (velista `0226`) changes
  `_semantic.scss` and `token-hygiene.spec.ts`. Add no token, and the two do not meet.
- The pull requests of the line category series (#1239 to #1243) each add a row to
  `mocks/README.md`. Add the `row-marks/` row in the build, after they merge, or rebase over
  them. The plans pull request does not touch that file for this reason.
- A velista icon comes from `libs/velista/ui/src/lib/icons/icons.ts`. All five glyphs exist
  there. Inline no SVG.
- No literal colour and no literal size in the stylesheet. Size the glyph of a disc with an
  existing text or icon token.
- Do not use `@angular/core/rxjs-interop`. New state is a `computed`.

### Action boundaries

- Do not change `lineStatuses`, `LINE_STATUS_ORDER` or `LineRowVm`.
- Do not remove the rules of the compact row that share a class name with the old marks
  (`.status`, `.comment-count`, `.editor-avatar`). Check each one before you delete a rule.
- Do not start a Luna slot for this. Point a front end slot at a backend that already listens,
  or use the page specs.

### Progress evidence

- `npx nx test velista/ui --testFile=libs/velista/ui/src/lib/list/line-row.spec.ts` and the
  list page spec pass, with the specs of section 1 added.
- `npx nx lint velista/ui` and `npx nx build velista` pass.
- One screenshot of a list in the default view, Day and Night, at 360 px wide, with a row of
  each status, a row with comments and a row somebody edits.

## 1. Verification

Specs in `line-row.spec.ts`, default view:

1. A row with `notAvailable`, three comments and an editor draws no `.marks` in line 1, and the
   label and the brand are the only children of line 1 that hold text.
2. Each of the five statuses draws one status disc with its `status-<status>` class. A row with
   two statuses draws the first in `LINE_STATUS_ORDER`.
3. A claimed row draws the initial of `claimedBy`. With `claimedBy` null it draws the person
   glyph.
4. The comment disc shows the count and is absent at 0 and at `undefined`.
5. The editor disc shows the initial and is absent with no editor.
6. Each kind of picture (`shown`, `loading`, `none` with and without `canChoose`, `unread`)
   carries the discs.
7. The discs are `aria-hidden`, and `aria-describedby` still names the span with every status
   word.
8. A click on the status disc of a row with a photo does not open the line. This is the press
   reaching the zoom button, which stops it.
9. The compact view still draws its status word on line 2 and no disc.

In a browser, through a front end slot: the name of a long line is cut only by the brand, a
press on a disc over a photo opens the photo, a press on a disc over the dashed square opens
the catalog, and no disc is clipped at the edge of the page or under the hairline of the row
above. Check Day and Night, 360 and 390 px, and larger text.

## 2. Decisions

- **D1. The marks leave line 1** (the owner, 2026-12-22). Line 1 is the name and the brand.
- **D2. They go on the photo, with no words** (the owner, 2026-12-22, alternative D). A line
  under the facts (A), under the name (B) and above the name (C) were drawn and not chosen.
  The row keeps one height.
- **D3. The star and "+N" stay beside the brand** (the owner, 2026-12-22).
- **D4. The default view only** (the owner, 2026-12-22).
- **D5. One status disc, the first that applies**, as the row drew one word. This plan's
  reading of velista `0145` section 4, not a new ruling.
- **D6. The words stay for a screen reader and in the line sheet.** Nothing is added for a
  sighted reader on the row.

## 3. Questions for the owner

The board drew three of the five statuses. The builder uses the defaults below unless the
owner says otherwise.

1. **Waiting for approval**: a clock, in the attention colour. The row also keeps its violet
   edge and, for a person who decides, its two buttons. The basket uses a clock for "Not
   today", which is a different page and a different meaning.
2. **Turned down**: a cross, in the attention colour. The row also keeps its sunken ground and
   its Restore button.
3. **Somebody is buying this, name not known**: the person glyph.
4. **The compact view** has the same kind of squeeze on line 2: the status word is never cut,
   so the product name and the brand with the size give way to it. It is left as it is.
