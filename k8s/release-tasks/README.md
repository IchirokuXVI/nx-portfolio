# Release tasks

A release task is a script that runs by itself on a deploy, once per cluster.
Use one for a change to data that a migration cannot own, for example resetting
a database. Both deploy paths run them: `k8s/helm/deploy-release.sh` for
production and the staging deploy of `.github/actions/deploy-unit`.

## The rules

Every task obeys these three rules. The runner enforces the first and the
third. The second is the task author's job.

1. **A task is reversible.** Before a task runs, the runner dumps every database
   in its `DATABASES` to object storage, through that database's backup
   CronJob. If a dump fails, the deploy stops before the task changes anything.
   The dump keys stay in the ledger. The bucket keeps dumps for 14 days, so that
   is how long a task stays reversible.
2. **A task survives any number of runs.** The ledger runs a task once, but a
   ledger can be lost or edited. So a task must look for its own earlier run in
   the data it changes. If it finds one, it does nothing. Task 0001 writes a comment
   on each database it recreates for this reason.
3. **A task says when and on what.** It states a window per environment, the
   production release it belongs to, and a `check.sh` that refuses data it was
   not written for.

A task must also do nothing where there is nothing to change, for example a
database that this cluster does not run.

The third rule exists because the first two are not enough (k8s plan 0011). A
marker in the data does not survive a restore that swaps the database. A dump
is gone after 14 days. Without a window, a task whose ledger entry is lost runs
at the next deploy. That deploy can be months later, and the databases can hold
anything by then.

The same reasoning gives the rule for migrations. A change that deletes rows a
person or a harvest wrote goes in a release task, not in a migration. The one
exception is a schema change that cannot work without the delete. A migration
cannot expire and takes no dump.

## When a task runs

`task.env` states it:

```sh
# Empty the catalog and harvester databases, then clear core's references.
RUN_UNTIL_STAGING="2026-10-10"
RUN_UNTIL_PRODUCTION="2026-10-17"
PRODUCTION_RELEASE="0.6.0"
DATABASES="catalog harvester core"
```

- **`RUN_UNTIL_STAGING`, `RUN_UNTIL_PRODUCTION`.** A UTC date, `YYYY-MM-DD`,
  inclusive: the task can start until 23:59:59 UTC of that day. The word `never`
  means that the task does not belong to that environment. There are two dates
  because staging runs days before production. One shared date must cover both,
  which makes the window wide for the environment that matters most.
- **A window that is absent or empty is an error, not a default.** The task does
  not run and the deploy fails.
- **`PRODUCTION_RELEASE`.** The version that `deploy-release.sh` receives: the
  part of the unit's tag after its `TAG_PREFIX` (`k8s/units/<unit>/unit.env`),
  so `0.15.0` for the tag `velista-v0.15.0`, never the whole tag. A task with a date in `RUN_UNTIL_PRODUCTION` must state it.
  Production deploys an immutable version, so a version is exact where a date
  is only close. Staging deploys the tag `staging` on every push to `main`, so
  the date is its only gate.
- **A window is at most 14 days after the commit that last changed the
  `task.env`.** That is how long a dump is kept. The static check below enforces
  it.

For a task with no state in the ledger, the runner decides in this order:

1. The window for this environment is `never`. Nothing happens, and the ledger
   gets no entry.
2. The window is absent, empty or not a date. The runner refuses the task and
   exits 1. The ledger gets no entry.
3. The release is a first install. The runner skips the task and writes
   `skipped <time>`.
4. Today (UTC) is after the window. The runner prints a warning, writes
   `expired <time>` and continues with the next task.
5. The environment is production, and the deployed version is not
   `PRODUCTION_RELEASE`. The runner prints "waits for release X" and continues.
   The ledger gets no entry.
6. `check.sh` is absent or fails. The runner refuses the task and exits 1. The
   ledger gets no entry.
7. Otherwise the task is due. The runner takes the dumps and runs `pre.sh`. The
   ledger says `pre-done`, and `done` after the post phase.

- **`expired` is final**, as `done` and `skipped` are. A later deploy never
  revives the task. To run it after all, a person moves the window in a pull
  request and removes the ledger key. Both steps are deliberate.
- **A task that waits for another release is not expired by that.** The date
  closes it.
- **A task in state `pre-done` always finishes**, whatever its window says. A
  task stopped between its two phases leaves a cluster half changed.
- **Number order still holds.** A task that expires does not stop the tasks
  after it. A task that depends on an earlier one says so in its `check.sh`, by
  reading the data.

A window in the past is normal. Every task ends that way, and its directory
stays as the record of what ran.

### A task that started and did not finish

The runner writes the dump keys before it runs `pre.sh`, and the state after
it. So a task with a `<task>.dumps` key and no state is a started task. Its
`pre.sh` failed, or the write of `pre-done` failed. Nobody knows how far it got.

- Inside its window, and in its release, the next deploy tries it again. It
  takes new dumps and runs `check.sh` first. The second rule makes the second
  run of `pre.sh` safe.
- Outside them, the runner refuses the task and the deploy stops. This covers
  a closed window, another production release and a first install. The task is
  not recorded as `expired` or `skipped`, and it does not wait.

