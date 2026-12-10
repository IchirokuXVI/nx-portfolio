# 0218: every release publishes its Android build to Google Play

> Asked for by the owner on 2026-12-10: "uploading a new version with each velista
> version, so new users that download the app don't get the old web version on their
> first load".
>
> Since plan `0180` an installed app replaces its web bundle over the air, so a web
> release needs no new AAB. A person who installs the app today still gets the AAB that
> was last uploaded by hand, with the web bundle of that day inside. Their first screens
> are the old version, until the first check downloads the current bundle and the next
> navigation applies it. After a `nativeApi` bump they stay on the old version until the
> owner builds and uploads an AAB.
>
> **This plan amends D9 and Q6 of plan `0180`** (one flexible prompt for each newer
> version code on Play). D8 below says why and what replaces it.
>
> Prerequisite reading: plan `0167` (the Android project, signing, the flavors), plan
> `0180` (D4 `nativeApi`, D8 the bundle id, D9 Play in-app updates, Q3 the app follows
> the cluster down), k8s plan `0016` (the unit pipelines, D4 the environments) and k8s
> plan `0017` (a Release is per unit). In the code: the files named in "Context".

## Brief for the agent

This plan draws no screen and adds no copy. It changes one rule in
`libs/velista/platform` (target 1), so read "Angular conventions" in `CLAUDE.md` before
you touch that file. The rest is a Node script and a CI job.

### Objective

Each published Release `velista-vX.Y.Z` builds the production AAB at the tag, with the
version code derived from the version, signs it with the upload key, and publishes it to
Google Play after the deploy of that Release succeeded. A person who installs the app
then starts on the web bundle that the cluster serves, and downloads nothing at the
first launch. An installed app sees no Play dialog for a release that changes no native
code.

### Context

Every statement below was read in the checkout (`dev` at `9ed33fd64`) on 2026-12-10.

- **The build exists and runs by hand.** `apps/velista/scripts/build-android.mjs
  --flavor production --bundle` runs `nx build velista --configuration=production
  --skip-nx-cache` with the hosts of the flavor, then `cap sync`, then Gradle
  (`assembleProductionRelease` and `bundleProductionRelease`). It writes
  `dist/apps/velista-android/velista-production-<version>.aab`. `--bundle` refuses a
  build with no `VELISTA_ANDROID_VERSION_CODE`, with no release key, with `--no-ota`,
  with a test public key, and with no committed `apps/velista/ota-keys/production.pub.pem`.
- **Its inputs.** `VELISTA_APP_VERSION` (the bundle version and the `versionName`),
  `VELISTA_ANDROID_VERSION_CODE`, `VELISTA_ANDROID_KEYSTORE_PROPERTIES` (a file with
  `storeFile`, `storePassword`, `keyAlias`, `keyPassword`, where a relative `storeFile`
  is read against the properties file), `VELISTA_JAVA_HOME` (Capacitor 8 needs a Java 21
  toolchain) and `VELISTA_ANDROID_SDK` or `ANDROID_HOME` (platform 36, build tools 35 or
  later).
- **The version code scheme is the owner's**: `major * 1000000 + minor * 1000 + patch`
  (`0.19.0` is `19000`). It is written in plan `0180` and applied by hand today.
  velista's version numbers never go down (`CLAUDE.md`, "A Release is per unit").
- **The built-in bundle id** is `<VELISTA_APP_VERSION>+<first 12 characters of the
  commit>` (`builtinBundleId` in `build-android.mjs`, plan `0180` D8).
  `ota-bundle.mjs` writes the same id into `/ota/android/manifest.json` of the image. An
  app whose built-in bundle the manifest names downloads nothing. The app does not order
  ids: it applies each id that differs from the running one, so an APK that is ahead of
  its cluster goes back to the bundle of the cluster (Q3 of plan `0180`).
