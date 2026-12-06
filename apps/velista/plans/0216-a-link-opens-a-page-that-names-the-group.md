> **PR:** [#1178](https://github.com/IchirokuXVI/nx-portfolio/pull/1178)

# 0216: a link opens a page that names the group

> Decided on 2026-12-06, with the mock `apps/velista/plans/mocks/invite-links/` (frames 13 to
> 18), published at https://claude.ai/artifact/MGKmWreqUkiTdTPCDkMQEF. The page a join link
> opens today shows the eight character code and one "Ask to join". It cannot name the
> group, and every join waits for an approval. With invite links the page names the group
> and the person who invited, joins with one press unless the link asks first, and offers
> Google before a guest account. Typing a code is gone from the whole app.
>
> Needs backend `0288` (the preview and the join with a token). velista `0215` is the sheet
> that makes the link. Backend `0289` removes the code after both are merged.
>
> Code anchors, on `main` at `e8394c618`:
> `libs/velista/feature-entry/src/lib/join-link-page/join-link-page.ts:82` to `:162`, `.html`;
> `libs/velista/feature-shell/src/lib/routes.ts:1892` to `:1902` (`join/:code`), `:257` to
> `:274`, `:778` and `:1940` (`zones/join`, mounted twice);
> `libs/velista/feature-entry/src/lib/join-code-sheet/`;
> `libs/velista/ui/src/lib/entry/join-code-field.*` and `join-code.ts`;
> `libs/velista/models/src/lib/join-code.ts`;
> `libs/velista/ui/src/lib/home/auth-actions.html:18` to `:27`;
> `libs/velista/feature-landing/src/lib/landing-page/landing-page.ts:316` to `:319`;
> `libs/velista/feature-home/src/lib/home-page/home-page.html:103` to `:105` and `:173` to
> `:175`, `home-page.ts:603` to `:607`;
> `libs/velista/data-access/src/lib/zones/zone-store.ts:354` to `:375` and `zone-api.ts:156`
> to `:199`; `libs/velista/feature-auth/src/lib/return-url.ts`, `sign-in-page.ts:104` to
> `:206` and `register-page.ts:92` to `:167` (both read `returnUrl` and pass it on);
> `libs/velista/feature-shopping-lists/src/lib/join-page/join-page.ts:274` to `:282` (a
> public page that sends a person to sign in and gets them back);
> `libs/velista/data-access/src/lib/auth/google-sign-in.ts` (the verifier in
> `sessionStorage`); `libs/landing-v2/ui/assets/i18n/en.json:114` and `es.json`.

## Brief for the agent

### Objective

Rebuild the page of a join link on the invite link preview, with Google first, and remove
every place where a code is typed or shown.

### Context

- The address stays `{origin}{mount}/join/{token}`, with no locale, so the Android App Links
  and the share code of velista `0167` keep working. An old link carries an eight character
  code in the same place and now reads as a dead link.
- **Rule C2.** A guest already has an account. Showing a guest "create an account" strands
  their groups on the old one. A person with any session, a guest included, sees one button.
- Google refuses to sign anybody in inside the browser that some chat apps embed. The link
  is opened from chat apps more than from anywhere else.
- Nothing may join on load. A chat app that opens the link to draw a preview joins nobody,
  and a crafted address must not make a signed in person join a group.
- The mock holds the English text of every frame. Load `design-taste-frontend` and `antislop`
  before the styles.

### Target state

1. **The route** is `join/:token`. The page reads the preview of backend `0288` and draws one
   of the states below. While it reads, it says so. A network failure offers a retry.
2. **Nobody signed in** (frames 13 and 14). The title "{name} invited you to {group}" and one
   sentence: "Join and you will see the group and its lists right away.", or for a link with
   approval "Ask to join, and whoever runs the group lets you in. You will see its lists once
   they do."
   - The solid button is "Sign in with Google and join {group}" ("and ask to join" for a
     link with approval), with the terms line of velista `0173` under it.
   - "More ways to join" opens two buttons in place: "Join {group} as a guest" and "Sign in
     with email". The guest notice of velista `0173` is under them. There is no "Create an
     account": the sign in page already leads to register.
3. **Somebody signed in** (frame 15), a guest included: "You are signed in as {name}.", one
   solid button, "Join {group}" or "Ask to join", and "Not now".
4. **Inside an embedded browser** of a chat app, with nobody signed in, the guest button is
   the solid one and Google moves under "More ways to join". The check reads the browser's
   name for the known apps (Instagram, Facebook, Line, WeChat and their like), lives in
   `libs/velista/platform`, and is never true inside the native shell of velista `0166`.
5. **The join survives signing in.** A press on Google or on "Sign in with email" records the
   token of this page in `sessionStorage` with the time, then starts the existing flow with
   `returnUrl` set to this page. On load, with a session, the page joins without a second
   press only if that record names this token and is less than 30 minutes old. It clears the
   record first. The address carries nothing that says "join now". A reload of the sign in
   or the register page keeps `returnUrl`, as both pages already do, so the person still
   lands here and still joins.
6. **After the join.** A person who is in goes to the group's page. A person who waits
   because the link asks first goes home, where the notice of today says they asked.
7. **Removed or rejected before** (frames 16 and 17). When the answer says the person waits
   because they were kicked or rejected, the page stays and shows the warning mark in the
   danger colour, "You asked to join {group}", and "You were removed from this group before,
   so an admin has to let you in first. You will see the group once they do." or "You were
   rejected from this group before, so an admin has to let you in first. ...". One button:
   "Understood, go to Velista". This page is shown only when the link itself asks for no
   approval. With a session, the preview already knows, and the button reads "Ask to join"
   before the press.
8. **Already there.** A member sees "You are already in {group}" and "Open {group}". A person
   who waits sees that they already asked and a way home. A banned person sees the refusal
   of today and a way home.
9. **A dead link** (frame 18): "This link no longer works" and "Ask for a new link to join
   the group. Set sail in search of the link, for the list needs to be filled!" In Spanish:
   "Pide un enlace nuevo para unirte al grupo. ¡Leva anclas y sal en su busca, que la lista
   no se llena sola!" One button, "Go to Velista". Every dead link reads the same.
10. **Installing.** The "Install and join" of velista `0033` stays on the states with one
    solid button (frame 15, and the guest button when it is the solid one), under the rule
    it has today. It is not offered beside the Google button.
11. **Gone:** `JoinCodeSheet`, both `zones/join` routes, `lib-join-code-field`,
    `normalizeJoinCode`, `isCompleteJoinCode`, the models' `join-code.ts`, the code card of
    the link page, "Join with a code" on the front door and on the empty home page, and
    "Join group" in the home page header. Their keys go, and `home.empty.body` no longer
    mentions a code. `ZoneStore.joinZone` and `ZoneServiceI.joinZone` take a token and send
    `inviteToken`.
12. **The portfolio page.** The sentence of `landingV2.detail.velista.sections.permissions.deep.p2`
    that says people join with a code says, in both languages, that people join with a link
    an admin can end at any time.

### Scope

- `libs/velista/feature-entry`, `feature-landing`, `feature-home`, `feature-shell` (routes
  and `routes.spec.ts`), `ui`, `models`, `data-access`, `platform`, the i18n assets, and the
  two i18n files of `libs/landing-v2/ui`.
- Reuse the sign in page, the register page and the Google flow as they are. Do NOT copy a
  form into the join page.
- Do NOT touch the invite sheet of velista `0215` or the basket's `s/:secret` page.

### Constraints

- Rule C2, rule D4, rules T1 to T3, `100svh`, the page and sheet back rules of `CLAUDE.md`.
- `returnUrl` passes `safeReturnUrl` as today. The token is in the path of the return
  address only, never in a second parameter.
- No dashes as punctuation in comments or copy.

### Action boundaries

- If the Google flow cannot come back to `returnUrl` on the web or in the native shell
  without a change to the gateway, stop and report what it needs.
- If removing "Join group" from the home header leaves an empty row or an orphan rule, fix
  the layout in this plan.

### Progress evidence

The specs of section 1; `npx nx affected -t lint test`; `npx nx build velista`; a walk on a
slot, recorded in the PR: a guest joins, a Google sign in joins, an email sign in joins after
a reload of the sign in page, a register reached from sign in joins, a kicked person and a
rejected person wait, a dead link, an old link with a code; screenshots of frames 13 to 18 at
390 by 844 and 360 by 800, Day and Night.

## 1. Specs

1. The page names the group and the inviter from the preview, and draws the dead link for a
   404, an eight character code included.
2. With no session it draws Google first and the two other ways folded. With a guest session
   it draws one button and never a way to another account.
3. In an embedded browser the guest button is the solid one. In the native shell the check is
   false.
4. A press on Google records the token and sets `returnUrl` to the page. A load with a
   session and a matching record joins once and clears the record. A load with no record, an
   old record or another token waits for a press.
5. A join that puts the person in goes to the group. A join that waits for the link's
   approval goes home.
6. `waitReason` `KICKED` and `REJECTED` each draw their sentence and the one button.
7. A member, a person who waits and a banned person each see their own state.
8. No route, key, component or model of the code is left, and `routes.spec.ts` passes.
9. The front door and the home page draw no way to type a code.

## 2. Acceptance criteria

- A person taps a link, reads which group it is and who invited them, and is in after one
  press, with or without an account.
- Nothing in velista mentions or accepts a join code.

## Not in this plan

- A way to join from inside the installed app with no link to tap, which an iPhone needs
  because it opens links in Safari. velista backlog `0004`.
- The card a chat app draws for the link. velista `0217`.