The refusal prints the dump keys. A person then reads the cluster and chooses
one of two steps:

- Remove the `<task>.dumps` key. The task then has no trace of a start, and the
  window decides. With a closed window, the next deploy records it as `expired`.
- Finish the task by hand, then set the `<task>` key to `done` and a UTC time.

The runner never runs `pre.sh` again by itself after the window closed. To do
that, move the window in a pull request.

## What a task expects

Every task directory holds a `check.sh`. It receives the same variables as the
other hooks. It only reads. If the data is what the task was written for, it
exits 0. If it is not, it prints the reason and exits 1.

A failed check stops the deploy. It does not skip the task. A task that meets
data it did not expect is a question for a person, and a deploy that continues
hides the question.

The expectation is a number that the author writes down, not a query that
always passes:

```sh
# task.env of 0002
MAX_ITEMS_STAGING="0"
MAX_ITEMS_PRODUCTION="0"
```

`check.sh` of task 0002 counts the rows of `items` and refuses above that
ceiling. A deploy that meets 19,791 curated products stops with "0002 expects
at most 0 products and found 19791".

Rules for a `check.sh`:

- It passes where there is nothing to change (no database pod, no table), as
  the hooks do.
- If the task's own marker is already there, it passes. The hook then does
  nothing.
- It refuses what it cannot read: a ceiling that is not a number, an API that
  does not answer, a query that fails.
- It reads through the same `CATALOG_PSQL` style overrides as the scripts it
  guards, so that a local rehearsal works:

  ```sh
  ENVIRONMENT=staging \
    CATALOG_PSQL='docker exec -i luna-slot1-catalog-db-1 psql -U luna_catalog -d luna_catalog' \
    bash k8s/release-tasks/tasks/0002-remove-catalog-products/check.sh
  ```

## How a deploy runs them

1. `node k8s/release-tasks/check-tasks.mjs`, on the CI runner, before any SSH.
   This is the static check of the next section.
2. `run-release-tasks.sh --env <env> --phase check`, next to
   `provision-release.sh --check`. It walks the tasks with the table above and
   changes nothing: no dump, no hook except `check.sh`, no write to the ledger.
   It prints one line per task:

   ```
   0001-reset-catalog-and-harvester   done 2026-10-01T09:12:44Z
   0002-remove-catalog-products       DUE   until 2026-10-17, release 0.6.0, databases: catalog harvester core
   0003-restore-the-first-catalog     waits for release 0.6.1
   ```

   If a task is refused, it prints every line first and then exits 1. So a
   deploy that cannot work is rejected in seconds, before the images roll. In
   production the list also goes to the summary of the release run.

3. `run-release-tasks.sh --env <env> --phase pre`, before `helm upgrade`. It
   repeats the same decisions. For each task that is due, it dumps the task's
   databases and runs its `pre.sh`.
4. `helm upgrade`, which also runs the migration hooks.
5. `run-release-tasks.sh --env <env> --phase post`, after the rollout. For each
   task that finished its pre phase, it runs its `post.sh` and marks it done.

Production adds `--release <version>` to all three phases, and
`deploy-release.sh` passes its own argument. The runner requires it with
`--env production` and refuses it with `--env staging`.

If a backup CronJob that a task needs does not exist yet, the runner defers the
task to the next deploy and changes nothing. This happens on the first deploy
that turns backups on in a cluster, because the upgrade that creates the
CronJobs runs after the pre phase. A dump that fails still stops the deploy.

If a deploy fails between the two phases, the next deploy runs the post phase.
It does not take the dumps again or run `pre.sh` again. On a first install, the
runner marks every task as skipped, because a new cluster has no data to change.
A first install means that helm answers "release: not found". Any other failure
of `helm status` stops the runner, because `skipped` is final.

A refusal in the check phase or the pre phase stops the deploy. An earlier task
can then sit at `pre-done`, because the tasks before the refused one already
ran. That is safe. The next deploy that passes finishes it.

The post phase does not stop at a refusal. A task with a state the runner does
not know is counted, and the walk continues. So every task at `pre-done` still
runs its `post.sh`. The phase then exits 1.

## The static check

`check-tasks.mjs` reads every `tasks/NNNN-*/task.env` without a cluster. It
fails when:

- a window is absent, empty, or neither a date nor `never`.
- `RUN_UNTIL_PRODUCTION` is a date and `PRODUCTION_RELEASE` is absent, or is
  not a version written without its `v`.
- `PRODUCTION_RELEASE` is written as the whole tag (`velista-v0.15.0`). The
  value is the version after the unit's `TAG_PREFIX` alone (`0.15.0`).
- `UNIT` is absent or names no directory of `k8s/units`, or that unit's
  `unit.env` states no `TAG_PREFIX`, so no release of it has a version to name.
- a window is more than 14 days after the commit that last changed that
  `task.env`. Without a cap, somebody writes 2099.
- `check.sh` is absent, or neither `pre.sh` nor `post.sh` exists.
- `ENVIRONMENTS` is still set. The two windows replaced it.
- two task directories share a number, or a directory is not named
  `NNNN-kebab-title`.
