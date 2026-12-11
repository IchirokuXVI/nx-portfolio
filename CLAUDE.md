# CLAUDE.md

This file gives guidance to Claude Code (claude.ai/code) for work in this repository.

## Repository overview

This repository is an Nx monorepo. It holds four things:

- A personal portfolio, built as an Angular **module-federation** micro-frontend system.
- A NestJS backend for velista (Luna Shopper).
- A custom Nx toolchain that builds and deploys Docker images.
- The Kubernetes and Helm deployment configuration.

The main parts:

- `shell` is the host application. It owns the router and mounts the remotes at runtime.
- `odontogram`, `damoclesSword` and `landingV2` are remote micro-frontend apps. Each one exposes its routes through `./Routes` (module federation).
- `velista` is a standalone Angular app in the monorepo, not a remote. It is served on its own origin. In the clusters, the Gateway also serves it under the `/velista` path of the portfolio (plan 0165).
- `apps/luna-shopper-backend/*` is the backend of velista. It has seven NestJS services (`gateway`, `realtime`, `auth`, `core`, `catalog`, `harvester`, `assistant`) over NATS, and a Python transcriber (`transcriber`) on HTTP, plan 0235. It uses four Postgres instances and Redis. See "Luna Shopper backend" below.
- `apps/docker/*` holds Nx "app" projects that are not Angular (builder, local-http-server). Each one only wraps a Dockerfile. Each has the tag `type:static-docker` or `type:dynamic-docker`, and CI drives it (see "Docker & CI/CD").
- `tools/docker` is a custom Nx plugin (`@portfolio/docker`). It provides the `build` and `push` executors that the `build:docker` target of each app uses. It also provides an `application` generator that adds a Dockerfile to a new app.
- `libs/<scope>/*` holds the Nx libraries, one group for each scope. The scopes are `damoclesSword`, `odontogram`, `landing-v2`, `velista`, `luna-shopper`, `luna-shopper-admin` and `shared`. The library names follow the `data-access` / `feature-*` / `ui` / `models` convention.
- `k8s/helm` holds one Helm chart for each deploy unit (`portfolio`, `velista`) over the library chart `common`. CI deploys each unit into its own release and namespace on a k3s cluster. Routing uses the Gateway API: each unit chart renders its own `Gateway`, one `HTTPRoute` for each app and its own cert-manager `Issuer`. Envoy Gateway serves the Gateways of both units from one merged data plane in its own namespace. No chart declares it.
- `k8s/bootstrap` installs, one time for each cluster, the Gateway API CRDs, Envoy Gateway with its merged data plane, cert-manager and the MetalLB pool (`install.sh` / `install.ps1`). It is outside the charts on purpose. Thus a chart names the implementation only through `gateway.className`, and each unit brings its own Issuer.

## Common commands

Run all tasks through Nx (`npx nx ...`). The top-level `package.json` has no scripts.

```sh
# Serve the shell. `devRemotes` is empty, so every remote is served from its
# last build rather than watched; serve a remote itself to get watch on it.
npx nx serve shell

# Serve a single remote in watch mode. damoclesSword and landingV2 carry
# `dependsOn: ['shell:serve']`, so each boots the shell too. odontogram does
# not, so start `nx serve shell` beside it.
npx nx serve damoclesSword
npx nx serve odontogram
npx nx serve landingV2

# Serve velista alone on 4205. It is not a remote and boots no shell.
npx nx serve velista

# Production build (all apps default to the `production` build configuration)
npx nx build shell
npx nx build damoclesSword --configuration=development

# Lint / test a single project
npx nx lint <project>
npx nx test <project>
npx nx test <project> -t "<test name pattern>"      # single test, jest -t
npx nx test <project> --testFile=<path>              # single spec file

# Test / lint / build every project in the workspace
npx nx run-many --all --target=test
npx nx run-many --all --target=lint
npx nx run-many --all --target=build

# e2e (shell/odontogram/damoclesSword/landingV2/velista-e2e use Cypress or Playwright per project)
npx nx e2e <project>-e2e

# Run a target across every affected project (mirrors CI)
npx nx affected -t lint test build

# Explore the project/dependency graph
npx nx graph
npx nx show project <project> --web

# Docker build for an app (uses the custom @portfolio/docker:build executor)
npx nx run <project>:build:docker --configuration=production
```

Target one project, the whole workspace (`run-many --all`), or only the changed projects (`affected`). CI uses `affected`.

### Serving from a worktree: dev slots

Each app has a fixed port. Two checkouts that both run `nx serve` thus collide. A **slot** is an integer N that moves a whole stack to other ports.

**Slot 0 belongs to the developer.** It uses exactly the ports that `project.json` and the compose file name, and nothing moves it. `--auto` never takes slot 0, and workers start at slot 1.

Each other slot gets a block of 100 ports in a high band, clear of the other software on the machine:

- The front end starts at `42000 + (N-1)*100`. Slot 1 has the shell on 42000 and velista on 42005.
- The backend starts at `43000 + (N-1)*100`. Slot 1 has the gateway on 43000 and auth-db on 43010.

The band is above the crowded range below 10000. It is below the Windows ephemeral range (49152 and up) and each Hyper-V reservation (50000 and up). Do not use `default + N*100`. That formula put slots on 4300 and 5532, and there they collided with other software.

**The front end slot number and the backend slot number are independent.** Front end slot 5 can talk to backend slot 1, 2 or 8. Many front end slots can share one backend at the same time. That is the usual arrangement while nobody changes the backend. Thus `luna-slot` allows the origin of each front end slot in `CORS_ORIGINS`, not only one. `ng-slot` finds its backend in this order: the recorded choice, the luna slot of this worktree, the only gateway that listens, slot 0. It does not assume its own number. `--backend-slot <n>` and `--app-slot <n>` state the choice explicitly.

```sh
# which slots are taken (reads every worktree's claim, then probes the ports)
tools/dev/ng-slot.sh --list
bash k8s/e2e/luna-shopper-backend/luna-slot.sh --list

# claim the lowest free slot and serve; --up writes the env files first if absent
tools/dev/ng-slot.sh --up                       # all six Angular apps
tools/dev/ng-slot.sh --up --apps shell,velista  # ...or just some
tools/dev/ng-slot.sh --up 5 --backend-slot 1    # ...pointed at a named backend
bash k8s/e2e/luna-shopper-backend/luna-slot.sh --up   # compose + migrations + seven services

# bounce processes without losing the slot (or, for luna, the databases)
tools/dev/ng-slot.sh --restart --apps velista
bash k8s/e2e/luna-shopper-backend/luna-slot.sh --restart --services gateway

# give the slot back when you are finished with it
tools/dev/ng-slot.sh --down
bash k8s/e2e/luna-shopper-backend/luna-slot.sh --down

# ...or stop everything and keep the number
tools/dev/ng-slot.sh --down --keep-slot
bash k8s/e2e/luna-shopper-backend/luna-slot.sh --down --keep-slot

# keep this slot's databases, which also locks the slot against --auto
bash k8s/e2e/luna-shopper-backend/luna-slot.sh --down --keep-data
bash k8s/e2e/luna-shopper-backend/luna-slot.sh --unlock 3   # ...and release it later
```

**Check first, then claim, and start instances only through these scripts.** `--list` reads the claim of each worktree and probes the ports. It is the one accurate answer to the question of what runs now. Run it before you take a slot. Let `--up` with no number take the lowest free slot. A manual `nx serve` or `docker compose up` writes no claim and no `.env` for the slot. It thus collides with slot 0, which belongs to the developer.

**A slot is cheap to ask for and expensive to run.** Take the least that does the job.

- One Angular dev server uses 700 MB to 1 GB of RAM. A full front end slot (the shell, four remotes and the admin app) uses 4 GB to 6 GB.
- A Luna slot runs seven Nest services at about 230 MB each. It also runs seven containers on the default compose profile (four Postgres, NATS, Redis, Mailpit) with its own Postgres volumes. The `test` and `observability` profiles add more containers.
- A few slots that are not shared thus exhaust a 32 GB machine. Luna is the half that grows fastest.

