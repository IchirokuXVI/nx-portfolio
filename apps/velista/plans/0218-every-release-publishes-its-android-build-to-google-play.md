> **PR:** [#1197](https://github.com/IchirokuXVI/nx-portfolio/pull/1197)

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
   the version code from a version and refuses any version that is not `X.Y.Z` of
   digits (D2), and it publishes one AAB to a list of tracks
   through the Google Play Developer Publishing API, in a way that a second run of the
   same version repeats safely (D5). `play-publish.node-test.mjs` covers it.
3. `k8s/units/velista/unit.env` names `PLAY_PROJECTS="velista"`,
   `PLAY_PACKAGE="app.velista"` and `PLAY_TRACKS` (D6). The portfolio's `unit.env` names
   none, and its release runs no Android job. `units.mjs check` holds `PLAY_PROJECTS` to
   one project and requires `PLAY_PACKAGE` and `PLAY_TRACKS` beside it.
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
- A staged rollout on the production track. Q2 decided full rollout.
- Release notes on Play. Q3 decided none.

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
- The first Release after the owner's setup publishes. Section 4 has the rows that
  only a real Release proves.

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
  suffix (`0.21.0-rc.1`), a leading `v`, anything that is not exactly `X.Y.Z` of
  digits, a minor or a patch above 999, a result of 0, and a result above 2100000000,
  which is Play's limit. The job passes the result as `VELISTA_ANDROID_VERSION_CODE`.
  The README names the same function for a build by hand. `setup` accepts a suffixed
  version, so such a Release deploys, and then `android` goes red at the version code
  step, before the build.
- **D3. The job proves that Play and the cluster agree before it publishes.** After the
  build it reads `https://<the unit's app host>/ota/android/manifest.json` and compares
  the bundle id in it with `<version>+<first 12 characters of HEAD>`. A difference
  fails the job before any call to Play. The tag commit, the version and
  `BUILD_ENV_PRODUCTION` are the same in both builds, so the ids are equal by
  construction. The check is for the day one of the three drifts. The host comes from
  `VELISTA_APP_URL` in `BUILD_ENV_PRODUCTION` of `unit.env`. The manifest field is
  `bundle`. A pod of the previous release can still answer just after the deploy, so
  the job reads the manifest up to 6 times, 10 seconds apart.
- **D4. The build runs on the runner, with the toolchain stated in the workflow.**
  `actions/setup-java` with Temurin 21, and the runner's own Android SDK
  (`ANDROID_HOME`). Java 21 is required, not optional: `ubuntu-latest` is Ubuntu 26.04
  since November 2026, and its default Java is 25. The runner image has platform
  `android-36` and build tools 35.0.0 (the default of AGP 8.13.2), so the SDK step
  installs nothing today. It installs either one only when the image lacks it, with
  `sdkmanager`. `./.github/actions/workspace` restores `node_modules` as in the `build`
  job. The job exports the pairs of `BUILD_ENV_PRODUCTION`, although the script's own
  production hosts are the same today: `unit.env` is the authority. An exported host
  (any of `VELISTA_APP_URL`, `LUNA_GATEWAY_URL`, `LUNA_REALTIME_URL`) also turns OTA off
  in `build-android.mjs`, which reads it as a build for a slot, and `--bundle` does not
  refuse that. The job therefore sets `VELISTA_OTA_URL` to
  `<VELISTA_APP_URL>/ota/android/` beside the pairs. No Gradle cache is restored: a
  release build that runs a few times each month gains little, and a cache is one more
  input to a signed artifact.
- **D5. The upload is our own script, and a second run is safe.** `play-publish.mjs`
  takes an access token from the environment and makes these calls, in order:
  `edits.insert`; `edits.bundles.list` and `edits.tracks.list`;
  `edits.bundles.upload`, only when the code is not known; `edits.tracks.update` for
  each track of `PLAY_TRACKS` that has no `completed` release holding the code (one
  release: `versionCodes: [<code>]`, `status: completed`, `name: <version>`);
  `edits.commit` with no query parameter. The code is known when the bundle list or any
  release of any track holds it. The bundle list alone is not proof: the reference says
  it holds "all current" bundles and does not define current. A release names its
  `versionCodes` as strings, and a bundle names its `versionCode` as a number. A run
  that finds the code on every track deletes its edit (`edits.delete`) and reports
  that nothing was left to do, and so does a failed call before it fails the run. The
  upload is a simple media upload (`uploadType=media`, `application/octet-stream`)
  with a 10 minute timeout; the AAB is about 7 MB. The script retries nothing: a rerun
  of the job is the retry. `--check` makes only the reading calls, deletes the edit and
  reports each name of `PLAY_TRACKS` that Play does not list, with Play's own names, so
  it proves the credential, the package name and the track names and changes nothing.
  A publish fails on such a name before any upload.
  - Rejected: `r0adkll/upload-google-play`. A third party action would hold the
    credential, and it answers a version code that Play already has with an error, so a
    rerun of the job is red.
  - Rejected: fastlane `supply`. It needs a Ruby toolchain for five HTTP calls.
  - Rejected: the Gradle Play Publisher plugin. It changes `apps/velista/android`,
    which moves the native fingerprint, and it puts the credential inside Gradle.
- **D6. The tracks are a line of `unit.env`.** `PLAY_TRACKS="internal alpha"`: the
  internal track, which Play does not review, and the closed track that today's testers
  install from. These names are not verified. Google's tracks guide names the internal
  testing track `qa` today and names `alpha` only in examples; older tools say
  `internal`; a custom closed track has its own name. The script therefore trusts no
  name: the first check run of the job (`PLAY_PUBLISH` unset, the sign in configured)
  prints Play's names in the summary, and the owner corrects the line in `unit.env`
  before setting `PLAY_PUBLISH` if a name differs. When production access is
  granted, the owner adds `production` to that line, at full rollout (the owner, Q2). One edit sets all the tracks,
  so the version code is uploaded one time. `PLAY_PROJECTS` names exactly one project,
  and `units.mjs check` enforces it, with `PLAY_PACKAGE` and `PLAY_TRACKS` required
  beside it.
- **D7. Google sign in with no stored key (the owner, Q1).** The job gets a short lived access token
  through Workload Identity Federation: `google-github-actions/auth` v3.0.0, pinned by
  SHA, with `token_format: access_token`, the scope
  `https://www.googleapis.com/auth/androidpublisher`, `access_token_lifetime: 1800s`,
  `create_credentials_file: false` and `export_environment_variables: false` (by
  default the action writes a credentials file into the workspace). The service account
  needs only `roles/iam.workloadIdentityUser` for the subject below. The job has
  `permissions: id-token: write`. Both callers of `release-unit.yml`,
  `release-velista.yml` and `release-portfolio.yml`, grant `id-token: write` too,
  because GitHub checks a called job's permissions before any job runs, also for a job
  whose `if` is false. No identity provider accepts the portfolio's subject. The
  identity provider accepts one subject only,
  `repo:IchirokuXVI/nx-portfolio:environment:velista-production`. That environment
  allows the tags `velista-v*` only, so no branch and no pull request can get a token.
  The provider name and the service account email are variables of the environment
  (`PLAY_WORKLOAD_IDENTITY_PROVIDER`, `PLAY_SERVICE_ACCOUNT`), not secrets: they are
  identifiers, and they open nothing without a token of that subject. GitHub has an
  immutable subject format (`repo:OWNER@ID/REPO@ID:...`) for repositories created,
  renamed or transferred after 2026-07-15. This repository uses the classic form today
  (`use_immutable_subject: false`). A rename, a transfer or the move of velista to its
  own repository changes the subject, so the provider condition and the binding must be
  made again then.
- **D8. The app asks for a flexible Play update only when a bundle needs a newer
  native layer.** `_check` calls `_askFlexibleOnce()` only when `_checkManifest`
  answered `needs-native`. The record of one prompt for each version code stays, and so
  does the install of a flexible update that finished its download (`flexibleReady`).
  The immediate flow for a refused build does not change. For a release with no native
  change, an installed app already has the new web bundle over the air, and Play's own
  automatic update replaces the APK later with no dialog. This amends D9 and Q6 of
  plan `0180`, where a newer code on Play alone was enough to ask.
- **D9. A variable turns publishing on, and the owner sets it before the first
  Release.** The fourth step of the job, after the checkout, Node and the workspace,
  reads `vars.PLAY_PUBLISH`. Unless it is exactly `true`, the job builds and proves the
  bundle id (a failed build or a failed proof is still red). It signs in and runs
  `play-publish.mjs --check` when both `PLAY_*` variables and `PLAY_PACKAGE` and
  `PLAY_TRACKS` exist; a refused sign in or a failed check stays green, and the summary
  says so. It writes one summary line and stays green. With a keystore secret absent, a
  throwaway key made in the job signs the build, so the toolchain is proven before the
  owner's setup; that AAB is not kept and not published. The variable is
  the off switch, and it lets the pull request merge before the owner's setup of
  section 5 is complete. Set it on the environment `velista-production` only, never on
  the repository: `vars.PLAY_PUBLISH` resolves a repository variable too. Publishing
  does not wait for the change of D8 to reach phones (the owner, Q4). A phone that
  still runs an older bundle when the first automatic upload reaches Play shows the
  flexible dialog one time. Only testers have the app today. After that bundle applied,
  a dialog appears only for a `needs-native` outcome.
- **D10. Only a Release publishes.** Staging has no Play app. A redeploy of an older
  version publishes nothing: Play cannot go back to a lower version code, and the app
  follows the cluster down over the air.
- **D11. The job keeps the AAB as a workflow artifact for 14 days.** After a failed
  publish the owner can upload that file by hand. It is kept only when the upload key
  signed it. The repository is public and so is
  the artifact. The AAB holds what Play hands to every phone and no secret.
- **D12. The upload key lives in the environment's secrets.**
  `VELISTA_ANDROID_KEYSTORE` (the `.jks` in base64), `VELISTA_ANDROID_KEYSTORE_PASSWORD`,
  `VELISTA_ANDROID_KEY_PASSWORD` and `VELISTA_ANDROID_KEY_ALIAS`, on
  `velista-production`. The job decodes the keystore, writes the properties file beside
  it under `$RUNNER_TEMP`, and names it in `VELISTA_ANDROID_KEYSTORE_PROPERTIES`. The
  properties file is escaped for `java.util.Properties`. With `PLAY_PUBLISH` true, an
  empty secret fails the job with a message that names it, before the build. The job
  checks the keystore, the password and the alias with `keytool` before the build and
  names the secrets on a failure. This is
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
  `edits.bundles.list`, `edits.tracks.list`, `edits.bundles.upload`,
  `edits.tracks.update`, `edits.commit`, `edits.delete`) and name the pages in a
  "Sources checked" section at the end of this plan. This plan was written from memory
  of that API, not from its pages. D5 now states the calls as built.