- a line of `task.env` is neither a comment nor `NAME="value"`. The check reads
  the file as text and cannot know what bash does with such a line.

It runs in two places:

- the `verify` job of `.github/workflows/pr.yml`, with its own tests.
- the composite action `.github/actions/deploy-unit`, before any SSH, in both
  `stage-unit.yml` and `release-unit.yml`.

```sh
node k8s/release-tasks/check-tasks.mjs
node --test k8s/release-tasks/check-tasks.test.mjs
```

## Writing a task

Add a directory `tasks/NNNN-kebab-title/`. Take the next free number. Tasks run
in number order and a number is never reused. The directory holds:

- `task.env`, which sets `RUN_UNTIL_STAGING`, `RUN_UNTIL_PRODUCTION`,
  `PRODUCTION_RELEASE` and `DATABASES` (the databases the task writes: `auth`,
  `core`, `catalog`, `harvester`), plus whatever number its `check.sh` compares
  against. Write every line as a comment or as `NAME="value"`, with no blank
  line: a checkout with CRLF line endings turns a blank line into a command.
- `check.sh`, which states what the task expects of the data.
- `pre.sh`, `post.sh` or both. Use `pre.sh` for work before the migrations, and
  `post.sh` for work that needs the new schema or the new pods.

The runner gives each script `ENVIRONMENT`, `NAMESPACE`, `KUBECONFIG`,
`K8S_DIR` (the rsynced `k8s/` directory) and `TASK_NAME`.

Choose the windows last, in the pull request that will ship the task. They
count from the commit, and a task that waits on a branch for three weeks has a
window that closed before it merged.

Test a task on a copy of real data before it merges. Do not test it on the
data itself. `k8s/catalog-reset/README.md` records how task 0001 was tested.

## The ledger

The ConfigMap `release-tasks` in the namespace holds the ledger:

- `<task>` holds the state (`pre-done`, `done`, `skipped` or `expired`) and a
  UTC time.
- `<task>.dumps` holds `<database>=<dump key>` pairs.

To read it:

```sh
kubectl -n luna-shopper get configmap release-tasks -o yaml
```

To run a task again, remove its two keys. The second rule makes that safe, and
the third decides whether it happens. The task runs again only with an open
window, in the release it names, and with a `check.sh` that passes. With a
closed window, the next deploy records the task as `expired` instead.

```sh
kubectl -n luna-shopper patch configmap release-tasks --type json \
  -p '[{"op":"remove","path":"/data/0001-reset-catalog-and-harvester"}]'
```

## Tasks 0001 and 0002

Both tasks ran in staging and in production before windows existed. Their
windows are the day each one ran, and `PRODUCTION_RELEASE` is the release that
ran it, so both are closed:

- `0001-reset-catalog-and-harvester` has the window 2026-09-25 in both
  environments, and the production release `0.11.0`.
- `0002-remove-catalog-products` has the window 2026-10-02 in both
  environments, and the production release `0.12.0`.

The ledger already stops both. A lost or edited ledger no longer starts them,
because the next deploy records each one as `expired`. Both ceilings are 0, so
each `check.sh` also refuses a catalog that holds a product. That is the
only guard that looks at the data, and it holds from the day a curated catalog
is restored (k8s plan 0012).

## Task 0003

`0003-restore-the-first-catalog` puts the first curated catalog in place of the
empty catalog and harvester databases (k8s plan 0012).
`k8s/catalog-import/README.md` describes the procedure and how to revert it.

- **It is armed for staging and for production.** The staging window ends on
  2026-10-09. The production window ends on 2026-10-14, and
  `PRODUCTION_RELEASE` is `0.13.2`. That release runs it in production, and no
  other version does.
- **It states four ceilings**, two per environment: the most products and the
  most `source_catalog_entries` that the restore replaces. `check.sh` refuses
  above either one. It also refuses a cluster with no backup Secret, because
  the restore downloads the two dumps with those credentials.
- **Its `check.sh` refuses a cluster with no catalog or no harvester database
  pod.** The other tasks pass there, because they have nothing to delete. This
  task has something to put there, so such a cluster is a question for a
  person. A first install never reaches `check.sh`: the runner records the task
  as skipped before it asks. `post.sh` exits 1 in the same case, so the runner
  never writes `done` for a restore that did not happen.
- **A refusal inside `post.sh` leaves the task at `pre-done`**, and a task at
  `pre-done` always finishes. Every later deploy then runs `post.sh` again,
  whatever the window and the release say. `k8s/catalog-import/README.md` says
  how a person stops that.
- **It has a `post.sh` and no `pre.sh`.** The restore compares the migrations
  of the dumps with the migrations that this release ran, so it runs after
  `helm upgrade`.
- **The markers of tasks 0001 and 0002 do not travel with the swap.** The
  comment of 0001 sits on the old database, and the comment of 0002 on the old
  `items` table. After the restore, their closed windows and their ceilings of
  0 are what stops them.
- **It does not revert by a dump alone.** The old databases stay beside the new
  ones for a week, and a rename brings them back. The dumps that the runner
  takes are the second way back, for 14 days.