Follow these rules:

- Serve only the apps that you change (`--apps shell,velista`).
- Point at a backend that already listens. Do not start one without a reason. Start your own Luna slot only to change backend code, to run disruptive migrations, or to get an isolated database.
- Run `--down` after you finish, also on an abandoned task.

**To edit code, you need none of those steps.** All apps and services run with watch on. Each one watches its own sources _and_ the libraries it consumes. A change thus recompiles and reloads by itself, and only the app you edited rebuilds.

A running process cannot pick up a rewritten `.env` (a slot move, `--backend-slot`, `--app-slot`). Nx loads `{projectRoot}/.env` at the start of the task, and webpack reads the values one time. The rewrite _does_ start a rebuild, but the rebuild silently keeps the old values. Nothing looks wrong. Use `--restart` for that case. Use `--down` to finish with a slot, not to check your work.

**A slot is borrowed, and `--down` gives it back.** `--down` stops the processes. It removes the derived keys of this slot from the `.env` files it owns, and it deletes the claim. A later `--up` can thus give you a **different** number. Pass `--keep-slot` after someone told you to use a specific slot, or for any other reason that the number must survive. `--restart` restarts the processes and does not release the slot.

On `luna-slot.sh`, `--down --keep-data` keeps the databases of this slot and **locks** the slot. `--auto` then does not give them to another worktree. To take the slot back, name the number. To clear the lock, use `--unlock <n>`. `ng-slot.sh` has no `--keep-data`, because the front end has no data.

**A second run never overwrites your edits.** The scripts rewrite only the keys that the slot decides. `DERIVED_KEYS` in each script names them. These edits thus survive a second run and a slot move:

- A pasted `ANTHROPIC_API_KEY`.
- A `HARVEST_ENABLED` that you set for a crawl.
- A base URL that points at a local recording.

A key that is blank on purpose stays blank. `--reset-env` puts the other keys back to the shipped defaults. `--reset-env --keep-env A,B` spares the named keys. Add a new key that depends on the slot to `DERIVED_KEYS`. Without that, the script preserves a stale value. The script prints a warning for a preserved value that names a port of another slot.

**One checkout runs one slot, unless the slot is `--ephemeral`.** All of the above is per worktree: eight `.env` files and one claim. To point this checkout at another slot thus rewrites them.

`bash k8s/e2e/luna-shopper-backend/luna-slot.sh --ephemeral --up 3` runs a slot and does not configure the checkout for it:

- It writes nothing under the worktree and makes no claim. The script gives the values of the slot to the processes through their environment. There they outrank a `.env`, because Nx and `@nestjs/config` both leave a set variable alone.
- A developer on slot 0 thus continues to serve it while a tool drives slot 3 in the same checkout.
- The slot number is required on `--up`, `--down` and `--restart`, because nothing records it. Slot 0 is refused.
- The rendered files, logs and pids are in `$TMPDIR/luna-slot-ephemeral/slot<n>`. `--down` removes that directory.
- An ephemeral `--up` refuses a slot that a worktree claims, that a lock keeps, or that another ephemeral run holds.
- It holds its own number with a record in the main `.git` directory. The record exists from before the first process starts until `--ephemeral --down` removes it.
- `--list` prints that record as `ephemeral (pid N)`, and `--auto` skips it.
- A record is stale after its pid is gone and all its ports are closed. The next `--ephemeral --up` of that number takes it over (`tools/dev/plans/0004`).

`libs/luna-shopper/tools/curation/cli` takes its rehearsal slot this way.

The slot scripts are Bash only. Git Bash is the supported shell on Windows. Git ignores all files that the scripts write, and they are per worktree. **Do not add a port override to a `project.json` to work around a collision.** Use a slot. `tools/dev/README.md` explains why the remote ports cannot come from the project graph. `k8s/e2e/luna-shopper-backend/parallel-worktree-testing.md` covers the backend half.

## Architecture

### Module federation topology

`shell` is the only app whose `serve-static` / `serve` acts as host. Its `module-federation.config.ts` declares `remotes: ['odontogram', 'damoclesSword', 'landingV2']`. The `module-federation.config.ts` of each remote exposes `./Routes` from `src/app/remote-entry/entry.routes.ts`. Path aliases such as `damoclesSword/Routes` are in `tsconfig.base.json`. With them, the shell lazy-loads the routes of a remote like a local module:

```ts
loadChildren: () => import('damoclesSword/Routes').then((m) => m.remoteRoutes);
```

**Remotes render only through the shell. A remote on its own port shows a blank page.** The `bootstrap.ts` of each remote bootstraps its `RemoteEntry` / `RemoteEntryComponent` as the root. That component has an **empty template with no `<router-outlet>`** (`apps/<remote>/src/app/remote-entry/entry.ts`). The router still matches routes, but no outlet exists to render them. A direct request to `http://localhost:4203`, for example, thus returns about 200 bytes of empty host element.

This is intentional. It stops users and tests from reaching a remote through its own port. There the global styles of the shell are absent, and the page renders differently from production. The shell supplies the outlet, the locale and the theme context as it lazy-loads the remote. **Always develop and test remotes through the shell.** `npx nx serve <remote>` starts the shell through `dependsOn` for each remote except `odontogram`. Use the shell URL, such as `/<remote>/<locale>`, and not the port of the remote. The e2e projects thus point at the shell and not at the port of a remote.

**velista is not a remote** since plan 0165 (`apps/velista/plans/0165-velista-leaves-the-shell.md`). It is served on its own port, and `http://localhost:4205` renders the real app. In development, `http://localhost:4200/velista` is the not found page of the landing. The `/velista` path of the portfolio exists only in the clusters, where the Gateway serves the velista image there.

The two addresses of velista come from **one** route factory, `appRootRoute(mount)` (`apps/velista/src/app/app-root-route.ts`). The mount is read at runtime from the `<base>` element of the document, which velista's nginx writes under the portfolio prefix: `'/velista'` under the portfolio, `''` on the own origin. Put each difference between the two addresses in that factory as an argument. Never write it as a literal in two places. `app-root-route.spec.ts` asserts that the mount reaches both `data.mountPath` and `APP_BASE_PATH`.

The service worker registers on the own origin only. `provideServiceWorker` is in `app.config.ts` only, never in `appProviders`, and it is off when the document mount is not empty.

### App-owned locale routing

**`/{mount}/{locale}/{rest}`, for each app, in both run modes.** Examples: `/damoclesSword/en/about`, `/odontogram/es`, `/velista/en/home`. `landingV2` mounts at the empty path. Its mount thus contributes no segment, and the rule becomes `/{locale}/{rest}`. That is the same rule, not an exception. In a standalone build the mount is also empty. That makes it cheap to extract an app: its route table is always "locale, then my routes", relative to its mount.

The shell owns no `:locale` route and no translator. Each app installs `localeGuard` (from `rokutranslator-angular`) on its own parent route. The guard reads its configuration from route `data` (`appKey`, `supportedLocales`, `defaultLocale`) and from the mount. The `entry.routes.ts` of the app states the mount as `data.mountPath`.

The guard establishes one invariant before the routes below it render: **the segment immediately after the mount is a supported, canonical locale.** It never declines a URL and never routes to a not-found page. The 404 page of an app is localized, and thus no page can be drawn before the language is known. `resolveLocaleSegments` holds its four cases, is pure, and carries the tests. The cases are: adopt the locale, rewrite `en-US` to `en`, replace an unsupported locale, insert a missing one.

Know these three consequences before you edit a route table:

- **The parent route of an app needs a child that always matches** (a last `**` child). A parent with `children` matches only after one of them matches the remainder. With `:locale` as the only child, a URL with no locale thus fails to match the branch. The guard that inserts the locale then never runs.
- **Do not use `@angular/core/rxjs-interop` in code that is created per app.** It is a secondary entry point that module federation does not dedupe. Each remote bundles its own copy, with its own copy of the internal module state of core. `toSignal` and `takeUntilDestroyed` call `assertInInjectionContext`, which reads that state. The assertion thus runs against the remote that loaded `rxjs-interop` first, while the core of the shell set the injector. The result is a hard `NG0203` with a correct DI graph. `RokuLocaleStore` writes its signal by hand for exactly this reason. Components are fine in practice, because they resolve within their own app. A service that many remotes provide is not.
- **The mount must reach the guard through route `data`, not DI.** A guard resolves against the closest environment injector at the preactivation phase. The `providers` injector of a route is not reliably one of them. `inject(APP_MOUNT_PATH)` there thus returns the default of the token. The _locale switcher_ reads the token, and a component injector has no such problem.

In the `app.routes.ts` of the shell, **each mounted app comes before the empty-path `landingV2` entry**. An empty-path route with `loadChildren` is not terminal, and it swallows the siblings below it. `app.routes.spec.ts` asserts the order.

### Sheets are addressed under a `sheet` segment (velista)

**`<the URL of the covered page>/sheet/<the subject of the sheet>`.** A sheet in velista is a child route by rule E1. It thus has a URL, and this is the shape of that URL: `…/lists/:listId/sheet/lines/:lineId/edit`, `…/zones/:zoneId/sheet/lists/new`, `…/account/sheet/name`.

The marker sits **immediately after the covered page** and in no other position. That position is the rule, not a detail of it. The URL of a page is unique. A marker directly after it thus gives each page a sheet namespace that no other page can reach. Do not move the marker to the right, after the resource that the sheet addresses. That moves two colliding URLs by the same amount, and they still collide.

The reason is that pages and sheets shared one namespace before. The line sheets of the list page sit below `lines/:lineId`, which is also the URL of the **line page**. `lines/:lineId/confirm/delete` was thus declared over both screens, and it resolved to the route that was declared first. A delete from a row on the list drew its dialog over the line page and not over the list. Its siblings worked only because the line page had no children with those names.

Two rules follow from it:

- **Never write the segment by hand.** `sheet()` in `libs/velista/feature-shell/src/lib/routes.ts` adds it, together with `sheetFallGuard`. The table thus declares the subject of a sheet, and it cannot declare a sheet that opts out. Callers that open a sheet use `sheetSegments()` from `@portfolio/velista/platform`. `SHEET_SEGMENT` is there too, for the rare absolute URL.
- **No page can take a `sheet` segment.** A sheet over such a page collides with a sheet over its parent again. `routes.spec.ts` asserts both directions. Each route that carries the fall guard is addressed under the marker, and no other route is. No page path contains the marker.

### Going back never leaves the app (velista)

**A back control pops the history. Each one also names a fallback URL that it uses instead of an unsafe pop.** `PageNavigation.back(fallbackUrl)` is for the top left chevron of a page. `SheetNavigation.dismiss(fallbackUrl)` is for the cancel control of a sheet, its scrim and Escape. Both arguments are required, and no other code in velista can call `Location.back()`. `no-unguarded-history-back.spec.ts` scans the whole scope and the app for a `.back()` with no arguments. It names each file that has one.

A pop is only safe onto an entry that **this document pushed**. Below the entry that a tab loaded on sits the site that sent the link. A raw pop from a shared link or a reload thus leaves velista entirely, from a chevron that promises one screen up. `AppHistory` (`libs/velista/platform`) answers that question. `app-providers.ts` starts it with `watch()` in an environment initializer. Nothing injects it before a back button is pressed, and by then each navigation it needed to see is in the past.

- **The history state cannot answer the question.** `navigationId > 1` looks like the answer and is wrong. A navigation that _replaces_ increases that id and adds no entry. A cold arrival makes exactly such navigations. A guard redirect inherits `replaceUrl` from the initial navigation. The locale guard that corrects `/zones/z1` thus produces id 2 on the first and only entry. A sheet that is opened from a link and submitted through `leaveTo` does the same. Both read as history, and both pop off the site.
- **To count too few entries is the safe error.** `AppHistory` treats an entry that this app cannot account for as no entry. The cost is a back button that walks to its fallback and does not pop. To count too many sends a person out of the app. Each unknown case thus answers no: an `AppHistory` that is not started, a navigation whose start it did not see, a popstate onto an entry it did not write.

### Localization: RokuTranslator

`libs/shared/localization/rokutranslator` is a hand-made i18next wrapper (the `RokuTranslator` **class**). It is not a generic i18n library from npm. **Each app has one instance, not each page.** `provideRokuTranslator` creates the instance, binds it to the `ROKU_TRANSLATOR` token and provides the `RokuLocaleStore` beside it. Two apps that are reachable in one session thus hold independent locales. To resolve either from an injector with no `provideRokuTranslator` above it is an error, by design. Key points:

- Namespaces are registered for each locale through lazy `LoaderFunction`s (`addNamespace` / `addTranslations`). Each library can thus contribute its own translation JSON (see `libs/damoclesSword/ui/assets/i18n/*.json`). The app does not need to know the location of the assets.
- A library that ships assets exports a `TranslationSource` descriptor next to them. The **app** (`apps/<app>/src/app/translation-providers.ts`) lists the descriptors and calls `composeTranslationLoader`. Composition belongs to the app. The app is also the only place that `app-providers.ts` can import from with no relative path across a library boundary.
- `libs/shared/localization/rokutranslator-angular` wraps it for Angular (service, pipe, `provideRokuTranslator`).
- In the module federation configuration, `@portfolio/localization/rokutranslator` and `@portfolio/localization/rokutranslator-angular` are forced to `singleton: true` across the shell and all remotes. For the core **this removes duplicate code. It is not a correctness rule.** The module exports a stateless class. To share it thus means one copy of i18next, not one locale. For the Angular wrapper it **is** a correctness rule: its classes are DI tokens, and a remote can get another container's copy of a shared library such as `@portfolio/shared/ui`. Without one copy of the wrapper, a shared component asks for a `RokuTranslatorService` class that the app never provided (`NG0201`).
- A shared component (the 404 page of `@portfolio/shared/ui`) never calls `provideRokuTranslator` itself. That gives it a translator whose locale nothing sets. Its library exports a `TranslationSource` (`SHARED_UI_TRANSLATIONS`), and each app that renders it lists that source.
- The rule is in **one** file, `module-federation.shared.ts` at the workspace root, and all four configuration files import it. A `shared` callback governs only its own build. A declaration in the host alone thus does nothing for the remotes.
- Do not add `strictVersion`. Staging deploys only the affected remotes, and a version bump thus leaves a mixed fleet. Strict enforcement turns that ordinary window into a blank page.
- Read that file before you edit the list. A name that matches no import is silently never applied. Nx finds the alias of a library through the `sourceRoot` of its `project.json`. A wrong `sourceRoot` makes Nx pass the library under its project name, and a rule for its alias then never applies.

### Library layout

Under `libs/<scope>/`, the scopes are `shared`, `damoclesSword`, `odontogram`, `landing-v2`, `velista`, `luna-shopper` and `luna-shopper-admin`. Within a scope, the libraries follow the Nx convention:

- `data-access`: API and services.
- `feature-*`: routed feature libraries and remote entry points.
- `ui`: presentational components and static assets.
- `models` / `models-localization`: types, and translation keys for each domain.

Import through the `@portfolio/<scope>/<lib>` TS path aliases in `tsconfig.base.json`. Do not use relative paths across library boundaries.

`@nx/enforce-module-boundaries` has a permissive configuration (`onlyDependOnLibsWithTags: ['*']`). No hard dependency firewall by tag exists today. Do not rely on lint to catch layer mistakes across scopes.