- **The release pipeline.** `.github/workflows/release-velista.yml` calls
  `release-unit.yml` with the tag. `release-unit.yml` has the jobs `setup` (the version,
  the image list), `test`, `build` (the bundles in `BUILD_IMAGE`, the signed OTA files,
  the images) and `deploy`. `build` and `deploy` name the environment
  `<unit>-production`, which allows the tags `velista-v*` only. `unit.env` of the unit
  feeds the jobs (`BUILD_ENV_PRODUCTION`, `OTA_PROJECTS`). `BUILD_IMAGE` has no JDK, no
  Android SDK and no git.
- **`redeploy.yml`** deploys an older version's images under
  `<unit>-production-redeploy`. It builds nothing.
- **The Play prompt.** `BundleUpdates._check` in
  `libs/velista/platform/src/lib/bundle-updates.ts` calls `_askFlexibleOnce()` after
  every check that is not forced. That method starts Play's flexible update dialog when
  Play offers a version code above the installed one, one time for each code
  (`StorageKeys.flexibleUpdateAsked`). `_checkManifest` answers `needs-native` when the
  manifest needs a higher `nativeApi` than the APK has.
- **Play.** The app is `app.velista` (the production flavor only). The staging flavor
  `app.velista.staging` is not on Play. Play App Signing holds the app signing key, and
  the key in the owner's keystore is the upload key. Releases exist on the internal
  testing track and on one closed track. Production access is not granted yet. Play
  takes each version code one time for the app, across all tracks.
- **The keystore** is outside the repository, in the main checkout's
  `tmp/velista-android/`. The Google Cloud project of the app is `velista-512817`.

### Target state

1. `BundleUpdates` starts the flexible Play dialog only when a check answers
   `needs-native`. A newer version code on Play alone starts nothing (D8).
2. `apps/velista/scripts/play-publish.mjs` exists, with no new dependency. It derives
   the version code from a version (D2), and it publishes one AAB to a list of tracks
   through the Google Play Developer Publishing API, in a way that a second run of the
   same version repeats safely (D5). `play-publish.node-test.mjs` covers it.
3. `k8s/units/velista/unit.env` names `PLAY_PROJECTS="velista"`,
   `PLAY_PACKAGE="app.velista"` and `PLAY_TRACKS` (D6). The portfolio's `unit.env` names
   none, and its release runs no Android job.
4. `release-unit.yml` has a job `android` that needs `setup` and `deploy` (D1). It
   checks out the tag, builds the AAB on the runner, proves that the cluster serves the
   same bundle id (D3), and runs `play-publish.mjs`. It publishes only where the
   variable `PLAY_PUBLISH` of the environment is `true` (D9).
5. `apps/velista/README.md` and `CLAUDE.md` say that a release publishes its own AAB,
   name the secrets and the variables, and replace the sentence "After a `--bump`, build
   and upload a new AAB".

### Scope

In scope: the five items above.

Out of scope, and not to be built here:

- Anything under `apps/velista/android`. A change there moves the fingerprint of
  `native-api.json`, and this plan needs none.
- `stage-unit.yml`, `redeploy.yml` and the staging flavor (D10).
- The store listing, screenshots, the content declarations and the tester lists.
- A rollout percentage on the production track (Q2).

### Constraints

- No step prints a secret, and no step runs with `set -x` while one is in its
  environment. The repository's Actions logs are public.
- Each action is pinned by commit SHA, as every action in the workflow is.
- The keystore and its properties file exist only under `$RUNNER_TEMP`, and a step with
  `if: always()` removes them.
- `play-publish.mjs` uses `node:` modules and the global `fetch` only.
- The job changes nothing that `deploy` or another job reads. No job needs `android`.

### Action boundaries

- Do not create the Google Cloud service account, the identity pool, the Play Console
  user or any GitHub secret. Section 5 is the owner's.
- Do not publish to Play from a development machine, also not to test. A version code
  that Play took is gone for good.
- Do not set `PLAY_PUBLISH`. The owner sets it (D9).

### Progress evidence

- `npx nx test velista/platform` passes with the specs of target 1.
- `node --test apps/velista/scripts/play-publish.node-test.mjs` passes.
- `node tools/deploy/units.mjs check` passes.
- A local run of the build command of the job, with a throwaway keystore, writes the
  AAB. State the wall time in "What the build decided".