- Run the spec where the other `*.node-test.mjs` files of the app run (read
  `apps/velista/project.json` and the README line that lists them).

### Target 3: the job

- `unit.env` of velista gets `PLAY_PROJECTS`, `PLAY_PACKAGE` and `PLAY_TRACKS`, each
  with a comment in the style of `OTA_PROJECTS`. `setup` puts `PLAY_PROJECTS` in an
  output, and `android` has `if: needs.setup.outputs.play != ''` beside the test on
  `deploy`.
- The steps, in order: checkout at the tag, Node, the workspace, the mode (D9), Java
  21, the SDK packages, the version code, the keystore (D12), the build, the bundle id proof (D3),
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
| 1 | The pull request | The specs of targets 1 and 2, `units.mjs check`, and a local AAB build with a throwaway keystore. Done. |
| 2 | A Release before the owner's setup is complete, if one happens | `android` is green. The summary says built and not published. The artifact holds the AAB. |
| 3 | The first Release with `PLAY_PUBLISH=true` | The summary says published. The Play Console shows the version code on each track of `PLAY_TRACKS`. |
| 4 | The same Release, on a phone with the app installed | The web bundle arrives over the air. A phone that had not applied it when Play offered the APK shows the flexible dialog one time (D9). |
| 5 | The same Release, a fresh install from the track | The app opens on the current version and requests no bundle zip (the manifest names the built-in bundle). Play can take up to an hour to hand out a new build. |
| 6 | The Release after it, with no native change | Published. No phone shows a Play dialog. |
| 7 | A second run of a published version | "Re-run failed jobs" is not available on a green job, and "Re-run all jobs" deploys again. Run it only if the owner agrees. If not, the spec alone proves the second run. Say which in the pull request. |