**Icons are standalone components in `libs/shared/ui`** (`home-icon`, `trash-icon`, `upload-icon`, `arrow-icon`, …). Each one follows the same pattern. An `*-icon.svg` is inlined through `import('./*.svg?raw')` and `DomSanitizer`, and exposed through `@portfolio/shared/ui`. Before you add an icon, look for an existing one there and reuse it. With no existing icon, add the new icon component to `libs/shared/ui` and export it from the `index.ts` of that library. Never inline raw `<svg>` markup in a feature or ui component.

**Read the directory listing, not only `index.ts`.** `save-icon` and `edit-icon` exist under `libs/shared/ui/src/lib` but are **not** exported, on purpose. They are internals of `in-place-crud`, which is what the barrel exposes. To reuse one, export it. Do not add a second copy of the same glyph.

**velista keeps its own icons** in `libs/velista/ui/src/lib/icons/icons.ts`, one three line component each, built with `inlineSvg()` from the `.svg` beside it. They are there and not in `shared/ui` because the shared icons follow an older four file pattern, and two conventions in one library is worse than two libraries. A new velista icon goes in that file. The admin app imports the shared ones.

### Angular conventions

These hold in every Angular scope unless a line says otherwise. `landingV2` and `damoclesSword` are the reference remotes, `velista` is the reference standalone app. Copy the named file. Do not retype a shape from memory: the shapes below drifted out of a skill that quoted them, which is why this section names files instead. A plan that says to load the `nx-portfolio-angular-developer` skill means this section.

- **New code is zoneless.** `src/test-setup.ts` calls `setupZonelessTestEnv` from `jest-preset-angular/setup-env/zoneless`, the build has no `zone.js` polyfill, and nothing calls `provideZoneChangeDetection`. The zone setting lives in `test-setup.ts` and nowhere else; the jest config of a zone library and a zoneless library is the same file. `shell`, `odontogram` and the libraries under `landing-v2`, `damoclesSword`, `odontogram` and `shared` are still zone based. Do not copy that from them.
- **A component is standalone, `OnPush`, and holds its state in signals.** Inputs are `input()`, outputs are `output()`. No `@Input` or `@Output` goes into new code. A library selector starts with `lib-` (the lint prefix). The portfolio libraries add the scope after it (`lib-landing-v2-hero`); velista and the admin app do not. A feature library imports ui components directly. The `*-ui-module.ts` NgModule that some ui libraries still carry is a leftover, not the way in.
- **Data access is an interface, a token, and an implementation the app installs.** `<x>-service.ts` holds the interface and the token (`serviceToken` from `@portfolio/shared/data-access`). The implementations (`<x>-api.ts`, `<x>-memory.ts`) are plain `@Injectable()`, never `providedIn: 'root'` (velista rule D5). Under the shell the root injector belongs to the host, and in velista a service reaches configuration that only the app supplies. `data-access-providers.ts` in the library binds each token with `provideService(TOKEN, Impl)`, and `app-providers.ts` spreads that list. A consumer injects the token typed as the interface. A spec provides the same list: an empty `TestBed` does not resolve a memory class.
- **The token default is the implementation whose absence would be loud.** The portfolio remotes default to memory, because they have no backend. velista defaults to the API class, because a root default that quietly serves fixtures while the app appears to talk to its backend is how velista plan 0005 went wrong (`service-token.ts` has the account). The memory classes are named fakes, for specs and for the routes marked `WORKS_WITHOUT_BACKEND`. `ApiConsumer` and `OwnApiUrlResolver` serve odontogram only. velista builds its URLs from `APP_API_CONFIG` through `ApiUrl`, behind `gatewayInterceptor`.
- **Wire data is mapped from `unknown`, never passed through** (rule D4). A mapper under `libs/velista/data-access/src/lib/mapping` reads the response, drops what this build cannot read, and returns the app's own model and enums. The generated wire types of the admin app are the one recorded exception (admin plan 0004, section 2).
- **The app layer is three files.** `app-providers.ts` is everything the app provides. `translation-providers.ts` composes the translation sources (see "Localization: RokuTranslator"). The route that the shell loads (`remote-entry/entry.routes.ts`) or the app's root route (`app-root-route.ts` in velista) carries `providers: [...appProviders]` and `data.mountPath`. The providers ride on the route because the shell never bootstraps a remote, so that route's injector is the only one the app layer reaches.
- **The parent route of a locale owning app carries four things.** `canActivate: [localeGuard]`; `runGuardsAndResolvers: rerunOnLocaleSegmentChange`, so that browser back after a language switch applies the locale of the URL (rokutranslator plan 0006); `resolve: { translationsReady: () => inject(RokuTranslatorService).loaded$ }`; and the `**` child that "App-owned locale routing" explains. Copy `libs/damoclesSword/feature-shell/src/lib/routes.ts`. The admin app has no locale segment and no guard by design (admin plan 0001): one operator, no URL to share.
- **Locale reactive data has two shapes.** The portfolio remotes re-run a query on a language change with `RokuTranslatorService.withLocale` or the `refetchOnLocaleChange()` operator. velista and the admin app read the locale signal of `RokuLocaleStore` and let the gateway localize content through `Accept-Language`. Dates and numbers in velista go through `Intl`, never `DatePipe`: the language is runtime state and there is no `LOCALE_ID`.
- **Translation assets sit in `libs/<scope>/ui/assets/i18n/<locale>.json`, beside `src`, not inside it.** The `TranslationSource` descriptor in `src/lib/translations.ts` reaches them with `../../assets`, and a file under `src/assets` fails at the loader with an error that names the import, not the folder. The locale constants (`*_APP_KEY`, `*_AVAILABLE_LOCALES`, `*_DEFAULT_LOCALE`) live in the ui library. The enabled subset (`usable-locales.ts`) is the feature-shell's. Chrome strings are keys. Per record content is already translated in the data: `static-<x>-translation-data.ts` in the portfolio, the gateway in velista.
- **Specs.** `RokuTranslatorTestingModule.forTesting()` or `provideRokuTranslatorTesting()` for anything that reads translations. Jest fake timers, not `fakeAsync`. A contract that a memory and an API implementation share is an exported `describe` builder in `<x>-service.shared-spec.ts`, which both specs call first. `passWithNoTests` is on in `nx.json`.
- **Design.** velista's look comes from its mock canvases and the token system of velista plan 0002; `token-hygiene.spec.ts` and `contrast.spec.ts` in `libs/velista/ui` enforce it. The admin app has its own design canvas (admin plan 0041 onward). A portfolio page goes through the `design-taste-frontend` skill, then is implemented in Angular and SCSS with this repository's icon rule.

### Creating a new app or library

```sh
# A remote, hosted by the shell. Angular 21 makes it zoneless by default.
npx nx g @nx/angular:remote --name=my-app --directory=apps/my-app --host=shell \
  --style=scss --prefix=app --e2eTestRunner=playwright --unitTestRunner=jest --no-interactive

# A library. The project name is `<scope>/<lib>`, like every existing one.
npx nx g @nx/angular:library --name=my-app/ui --directory=libs/my-app/ui \
  --importPath=@portfolio/my-app/ui --unitTestRunner=jest --linter=eslint --style=scss --no-interactive
```

After the remote generator, check each of these; the generator does none of them:

- `module-federation.config.ts` imports `sharedSingletons` from `module-federation.shared.ts` at the workspace root and passes it as `shared`.
- `RemoteEntry` has an empty template, and `nx-welcome.ts` is deleted. `app-providers.ts`, `translation-providers.ts` and `remote-entry/entry.routes.ts` are copied from `apps/landing-v2/src/app`.
- The route that the generator added to `apps/shell/src/app/app.routes.ts` stays above the empty path `landingV2` entry.
- The app is in `APPS` of `tools/dev/ng-slot.sh`. Without it no slot can serve it.
- A library that imports `*.svg?raw` or an image has `"../../../types/**/*.d.ts"` in the `include` of its `tsconfig.lib.json` and `tsconfig.spec.json`. Copy `libs/landing-v2/ui`.
- Its deployment wiring is the list "A new deployable app needs these things" under "Docker & CI/CD".