## Task 0004

`0004-remove-chain-sections` removes every row of the four tables that held the
sections of a chain: `supermarket_item_sections`, `location_sections`,
`section_categories` and `supermarket_sections`, in that order (backend plan
`0200`). A section belongs to a shop since that plan. The tables stay, and a
later plan drops them.

- **It ships in the same release as the migration that replaces those rows.**
  The migration copies the selection of each shop into `shop_sections` and
  deletes nothing. This task deletes, because a migration takes no dump and
  cannot expire.
- **It is armed for staging and for production.** Both windows end on
  2026-10-28, and `PRODUCTION_RELEASE` is `0.14.0`. A release published after
  that date needs the dates moved in a commit before it.
- **Its `check.sh` does not ask for `shop_sections`.** The check runs before
  `helm upgrade`, and the table does not exist until the migration of the same
  release has run. A check that asked for it would refuse the deploy that
  creates it. The check counts the rows of the four tables and refuses above
  `MAX_ROWS_<ENVIRONMENT>`.
- **Its `post.sh` is what refuses a cluster where the migration did not run.**
  With rows in the four tables and no `shop_sections`, those rows are still
  what the service reads. `post.sh` then deletes nothing and exits 1. The task
  stays at `pre-done`, and the next deploy runs `post.sh` again.
- **A selection with no copy does not stop it.** The migration copies every
  selection, so a missing copy means that a person or a map walk removed that
  section of the shop afterwards. `post.sh` prints how many there are and
  deletes the old rows anyway. The dump is the way back.
- **It leaves no marker, and it does not need one.** All four deletes are one
  transaction. A second run finds four empty tables and does nothing, and
  nothing writes to those tables after the release. Both scripts also pass
  where the four tables do not exist, which is the state after they are
  dropped.
- **It has a `post.sh` and no `pre.sh`**, because it must run after the
  migration has made the copies.

To rehearse it, name a database that you made for the rehearsal. Do not name a
cluster:

```sh
ENVIRONMENT=staging \
  CATALOG_PSQL='docker exec -i my-catalog-db psql -U luna_catalog -d my_copy' \
  bash k8s/release-tasks/tasks/0004-remove-chain-sections/check.sh
CATALOG_PSQL='docker exec -i my-catalog-db psql -U luna_catalog -d my_copy' \
  bash k8s/release-tasks/tasks/0004-remove-chain-sections/post.sh
```

## Task 0005

`0005-unlink-deleted-accounts` cleans what the accounts deleted before backend
plan `0232` left in core and catalog (section 7 of that plan). Profiles, voice
recordings and app state go. Lines, comments, purchases and shop walks stay,
with a tombstone in place of the user id.

- **It runs a command inside the pods, not SQL.** `post.sh` runs
  `node reconcile-deletions.js` in the core pod and then in the catalog pod.
  The command collects the user ids of the tables of section 2, asks auth
  `auth.existingUserIds` in batches of 500, and runs the deletion that a
  `user.deleted` on the stream runs, for each id that auth does not know. One
  deletion, two ways in.
- **It is armed for staging and for production.** Both windows end on
  2026-11-12, and `PRODUCTION_RELEASE` is `0.16.0`. A release published after
  that date needs the dates moved in a commit before it.
- **It states one ceiling per environment, per service**:
  `MAX_UNKNOWN_IDS_<ENVIRONMENT>`, 2000 in both. Neither cluster was read when
  it was written. `check.sh` counts with `--count` and refuses above it.
  `post.sh` counts again before it changes anything, and passes the ceiling as
  `--max`, so the command refuses too.
- **Its `check.sh` passes where the pods do not have the command yet.** The
  check runs before `helm upgrade`, and this release is the one that adds the
  command and the auth subject. `post.sh` runs after the rollout, and it is the
  one that refuses: above the ceiling, and where a pod has no
  `reconcile-deletions.js`, because the rollout did not happen there.
- **It leaves no marker, and it does not need one.** A deleted id is gone from
  every table, and a tombstone starts with `00000000-`, which the command never
  takes for an account. A second run finds nothing to do.
- **It has a `post.sh` and no `pre.sh`**, because it needs the new pods.

To rehearse it, point the overrides at the built bundles and at databases that
you made for the rehearsal. Each command needs the service's database URL and
`NATS_URL` in its environment, and an auth on that NATS that answers
`auth.existingUserIds`:

```sh
ENVIRONMENT=staging \
  CORE_RECONCILE='node dist/apps/luna-shopper-backend-core/reconcile-deletions.js' \
  CATALOG_RECONCILE='node dist/apps/luna-shopper-backend-catalog/reconcile-deletions.js' \
  bash k8s/release-tasks/tasks/0005-unlink-deleted-accounts/check.sh
```

## Task 0006

`0006-kilo-pieces-state-their-weight` corrects the products that hold the
weight of a piece as a fixed size (backend plan 0244, section 7).

