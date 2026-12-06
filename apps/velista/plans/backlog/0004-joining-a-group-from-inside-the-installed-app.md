# 0004 (backlog) joining a group from inside the installed app

> **Status: backlog. Not scheduled for development.**
> Plans in `plans/backlog/` are designed and agreed but are not part of the build order, and
> nothing in them has been built. They carry their own numbering starting at `0001`, separate
> from the sequence in `plans/`. When one is picked up it moves into `plans/` and takes the next
> free number there, so parking a design never burns a number in the build sequence.

> Raised on 2026-12-06, while velista `0216` removed the join code. The owner: it needs
> fixing, it does not need immediate action, and where the control goes is not decided.

## The problem

Since velista `0216` a group is joined only by opening an invite link. On an iPhone an
installed web app does not receive links: a tap on `velista.app/join/...` opens Safari.
Safari has its own storage, so the person is nobody there. They join as a new guest in
Safari, and the app on their home screen, where their account is, shows no new group.

Before `0216` the same person opened the installed app and typed the eight character code.
That way is gone.

Android is not affected. The Play Store app receives the links through App Links (velista
`0167`), and an installed web app on Android opens links in its scope.

## What a fix has to do

- Let a signed in person inside the app give it a link, and land on the page of velista
  `0216` for that link, inside the app.
- Take what a person can get from a chat on an iPhone: a pasted address. A field that
  accepts a pasted link and reads the token out of it is enough. The clipboard button of the
  old code sheet is the pattern.
- Possibly scan the code of velista `0215` with the camera, from inside the app.

## What is not decided

- Where the control goes: the home page lost "Join group" in `0216`, and the front door lost
  "Join with a code".
- Whether a camera scanner is worth its permission prompt.
- Whether Safari's page should say, when it sees an iPhone, that the installed app will not
  show this group.