### Environments & API access

`libs/shared/environments` exports a plain `environment` object (`BACK_API_DOMAIN`, `BACK_API_PATH`, `BACK_API_PORT`). The standard `fileReplacements` mechanism swaps it at build time (`environment.ts` and `environment.prod.ts`). `libs/shared/data-access` has the shared API URL resolver and the consumer helpers that are built on it.

### Docker & CI/CD

- The `build` executor of `tools/docker` (`tools/docker/src/executors/build/build.ts`) calls `docker buildx build`. **It is project-agnostic.** It knows nothing about micro-frontends or this repository. The only build args that it injects itself are `NX_APP` (the project name) and `TARGET_REGISTRY` (the resolved registry). `push` runs after `build` with `pushToRegistry: true`.
- Its own operational configuration comes from options and from generic `DOCKER_*` environment fallbacks. These are `DOCKER_REGISTRY`, `DOCKER_USERNAME` / `DOCKER_PASSWORD` / `DOCKER_SKIP_LOGIN`, and `DOCKER_IMAGE_TAG` (comma-separated, overrides `versionTags`). The cache options are `cache` / `cacheMode` / `cacheScope`. Their environment names are `DOCKER_BUILD_CACHE` / `_MODE` / `_SCOPE`, and the backends are `local` / `gha` / `registry`.
- Project-specific values reach the Dockerfile as ordinary build args. One source is the `buildArgs` of a target (`BUILDER_TAG` for each configuration, which selects the base image tag). The other is the **`forwardEnv`** option, a list of environment variable names. The executor forwards each one that is set as a build arg. Today each app forwards exactly `BUILDER_TAG`. The executor never refers to those names itself.
- **`MFE_BASE_URL` is not a build arg** (k8s plan 0007). The Dockerfile of an app has no build stage. `nx build` runs one time for the whole workspace outside Docker. `build:docker` sets `"context": "dist"`, and the finished bundle is copied in. `webpack.prod.config.ts` thus reads it from the environment of that `nx build`. Both workflows set it with `docker run -e` on the builder container. To add it to `forwardEnv` does nothing.
- **Two environments run on two separate k3s clusters, one VPS each** (k8s plan 0002). Production has `ichirokuxvi.com`, `mfe.`, `velista.app`, `api.velista.app` and `rt.velista.app`. Staging has the same five names one label down: `staging.ichirokuxvi.com`, `mfe.staging.`, `staging.velista.app`, `api.staging.velista.app`, `rt.staging.velista.app`.
- **Apps deploy in units** (k8s plan 0014). A unit is a set of apps that ship together into one namespace under one Helm release and one version stream. The tag `deploy:<unit>` on a `project.json` names the unit of an app, and `k8s/units/<unit>/unit.env` names the namespace, the release, the chart, the gates and the hosts. `node tools/deploy/units.mjs check` keeps the two equal and runs on every PR. The units are `portfolio` (the shell and its three remotes) and `velista` (velista, the back office and the seven Luna services). To move an app, change its tag. To split a unit, follow section 4 of the plan.
- The chart describes **one** environment. Two things decide which one: the cluster that you point it at, and the values file that you pass beside `values.yaml`. That file is `values.production.yaml` or `values.staging.yaml`. No `env` field, no `-staging` resource name and no `staging.enabled` switch exist. Resource names are identical in both clusters.
- Hosts come from `baseDomain` plus a `hostPrefix` for each entry. The environment file can override the host of an entry by name in `hostOverrides`. That puts velista and its two backend services on the domain of velista. An explicit `host` on an entry wins over both, and the local values files use that. The portfolio chart renders HTTPRoute `velista-portfolio` (`externalRoutes`), which serves the velista Service of `luna-shopper` under `/velista` on the portfolio host with the prefix kept, and the velista chart's ReferenceGrant allows it (k8s plan 0015 D6). velista's own nginx serves that path and rewrites the `<base>` of its document (plan 0165 D2).
- The **shell embeds its micro-frontend base URL at build time**. `apps/shell/webpack.prod.config.ts` reads `MFE_BASE_URL`, and the default is the production host. The shell image is thus environment-specific. Each other app image is environment-agnostic. Remote URLs are static module federation, not runtime. Do not assume that the shell can switch environments at runtime.
- **Each unit has its own staging and production pipeline** (k8s plan 0016). `staging-<unit>.yml` (on push to `main`) and `release-<unit>.yml` (on a published Release) are thin callers of `stage-unit.yml` and `release-unit.yml`. A pipeline builds the unit's affected images and the base image, runs the unit's gates (`GATES` in `unit.env`, one directory under `k8s/e2e` each, with `gate.sh` and `gate.env`), and deploys through the composite action `.github/actions/deploy-unit` into the unit's namespace and release, with the host and key of the GitHub environment `<unit>-staging` or `<unit>-production`. A red gate of one unit never blocks another. Deploys and host patching exclude each other through `flock` on `/run/lock/nx-deploy.lock` on the host, not through a GitHub concurrency group.
  - Staging runs `helm upgrade --install --atomic --timeout 10m` with `values.staging.yaml`, then `kubectl rollout restart` for the changed Deployments, which a `rollout status` loop observes. Production runs `k8s/helm/deploy-release.sh <unit> <version>`, with `--wait` and no `--atomic` on purpose (the script explains why).
  - The callers pass `secrets: inherit`. Without it, a reusable workflow sees none of the secrets of the environment that its job names. The repository holds no SSH secrets, so nothing can fall back to another host, and `deploy-unit` refuses an `SSH_DEPLOY_HOST` that the `SSH_KNOWN_HOSTS` of the environment does not pin.
  - The base image is tagged `staging` or `<unit>-v<version>`, never `latest`.
- **A Release is per unit** (k8s plan 0017). The tag is `<unit>-vX.Y.Z` (`portfolio-v0.15.0`, `velista-v0.15.0`). `release-<unit>.yml` builds that unit's images at the tag, pins its chart to the version, and deploys it. The notes come from `node tools/release/release-notes.mjs --unit <unit> --version <unit>-vX.Y.Z --out notes.md`. A bare `vX.Y.Z` deploys nothing: each caller writes one summary line and stays green. velista's numbers never go down, because `minClientVersion` and the installed Android apps compare against them.
  - To roll back, dispatch `redeploy.yml` on `main` with the unit, the environment and the older version (`gh workflow run redeploy.yml --ref main -f unit=velista -f environment=production -f version=0.15.0`). It deploys that version's images with the chart of the unit's newest tag that has a published Release (or of `chart_ref`), under the environment `<unit>-production-redeploy`, and it refuses a version with no published Release or from before the unit's first release under k8s plan 0016. Below that line the way back is `helm rollback <unit> 1 -n <namespace>`. A published Release can still have failed to deploy; when its chart is the suspect, pass an older `chart_ref`, or run `helm rollback <unit> <previous revision> -n <namespace>` on the host.
  - `<unit>-production` allows the unit's tags only (`<TAG_PREFIX>*`), and `<unit>-production-redeploy` allows the branch `main` only and has a required reviewer. `k8s/bootstrap/github-environments.sh --env production --reviewer <login>` sets both.