- **It runs a command inside the harvester pod.** `post.sh` runs
  `node kilo-pieces.js`. A sized Mercadona piece sold by the kilo becomes
  `KILOGRAM` with no size, and its old size becomes its approximate weight. A
  sized piece priced as one (Mercadona label `ud`, LIDL "Aprox.") becomes
  `UNIT` with no size and keeps its old size as its weight. A product with two
  or more Mercadona rows sold by weight keeps the row with the lowest price per
  kilo, and each other row gets a new product of its own. Each change is one
  `item.update` or create with the harvester's actor. No price changes.
- **It is armed for staging and for production.** The staging window ends on
  2026-11-26 and the production one on 2026-12-03, and `PRODUCTION_RELEASE` is
  `0.20.0`. A release published after that date needs the dates moved in a
  commit before it.
- **It states three ceilings per environment**, `MAX_KILO_<ENVIRONMENT>`,
  `MAX_PIECE_<ENVIRONMENT>` and `MAX_SPLIT_<ENVIRONMENT>`: 200, 20 and 10. The
  production data held 131, 12 and 6 on 2026-11-19. `check.sh` counts with
  `--count` and refuses above them. `post.sh` counts again and passes them to
  the command, so the command refuses too.
- **Its `check.sh` passes where the pod has no `kilo-pieces.js` yet**, because
  this release adds the command. `post.sh` refuses there.
- **It leaves no marker, and it does not need one.** A converted product no
  longer matches its selection, and a split product holds one Mercadona row. A
  split that created a product and failed before it moved the row is finished
  by the next run, which binds the row to that product.
- **The next Mercadona run finishes the work.** A product that a split created
  has no price until that run writes one, and the run rewrites the weight of
  each piece from the live value. `post.sh` prints how many kilo pieces still
  wait for a weight.

## Task 0007

`0007-wash-count-leaves-products` takes the wash count off the products that
were made from a row printing one (backend plan `0271`). Before plan `0270`,
`40 lavados` was read as 40 `UNIT`, and a product created from such a row kept
that size.

- **It runs a command inside the harvester pod.** `post.sh` runs
  `node wash-sizes.js`. The command selects every ACTIVE bound row whose
  printed size is a wash count (`40 lavados`, `2x40 lavados`, `44 Lavados.`,
  and not `23+12 lavados`), and every product of such a row that is `UNIT` and
  holds that count as its size. Each product loses its size, and its pack count
  when that is the pack the row printed, through one `item.update` with the
  harvester's actor. No size is set, no price changes, and nothing is deleted.
- **It is armed for staging and for production.** The staging window ends on
  2026-11-26 and the production one on 2026-12-03, and `PRODUCTION_RELEASE` is
  `0.20.0`. A release published after that date needs the dates moved in a
  commit before it.
- **It states one ceiling per environment**, `MAX_PRODUCTS_<ENVIRONMENT>`.
  `check.sh` counts with `--count` and refuses above it, and so does a row
  whose wash count is not a whole number above 0. `post.sh` counts again and
  passes the ceiling as `--max`, so the command refuses too.
- **Its `check.sh` passes where the pod has no `wash-sizes.js` yet**, because
  this release adds the command. `post.sh` refuses there.
- **It leaves no marker, and it does not need one.** A corrected product has
  no size, so a second run counts 0 and corrects nothing. With nothing to
  correct it still saves the lists below when a recorded line is `planned`
  (to confirm it) or it found a note the ConfigMap does not hold yet, and
  otherwise writes nothing.
- **It leaves a review list for the curator.** `post.sh` saves it in the
  ConfigMap `release-task-0007-review`, key `review.tsv`: the chain, the
  product, the size it took off, the wash text that qualified it, every size
  text the product's rows state, and last the `outcome`. **The curator fixes
  the `corrected` lines**: the product's wash count was taken off. A
  `planned` line names a product the task meant to correct and has no
  confirmation that it did, so check the product. An update can go through
  with no answer that says so: the run stopped before it wrote its lists, the
  save after it failed, or the answer timed out. So a later run confirms each
  `planned` line by reading its product: when catalog now holds it as `UNIT`
  with no size, the line turns `corrected`. A planned line whose product holds
  any size, or that catalog lacks or merged, stays `planned`. A `corrected`
  line never goes back. A run never drops a line an earlier run saved.
- **It notes what it does not correct.** The key `notes.tsv` beside it lists,
  one line per row, the ACTIVE bound rows that look like a wash count and that
  the task leaves alone. The first column names the kind:
  - `pack-of-units`: Carrefour's `pack de 2 unidades de 50 lavados.`, on a
    product that holds 2 × 50 `UNIT`. The Carrefour parser before plan `0270`
    multiplied it into that size.
  - `short-wash-word`: El Jamón's `40lav` or `40lv`, on a product that holds
    40 `UNIT`. No old parser read that as a size, so where the size came from
    is not known.
  - `sum`: `23+12 lavados`, `23+12lav`, on a product that holds 35 `UNIT`.
  - `mercadona-per-wash`: a Mercadona row that the chain prices per wash
    (latest label `lv`) and that states a count of units above 1 as its size.

  Then the chain, the product, its size as it stands, the row's printed size,
  every size text the product's rows state, and the row's id. A note is chosen
  from stored fields only, never from a product name, and a product the task
  corrects is not also noted. The task writes nothing for a note: the curator
  decides each one.

  `post.sh` writes the ConfigMap with `kubectl apply --server-side`, because a
  client side apply copies it into an annotation capped at 256 KiB. The deploy
  log shows counts only (lines per outcome and per kind), because it is
  public. Read the lists over SSH on the host, as the `deploy` user:

  ```sh
  kubectl -n luna-shopper get configmap release-task-0007-review \
    -o jsonpath='{.data.review\.tsv}'
  kubectl -n luna-shopper get configmap release-task-0007-review \
    -o jsonpath='{.data.notes\.tsv}'
  ```

  Nothing deletes the ConfigMap. Delete it when the curator has worked through
  it. `node wash-sizes.js --review <file>` writes the same lists again for the
  products that still qualify, each of its own lines `planned`.

