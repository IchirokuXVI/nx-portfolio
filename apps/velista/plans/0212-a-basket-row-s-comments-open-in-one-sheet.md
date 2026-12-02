# 0212: a basket row's comments open in one sheet

> Decided on 2026-12-02 for velista `0211`. The default basket row has a comments part in its
> bar. A row can be asked for by several lists, and each list has its own line with its own
> comments. The owner's decision: **the comments part opens one sheet for the row**, with
> all the comments of all its lines together, grouped by list. The sheet can also add a
> comment, but the person must choose a list first. With one list it is chosen already;
> with several, Send is off until one is chosen. This replaces the choice of lists that
> `0211` first proposed, and answers its question O1.
>
> `CommentsSheet` (`libs/velista/feature-lists`) cannot do this. It shows one line, and it
> reads its zone and list from the route (`zoneIdOf`, `listIdOf`), which the basket's
> routes do not have. This plan adds a new sheet beside it and reuses its parts.
>
> **The mock**: the `RowComments*` boards of `apps/velista/plans/mocks/compact-basket-row/`,
> published with the row's boards at https://claude.ai/artifact/B5zmNMPY2s42unE65AZZi5.
>
> Build this plan before `0211`, or with it: `0211`'s comments part opens this sheet.
> Backend `0281` gives the counts and says which lists a person can read; this plan needs
> it.

## Brief for the agent

### Objective

Add `RowCommentsSheet`, a sheet over the basket that shows the comments of every line of one
basket row, grouped by list, and lets a person add a comment to the list they choose. Route
it under the basket's sheet routes so that `0211`'s comments part can open it.

### Context

- `CommentsSheet` (`libs/velista/feature-lists/src/lib/comments-sheet/`): one line's
  comments. Reuse its parts, not the sheet: `lib-comment-row` for each comment,
  `lib-comment-composer` in the footer (text and voice), `list.comments.readOnly` for a
  person who may read and not write, `lib-line-gone-notice` for a line that went while the
  sheet was open, and how it reads a page (`CommentsService.listComments(lineId, { limit: 50
  })`), keeps it (`recordComments` on the lines store) and adds (`addComment`, the voice
  path).
- The comment routes (backend): `GET /v1/lines/:id/comments` needs `READ` on the line's list
  and answers one page, newest first, with a cursor. `POST /v1/lines/:id/comments` needs
  `WRITE` or `DECIDE` (backend `0036`, section 4). Both need an account: a guest has none,
  so a guest never reaches comments.
- The basket row: its entries carry `lineId`, `listId` and, from backend `0281`,
  `commentCount`, which is **null on an entry whose list the person cannot read**. The
  basket read's `lists` name each list. The basket page knows each list's permissions
  through what `0211` already uses for `canWrite`.
- The basket's sheets: `basketSheetRoutes` in `libs/velista/feature-shell/src/lib/routes.ts`,
  and the sheet rules of CLAUDE.md (`sheet()`, `sheetSegments()`, a fallback on dismiss).
- Realtime: comments arrive as `comment.updated` in the zone room of the line's list. Check
  which rooms the basket page joins (velista `0143`, the basket sync).

### Target state

1. **The route.** `rows/:rowKey/comments` in `basketSheetRoutes`, through `sheet()`. The
   dismiss fallback is the basket page's URL. `0211`'s comments part navigates here with
   `sheetSegments()`.
2. **What it reads.** One `GET /v1/lines/:id/comments` per line of the row whose
   `commentCount` is not null, in parallel, `limit` 50 as today. A row covers one to a few
   lines, and the route already checks `READ` per line, so **no backend plan**: a new route
   for many lines would repeat that check for no gain. Each line keeps its own cursor.
3. **Grouped by list.** One group per readable line, in the order the row names its lists.
   A group heading is the list's name with its count ("Weekly shop · 3"). Under it, the
   line's comments drawn as `CommentsSheet` draws them, with `lib-comment-row`. A group
   whose page has a `nextCursor` ends with "Earlier comments", which reads that line's next
   page. A group with no comment says `list.comments.empty` under its heading. With one
   group, the heading is still drawn, so the person sees which list they are talking to.