- **The cutover from one release to two happens through `k8s/bootstrap/split-release.sh`** (k8s plan 0016 D5). It is idempotent and runs in the preflight of every deploy; on a cluster with no namespace `nx-portfolio` it does nothing. On staging it runs by itself. On production it runs only when the variable `ALLOW_CUTOVER` of `<unit>-production` is `true`; otherwise a production deploy to a cluster that is not cut over stops before any change and says so. Set `ALLOW_CUTOVER` only on that environment, never on the repository: `vars.ALLOW_CUTOVER` resolves a repository variable too. A production redeploy (`redeploy.yml`) never cuts over, whatever the variable says. `deploy-release.sh` refuses a cluster that is not cut over. `--plan` prints what it would do. `k8s/README-new-cluster.md` has the section "Existing clusters: the cutover".
- **Deploys wait, and the workflow observes the result** (k8s plan 0003). `helm upgrade` with no `--wait` returns as soon as the manifests are accepted. `kubectl rollout restart` is asynchronous. A deploy that does not wait thus reports success while pods crashloop or a rollout hangs at zero available replicas.
- **Logs are kept for a stated time** (k8s plan 0018). Container logs exist only as the kubelet's files on the node. `nx-log-retention`, which `provision-host.sh` installs, trims them hourly to 30 days, and the assistant's container to 7. The numbers live in `/etc/nx-log-retention.conf` and must equal what the privacy policy states (the velista chart's `legal` values). Never print `kubectl logs` from a workflow: the repository's Actions logs are public. The assistant logs no words of a turn unless `lunaShopperBackend.assistant.logTurnText` is true.
- **The velista image carries the Android app's OTA bundle** (velista plan 0180). The `build` job writes `dist/apps/velista/ota/android/` (the zip, `manifest.json` and its signature) with `ota-bundle.mjs` for each project in `OTA_PROJECTS` of `unit.env`, signed with `VELISTA_OTA_SIGNING_KEY` of the unit's environment, and fails without the key. nginx serves the manifest as `text/plain`, because Android parses a JSON body and the signature covers the exact bytes. A redeploy rolls the OTA bundle back with the image. `apps/velista/README.md` has the native key, the bump rule and the key ceremony.
- **A Release of a unit that lists `PLAY_PROJECTS` publishes its Android App Bundle to Google Play** (velista plan 0218). The `android` job of `release-unit.yml` runs after the deploy, and no job needs it. It derives the version code from the version, builds the AAB on the runner, proves that the cluster's manifest names the same bundle id, signs in to Google through Workload Identity Federation with no stored key, and publishes to the tracks of `PLAY_TRACKS`. It publishes only where `vars.PLAY_PUBLISH` is `true`, set on `<unit>-production` only. Staging and `redeploy.yml` publish nothing. Never publish to Play from a development machine: Play takes each version code one time. `apps/velista/README.md` has the secrets, the variables and the recovery.
- **A release task runs in a window, on data it expects** (k8s plan 0011).
  - A task under `k8s/release-tasks/tasks/` runs by itself one time for each cluster and can delete data.
  - Its `task.env` thus states `RUN_UNTIL_STAGING` and `RUN_UNTIL_PRODUCTION` (a UTC date or `never`) and the one `PRODUCTION_RELEASE` that runs it. Its `check.sh` refuses data that it was not written for.
  - An absent window is a refusal, not a default. A closed window is recorded in the ledger as `expired`, which is final. A task that is already `pre-done` always finishes.
  - Both deploy paths run `run-release-tasks.sh --phase check`, which changes nothing, next to `provision-release.sh --check`. `k8s/release-tasks/check-tasks.mjs` reads each `task.env` on each pull request and before any SSH in both deploy jobs.
  - A window is at most 14 days after the commit that wrote it. A dump is kept for that long.
  - A change that deletes rows that a person or a harvest wrote goes in a release task, not in a migration. The one exception is a schema change that cannot work without it.
  - `k8s/release-tasks/README.md` is the full account.
- **Scripts provision the cluster, not prose.** Three scripts run in order:
  1. `k8s/bootstrap/provision-host.sh` turns a bare VPS into a machine. Run it as root over a root login. It makes the `ichiroku` and `deploy` accounts and their keys, and optionally `--k3s` and `--lock-root`.
  2. `k8s/bootstrap/install.sh` turns the machine into a cluster.
  3. `k8s/bootstrap/provision-release.sh --unit <unit> --env <env>` makes the cluster ready for one unit's chart. It makes the namespace and the Secrets that `SECRETS` of `unit.env` lists (six for velista, none for the portfolio). The DB URLs are derived from the same generated passwords, and thus they cannot disagree.
- `--check` renders the chart and asserts that each `secretKeyRef` / `configMapKeyRef` it refers to exists. Staging and production run the same three scripts with different arguments. No host script per environment exists. `k8s/README-new-cluster.md` is the runbook for a new machine, in order. It includes the DNS step and the root lockout step, which must happen at a particular moment.
- **CI deploys as `deploy`, an unprivileged account.** The deploy action rsyncs `k8s/` into `~/deploy/<unit>/k8s/` of that user, one copy per unit, and runs helm and kubectl there. This works with no sudo, because `install.sh` writes the k3s kubeconfig world readable. Nothing in the deploy path can assume root or a home directory of `/root`.
- A new deployable app needs these things:
  - A `build:docker` target that mirrors the `project.json` of the existing apps. It has development and production configurations, the `imageName` option, `"context": "dist"`, and `forwardEnv: ["BUILDER_TAG"]`.
  - A matching `src/Dockerfile`.
  - A `deploy:<unit>` tag, and one entry in the `apps` of that unit's chart values (`k8s/helm/<unit>/values.yaml`: `name`, `image`, `hostPrefix`, `path`). Add no environment and no second staging entry.
  - Its e2e project, if it has one, in the `TRIGGERS` of exactly one gate. `units.mjs check` fails otherwise.
  - For a new unit: `k8s/units/<unit>/unit.env`, a chart, the two callers `staging-<unit>.yml` and `release-<unit>.yml`, the environments `<unit>-staging`, `<unit>-production` and `<unit>-production-redeploy` (`k8s/bootstrap/github-environments.sh`), a `TAG_PREFIX` that no other unit's prefix starts with, and the unit in the `unit` choices of `redeploy.yml`.
  - For a plain static or dynamic docker wrapper under `apps/docker` only, the `type:static-docker` / `type:dynamic-docker` tag. CI needs it to pick the app up correctly. A unit image must not carry it, even one with no Angular or Node build (the transcriber): `tools/deploy/units.mjs` reads the tag as "workspace artifact, in no unit", which drops the image from the image scan and the redeploy check.

## Code style

- Prettier is the source of truth (`.prettierrc`): single quotes, 2-space indent, trailing commas (es5) and `arrowParens: always`. It uses three plugins: `prettier-plugin-organize-imports`, `prettier-plugin-organize-attributes` and `prettier-plugin-go-template`. The last one parses `*.yaml.tpl`. The attributes plugin sorts Angular template attributes into groups: outputs, two-way bindings, inputs, structural directives, all other attributes, then `data-*`.
- `*.html` files are linted with `@angular-eslint/template/recommended` and `prettier/prettier`, with the `angular` parser.

## Plan files

- Plan and design documents are in a `plans/` directory next to the app or library they describe. Examples are `apps/landing-v2/plans/` and `libs/shared/localization/rokutranslator/plans/`.
- **Each plan file has the name `NNNN-kebab-title.md`**: a four digit number with leading zeros, then a kebab-case title. The numbers are per `plans/` directory and sequential. They **always start at `0001`** (no `0000`, no files with no number). The next plan in a directory takes the next free number.
- A plan in `plans/` is **part of the build order**: it is in development, or it is next.
- **The plan that you were named is the whole job. Read the others, build none of them.**
  - Read around the task. A plan states the contracts, tokens and rules that adjacent plans already fixed. The surrounding `plans/` directory holds that context. Open all that you need to understand your plan.
  - Code for a plan that nobody asked for is a different act, and that decision is not yours.
  - If plan X needs plan Y or plan Z first, say so and stop. Name the plans and say what each one lacks. Let the user decide to widen the task or not.
  - That is one round trip. The alternative is a pull request three times its expected size. Its reviewer asked for one plan and gets three.
  - Build each part of the named plan that the absent dependency does not block. State plainly the parts that you left out, and the reason.
- A design that is agreed but **not scheduled for development** goes in `plans/backlog/`. That directory is its own number namespace and starts at `0001`. A parked design thus does not use a number in the build sequence. After a backlog plan is picked up, it moves into `plans/` and takes the next free number there. A backlog plan opens with a `> **Status: backlog. Not scheduled for development.**` blockquote. The file thus states its status by itself, not only by its location.
- **An implemented plan names the pull request that implemented it.** The line goes at the top of the file, above the `# NNNN Title` heading. A backlog plan carries its status blockquote in the same position.

  ```markdown
  > **PR:** [#178](https://github.com/IchirokuXVI/nx-portfolio/pull/178)
  ```

  Write it after `gh pr create` returns the URL, and push the amendment onto the same branch. The plan then lands inside the PR that it names. Without it, only a commit message or a release note links a plan to its change. The plan then says nothing about its release or the location of the code.

## Luna Shopper backend

### The harvester is deployed, four switches and a row control it

`luna-shopper-backend-harvester` (plan 0038) fetches prices from supermarket storefronts and store locations from OpenStreetMap. It writes its results into catalog over NATS. It owns the fourth Postgres, after auth, core and catalog. **One of its three run modes fetches nothing.** `FILE_IMPORT` (plan 0081, named `LEAFLET_IMPORT` until plan 0086) reads a JSON document that an admin uploads. The output is identical to the output of a crawl, and only the fetch differs. That is why it is a run here and not a write in catalog.

**It is deployed in both clusters, and both can start a run.** `values.staging.yaml` and `values.production.yaml` both set `enabled: true` and `harvestEnabled: true`. Whether a cluster fetches a storefront is one row for each chain in the database of the harvester (plan 0083). Each row is off by default, and the owner turns one on from the back office. A catalog discovery run is several thousand HTTP requests over many minutes. Price crawls also run here against the compose stack, because the development machine has room for them.

**A preset can start by itself on a schedule, in production only** (plan 0206). A row of `harvest_schedules` names a preset, a time of day, days of the week and a timezone. A 60 second timer in the harvester claims each due row with `FOR UPDATE SKIP LOCKED` and starts the preset through the same `validateRequest` and `start` that a person's start uses, with trigger `SCHEDULED` and no user. Nothing about a schedule lives in memory, so a restart loses no schedule and two harvester processes on one database fire a slot one time. Rules that are easy to break by accident:

- **A schedule needs the row of its chain left on.** A slot of a chain whose row is off starts nothing and is recorded as `REFUSED`, and the schedule view says `SOURCE_DISABLED` before the slot comes. To turn a row on for one run and off after it does not work with a schedule.
- **A slot that cannot start is skipped, not queued.** A late slot runs only if less than half of the gap to the next slot has passed. A run that a deploy stopped is started again one time.
- **An abort is not a failure of the source**, whether a person or a deploy stopped the run. Three failures in a row stop the schedules of a chain until a run that a person starts completes.
- **A schedule is created and switched on only with `acknowledgedAutomaticFetch: true`.** Only a JSON `true` passes, in the gateway and in the harvester.

**The actor id is provisioned, not configured.** `provision-release.sh` generates the uuid by which catalog knows the harvester, one time for each cluster. It keeps the uuid in the Secret of the environment. Both `HARVESTER_ACTOR_ID` and the `SERVICE_ACTOR_IDS` of catalog read that one key. It is not a values field, and `--check` fails without it. That is the point: without it `CatalogClient.actor()` throws and an import writes nothing.

The configuration has **four** switches, because they are four different decisions:

- `lunaShopperBackend.harvester.enabled` (Helm) decides that the service exists in a cluster.
- `HARVEST_ENABLED` decides that an existing pod can start a run.
- `HARVEST_SCHEDULER_ENABLED` (Helm `schedulerEnabled`) decides that a due schedule starts its preset with nobody asking. A tick needs it and `HARVEST_ENABLED` both. It is true in `values.production.yaml` only. Staging and every `luna-slot` keep it false, because two clusters that fetch one chain on one timer double what the chain sees.
- `HARVEST_REFRESH_ENABLED` (Helm `refreshEnabled`) decides that a pod can refresh the price of one product at a shopper's request. It is true in `values.staging.yaml` only, until velista ships the control. It is false everywhere else.

All four have the default false, also in the `.env` that `luna-slot.sh` writes. To start the service, to let it start runs, to let it start runs by itself and to let a shopper start one fetch are four different things. Section 8.1 of plan 0038 and section 10 of plan 0206 explain why they are separate.

**A refresh needs the fourth switch, the second one and the row of the chain** (plan 0216). `HARVEST_REFRESH_ENABLED` alone starts nothing: `HARVEST_ENABLED` must be true too, and the row of the chain must be on. Rules that are easy to break by accident:

- **A refresh is not a run.** It has no `harvest_runs` row and takes no lock that a run takes. A walk never blocks it, and it never blocks a walk or a schedule. Its record is `price_refreshes`.
- **It writes only through `SourceIngest.writeRefreshedPrices`**, which calls the two writes a walk makes. It creates no row, item, candidate, scope or copy target, and a 404 writes no availability. Only `mercadona-api` and `lidl-api` state `refreshesOneProduct`.
- **The cooldowns live in Redis, and no claim is released.** The harvester requires `REDIS_URL` since this plan. Redis that cannot answer refuses every refresh with a 429 and changes nothing for a run.
- **A refresh 403 sets only the blocked key.** It writes nothing to `consecutiveFailures` and nothing to the state of plan 0215.

**The owner hears by email when something fails** (plan 0218). An alert is written when a `MANUAL` or `SCHEDULED` run ends `FAILED` (a chain refusal is its own kind), when the reaper marks a run `STALE`, when a schedule slot ends `REFUSED`, and when the postal code queue gives up on a code. The failure that stops a chain's schedules says so in the same mail. An abort of any kind, a busy chain, a late slot and a failing skip send nothing. Each alert is a row of `harvest_alerts`, written in the transaction of its outcome with a unique key, and a worker sends it through the SMTP relay auth uses. The recipient is the Secret key `HARVEST_ALERT_EMAIL`, never a values field. `provision-release.sh` prompts for it with `--env production` only. Staging and every luna slot leave it empty, so they record each alert as `SUPPRESSED` and send nothing. `POST /v1/admin/harvest/alerts/test` queues one test mail.

**A probe per chain checks the storefront shape** (plan 0219). It reads two to five pages of one chain with the real client and the real parsers, and classifies the result as `PASSED`, `SHAPE_CHANGED`, `BLOCKED`, `UNREACHABLE` or `ERROR`. It obeys the row and the switches as a scheduled run does: it never runs for a chain whose row is off, it starts by itself only where `HARVEST_ENABLED` and `HARVEST_SCHEDULER_ENABLED` are both true (production only), and it waits while a run of the chain is in flight. The interval is `probeIntervalHours` in the row's `config` (24 by default, 0 for never by itself), and an `UNREACHABLE` probe is tried again twice, 30 minutes apart. A probe writes only `source_probes`, and the alert row of a `SHAPE_CHANGED` or `BLOCKED` verdict that changed, or of a third `UNREACHABLE` (plan 0247): no price, no entry, no place and no `consecutiveFailures`. Its checks live in the `probe.ts` of each adapter library, beside the parsers, and the library's opt in live spec calls the same function. A parser change thus updates its probe in the same file set. A scheduled run that reads a chain's storefront starts only after a probe of the chain passed inside the last 15 minutes; otherwise the slot runs one first and is skipped as `SKIPPED_PROBE_FAILED` when it is not `PASSED` (plan 0247). A manual run is never gated.

**A row, not a switch, decides that a chain can be fetched** (plan 0083). The row is `supermarket_sources.enabled`. It is off by default, one for each chain, and the back office writes it through `supermarketSource.setEnabled`. The spawn refuses a run for a source whose row says false, and so does a scheduled start. The rate of a chain is on the same row (`workers` and `maxRequestsPerSecond`). **Do not add an environment variable per chain.** Each one needs changes in four places before a run can start. They are `app-config.ts`, the ConfigMap, `_env.tpl` and both `luna-slot` scripts. The column already exists.

Three rules that are easy to break by accident:

- **`bulk_price` is stored verbatim and never recomputed.** The obvious derivation disagrees with the chain on some products. That field exists only for comparison.
- **The price of each source is stored side by side, and nothing overwrites** (plan 0080). A run writes rows of `item_prices` with its run id. An operator adds an `ADMIN` row beside them. `price_policies` and the seven day protection snapshot of the `ADMIN` row decide on each read which price a shopper sees. The answer is materialized on `supermarket_items`. It is recomputed inside the write that changed it, and by a sixty second sweep after only the clock moved. Never write a price to `supermarket_items` directly. Never decide at write time which source wins.
- **No automated match ever binds a printed name to a product** (plan 0081). A leaflet import resolves an offer through its row in `source_catalog_entries` (plan 0086 folded `source_aliases` into that table). The row is scoped to the chain. For a source with no product id, the row's `externalId` is `entryKey(name, sizeFormat)`, a hash of the normalized printed name and the printed format, and never of the brand. A fuzzy hit inserts a `CANDIDATE` and writes **no price**. Only an admin who accepts one in the queue makes the row `ACTIVE`. That acceptance then writes the price that the row was queued for. It sets `itemId` and never changes the printed `name`. A product rename thus does not stop the next leaflet from a successful resolve.

**One mode, two adapters** (plan 0085). `CATALOG_DISCOVERY` runs against `mercadona-api` or `deza-web`. The run selects between them on `supermarket_sources.adapterKey` and not on the mode. A walk of the whole assortment of a chain is a catalog discovery for a JSON chain and for a page chain alike. `CatalogDiscoveryRunner` is the dispatcher and holds no fetch code of its own. The DEZA half is built around two things, and neither is a detail:

- **It writes no price, ever.** The site prints none. The blank `wpdz-precio-ok` elements in its markup are the hidden prices of the storefront. A parser that reads them writes zeros. A run produces candidate products and availability for each shop, positive **and** negative. The popup names the shops that carry a product. A shop that it did not name thus does not stock the product.
- **Completeness cannot be proven against it.** Each query answers at most 300 rows, with any filter. A capped section is thus split by search term until a pass adds nothing new or a budget of 25 queries ends. The honest artifact is `harvest_runs.report`, which names each section that the budget did not finish. Do not add a number that claims otherwise.

`@portfolio/luna-shopper/mercadona`, `@portfolio/luna-shopper/deza`, `@portfolio/luna-shopper/carrefour`, `@portfolio/luna-shopper/lidl` and `@portfolio/luna-shopper/osm-places` are framework free by hard constraint. They use no TypeORM, no Nest and no database. Each test runs against fixtures in the repository with no network. Refresh those fixtures with the `capture-fixtures` target of each library, never by hand.

**LIDL is the one source whose assortment is not a catalog** (plan 0089). The site publishes the offers of the week and not the stock of a shop. A run is thus a snapshot of a rolling window, and a run each week builds the catalog. Two rules follow, and both are easy to break by accident:

- **A price belongs to an offer region, and dozens of regions exist.** Each store record names its own region. The price scope of a shop is thus read from the source and never derived from its postal code. Do not merge the regions into the two or three groups that agree this week. The format allows a price per region, and a merged model cannot store the week that one region differs.
- **`STORE_DISCOVERY` dispatches on `adapterKey` too.** A chain that publishes its own shop list is read from that chain. All other runs, also each run that the postal code queue starts, are a radius over OpenStreetMap.

- **The committed OpenAPI document must always be current.** A change to any of these can change `apps/luna-shopper-backend/gateway/docs/openapi.json`: a gateway route, a request or response DTO, an error code, a contract schema in `libs/luna-shopper/contracts`. Regenerate the document and commit the diff **before** you finish a change or open a PR:

  ```sh
  npx nx run luna-shopper-backend-gateway:openapi
  ```

- The test suite of the gateway fails on a stale file (`openapi-document.spec.ts`). The PR workflow runs it through `nx affected -t lint test`. A forgotten regeneration is thus a red PR and not silent drift. Never work around that failure with a manual edit of `openapi.json`. It is generated output, and only the generator can write it.

- **`luna-shopper-admin` reads its types out of that document, and regeneration is thus two steps.** `tools/openapi/generate-wire-types.mjs` turns `components.schemas` into `libs/luna-shopper-admin/models/src/lib/wire/wire-types.ts`. The back office uses that file as its view models. Admin plan 0004, section 2, records why that is a deliberate exception to rule D4. Both files are committed output:

  ```sh
  npx nx run luna-shopper-backend-gateway:openapi     # the document
  npx nx run luna-shopper-admin/models:wire-types     # the types read from it
  ```

  `wire-types.spec.ts` fails on a stale second file. `luna-shopper-admin/models` names the gateway as an implicit dependency, and a gateway change thus marks it affected. Do not edit the generated file, and do not add manual types beside it. A shape that the document does not describe is a gap in the document.

## Git workflow

- **To finish a task, push it and open a pull request against `dev`.** Commit, push the branch, then run `gh pr create --base dev`. Do not ask before either step. This standing instruction is the authorization.
- **Wait for the PR checks.** The task does not end with the open PR. Watch the run (`gh pr checks --watch`). After a failure, fix the cause and push again. Do not hand back a red PR.
- **Post the PR link in the conversation** each time you create one. The link is then in the transcript beside its work.
- `main` is off limits: never push to it, never force-push, never merge. A pull request into `dev` is the only way that work lands.
- **Give the PR the title `type(scope): summary`** (Conventional Commits, Angular types). Optionally add `!` before the colon for a breaking change. Add `(plan 0045)` at the end for work that a plan drove. The release notes are generated from these titles. A title that cannot be parsed is thus work that a release omits. `.github/workflows/pr-title.yml` rejects such a title on each PR, also on stacked ones. `CONTRIBUTING.md` has the types, the scope list and the reasons. `tools/release/rules.mjs` is the authority that both the check and the generator read. Check a title before you open the PR:

  ```sh
  node tools/release/release-notes.mjs --check "feat(velista): a card that holds the list (plan 0045)"
  ```

- **Release notes come from `tools/release/release-notes.mjs`**, not from manual work. `node tools/release/release-notes.mjs --from v0.3.1 --to v0.3.2 --out notes.md` groups the merged PRs by section. It skips the rollups from `dev` to `main`, and thus counts nothing two times. It prints each title that it cannot read and does not drop it. Add a new area of the workspace to `SCOPES` in `tools/release/rules.mjs` in the PR that creates the area.

<!-- nx configuration start-->
<!-- Leave the start & end comments to automatically receive updates. -->

## General Guidelines for working with Nx

- To explore the workspace, invoke the `nx-workspace` skill first. It has patterns to query projects, targets and dependencies.
- Run each task (for example build, lint, test, e2e) through `nx` (`nx run`, `nx run-many`, `nx affected`). Do not use the underlying tool directly.
- Put the package manager of the workspace before each nx command (`pnpm nx build`, `npm exec nx test`). This avoids a globally installed CLI.
- You have access to the Nx MCP server and its tools. Use them to help the user.
- For Nx plugin best practices, read `node_modules/@nx/<plugin>/PLUGIN.md`. Not all plugins have this file. Continue without it.
- For a CLI flag that you are not sure of, read `--help` or nx_docs first.

## Scaffolding & Generators

- For scaffolding tasks (new apps, new libraries, project structure, setup), invoke the `nx-generate` skill before you explore or call MCP tools.

## When to use nx_docs

- Use it for advanced configuration options, unfamiliar flags, migration guides, plugin configuration and edge cases.
- Do not use it for basic generator syntax (`nx g @nx/react:app`), standard commands, or things that you already know.
- The `nx-generate` skill handles generator discovery internally. Do not call nx_docs only to find generator syntax.

<!-- nx configuration end-->