- **A ConfigMap of another shape is refused before any write.** When a key of
  `configmap/release-task-0007-review` does not start with this task's header
  (a ConfigMap of an earlier shape of the task, or the file of an earlier
  rehearsal), the command refuses, names that ConfigMap, and changes nothing.
  Delete it, or restore the header of this task as the first line of each
  key, and deploy again. Deleting it also deletes the record of what earlier
  runs corrected, so read it first. A rehearsal starts again from an empty
  `configmap.json`.

- **To undo one product, send one item update** with the old size the list
  names. A restore of the dump also removes everything written to catalog
  after the task.

To rehearse it, point the override at the built bundle and at databases that
you made for the rehearsal, with a catalog on that NATS that knows the actor:

```sh
touch configmap.json
ENVIRONMENT=staging \
  WASH_SIZES='node dist/apps/luna-shopper-backend-harvester/wash-sizes.js' \
  REVIEW_GET='cat configmap.json' \
  REVIEW_APPLY='tee configmap.json' \
  bash k8s/release-tasks/tasks/0007-wash-count-leaves-products/post.sh
```

## Task 0008

`0008-deza-keys-follow-the-split` re-keys the stored DEZA walk rows whose key
the deployed size split no longer builds (backend plan `0272`). A DEZA row is
keyed on `entryKey(name, sizeFormat)`, and `name` and `sizeFormat` come from
`splitSize`. Plans `0266` and `0270` changed that split, so the next walk would
not find a row stored under the old split, and the row a person linked to a
product would no longer be seen.

- **It runs a command inside the harvester pod.** `post.sh` runs
  `node deza-keys.js` after the rollout, so the image that computes the new
  keys is the image that walks next. For every `OFFICIAL_WEB` row of the
  `deza-web` chain whose stored key is `entryKey` of its stored text, the
  command rebuilds the description, splits it, and rewrites the key, the name
  and the size text of each row whose key moved. Every write is an `UPDATE` of
  those three columns, in one transaction under a table lock. Nothing is
  deleted or inserted, and no decision, price, availability or presence row
  changes. A leaflet row and a row whose key its text does not build are never
  touched.
- **It is armed for staging and for production.** The staging window ends on
  2026-11-26 and the production one on 2026-12-03, and `PRODUCTION_RELEASE` is
  `0.20.0`, the release of task 0007. A release published after that date
  needs the dates moved in a commit before it.
- **It states three ceilings per environment**: `MAX_MOVES`, `MAX_UNKEYED`
  and `MAX_COLLISIONS`. `check.sh` counts with `--count` and refuses above any
  of them. `post.sh` counts again, waits while a run of the chain is in flight
  (every 30 seconds, for at most 15 minutes), and passes `MAX_MOVES` as
  `--max`, so the command refuses too. The command also refuses to commit when
  the count of rows, the counts by status and match, any row's decision, or
  the count of the prices, claims and presence rows of the chain differ before
  and after.
- **A chain of moves is not a collision.** When a moved row's new key is the
  key of another row that moves too, the command moves the holder first, in
  the same transaction, so a chain of any length is re-keyed in one run. A key
  counts as held only by a row that keeps it after every move that can be
  made.
- **A collision is skipped.** A moved row whose new key is held by a row that
  keeps it after every possible move, two moved rows that give one new key, and a swap or a longer
  ring of rows that each want the next one's key are left as they are and
  counted under `collisions`, and so is every row whose chain ends on one of
  them. `--count`, the write run and the guard read the same selection, so
  they agree on each of these. Both ceilings are 0, so one collision makes
  the task refuse, the moves stay, and the guard below refuses every DEZA
  catalog walk until the owner raises the ceiling in a commit and links that
  row by hand.
- **No DEZA walk runs before it.** The harvester refuses a `CATALOG_DISCOVERY`
  of a `deza-web` source while a row the task would re-key exists, in the
  spawn and again at the start of the runner. A scheduled slot in that gap is
  recorded `REFUSED`. Collisions and unkeyed rows do not hold the walk.
- **Its `check.sh` passes where the pod has no `deza-keys.js` yet**, because
  this release adds the command. `post.sh` refuses there.
- **It leaves no marker, and it does not need one.** A re-keyed row holds the
  key its text builds, so a second run counts `moves 0` and writes nothing.
  The command and the guard stay after the task: a later change of the split
  ships a new task directory that runs the same command.