- The first Release after the owner's setup, with `PLAY_PUBLISH` unset: the `android`
  job builds, proves the bundle id, runs `play-publish.mjs --check` and stays green.
  Section 4 has the rows that only a real Release proves.

## 1. Problem

Two numbers describe what a new user gets: the bundle inside the AAB on Play, and the
bundle that the cluster serves. Today they differ after every release, because nothing
uploads an AAB unless the owner does it. The last upload that plan `0180` records was
`19000` (`0.19.0`) on 2026-11-04, and production has had at least one release since
(`0.20.0`). The builder reads the real state in the Play Console listing of `--check`.

The cost has three parts. The first launch shows an old interface. The first launch
downloads a whole bundle on a phone that just downloaded the app. A release that bumps
`nativeApi` reaches nobody until a manual build, which needs the owner's machine, the
keystore and about ten minutes in the Play Console.

Publishing each release has one side effect that this plan must remove first. Every
installed app would see Play's update dialog one time for each release, because the app
asks for a flexible update whenever Play offers a higher version code. That is the
opposite of what plan `0180` is for.

## 2. Decisions

- **D1. The AAB is published after the deploy, in its own job.** `android` has
  `needs: [setup, deploy]` and runs only when `deploy` succeeded. An AAB that reaches
  Play before its cluster would boot a bundle that is ahead of the manifest, and the app
  would then go back to the older bundle (Q3 of plan `0180`). A job of its own also
  means that "Re-run failed jobs" publishes this exact version again with no deploy. A
  red `android` job leaves production deployed and Play one release behind, which is
  the state of today.
- **D2. The version code comes from the version, in one function.**
  `major * 1000000 + minor * 1000 + patch`. The function refuses a version with a
  suffix (`0.21.0-rc.1`), a minor or a patch above 999, and a result above 2100000000,
  which is Play's limit. The job passes the result as `VELISTA_ANDROID_VERSION_CODE`.
  The README names the same function for a build by hand.
- **D3. The job proves that Play and the cluster agree before it publishes.** After the
  build it reads `https://<the unit's app host>/ota/android/manifest.json` and compares
  the bundle id in it with `<version>+<first 12 characters of HEAD>`. A difference
  fails the job before any call to Play. The tag commit, the version and
  `BUILD_ENV_PRODUCTION` are the same in both builds, so the ids are equal by
  construction. The check is for the day one of the three drifts. The host comes from
  `VELISTA_APP_URL` in `BUILD_ENV_PRODUCTION` of `unit.env`.
- **D4. The build runs on the runner, with the toolchain stated in the workflow.**
  `actions/setup-java` with Temurin 21, and the runner's own Android SDK
  (`ANDROID_HOME`). The job installs `platforms;android-36` and the build tools with
  `sdkmanager` when the runner image lacks them. `./.github/actions/workspace` restores
  `node_modules` as in the `build` job. The job exports the pairs of
  `BUILD_ENV_PRODUCTION`, although the script's own production hosts are the same
  today: `unit.env` is the authority, and the script lets an exported host win. No
  Gradle cache is restored: a release build that runs a few times each month gains
  little, and a cache is one more input to a signed artifact.
- **D5. The upload is our own script, and a second run is safe.** `play-publish.mjs`
  takes an access token from the environment and makes these calls: insert an edit,
  list the bundles of the edit, upload the AAB when its version code is not in the
  list, set each track of `PLAY_TRACKS` to one release (`versionCodes: [<code>]`,
  `status: completed`, `name: <version>`), commit the edit. A run that finds the code
  on Play and on every track deletes its edit and reports that nothing was left to do.
  `--check` makes only the reading calls and deletes the edit, so it proves the
  credential and the package name and changes nothing.
  - Rejected: `r0adkll/upload-google-play`. A third party action would hold the
    credential, and it answers a version code that Play already has with an error, so a
    rerun of the job is red.
  - Rejected: fastlane `supply`. It needs a Ruby toolchain for five HTTP calls.
  - Rejected: the Gradle Play Publisher plugin. It changes `apps/velista/android`,
    which moves the native fingerprint, and it puts the credential inside Gradle.