Rows 2 to 7 need the owner. Write the result of each one into "What the build decided".

## 5. What the owner sets up, one time

The commands below were checked against the gcloud reference and Google's "Workload
Identity Federation with deployment pipelines" page on 2026-12-11. The pool id `github`
and the provider id `nx-portfolio` are the builder's choice.

1. **Google Cloud, project `velista-512817`.** Enable four APIs (IAM, IAM Service
   Account Credentials, Security Token Service, Google Play Android Developer), create
   the service account `play-publisher`, a workload identity pool with one OIDC provider
   for GitHub that accepts the one subject, and the binding of that subject to the
   service account. The binding member uses the project number, not the id.

   ```sh
   PROJECT_ID=velista-512817
   PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')
   SUBJECT='repo:IchirokuXVI/nx-portfolio:environment:velista-production'

   gcloud services enable iam.googleapis.com iamcredentials.googleapis.com \
     sts.googleapis.com androidpublisher.googleapis.com --project="$PROJECT_ID"

   gcloud iam service-accounts create play-publisher \
     --project="$PROJECT_ID" --display-name="Play publisher"

   gcloud iam workload-identity-pools create github \
     --project="$PROJECT_ID" --location="global" --display-name="GitHub Actions"

   gcloud iam workload-identity-pools providers create-oidc nx-portfolio \
     --project="$PROJECT_ID" --location="global" --workload-identity-pool="github" \
     --display-name="nx-portfolio" \
     --issuer-uri="https://token.actions.githubusercontent.com" \
     --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository" \
     --attribute-condition="assertion.sub == '${SUBJECT}'"

   gcloud iam service-accounts add-iam-policy-binding \
     "play-publisher@${PROJECT_ID}.iam.gserviceaccount.com" --project="$PROJECT_ID" \
     --role="roles/iam.workloadIdentityUser" \
     --member="principal://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/github/subject/${SUBJECT}"

   gcloud iam workload-identity-pools providers describe nx-portfolio \
     --project="$PROJECT_ID" --location="global" --workload-identity-pool="github" \
     --format="value(name)"
   ```

   The last command prints the value of `PLAY_WORKLOAD_IDENTITY_PROVIDER`.
   `PLAY_SERVICE_ACCOUNT` is `play-publisher@velista-512817.iam.gserviceaccount.com`.
   No page settles whether Google matches the issuer with or without a trailing slash:
   the auth action's README writes it without one, Google's page with one.