- **It leaves a record.** `post.sh` saves one line per re-keyed or skipped row
  in the ConfigMap `release-task-0008-record`, key `record.tsv`: the row's id,
  its old key, its new key, the outcome, and for a collision the id of the row
  that holds the key. No name. The write run streams the record in the same
  `kubectl exec` that commits, and `post.sh` applies it server side, so no
  annotation cap limits its size. A run that only skipped collisions saves
  its record too. Until the ConfigMap holds it, the record is kept on the
  host in `~/release-task-records/`. That file holds the same lines as the
  ConfigMap: entry ids and keys, no names. When the apply fails, `post.sh`
  exits 1, prints only the exit code, and keeps the apply's error in a file
  beside the record (`.apply-error.txt` added to its name, mode 600). The
  next successful run writes the kept record into the ConfigMap first and
  removes both files. The `~` is the home of the user that runs `post.sh`:
  the deploy runs it as `deploy`, and a run by hand as another user keeps its
  file in that user's home. The deploy log shows the line count only. Read
  the record over SSH on the host, as the `deploy` user:

  ```sh
  kubectl -n luna-shopper get configmap release-task-0008-record \
    -o jsonpath='{.data.record\.tsv}'
  ```

  Nothing deletes the ConfigMap. Delete it when it is no longer needed.

- **To undo one row, prefer an update to a restore.** Put its `old_key` back
  from the record, with the whole description as the name and no size text:
  that was the stored shape of every row counted on 2026-11-18. A row of
  another shape is read from the dump while it exists. A row whose `old_key`
  another re-keyed row now holds (a chain) goes back after that row. A
  restore of the dump also removes everything walks wrote to the harvester
  after the task.

To rehearse it, point the override at the built bundle and at a database that
you made for the rehearsal. A rehearsal with `RECORD_APPLY` still needs
`kubectl` on the PATH: `post.sh` builds the ConfigMap's JSON with
`kubectl create configmap --dry-run=client`, which reaches no cluster.

```sh
ENVIRONMENT=staging \
  HARVESTER_DB_URL=postgres://... \
  DEZA_KEYS='node dist/apps/luna-shopper-backend-harvester/deza-keys.js' \
  RECORD_APPLY='tee configmap.json' \
  RECORD_KEEP="$PWD/kept-record.tsv" \
  bash k8s/release-tasks/tasks/0008-deza-keys-follow-the-split/post.sh
```

## Task 0009

`0009-wash-sums-and-short-words-leave-products` takes the wash count off the
products whose size is a wash count printed as a sum or as El Jamón's short
word (backend plan `0279`). Task 0007 noted these rows and never corrected
them, because no old parser read them as a size. The data then showed that
such products hold the count all the same.

- **It runs the command of task 0007 with its own selection.** `post.sh` runs
  `node wash-sizes.js --selection sum-and-short-word`. The command selects
  every ACTIVE bound row whose printed size is a sum (`35+18 lavados`,
  `30+6lav`, `23+12 lv`) or a short word (`40lav`, `60 lv.`), and every
  product of such a row that is `UNIT` and holds that count as its size. Each
  product loses its size through one `item.update` with the harvester's
  actor. Its pack count stays, because neither shape prints a pack. No size
  is set, no price changes, and nothing is deleted.
- **Its selection and task 0007's are disjoint by row, not by product.**
  `40 lavados` and `2x40 lavados` are task 0007's alone, and a sum or a short
  word is this task's alone, so no row qualifies under both, and neither
  count depends on the other task having run. A product can still be bound
  to a `40 lavados` row and a `40lav` row. The check phase runs for every due
  task before any task writes, so such a product is counted by both check
  phases. Whichever task writes first corrects it (task 0007, in the order of
  release `0.20.0`), and the other then finds it has no size and leaves it
  alone.
- **It holds back a product that a chain confirms as units** (owner decision
  156b of plan `0279`). A product it would correct stays as it is when
  another ACTIVE row bound to it states the same number as a count of units:
  El Jamón prints `10lav`, the product holds 10 `UNIT`, and DEZA states
  `10 ud`. The other row's stored text is a count of pieces (`10 ud`,
  `10 uds.`, `12 unidades`, or Mercadona's bare `ud`), with no other number,
  its stored size is that number in `UNIT`, it states no pack, and it is not
  priced per wash (`lv`). A wash text, a sum, a volume and `10 dosis` confirm
  nothing. Such a product is counted as `confirmed-units`, which both scripts
  print, is noted under that kind with the chain and the text that state the
  count, and is never written. The ceiling counts only `products`.
- **It is armed for staging and for production.** The staging window ends on
  2026-12-03 and the production one on 2026-12-10, and `PRODUCTION_RELEASE`
  is `0.20.0`, the release of tasks 0007 and 0008, which run before it.
- **It states one ceiling per environment**, `MAX_PRODUCTS_<ENVIRONMENT>`,
  read as task 0007 reads its own. `check.sh` counts with
  `--selection sum-and-short-word --count` and refuses above it, and so does
  a row whose count is not a whole number above 0. `post.sh` counts again and
  passes the ceiling as `--max`, so the command refuses too.