- **D6. The tracks are a line of `unit.env`.** `PLAY_TRACKS="internal alpha"`: the
  internal track, which Play does not review, and the closed track that today's testers
  install from. Verify the API name of the closed track with one `tracks.list` call in
  `--check` and state it in "What the build decided". When production access is
  granted, the owner adds `production` to that line (Q2). One edit sets all the tracks,
  so the version code is uploaded one time.
- **D7. Google sign in with no stored key.** The job gets a short lived access token
  through Workload Identity Federation: `google-github-actions/auth`, pinned by SHA,
  with `token_format: access_token` and the scope
  `https://www.googleapis.com/auth/androidpublisher`. The job has
  `permissions: id-token: write`. The identity provider accepts one subject only,
  `repo:IchirokuXVI/nx-portfolio:environment:velista-production`. That environment
  allows the tags `velista-v*` only, so no branch and no pull request can get a token.
  The provider name and the service account email are variables of the environment
  (`PLAY_WORKLOAD_IDENTITY_PROVIDER`, `PLAY_SERVICE_ACCOUNT`), not secrets: they are
  identifiers, and they open nothing without a token of that subject. When velista
  moves to its own repository, the subject changes with it. Q1 has the alternative.
- **D8. The app asks for a flexible Play update only when a bundle needs a newer
  native layer.** `_check` calls `_askFlexibleOnce()` only when `_checkManifest`
  answered `needs-native`. The record of one prompt for each version code stays, and so
  does the install of a flexible update that finished its download (`flexibleReady`).
  The immediate flow for a refused build does not change. For a release with no native
  change, an installed app already has the new web bundle over the air, and Play's own
  automatic update replaces the APK later with no dialog. This amends D9 and Q6 of
  plan `0180`, where a newer code on Play alone was enough to ask.
- **D9. A variable turns publishing on, and the owner sets it one release after this
  plan ships.** The first step of the job reads `vars.PLAY_PUBLISH`. Unless it is
  `true`, the job builds, proves the bundle id, runs `play-publish.mjs --check` when
  the credential variables exist, writes one summary line, and stays green. The reason
  for the delay is D8: its change reaches phones over the air with the Release that
  carries this plan. A phone that still runs the older bundle would show the dialog for
  the first automatic upload. Set the variable on the environment `velista-production`
  only, never on the repository: `vars.PLAY_PUBLISH` resolves a repository variable
  too. The same variable is the off switch.
- **D10. Only a Release publishes.** Staging has no Play app. A redeploy of an older
  version publishes nothing: Play cannot go back to a lower version code, and the app
  follows the cluster down over the air.
- **D11. The job keeps the AAB as a workflow artifact for 14 days.** After a failed
  publish the owner can upload that file by hand. The repository is public and so is
  the artifact. The AAB holds what Play hands to every phone and no secret.
- **D12. The upload key lives in the environment's secrets.**
  `VELISTA_ANDROID_KEYSTORE` (the `.jks` in base64), `VELISTA_ANDROID_KEYSTORE_PASSWORD`,
  `VELISTA_ANDROID_KEY_PASSWORD` and `VELISTA_ANDROID_KEY_ALIAS`, on
  `velista-production`. The job decodes the keystore, writes the properties file beside
  it under `$RUNNER_TEMP`, and names it in `VELISTA_ANDROID_KEYSTORE_PROPERTIES`. An
  empty secret fails the job with a message that names it, before the build. This is
  the upload key, not the app signing key. If it leaks, Play support resets it and the
  app keeps its identity.

## 3. Build targets, in order

### Target 1: the Play prompt follows `needs-native`