2. **Play Console.** Under "Users and permissions", invite the email of the service
   account. Google's getting started page says that linking a Google Cloud project is
   no longer needed. Give it, for the app Velista only, "Release apps to testing
   tracks", and on the day production is added, "Release to production, exclude
   devices, and use Play App Signing". Google documents no delay for a new API user;
   by experience, a new API user can need a day before Play accepts its calls.
3. **GitHub, environment `velista-production`.** The variables
   `PLAY_WORKLOAD_IDENTITY_PROVIDER` and `PLAY_SERVICE_ACCOUNT`. The four secrets of
   D12. From the main checkout, in Git Bash:

   ```sh
   gh variable set PLAY_WORKLOAD_IDENTITY_PROVIDER --env velista-production --body "<the value step 1 printed>"
   gh variable set PLAY_SERVICE_ACCOUNT --env velista-production --body play-publisher@velista-512817.iam.gserviceaccount.com
   base64 -w0 tmp/velista-android/velista-release.jks | gh secret set VELISTA_ANDROID_KEYSTORE --env velista-production
   gh secret set VELISTA_ANDROID_KEYSTORE_PASSWORD --env velista-production
   gh secret set VELISTA_ANDROID_KEY_PASSWORD --env velista-production
   gh secret set VELISTA_ANDROID_KEY_ALIAS --env velista-production
   ```

   The last three commands prompt for the value, so no password enters the shell
   history.
4. **Check the track names.** Publish one Release, or wait for the next, with
   `PLAY_PUBLISH` unset. Read the summary line of `android`. If Play's track names
   differ from `PLAY_TRACKS` in `k8s/units/velista/unit.env`, correct that line first.
5. **When steps 1 to 4 are done**, `gh variable set PLAY_PUBLISH --env velista-production --body true` (D9).

## 6. Failure cases

