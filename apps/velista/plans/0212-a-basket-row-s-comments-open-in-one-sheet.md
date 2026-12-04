> **PR:** [#1152](https://github.com/IchirokuXVI/nx-portfolio/pull/1152)

# 0212: a basket row's comments open in one sheet

> Decided on 2026-12-02 for velista `0211`. The default basket row has a comments part in its
> bar. A row can be asked for by several lists, and each list has its own line with its own
> comments. The owner's decision: **the comments part opens one sheet for the row**, with
> all the comments of its lines together, grouped by list. The sheet can also add a comment,
> but the person must choose a list first. With one list it is chosen already; with several,
> Send is off until one is chosen. This replaces the choice of lists that `0211` first
> proposed, and answers its question O1.
>
> **Which lists (the owner's rule).** A person who can read a list's comments on the zone list
> reads them here too: reading needs `READ` on the list, writing a comment needs `WRITE` or
> `DECIDE`. The basket names the lists the person writes in `lists`, and backend `0281` names
> the lists they only read in `commentLists`. Every other list of the row is one quiet line.
>
> `CommentsSheet` (`libs/velista/feature-lists`) cannot do this. It shows one line, and it
> reads its zone and list from the route (`zoneIdOf`, `listIdOf`), which the basket's routes
> do not have. This plan adds a new sheet beside it and reuses the ui parts it uses.
>
> **The mock**: the `RowComments*` boards of `apps/velista/plans/mocks/compact-basket-row/`,
> published with the row's boards at https://claude.ai/artifact/B5zmNMPY2s42unE65AZZi5.
>
> Build this plan with `0211` or after it: `0211` owns the basket's model, mapper, store and
> fake, including `commentCount` from backend `0281`, and its comments part opens this sheet.

## Brief for the agent

### Objective

Add `RowCommentsSheet`, a sheet over the basket that shows the comments of every line of one
basket row that the person can read, grouped by list, and lets a person add a comment to the list they choose.
Route it under the basket's sheet routes so that `0211`'s comments part can open it.

### Context

- `CommentsSheet` (`libs/velista/feature-lists/src/lib/comments-sheet/`): one line's
  comments. Read it for how it reads a page (`CommentsService.listComments(lineId,
  { limit: 50 })`), keeps it (`LineStore.recordComments`), adds a comment (`addComment`,
  then the same upsert `comment.added` makes) and sends a voice comment
  (`CommentsService.addVoiceComment`, a pending bubble while it uploads). Do not change it.
- The ui parts, in `libs/velista/ui/src/lib/list/` and already exported from
  `@portfolio/velista/ui`: `lib-comment-row` and `lib-comment-composer`.
- `CommentComposer` today has one send or record button with a native `disabled`
  (`busy() || (!voice() && body().trim() === '')`), and nothing a hint can be tied to. It
  injects `AudioRecorder` optionally.
- Voice, what a sheet provides (as `CommentsSheet` does): `AudioRecorder` and
  `RECORDING_LIMITS` in the component's `providers`, so leaving the sheet releases the
  microphone; `voiceOffered` from `OperatorSettingsStore` (`features.transcription`), passed
  to the composer's `voice` input.
- `lib-line-gone-notice` and `watchLineGone` watch a list's lines store, which the basket
  never loads. They are not used here.
- The comment routes (backend): `GET /v1/lines/:id/comments` needs `READ` on the line's list
  and answers one page, newest first, with a cursor. `POST /v1/lines/:id/comments` needs
  `WRITE` or `DECIDE` (backend `0036`, section 4). Both need an account.
- The basket row (backend `0281`): every entry carries `lineId`. A served entry carries
  `listId`, and `lists` names its list with its `zoneId`. An entry the person only reads
  carries `commentListId`, and `commentLists` names its list with `zoneId`, `zoneName` and
  `canComment` (`DECIDE`). Both carry `commentCount`. Any other entry has neither id and a
  null count.
- Realtime: a new comment is `comment.added` in the zone room of the line's list;
  `comment.updated` carries a voice comment's transcript later. The basket page joins no
  zone room. `RealtimeClient.subscribeZone(zoneId)` joins one, refcounted, and returns the
  leave. `RealtimeClient.reconnects` fires on a reconnect (`CommentsSheet` rereads on it).
- Author names: `MemberNames` (`data-access/src/lib/memberships/member-names.ts`),
  `ensure(zoneId)` then `nameOf(zoneId, userId)`, as `CommentsSheet` uses it.
- The basket's sheets: `basketSheetRoutes` in `libs/velista/feature-shell/src/lib/routes.ts`,
  and the sheet rules of CLAUDE.md (`sheet()`, `sheetSegments()`, a fallback on dismiss).

### Target state

1. **The route.** `rows/:rowKey/comments` in `basketSheetRoutes`, through `sheet()`. The
   dismiss fallback is the basket page's URL. `0211`'s comments part navigates here with
   `sheetSegments()`.
2. **A guest first.** Before any group is built or any request is made, the sheet checks
   whether the person is a guest participant. A guest who reaches the URL sees one line,
   "Comments need an account" ("Los comentarios necesitan una cuenta"), and Close. No
   request, no subscription, no link to register (rule C2). `0211` draws the comments part
   off for a guest, so this is only for a typed URL.
3. **What it reads.** One `GET /v1/lines/:id/comments` per **readable** entry of the row (it
   has a `listId` or a `commentListId`), in parallel, `limit` 50 as today. A row covers one to a few lines, and
   the route already checks `READ` per line, so **no backend plan**. Each line keeps its own
   cursor.
4. **Grouped by list.** One group per readable entry: the served ones in the order the row
   names its lists, then the read only ones in the order of `commentLists`. A
   group heading is the list's name with its count ("Weekly shop · 3"). Under it, the line's
   comments drawn as `CommentsSheet` draws them, with `lib-comment-row`; author names come
   from `MemberNames` for the list's zone (`ensure` once per zone of the row). A group with no
   comment says `list.comments.empty` under its heading. With one group the heading is still
   drawn, so the person sees which list they talk to.
5. **Earlier comments.** The comments of a group run oldest to newest, as `CommentsSheet`
   draws them. A group whose last page has a `nextCursor` starts with "Earlier comments"
   ("Comentarios anteriores") above its oldest loaded comment; a press reads that line's next
   page and adds it **above** the loaded ones, keeping the cursor of the new page. The sheet keeps its pages in its own
   state; it does not call `recordComments` with a merged list, because `recordComments`
   replaces the page and records its length as the line's count, and a count from a partial
   read must never lower the row's count. The first page is recorded as `CommentsSheet`
   records it. The sheet opens at the newest comments, as `CommentsSheet` opens. With
   several groups the newest comments are the end of the sheet: the last group, just above
   the composer. The sheet stays at the end while comments arrive, unless the person scrolled
   up. A send can move the view away from the end; item 8 says when.
6. **The other lists of the row.** An entry with neither id gets no group and no request.
   When the row has such entries, one quiet line closes the sheet's body: "{{count}} more
   list on this row. Only its members see its comments here." / "{{count}} lista más en esta
   fila. Solo sus miembros ven aquí sus comentarios." (plural forms in `en` and `es`). It
   names no list and no number of comments.
7. **The title** is `list.comments.title` ("About {{name}}") with the row's name.
8. **Adding a comment.** The footer holds `lib-comment-composer`, and above it a choice of
   list: "Comment on" ("Comentar en") and one radio chip, 44 px tall, per list the person may
   comment on: every served entry (`canWrite`), and every read only entry whose
   `commentLists` item has `canComment` (`DECIDE` without `WRITE`). A list the person only
   reads has a group and no chip.
   - One such list: it is chosen, and the choice is drawn as plain text ("Comment on
     Weekly shop"), not a control. This holds only while no second list was ever offered and
     the one list never went (item 11).
   - Several: none is chosen when the sheet opens, and focus lands on the radiogroup. Send and
     the record button are off, and a quiet hint under the field says "Choose a list first"
     ("Elige primero una lista"). Text typed before a choice stays in the field. Choosing a
     chip turns them on. The choice is kept while the sheet is open.
   - None (the person only reads the row's lists): `list.comments.readOnly` in the
     composer's place, as `CommentsSheet` does. A sheet that drew the composer keeps it while
     the sheet lives, so the words typed and a running recording stay. With no list left the
     composer is blocked, and `list.comments.readOnly` is its hint.
   - A sent comment appears in its list's group at the place `CommentsSheet` puts it. The
     sheet shows it, and that wins over staying at the end. A person at the newest goes to
     the end first, then the comment is brought into view. If it is in the last group, or the
     end is still in view, the sheet keeps following new comments. If it is in an upper group
     and showing it moves the view away from the end, the person is no longer at the end, and
     later comments do not move the view, as after a scroll up. A voice comment shows the
     pending bubble in its group while it uploads.
9. **The composer's ui change** (`libs/velista/ui`, `CommentComposer`): an optional
   `blockedHint` input (a string or null). When it is set, the send and record button is off
   with `aria-disabled="true"` and ignores the press, the hint is drawn under the field in
   the muted text style, and the button's `aria-describedby` names it. The hint sits in a
   polite live region (`role="status"`) that is drawn empty, so a hint that appears while the
   person types is said. A composer that never gets a hint says nothing. The native `disabled`
   for `busy()` and for an empty field without voice stays as it is. With `blockedHint` null
   the composer draws and behaves exactly as today, so `CommentsSheet` and the list page do
   not change.
10. **Live.** While the sheet is open it joins the zone room
    of each readable list (`subscribeZone`, once per zone, left on close). `comment.added` for a line of the row
    lands in its group through the same upsert the line store uses; `comment.updated` puts a
    transcript on its comment. On `reconnects` the sheet reads each group's first page again
    and keeps the earlier pages it loaded. The row's count on the basket stays the last
    basket read's (`0211`).
11. **A line that goes.** The sheet watches the basket row's entries, not a list. When a
    readable entry leaves the row while the sheet is open (its line left the list or was
    deleted, so a basket read or patch no longer names it), its group's comments are replaced
    by an inline message, "This list no longer asks for it" ("Esta lista ya no lo pide"). If
    it was the chosen list, the choice is cleared and Send is off again with the hint. No
    other list is chosen in its place. When one list is left, it is drawn as a chip the person
    presses. The sheet also stops choosing by itself once the list it chose by itself went: a
    list that comes later is a chip too. A row that once offered two lists never chooses by
    itself again. A recording stopped while nothing is chosen is kept with the hint's reason,
    and Send again sends it after a chip press. Focus moves only when the chip that went held
    it. When the row itself leaves the basket, the sheet closes to its fallback.
12. **Accessible names.** The groups are a list of sections, each named by its heading. The
    chips are a `radiogroup` named "Comment on". The hint is tied to the off button with
    `aria-describedby` (item 9).

### Scope

- `feature-shopping-lists` (the new sheet and its spec), `feature-shell` (the route),
  `libs/velista/ui` (`CommentComposer`'s `blockedHint` and its spec), and the i18n files.
- Do not change `CommentsSheet`, the line store's methods, or the comment routes.

### Constraints

- Angular conventions of CLAUDE.md: standalone, `OnPush`, signals.
- The sheet rules of CLAUDE.md.
- Rule T1 and the contrast spec: colours only through tokens.
- No dashes as punctuation in copy or comments.

### Action boundaries

- Stop and ask if backend `0281` is not on `dev` and the owner has not said to build against
  a fake.
- Stop and ask if `CommentComposer` cannot take `blockedHint` without changing what it does
  with the input unset.

### Progress evidence

Specs:
- a row of one served list draws one group and a chosen list;
- a row of two served lists draws two groups, no list chosen, focus on the radiogroup, Send
  off with the hint tied by `aria-describedby`, a press that sends nothing, and Send on after
  a choice;
- text typed before a choice stays, and is sent to the chosen line;
- an entry the person only reads gets a group with its list's name and no chip; with
  `canComment` it gets a chip too; a row of read only lists shows the read only note;
- an entry with neither id gets no group, no request and the quiet line;
- "Earlier comments" reads that line's next page only, adds it above, and leaves the row's count
  as it was;
- `comment.added` for a row's line lands in its group; the zones are joined while open and
  left on close; a reconnect reads the first pages again;
- a readable entry leaving the row draws the inline message and clears the choice;
- a guest sees the account line, and no request or subscription is made;
- `CommentComposer` with `blockedHint` null renders as today.

`npx nx affected -t lint test`; `npx nx build velista`; a walk on a slot with a row asked for
by two lists.

## 1. The mock's boards

- `RowComments.dc.html`: two lists, nothing chosen, Send off with the hint. English, Day.
- `RowCommentsChosen.dc.html`: the same with Office chosen, and one list the person cannot
  read (the quiet line).
- `RowCommentsTyped.dc.html`: two lists, text typed and nothing chosen: Send stays off.
- `RowCommentsEarlier.dc.html`: a group with "Earlier comments", and a group with no comment.
- `RowCommentsGone.dc.html`: a group whose line went, with the inline message.
- `RowCommentsEsNight.dc.html`: one list, Spanish, Night, over the default rows.

The comments, their authors and the lists are sample values: the staging guest has no
account, so it cannot read comments.

## Not in this plan

- Unread marks.
- Moving a comment to another list.
- A count on the row that changes live: the row's count is the last basket read's (`0211`).