`libs/velista/platform/src/lib/bundle-updates.ts` and its spec. `_check` passes the
outcome on and asks only for `needs-native` (D8). Specs: a newer code on Play with a
bundle that fits starts no dialog. A `needs-native` outcome starts one, one time for
each code. A forced check starts none. A downloaded flexible update still installs.
Update the comment above `_askFlexibleOnce` and the paragraph "When a change needs an
AAB" of the README.

### Target 2: `play-publish.mjs`

Beside the other scripts of `apps/velista/scripts`, in their style: pure functions that
are exported and tested, and a `main` that only wires them.

- `versionCodeOf(version)` per D2. `--version-code <version>` prints it, for the job
  and for a build by hand.
- `publish({ fetch, token, packageName, aab, versionCode, name, tracks, check })` per
  D5. It takes `fetch` as an argument, so the spec passes a double.
- Every failed call fails the run with the HTTP status and Google's `error.message`.
  The token is never part of a message.
- The spec covers: the version code table and its refusals, a first publish, a second
  run that finds the code on every track, a run that finds the code uploaded but one
  track without it, `--check`, and a failed commit that leaves a message with the
  status.
- Read the Publishing API reference before you write the calls (`edits.insert`,
  `edits.bundles.list`, `edits.bundles.upload`, `edits.tracks.update`, `edits.commit`,
  `edits.delete`) and name the pages in a "Sources checked" section at the end of this
  plan. This plan was written from memory of that API, not from its pages.
- Run the spec where the other `*.node-test.mjs` files of the app run (read
  `apps/velista/project.json` and the README line that lists them).

### Target 3: the job

- `unit.env` of velista gets `PLAY_PROJECTS`, `PLAY_PACKAGE` and `PLAY_TRACKS`, each
  with a comment in the style of `OTA_PROJECTS`. `setup` puts `PLAY_PROJECTS` in an
  output, and `android` has `if: needs.setup.outputs.play != ''` beside the test on
  `deploy`.
- The steps, in order: checkout at the tag, Node, the workspace, Java 21, the SDK
  packages, the version code, the keystore (D12), the build, the bundle id proof (D3),
  the artifact (D11), the Google sign in (D7), `play-publish.mjs` with or without
  `--check` (D9), the summary line, the cleanup.
- The summary line names the version, the version code, the tracks and what happened:
  published, already on Play, or built and not published.
- If `tools/deploy/units.mjs check` reads the keys of `unit.env`, teach it the three
  new ones.

### Target 4: docs

`apps/velista/README.md` gets a section "A release publishes its own AAB": what the job
does, the secrets and variables, D9, what a red job means and how to upload the kept
AAB by hand. `CLAUDE.md` gets one bullet under "Docker & CI/CD", beside the OTA bullet.
Add an amendment line to D9 of plan `0180` that names this plan.

## 4. Verification

Only a real Release can prove the publishing path. The rows, in the order they happen:

| Row | When | Proof |
| --- | --- | --- |
| 1 | The pull request | The specs of targets 1 and 2, `units.mjs check`, and a local AAB build with a throwaway keystore. |
| 2 | The first Release with this plan, `PLAY_PUBLISH` unset | `android` is green. The summary says built and not published. `--check` listed the tracks. The artifact holds the AAB. |
| 3 | The same Release, on a phone | An installed app takes the bundle over the air. Play shows no dialog. |
| 4 | The next Release, `PLAY_PUBLISH=true` | The summary says published. The Play Console shows the version code on each track of `PLAY_TRACKS`. |
| 5 | The same Release | "Re-run failed jobs" is not available on a green job, so run the job again with "Re-run all jobs" only if the owner agrees to a second deploy. If not, the second run case stays proven by the spec alone. Say which in the pull request. |
| 6 | The same Release, on a phone with the app installed | No Play dialog. The web bundle arrived over the air before Play offered the APK. |
| 7 | The same Release, a fresh install from the track | The app opens on the current version and requests no bundle zip (the manifest names the built-in bundle). Play can take up to an hour to hand out a new build. |

Rows 2 to 7 need the owner. Write the result of each one into "What the build decided".

## 5. What the owner sets up, one time

