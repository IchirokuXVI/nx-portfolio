> **PR:** [#1183](https://github.com/IchirokuXVI/nx-portfolio/pull/1183)

# 0289: the join code goes

> Decided on 2026-12-06. With invite links (backend `0287`, `0288`) a group has no more use
> for its eight character code. The owner removes it: only a link joins a group.
>
> Last of the series. It lands after velista `0215` and `0216` and back office `0076` are
> merged, because those stop reading the code. It is a breaking change for clients built
> before them. The owner raises `minClientVersion` in the same release for other reasons, and
> that covers it (2026-12-06).
>
> Code anchors, on `main` at `e8394c618`:
> `apps/luna-shopper-backend/core/src/app/entities/zone.entity.ts:19` to `:21` and
> `core/src/app/db/migrations/1756000100000-InitialCoreSchema.ts:61` to `:75` (`joinCode`,
> `uq_zones_join_code`); `core/src/app/zones/join-code.ts`; `core/src/app/zones/zone.service.ts:61`,
> `:164` to `:167`, `:179` to `:243`, `:372` to `:415`;
> `libs/luna-shopper/contracts/src/lib/messages/zone.messages.ts:55` to `:66` (`ZoneView`) and
> `admin-core.messages.ts:265` to `:270`; `gateway/src/app/zones/zone.controller.ts:248` to
> `:259` and `:329` to `:344`; `gateway/src/app/admin/admin-core.controller.ts:187` to `:199`;
> `libs/luna-shopper/test-fixtures/src/lib/demo-world.ts:198`, `factories.ts:94`, `types.ts:70`;
> `apps/luna-shopper-backend-e2e/src/core-flow.spec.ts:46` to `:55`.

## Brief for the agent

### Objective

Remove the join code from the database, the contracts, the routes and the tests.

### Context

- `zones.joinCode` is NOT NULL and unique. Many integration specs insert a zone with a code
  only to satisfy that.
- `ZoneView.joinCode` goes to every member. Clients built before velista `0215` read it.
- Links already sent as `/join/<code>` stop working. velista `0216` shows them the page of a
  dead link. The owner accepts this: the app is in testing.

### Target state

1. `zones.joinCode` and `uq_zones_join_code` are dropped by a migration. Its `down` adds the
   column back and fills it with fresh codes.
2. `join-code.ts` and its spec are deleted. Creating a zone makes no code and can no longer
   clash on one.
3. `ZoneView`, the admin zone views and every schema lose `joinCode`.
4. `POST /v1/zones/join` takes `inviteToken` only. `JoinZoneRequest.joinCode` is gone.
5. `GET /v1/zones/by-code/:code`, `POST /v1/zones/:id/regenerate-code` and
   `POST /v1/admin/zones/:id/join-code` are gone, with their message patterns and their audit
   action.
6. The fixtures, the demo world, the Postman collection and the backend e2e join through a
   link. A fixture helper makes a working link for a zone.
7. The OpenAPI document and the admin wire types are regenerated.

### Scope

- Work across `apps/luna-shopper-backend`, `libs/luna-shopper/contracts`,
  `libs/luna-shopper/test-fixtures`, `apps/luna-shopper-backend-e2e` and the Postman
  collection.
- Do NOT edit velista or the back office here. If either still reads `joinCode`, this plan is
  early: stop.

### Constraints

- This is a schema change that drops a column nobody wrote by hand, so it is a migration and
  not a release task.
- No dashes as punctuation in comments.

### Action boundaries

- Before any edit, search velista, the back office and `velista-luna-e2e` for `joinCode`,
  `by-code` and `regenerate-code`. Any hit outside this plan's scope stops the work.

### Progress evidence

`npx nx affected -t lint test`, the backend e2e, a search that finds no `joinCode` outside
old migrations and plans, and the regenerated documents.

## 1. Specs

1. A zone is created and read with no code.
2. A join with `joinCode` in the body is refused as an unknown field.
3. The three removed routes answer 404.
4. The migration runs up and down on a database with zones.

## 2. Acceptance criteria

- No code exists anywhere a person or a client can reach.

## Not in this plan

- A way to join from inside the installed app with no link to tap. velista backlog `0004`.