| Case | What happens | Decision |
| --- | --- | --- |
| The AAB build fails | `android` is red. Production is deployed, Play keeps the last AAB, phones update over the air. | D1 |
| A secret or a variable is absent | With `PLAY_PUBLISH` not `true`: the job says which one and stays green. A keystore secret absent means a throwaway key signs and the AAB is not kept. The sign in and `--check` run only when both `PLAY_*` variables, `PLAY_PACKAGE` and `PLAY_TRACKS` exist, and a refused sign in or a failed check stays green. With it `true`: red before the build. | D9, D12 |
| The manifest names another bundle id | Red before any call to Play. | D3 |
| Play refuses the commit (a rejected change waits in the console, or the API user lost a permission) | Red, with Google's message. The AAB is in the artifact. `changesNotSentForReview` exists for an app in a rejected state, and the script does not send it, so such a commit is red. The owner clears the console and reruns the job. | D5, D11 |
| The job is rerun after a publish | It finds the code on every track and changes nothing. | D5 |
| A publish stopped between the upload and the commit | Google's edits guide says that an edit changes nothing until it is committed, and that the uploads of a discarded edit are lost. It does not say in words that the version code stays free, so the rerun's second upload is not proven by documentation. Opening an edit also invalidates the same user's other open edit. | D5 |
| `PLAY_TRACKS` names a track Play does not list | A publish is red before any upload, and the message lists Play's names. A check run reports it in the summary and stays green. | D6 |
| Play refuses the upload because the code was already used (a hand upload that the bundle list does not show) | Red, with Google's message. The shape of that error is not documented. | D2, D5 |
| The app counts as a draft app on Play | Google documents no such rule. Third party pages report the error "Only releases with status draft may be created on draft app" for an app that was never published. velista has rolled out internal and closed releases, so it should not apply; only the first real publish proves it. | D6 |
| A redeploy of an older version | Publishes nothing. Phones follow the cluster down over the air. A fresh install starts on the newer built-in bundle and goes back at the first check. | D10 |
| A version with a suffix | `setup` accepts it, so the Release deploys. `android` then goes red at the version code step, before the build, with the rule of D2. | D2 |
| The closed track's review rejects a build | The build stays on the internal track. Later releases replace it on the closed track. | D6 |

## 7. Questions for the owner, all decided on 2026-12-10

- **Q1. Workload Identity Federation, or a service account key in a secret?**
  Decided: federation (D7). No long lived key exists, and only a `velista-v*` tag can
  get a token. The cost is step 1 of section 5, one time.
- **Q2. Which tracks, and what happens on production?** Decided: `internal` and the
  closed track now (D6). When production access is granted, the owner adds `production`
  at full rollout. A release reached the cluster and passed its gates before this job
  runs, and the web bundle of a bad release is corrected over the air.
- **Q3. Release notes on Play?** Decided: none.
- **Q4. Does publishing wait one release, so that D8 reaches phones first?** Decided:
  no. The dialog can show one time on a phone that has not taken the bundle of this
  plan, and only testers have the app. Publishing starts with the first Release after
  the owner's setup (D9).

## What the build decided

**The local AAB build.** The build command of the job ran on the builder's Windows
machine with a throwaway keystore: version `0.99.0`, code `99000`, JDK 21.0.12, a cold
Angular build, `cap sync`, and Gradle `assembleProductionRelease` and
`bundleProductionRelease`. It took 177 seconds of wall time, of which Gradle took 112
seconds, and it wrote a 7.2 MB AAB. Nothing was uploaded anywhere. A cold runner also
downloads Gradle and its dependencies, so the job has a 45 minute limit.

**Builder decisions.**

- The track names of `PLAY_TRACKS` are not verified (D6). The script trusts no name: a
  publish refuses a name that Play does not list, and the check run prints Play's names.
- The job sets `VELISTA_OTA_URL` to `<VELISTA_APP_URL>/ota/android/`, because an
  exported host turns OTA off in `build-android.mjs` (D4).
- With a keystore secret absent and `PLAY_PUBLISH` not `true`, a throwaway key made in
  the job signs the build, so the toolchain is proven before the owner's setup. That
  AAB is not kept and not published (D9).
- Both callers, `release-velista.yml` and `release-portfolio.yml`, grant
  `id-token: write`, because GitHub checks a called job's permissions before any job
  runs, also for a job whose `if` is false (D7).
- The mode is the fourth step, after the checkout, Node and the workspace, because it
  reads `unit.env` from the checkout (D9).
- One project for each unit: `PLAY_PROJECTS` names one, as a unit has one Play app.
- Only the tracks that lack the code are updated, so a rerun writes nothing and a
  reviewed track is not sent for review again (D5).
- No retries in the script. A rerun of the job is the retry (D5).
- The job has its own concurrency group, `android-<unit>-production`, so a publish
  never holds the next deploy.
- The `if` of the job uses `!cancelled()`, because `test` is skipped when nothing is
  testable, and a skipped ancestor would skip the job too.

**Not yet proven.**