Before the pull request merges, verify each command below against Google's current
documentation, and correct this section if a flag changed.

1. **Google Cloud, project `velista-512817`.** Enable the Google Play Android Developer
   API, the IAM Service Account Credentials API and the Security Token Service API.
   Create the service account `play-publisher`. Create a workload identity pool with
   one OIDC provider for `https://token.actions.githubusercontent.com`, whose attribute
   condition is `assertion.sub == 'repo:IchirokuXVI/nx-portfolio:environment:velista-production'`.
   Give that subject the role `roles/iam.workloadIdentityUser` on the service account.
2. **Play Console.** Under "Users and permissions", invite the email of the service
   account. Give it the release permissions for the app Velista only (testing tracks,
   and production when Q2 is decided). A new API user can need a day before Play
   accepts its calls.
3. **GitHub, environment `velista-production`.** The variables
   `PLAY_WORKLOAD_IDENTITY_PROVIDER` and `PLAY_SERVICE_ACCOUNT`. The four secrets of
   D12. From the main checkout, in Git Bash:

   ```sh
   base64 -w0 tmp/velista-android/velista-release.jks | gh secret set VELISTA_ANDROID_KEYSTORE --env velista-production
   gh secret set VELISTA_ANDROID_KEYSTORE_PASSWORD --env velista-production
   gh secret set VELISTA_ANDROID_KEY_PASSWORD --env velista-production
   gh secret set VELISTA_ANDROID_KEY_ALIAS --env velista-production
   ```

   The last three commands prompt for the value, so no password enters the shell
   history.
4. **One release later**, `gh variable set PLAY_PUBLISH --env velista-production --body true` (D9).

## 6. Failure cases

| Case | What happens | Decision |
| --- | --- | --- |
| The AAB build fails | `android` is red. Production is deployed, Play keeps the last AAB, phones update over the air. | D1 |
| A secret or a variable is absent | With `PLAY_PUBLISH` unset: the job says which one and stays green. With it `true`: red before the build. | D9, D12 |
| The manifest names another bundle id | Red before any call to Play. | D3 |
| Play refuses the commit (a rejected change waits in the console, or the API user lost a permission) | Red, with Google's message. The AAB is in the artifact. The owner clears the console and reruns the job. | D5, D11 |
| The job is rerun after a publish | It finds the code on every track and changes nothing. | D5 |
| A publish stopped between the upload and the commit | Nothing was committed, so Play has no such version code. The rerun uploads again. Verify this against the API reference in target 2. | D5 |
| A redeploy of an older version | Publishes nothing. Phones follow the cluster down over the air. A fresh install starts on the newer built-in bundle and goes back at the first check. | D10 |
| A version with a suffix | The job refuses it before the build, with the rule of D2. | D2 |
| The closed track's review rejects a build | The build stays on the internal track. Later releases replace it on the closed track. | D6 |

## 7. Questions for the owner

- **Q1. Workload Identity Federation, or a service account key in a secret?**
  Recommended: federation (D7). No long lived key exists, and only a `velista-v*` tag
  can get a token. The cost is step 1 of section 5, about six commands one time. A JSON
  key in `velista-production` is simpler to set up, and it is valid until someone
  deletes it.
- **Q2. Which tracks, and what happens on production?** Recommended now: `internal`
  and the closed track (D6). When production access is granted, add `production` at
  full rollout: a release reached the cluster and passed its gates before this job
  runs, and the web bundle of a bad release is corrected over the air. The alternative
  is a manual promotion in the console for each release, which brings back the gap this
  plan closes for people who install from the store.
- **Q3. Release notes on Play?** Recommended: none. Play accepts a release with no
  notes, and the notes of a GitHub Release are written for developers. A fixed line in
  Spanish is the cheap alternative.
- **Q4. The delay of D9.** Recommended: keep it. Without it, each phone that has not
  yet taken the bundle of this plan shows one Play dialog for the first automatic
  upload. If one dialog is acceptable, the owner sets `PLAY_PUBLISH` before the first
  Release.

## What the build decided

(The builder writes this section.)