4. **Lists the person cannot read.** An entry with `commentCount` null gets no group and no
   request. When the row has such entries, one quiet line closes the sheet's body:
   "{{count}} more list on this row. Only its members see its comments." (plural forms in
   `en` and `es`). It names no list and no number of comments. The row already names its
   lists on its second line, so the line tells nothing new, and it explains why the
   row's count can be lower than the person expects.
5. **The title** is `list.comments.title` ("About {{name}}") with the row's name.
6. **Adding a comment.** The footer holds `lib-comment-composer`, and above it a choice of
   list: "Comment on" ("Comentar en") and one radio chip per list the person may comment on
   (`WRITE` or `DECIDE`).
   - One such list: it is chosen, and the choice is drawn as plain text ("Comment on
     Weekly shop"), not a control.
   - Several: none is chosen when the sheet opens. Send and the record button are off
     (`aria-disabled`, not the 50% style), and a quiet hint under the field says "Choose a
     list first" ("Elige primero una lista"). Choosing a chip turns them on. The choice is
     kept while the sheet is open.
   - None: `list.comments.readOnly` in the composer's place, as `CommentsSheet` does.
   - A sent comment appears at the bottom of its list's group, and the sheet scrolls to it.
7. **Live.** A `comment.updated` for a line of the row lands in its group, where the basket
   page's rooms already carry it. If a list's zone room is not joined by the basket page,
   that group refreshes only when the sheet opens; the PR says which case holds.
8. **A line that goes** while the sheet is open (left its list, deleted): its group shows
   `lib-line-gone-notice` in place of its comments. If it was the chosen list, the choice is
   cleared.
9. **A guest** never opens this sheet: `0211` draws the comments part off for a guest. A
   guest who reaches the URL sees one line, "Comments need an account" ("Los comentarios
   necesitan una cuenta"), and Close. There is no link to register (rule C2).
10. **Accessible names.** The groups are a list of sections, each named by its heading. The
    chips are a `radiogroup` named "Comment on". The hint is tied to the off Send button
    with `aria-describedby`.

### Scope

- `feature-shopping-lists` (the new sheet and its spec), `feature-shell` (the route),
  `feature-lists` only to export `lib-comment-row` and `lib-comment-composer` if they are
  not exported yet, `data-access` if the lines store needs a read of several lines'
  comments, and the i18n files.
- Do not change `CommentsSheet` or the comment routes.

### Constraints

- Angular conventions of CLAUDE.md: standalone, `OnPush`, signals.
- The sheet rules of CLAUDE.md.
- Rule T1 and the contrast spec: colours only through tokens.
- No dashes as punctuation in copy or comments.

### Action boundaries

- Stop and ask if backend `0281` is not on `dev` and the owner has not said to build against
  a fake.
- Stop and ask if the comment parts cannot be reused without changing `CommentsSheet`.

### Progress evidence

Specs: a row of one list draws one group and a chosen list; a row of two lists draws two
groups, no list chosen, Send off with the hint, and on after a choice; a sent comment goes
to the chosen line; an entry with a null count gets no group, no request and the quiet line;
"Earlier comments" reads that line's next page only; a person with `READ` only sees the
read only note; a guest sees the account line. `npx nx affected -t lint test`;
`npx nx build velista`; a walk on a slot with a row asked for by two lists.

## 1. The mock's boards

- `RowComments.dc.html`: two lists, nothing chosen, Send off with the hint. English, Day.
- `RowCommentsChosen.dc.html`: the same with Office chosen, and one list the person cannot
  read (the quiet line).
- `RowCommentsEsNight.dc.html`: one list, Spanish, Night.

The comments, their authors and the lists are sample values: the staging guest has no
account, so it cannot read comments.

## Not in this plan

- Unread marks.
- Moving a comment to another list.
- A count on the row that changes live: the row's count is the last basket read's
  (`0211`).