- The Play Console's view of row 3, and rows 4 to 7 of section 4.
- The token lifetime of 1800 seconds against a real upload and commit.

**Follow-ups not built.**

- `--bundle` of `build-android.mjs` should refuse an empty OTA URL.
- `setup` could refuse a suffixed version for a unit with `PLAY_PROJECTS`, before the
  deploy.

**Rows 2 to 7:**

- Row 2: proven on 2026-12-11 by the Release `velista-v0.21.0`, with the owner's setup of
  section 5, steps 1 to 3, complete and `PLAY_PUBLISH` not set. The run is
  [48689816570](https://github.com/IchirokuXVI/nx-portfolio/actions/runs/48689816570).
  `setup`, `build`, `test`, `deploy` and `android` were green.
  - The summary line of `android`, as the log prints it (the log masks the unit's name):
    `Android *** 0.21.0, version code 21000, tracks internal alpha: built and not published (PLAY_PUBLISH is not true; the Play check passed; Play's tracks: production beta alpha internal).`
  - The upload key of the environment signed the build, on a runner, and the artifact
    `velista-production-0.21.0-aab` holds the AAB (7.0 MB, kept 14 days).
  - The step that proves the bundle printed "The cluster serves 0.21.0+f583f74cb9b1, the
    bundle built into this AAB." The manifest on `velista.app` names the same bundle.
  - The sign in through Workload Identity Federation worked, and the check printed
    "version code not known to Play" and that neither track has the release.
  - Play's track names are `production`, `beta`, `alpha` and `internal`. `PLAY_TRACKS`
    is `internal alpha`, so both names exist and `unit.env` did not change. The API name
    of the closed track is `alpha`.
  - `PLAY_PUBLISH` was set to `true` on the environment `velista-production` on
    2026-12-11 at 01:49 UTC, and on no repository variable. Version `0.21.0` itself is
    not on Play. The next Release is the first one that the job publishes.
- Row 3: the job's half is proven on 2026-12-11 by the Release `velista-v0.21.1`, the
  first one with `PLAY_PUBLISH=true`. The run is
  [48694903884](https://github.com/IchirokuXVI/nx-portfolio/actions/runs/48694903884),
  and all of its jobs were green.
  - The summary line of `android`, as the log prints it:
    `Android *** 0.21.1, version code 21001, tracks internal alpha: published to Google Play.`
  - The publish step printed "play-publish: published 0.21.1 as 21001", "bundle
    uploaded", "internal: set to this release" and "alpha: set to this release".
  - The step that proves the bundle printed "The cluster serves 0.21.1+9b124345ac93, the
    bundle built into this AAB." The artifact `velista-production-0.21.1-aab` holds the AAB.
  - The draft app rule of section 6 did not apply: Play took the commit.
  - Still open for the owner: the Play Console shows version code 21001 on both tracks.
    Nobody has looked at the console yet.
- Row 4: not yet proven.
- Row 5: not yet proven.
- Row 6: not yet proven.
- Row 7: not yet proven.

## Sources checked

The pages read on 2026-12-11:

- https://developers.google.com/android-publisher/api-ref/rest/v3/edits (insert, delete,
  commit, validate)
- https://developers.google.com/android-publisher/api-ref/rest/v3/edits.bundles (list,
  upload)
- https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks (list,
  get, update)
- https://androidpublisher.googleapis.com/$discovery/rest?version=v3 (revision
  20261210)
- https://developers.google.com/android-publisher/edits
- https://developers.google.com/android-publisher/tracks
- https://developers.google.com/android-publisher/upload
- https://developers.google.com/android-publisher/getting_started
- https://developer.android.com/studio/publish/versioning (the 2100000000 limit)
- https://support.google.com/googleplay/android-developer/answer/9844686 (permissions)
- https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines
- https://docs.cloud.google.com/sdk/gcloud/reference/iam/workload-identity-pools/providers/create-oidc
- https://github.com/google-github-actions/auth/blob/v3/README.md and `action.yml`
- https://docs.github.com/en/actions/reference/security/oidc
- https://github.com/actions/runner-images (`Ubuntu2604-Readme.md`)

What the pages do not say:

- The error Play returns for a version code that was already used.
- Whether an upload in an edit that is never committed consumes its version code.
- How long an open edit lives.
- The error of a commit after a rejection.
- Any rule about a draft app.
- Whether `internal` is accepted beside `qa` as the name of the internal testing track.
- Any delay before Play accepts the calls of a new API user.