- **Its `check.sh` passes where the pod has no `wash-sizes.js`, or one that
  does not know `--selection`.** A command of an earlier release answers the
  flag with its usage, and the check reads that answer as a pod that runs
  before this release. `post.sh` refuses in both cases, and the task stays at
  `pre-done` until a deploy finishes it.
- **It leaves no marker, and it does not need one.** A corrected product has
  no size, so a second run counts 0 and corrects nothing.
- **It leaves a review list for the curator** in the ConfigMap
  `release-task-0009-review`, keys `review.tsv` and `notes.tsv`, with the
  columns and the rules of task 0007: `wash_size_format` holds the sum or the
  short word, the `outcome` is `planned` or `corrected`, a run never drops a
  line an earlier run saved, and a ConfigMap of another shape is refused
  before any write. The notes hold `pack-of-units`, `mercadona-per-wash` and
  `confirmed-units` only, because a sum and a short word are corrections
  here. A `confirmed-units` line is the row that confirms the count: its
  `chain` and its `row_size_format` say which chain states it and how. The deploy log
  shows counts only. Read the lists over SSH on the host, as the `deploy`
  user:

  ```sh
  kubectl -n luna-shopper get configmap release-task-0009-review \
    -o jsonpath='{.data.review\.tsv}'
  kubectl -n luna-shopper get configmap release-task-0009-review \
    -o jsonpath='{.data.notes\.tsv}'
  ```

  Nothing deletes the ConfigMap. Delete it when the curator has worked
  through it.

- **To undo one product, send one item update** with the old size the list
  names. A restore of the dump also removes everything written to catalog
  after the task.

To rehearse it, as for task 0007:

```sh
touch configmap.json
ENVIRONMENT=staging \
  WASH_SIZES='node dist/apps/luna-shopper-backend-harvester/wash-sizes.js' \
  REVIEW_GET='cat configmap.json' \
  REVIEW_APPLY='tee configmap.json' \
  bash k8s/release-tasks/tasks/0009-wash-sums-and-short-words-leave-products/post.sh
```

## Task 0010

`0010-catalog-audit-import` imports the catalog audit of 2026-10-27 (backend
plan `0284`): the proposals the owner settled, as one change file.

- **The change is a file in the task directory.** `changes.jsonl` is built by
  `--build-audit-import` of the curation CLI and holds product ids and catalog
  names (plan `0284` D1). `task.env` pins its sha256, and both scripts refuse
  a file with another hash. `.gitattributes` fixes its line endings, so a
  checkout on Windows hashes the same bytes.
- **It writes in four phases**, each read again after the one before:
  brands (register a label, or link a spelling to its brand), field edits
  under an `expect`, splits (the variants are created with a marker in
  `createdFromEntry`, so a second run finds them), merges. A change whose
  product moved since the audit is counted as `identity`, `conflict`,
  `merged` or `missing` and never written.
- **Merges are refused today.** `item.merge` lets only an operator merge, so
  the merge phase counts its pairs as `refused forbidden` and writes nothing.
- **It states four ceilings per environment**, `MAX_BRAND`, `MAX_EDIT`,
  `MAX_SPLIT` and `MAX_MERGE`, each the number of lines of its kind. Both
  scripts count with `--count` and refuse above them, and the command refuses
  again before each phase.
- **Staging first, then production.** It ran on staging on 2026-12-08. The
  owner armed production in a second pull request on 2026-12-11: the window
  ends on 2026-12-18, and `PRODUCTION_RELEASE` is `0.21.1`. A person reads
  `--verify` on each cluster after its run, over SSH as the `deploy` user:

  ```sh
  kubectl -n luna-shopper exec -i deploy/luna-shopper-backend-harvester \
    -c luna-shopper-backend-harvester -- node audit-import.js --verify \
    < ~/deploy/velista/k8s/release-tasks/tasks/0010-catalog-audit-import/changes.jsonl
  ```

  `--verify` prints product ids. Never run it from a workflow.

To rehearse it on a local slot restored from production dumps:

```sh
ENVIRONMENT=staging NATS_URL=nats://localhost:<slot nats port> \
  HARVESTER_ACTOR_ID=<the slot's actor> \
  AUDIT_IMPORT='node dist/apps/luna-shopper-backend-harvester/audit-import.js' \
  bash k8s/release-tasks/tasks/0010-catalog-audit-import/post.sh
```

## Reverting a task

Restore each dump that the ledger names into a scratch database, then promote
it by hand. `k8s/helm/restore-database.sh` does the first half:

```sh
k8s/helm/restore-database.sh luna-shopper-backend-catalog-db luna_catalog/<stamp>.dump
```

A third argument holds the download to a SHA-256. The script then refuses a
file that does not match, before it creates the scratch database.

The dump holds the database as it was just before the task. A revert therefore
also removes whatever was written to that database after the task ran.

## Staging

Staging needs `luna-shopper-backend-backup-secret` too. It must point at a
bucket of its own, never at production's bucket. The dump keys carry no
environment, so a shared bucket mixes staging dumps into production's
`latest`. The staging CronJobs are suspended: they never run nightly, and only a
release task starts them.
