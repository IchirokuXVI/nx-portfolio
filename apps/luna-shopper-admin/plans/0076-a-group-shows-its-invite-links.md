> **PR:** [#1177](https://github.com/IchirokuXVI/nx-portfolio/pull/1177)

# 0076 A group shows its invite links

> Decided on 2026-12-06. The group record of the back office shows the join code and has the
> action "regenerate join code". Backend `0287` replaces the code with invite links, and
> backend `0289` removes the code and the operator's regenerate route. This plan puts the
> links on the group record, read only, with one action: revoke.
>
> **Needs backend plan `0287` merged first**: the wire types carry no invite link before it.
> It must be merged before backend `0289`, which stops the build of this app otherwise.
>
> Anchors read on `main` at `e8394c618`. `libs/luna-shopper-admin/feature-people/src/lib/zones.ts:51`
> (the comment on the code), `:113` to `:115` (the `joinCode` field), `:285` (the record
> section that lists it) and `:329` to `:330` (the action `regenerate-join-code`);
> `libs/luna-shopper-admin/data-access/src/lib/directory/directory-service.ts:107`
> (`regenerateJoinCode`), `directory-api.ts`, `directory-memory.ts`;
> `libs/luna-shopper-admin/feature-people/src/lib/people-seed.ts:154` and `:201`,
> `shoppers.testing.ts:86` to `:87`; the specs `actions-declared-once.spec.ts`,
> `people-descriptors.spec.ts` and `people-screens.spec.ts`.
>
> Prerequisite reading: backend `0287` (points 10 and 12 of its target state), admin plan
> `0004` section 2 (the wire types are the view models here), and the "Angular conventions"
> section of `CLAUDE.md`. The admin design canvas (admin plan `0041` onward) decides the look.

## Brief for the agent

### Objective

Replace the join code of the group record with the list of the group's invite links, and
replace "regenerate join code" with "revoke" on a link that works.

### Context

- The group record is a descriptor in `zones.ts`. Fields, record sections and actions are
  declared there, and three specs hold the declarations together.
- The operator routes of backend `0287` are `GET /v1/admin/zones/:id/invite-links` and
  `POST /v1/admin/zones/:id/invite-links/:linkId/revoke`. The revoke is audited.
- The types come from the OpenAPI document. Regenerate them; write none by hand.

### Target state

1. The group record has a section "Invite links" in place of the join code field. It lists
   the working links first, then the ended ones that somebody used: when each was made and
   by whom, its end, its limit and how many used it, whether it asks for approval, and its
   state.
2. A link opens to its people: the name, and joined with its time, waiting, rejected, kicked,
   banned or left.
3. A working link has the action "Revoke", with the confirmation the other operator actions
   of this record use. After it the list is read again.
4. The token is shown for a working link, as the code was shown, so an operator can tell a
   person which link they hold.
5. `joinCode`, its help text, `regenerateJoinCode`, the action `regenerate-join-code`, their
   keys and their seed values are gone.

### Scope

- `libs/luna-shopper-admin/feature-people`, `libs/luna-shopper-admin/data-access` (the
  directory service, its API class and its memory fake), `libs/luna-shopper-admin/models`
  (the regenerated wire types) and the i18n assets of the app.
- Do NOT add a way to create or edit a link from the back office.

### Constraints

- Every action is declared once (`actions-declared-once.spec.ts`).
- No dashes as punctuation in comments or copy.

### Action boundaries

- If the descriptor contract cannot draw a list inside a record section, use the pattern
  that the members of a group already use on this record. Do not extend the contract here.

### Progress evidence

`npx nx affected -t lint test`, `npx nx build luna-shopper-admin`, and a screenshot of a
group with a working link, an ended link and an open link.

## 1. Acceptance criteria

- An operator sees every link of a group and who came through each.
- An operator can revoke a working link, and the audit shows it.
- The back office names no join code.
