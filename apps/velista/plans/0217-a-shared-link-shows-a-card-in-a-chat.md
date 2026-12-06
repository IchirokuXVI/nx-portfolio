> **PR:** [#1172](https://github.com/IchirokuXVI/nx-portfolio/pull/1172)

# 0217: a shared link shows a card in a chat

> Decided on 2026-12-06. An invite link pasted into WhatsApp or another chat shows as a bare
> address, because the document velista serves has a title of one word and no description.
> The owner wants the link to say what it is.
>
> Chat apps read the document and run no script, so the card comes from tags that are in the
> served HTML. velista has no server rendering and needs none for this: the tags are fixed
> text. The card does not name the group. Naming it needs the backend to render the page,
> and it sends the group's name to every service that fetches the link.
>
> Independent of every other plan of the series. It is worth the most once velista `0216` is
> merged.
>
> Code anchors, on `main` at `e8394c618`: `apps/velista/src/index.html:5` (`<title>velista</title>`,
> no other metadata); `apps/velista/src/nginx.conf:53` to `:59` (the `sub_filter` lines that
> rewrite `<base>` and the manifest link of the built document) and `:140` to `:142` (the
> fall back to `index.html`); `libs/velista/ui/src/lib/app-locales.ts:20`
> (`APP_DEFAULT_LOCALE = 'en'`); the manifest and its icons.

## Brief for the agent

### Objective

Give every velista address a card for chat apps, and give `/join/` addresses one that says
it is an invitation.

### Context

- nginx already rewrites two literals of the built `index.html` with `sub_filter`. A third
  rewrite for the card is the same mechanism.
- velista is served on its own origin and, in the clusters, under `/velista` of the
  portfolio. Both serve the same document.
- A share link has no locale segment, and a chat app sends no language. The card is in one
  language.

### Target state

1. **Every address.** `index.html` carries a description, `og:title`, `og:description`,
   `og:type`, `og:site_name`, `og:image` and `twitter:card`. The text says in one short
   sentence what the app is: shared shopping lists for the people you shop with.
2. **An invitation.** For a path that starts with `/join/`, on both mounts, nginx serves the
   same document with the title and the description of an invitation: "You are invited to a
   group on Velista" and "Open the link to join and share its shopping lists."
3. **The picture** is an existing icon of the app at 512 px or more, addressed absolutely
   with the scheme and host of the request, so staging and production each point at
   themselves.
4. **One language**, English, the default locale of the app. The owner can change the four
   strings in one place.
5. The service worker and the app shell are unchanged: the tags are inert to the app.

### Scope

- `apps/velista/src/index.html` and `apps/velista/src/nginx.conf`.
- Do NOT add a server, a prerender step or a per group document.
- Do NOT add the group's name, the inviter's name or the token to any tag.

### Constraints

- The literals that `sub_filter` matches are the spelling of the BUILT `index.html`. Read the
  built file, as the comment above the existing lines says.
- `sub_filter_once` and the existing two rewrites keep working.
- Rule N1 holds: the product name is in the document's text, never in a file name or a token.

### Action boundaries

- If `sub_filter` cannot vary by path in this configuration without a second document, serve
  the invitation text on every address and report it. The card is still correct.

### Progress evidence

`npx nx build velista`; the image built and run locally; `curl` of `/`, `/join/x` and
`/velista/join/x` showing the tags in the PR body; after the staging deploy, a link pasted
into a chat showing the card.

## 1. Acceptance criteria

- A link to the app shows a title, a sentence and a picture in a chat.
- A join link says it is an invitation.
- No group's name leaves the app through a preview.

## Not in this plan

- A card in Spanish, or one per language.
- A card for the basket's `s/` links. It can follow with one more path.
