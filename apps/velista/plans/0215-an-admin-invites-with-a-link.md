> **PR:** [#1179](https://github.com/IchirokuXVI/nx-portfolio/pull/1179)

# 0215: an admin invites with a link

> Decided on 2026-12-06, over six rounds of the mock
> `apps/velista/plans/mocks/invite-links/` (frames 1 to 12), published at
> https://claude.ai/artifact/MGKmWreqUkiTdTPCDkMQEF. A group is shared today through a card
> that shows its eight character code, with "Make a new join code" in the group settings.
> The owner replaces both with one sheet: it opens with a link ready to send, holds the
> link's options, a code to scan and the history of every link of the group.
>
> Needs backend `0287` (the links and their routes) and reads what backend `0288` writes (who
> joined). velista `0216` is the page the link opens. Backend `0289` removes the code after
> both are merged.
>
> Code anchors, on `main` at `e8394c618`: `libs/velista/ui/src/lib/entry/invite-card.ts`,
> `.html`, `.scss`; `libs/velista/feature-zones/src/lib/group-page/group-page.html:136` to
> `:146` and `group-page.ts:250` to `:259` (`showInvite`: staff only), `:267`, `:342` to `:352`,
> `:523` to `:572` (`copyCode`, `shareCode`);
> `libs/velista/feature-home/src/lib/home-page/home-page.html:118` to `:131` and
> `home-page.ts:517` to `:568` (the card after a group is created);
> `libs/velista/feature-zones/src/lib/group-settings-sheet/group-settings-sheet.html:5` to
> `:15` and `:77` to `:84` (regenerate and its confirm), `.ts:117` to `:123`;
> `libs/velista/feature-shell/src/lib/routes.ts:1101` to `:1110` (the settings sheet route)
> and `zone-guards.ts:160` to `:182` (`zoneStaffGuard`);
> `libs/velista/feature-shopping-lists/src/lib/share-sheet/` (the nearest sheet: a link, its
> copy, its end, a revoke pane); `libs/velista/platform/src/lib/share-url.ts:29` to `:38` and
> `share-target.ts`; `libs/velista/ui/src/lib/zone/confirm-sheet.ts`;
> `libs/velista/ui/src/lib/account/account-switch.ts`;
> `libs/velista/data-access/src/lib/zones/zone-store.ts:440` to `:450`, `:538` to `:556`,
> `:1013` to `:1021`.

## Brief for the agent

### Objective

Build the invite sheet of a group: a link ready on open, its options, a code to scan and the
invite history, and remove the invite card and "Make a new join code".

### Context

- Only staff (owner and admins) invite. `zoneStaffGuard` already guards the settings sheet.
- The server keeps one link per admin and group as "current". Opening the sheet calls
  `PUT /v1/zones/:id/invite-links/current`, which creates one when the admin has none that
  works. A share has to fire inside the press, so the link must exist before the press.
- The copy is for people not at home with apps. The mock holds the English text of every
  frame. Follow it word for word and write the Spanish to the same sense.
- Load the `design-taste-frontend` and `antislop` skills before the styles. "Angular
  conventions" in `CLAUDE.md` is what `nx-portfolio-angular-developer` means.

### Target state

1. **The route.** `zones/:zoneId/sheet/invite`, declared with `sheet()`, guarded by
   `zoneStaffGuard`. The code to scan and the history are `sheet/invite/qr` and
   `sheet/invite/history`. Back from either returns to the link; closing closes the sheet
   whole. Each of the three loads on its own address.
2. **The way in.** The group page draws an "Invite people" action for staff where the invite
   card is today. The home page, right after a group is created, draws the same action for
   that group in place of the card. Neither is in the mock: draw each as the smallest change
   to what is there (one row or one button, the style of its neighbours, no tinted
   container).
3. **The link pane** (frames 1 to 5), top to bottom:
   - The title "Invite to {group}", then "Invite history" as a small text action, then the
     icon that opens the code to scan. A long title wraps; the two controls keep their place.
   - One sentence that says what the link does: joins at once, or asks first.
   - The link in a field with a copy icon, as the basket share sheet draws its link.
   - The one solid button, "Send the link", through `SHARE_TARGET`, with copy as the fall
     back where sharing is not available.
   - One line that says until when the link works and for how many people, through `Intl`.
   - "Link options", closed on every open.
   - Close.
4. **The options** (frames 2, 3, 5):
   - "It stops working after": a native `select` with 30 min, 12 hours, 7 days, 30 days,
     Never.
   - "How many people can join with it": a native `select` with No limit, 1, 5, 10, 25. The
     two selects are drawn alike. Each is one line at 360 px wide with enlarged text.
   - "Require manual approval", a switch, with the line "With this option, new members who
     use this link need to be let in by an admin."
   - "Make a new link", with the line "The link above keeps working until it ends or you
     revoke it." It calls `POST /v1/zones/:id/invite-links` and shows the new link.
5. **A change saves at once.** There is no Save. A choice sends `PATCH` for the link on
   screen, the link's address does not change, and the sentence and the line of point 3
   follow. While the request is in flight the options are busy. A refusal puts the old value
   back and says so under the options.
6. **A link that is not the usual one.** With the options closed, a link that is not 7 days,
   no limit and no approval lists what differs under "Link options", in the attention colour
   (`--app-status-attention-fg`): "30 min, 5 people, manual approval". Open, the line is not
   drawn.
7. **The code to scan** (frames 6 and 7). A QR code of the same address, on a white tile in
   Day and in Night. Above it: "From another phone, scan this with the camera or a scanner
   app to join the group." and, for a link with approval, "You approve each person once they
   ask to join." Under it, the line of point 3. Nothing saves or shares the picture.
8. **The history** (frames 8 to 11):
   - Two headings, "Links that work ({n})" and "Links that ended ({n})". The second is a
     button that folds its rows and starts folded. The headings are smaller, bolder and in
     the secondary colour, so they do not read as rows. No band or rule separates them
     beyond the space above the second.
   - A row is a link: "Made 4 December", or "Made today, 18:40" when that day is today. Its
     second line is "{n} joined", with ", {n} waiting" when somebody waits, "Nobody has
     joined yet" for none, and "{n} of {max} joined" for a link with a limit.
   - A working link shows its end in green: "Until 13 Dec", no year, no hour. A link that
     ends today shows the hour, "Until 19:10". A link with no end shows "No end date".
   - An ended link shows "Ended 19 Nov", "Revoked" or "Used up" in the muted colour.
   - A press opens the row in place. It shows "Made by {name}" ("Made by you" for the
     reader), then each person: the day and time they joined, or "Waiting for approval" in
     the attention colour, or "Rejected", or "Kicked", the last two with no date. `BANNED`
     reads "Banned" and `LEFT` reads "Left".
   - A working link's open row ends with "Revoke this link". Nothing in the history edits a
     link.
   - With no working link: "No link is working right now. Go back to get a new one."
9. **Revoke** (frame 12) is a `lib-confirm-sheet`: "Revoke this link?", "Nobody else can join
   with it." and who stays, "Revoke the link", "Keep it". After a revoke of the link that the
   link pane holds, going back gets the current link again, which makes a new one.
10. **Live.** `zone.inviteLinksChanged` makes an open sheet read its link and the history
    again.
11. **Gone:** `InviteCard` and its keys, `copyCode`, `shareCode`, `codeIsNew`,
    `ZoneStore.regenerateJoinCode`, `lastCodeChange`, the regenerate button of the group
    settings with its confirm, and `joinCode` on `GroupHeaderVm`. The `Zone` model keeps
    reading `joinCode` as optional until backend `0289`.

### Scope

- A new feature folder beside `group-settings-sheet` in `libs/velista/feature-zones`; the
  presentational parts in `libs/velista/ui`; an invite link service (interface, token, API
  class, memory fake), its store and its mapper in `libs/velista/data-access`; the route in
  `libs/velista/feature-shell`; the keys in `libs/velista/ui/assets/i18n`.
- A QR icon and any other new glyph go in `libs/velista/ui/src/lib/icons/icons.ts`.
- One new dependency draws the code: a small QR encoder with no dependencies of its own
  (`qrcode-generator` or its equal). The component renders it as SVG. It is loaded with the
  sheet, not with the app.
- Do NOT touch the join page, the front door or the join code sheet. velista `0216` owns them.

### Constraints

- Rules T1 to T3, the token hygiene and contrast specs, `100svh`, `Intl` for every date.
- Wire data is mapped from `unknown` (rule D4). A state or an outcome this build does not
  know is dropped, not shown raw.
- The sheet rules of `CLAUDE.md`: `sheet()` and `sheetSegments()`, and a back control that
  names its fallback.
- The token is never written to a log, an error report or `localStorage`.
- No dashes as punctuation in comments or copy.

### Action boundaries

- If the way in on the group page or the home page needs more than one row or one button,
  stop and show the owner a drawing first.
- If no select control exists in `libs/velista/ui`, add one thin component over the native
  element. Do not build a custom list.

### Progress evidence

The specs of section 1; `npx nx affected -t lint test`; `npx nx build velista`; screenshots
on a slot at 390 by 844 and 360 by 800 with enlarged text, Day and Night, of frames 1 to 12;
and a scan of the code with a real phone camera.

## 1. Specs

1. Opening the sheet asks for the current link once and draws it with the options closed.
2. Each option sends one `PATCH`, keeps the address, and updates the sentence and the line.
   A refusal restores the value.
3. The line under "Link options" appears only when closed and only for a link that differs
   from the usual one, and names only what differs.
4. "Make a new link" shows a link with another address.
5. The code encodes exactly the address that "Send the link" shares.
6. The history folds ended links, opens a row in place, draws each outcome, and draws
   "Revoke this link" only on a working link.
7. A link made today reads with its hour, and a link that ends today reads with its hour.
8. A revoke of the current link, then back, draws a new link.
9. A member who is not staff cannot reach any of the three addresses.
10. The memory fake and the API class pass one shared contract spec.

## 2. Acceptance criteria

- An admin opens the sheet and can send a working link with one press.
- The group page and the group settings show no code.
- Every frame of the mock from 1 to 12 exists in the app.

## Not in this plan

- Revoking every link of one admin at once.
- Saving or printing the code.
- Night artboards. Every colour here is already proven on Night; only the white tile is new.
