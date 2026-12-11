# curation-cli

This is the tool a person runs to curate the Luna Shopper catalog with a model.
It drives one of two deciders:

- `suggestions` works the harvester's queue of source entries. Each entry is
  linked to a catalog product, or a new product is proposed for it.
- `groups` works the catalog products that are in no product group. Each one is
  put in a group, or a new group is proposed for it.

A run never writes to the main catalog. It writes its decisions to a file. You
read the summary, and then you apply the file in a separate step.

## Before you start

The main API is the gateway the queue is read from. In development it is slot 0
on `http://localhost:3000`. Check that it is up:

```sh
bash k8s/e2e/luna-shopper-backend/luna-slot.sh --list
```

The run takes a rehearsal slot of its own, from slot 1 upwards. You do not start
it. The run brings it up and takes it down.

Always type `--` after the Nx target. Nx reads the flags in front of it as its
own, and drops the ones it does not know without a word.

## 1. Start a run

With Claude, which is the default engine:

```sh
npx nx run luna-shopper/curation-cli:curate -- --implementation suggestions --chain <supermarket id>
npx nx run luna-shopper/curation-cli:curate -- --implementation groups
```

With a model on this machine, through Ollama:

```sh
npx nx run luna-shopper/curation-cli:curate -- --implementation suggestions --engine ollama --model gemma4-32k --limit 30
npx nx run luna-shopper/curation-cli:curate -- --implementation groups --engine ollama --model gemma4-32k --limit 30
```

`--limit` sets how many rows the walk takes. To walk the whole queue, leave it
out. When you are finished, stop the model with `ollama stop gemma4-32k`.

The run makes its own directory under `.curation-runs/`. To name one yourself,
pass `--run-dir`.

## 2. Watch it

stderr names the slot, the run id and the number of rows. Then it prints one
line per row, `n/total - name`. With `--limit`, `total` is the limit.

stdout carries one JSON line per decided row.

## 3. Stop it, and resume it

Press Ctrl+C once. The row in flight is dropped. The report is written over the
rows already decided, and the slot comes down. `kill` and closing the terminal
do the same thing.

If the teardown is stuck, press Ctrl+C a second time. The process stops at once.
It prints the command that takes the slot down, for example:

```sh
bash k8s/e2e/luna-shopper-backend/luna-slot.sh --ephemeral --down 1
```

To continue a stopped run, name its directory:

```sh
npx nx run luna-shopper/curation-cli:curate -- --resume .curation-runs/<run>
```

The resume takes a new slot. It writes the products the run already created
into that slot, so the model sees them again. Then it walks from the first row
that has no decision. It uses the decider, the chain and the main url the run
was started with. To change the engine, the model, the effort or the limit for
the rest of the run, pass `--engine`, `--model`, `--effort` or `--limit`.

## 4. When a row fails

A row that fails is recorded as a REVIEW with the issue `ROW_FAILED` and the
error text. The walk goes on. Three failures in a row stop the walk, because
that is not a problem with one row. The report is still written. Fix the cause
and resume the run.

## 5. Read the summary

The run ends with a summary on stderr. It gives:

- the number of rows of each kind, for example `LINK 12, CREATE 10, REVIEW 8`.
- the number of reviews that are rows that failed.
- the first 20 brands that the registry does not hold, and the file that holds
  all of them.
- the path of `report.json`.
- the exact `--apply` command to paste.

A run of reviews only says that there is nothing to apply.

## 6. Apply

Paste the command from the summary:

```sh
npx nx run luna-shopper/curation-cli:curate -- --apply .curation-runs/<run>/decisions.jsonl
```

This needs no slot and no model. It reads the decider from the run directory
and the main url from the file. For another spelling of the same gateway, pass
`--main-url`. If the main API is not a development slot, pass `--main-user` and
`--main-password`.

The route takes at most 1,000 operations in one request. A bigger file is split
into parts that each fit. A new product and every row that names it stay in the
same part. The parts are written beside the file as
`decisions.part-1-of-3.jsonl` and so on, and they are sent in order. If one part
is refused, the parts before it stay applied and nothing after it is sent. The
message names the parts that are left, one command each.

A 504 is not a refusal. The proxy stopped waiting, but the server can still
apply the part. To find out, wait a few minutes and send the same part again.
A part that landed is refused at `VALIDATE`, because its rows are no longer
queued. That refusal writes nothing. A part that did not land is applied.

## Carry local edits to a cluster

This is plan 0006. You fix products on a local copy of the catalog through the
back office or the admin API. The replay then carries those fixes to staging or
production. It writes a change only when the target product still holds what
the change expected. Every run writes a report, and a dry run is the default.

It carries the fields that an `expect` can guard: `name`, `brand`, `unitSize`,
`approxWeight`, `quantityStep`, `defaultUnit`, `packCount`, `pieceCount` and
the categories (sent as `categorySlugs`).

### Before the first write

- Take a backup of the target's catalog database.
- Replay to staging before production.
- Sign in as a named operator, so that `catalog_audit` on the target names who
  wrote.
- Run the replay after the release that runs release tasks `0007` and `0008`
  on the target. Before it, an edit made on top of what `0007` wrote meets the
  old value there and is reported as a `conflict`.

### 1. Export the changes from the local slot

```sh
npx nx run luna-shopper/curation-cli:curate -- --export-changes .curation-runs/<name>/changes.jsonl \
  --slot <n> --actor <admin id> --since <ISO time> [--until <ISO time>]
```

The export reads the slot's `catalog_audit` with `psql` in the slot's own
catalog container, in a read only session. It writes the product edits of the
named operator only. Repeat `--actor` for several operators. `--since` is
required, so that a whole trail is never exported by accident.

### 2. Read the change list

The first line is a header. Then there is one line per audit row. To hold a
change back, delete its lines.

### 3. Dry run against the target

```sh
npx nx run luna-shopper/curation-cli:curate -- --replay .curation-runs/<name>/changes.jsonl \
  --target-url <gateway url>
```

`--target-url` has no default. Type it each time. The run signs in one time,
reads the products, and reads the source rows of the few products that the wash
rule asks about. It sends no write. stderr prints the counts per class and the
path of the report. The report is a JSON file beside the change list. To name
it yourself, pass `--report`.

The password is never a flag. At a terminal the run asks for it. In a script,
set `CURATION_TARGET_PASSWORD` for the one command. `--main-user` names the
operator, `dev-admin` by default.

### 4. Write

```sh
npx nx run luna-shopper/curation-cli:curate -- --replay .curation-runs/<name>/changes.jsonl \
  --target-url <gateway url> --write --confirm-host <host name of that url>
```

A write needs `--confirm-host`. Type the host name of `--target-url` a second
time, with no scheme, port or path: for `https://staging.example.com:8443/`
that is `staging.example.com`. Case does not matter. When the flag is missing
or names another host, the run stops before it signs in and sends nothing. This
holds for every write: this step, step 6 and `--decisions`. A dry run needs no
confirmation.

The products of class `apply` go through `PATCH /v1/admin/catalog/items/batch`,
100 a request by default (`--batch-size`, at most 1,000). Each edit carries an
`expect` of the values it changes and of the product's name and brand. A product
that moved on the target after the lookup is refused by the server and is
reported, and the rest of the batch is sent again. A product refused only
because it already holds every new value is `already there`.

What each answer does:

- A 400, 409 or 422 with a problem code (an unregistered brand, a barcode
  rule, a category that does not resolve) is a refusal of the content. The
  batch is split in halves until the refused product is alone. It is
  `refused`, and the other products are written.
- A 502, 503, 504, no answer, no answer within 30 seconds, or a 2xx answer
  whose body is not JSON can hide a write that landed. The run reads the batch
  back, counts what landed as `already there`, and sends the rest again, at
  most three times.
- A 413 halves the batch it refused, once. No later batch is larger than that
  half.
- Anything else stops the run: a 429 after three waits of the time the answer
  names, a 401 or 403 after one new login, a second 413, any other 5xx, or a
  fourth lost answer.

The report file is written again after every answer, so it always holds what
is known so far. While the run goes on, its header carries `inProgress` and no
`endedAt`; a line still of class `apply` without `written` was then in flight
or not yet sent. Each write goes to a temp file beside the report and is then
renamed over it, so a stop never leaves half a file.

A read back that sees the new values is conclusive: those products are
`already there`. A read back that sees the old values proves nothing yet after
a timeout, no answer, a 502, 503 or 504, or any other 5xx, because the server
may still commit after the read. The cluster's proxy gives up after 15
seconds while the backend carries on. So every product sent in such a request
carries `sentInLostRequest: true` until a later answer or read back settles it.

When the run stops, it still writes the report and then exits with an error.
The report holds every product written before the stop, the products of the
request it stopped on as `not written` with the answer (or `already there`
when a read back shows they landed, or `outcome unknown` when the request may
still land), and every product after them as
`not sent`. The header names the answer under `error`.

A line of class `outcome unknown` was sent in a request whose outcome is not
known, and nothing since settled it: the target may hold it. It always carries
`checked: false`, its `reason` says so, and `lastKnownClass` keeps the class
it held before (`not written`, `refused` and so on). It always means "run the
dry run again". Only three things settle a product: an answer that wrote it, a
read back that saw its new values, and an expectation failure that names it. A
product that is still waiting to be sent again is `outcome unknown`, never
`not sent`, whatever stopped the run. This holds for the fourth lost answer, a
5xx and a 2xx whose body could not be read too. A report written before this
class existed shows such a line under its last known class with
`checked: false`.

**After any stop, and after any lost answer, run the dry run (step 3) again.**
It reads the target and settles every `outcome unknown` line: what landed is
`already there`, the rest is `apply`. Fix the cause of the stop first.

Ctrl+C (or a `kill`) stops the run at once and does not wait for the request in
flight. The report is written first: the products of that request are
`outcome unknown` with the code `interrupted`, a product waiting to be sent
again after a lost answer is `outcome unknown` too, every other product after
them is `not sent`, and the process exits with 130 (143 for a `kill`).

The report's `counts` carry `outcomeUnknown`, which is the count of the class
`outcome unknown`, so the two never differ. When it is above zero, stderr says
"N products were sent and their outcome is not known, run the dry run again".

On Windows an editor or an antivirus scan that holds the report makes the
rename fail with EPERM, EBUSY or EACCES. The run tries the rename again a few
times with a short wait. If it still fails, the temp file beside the report
holds the newest report and is kept, and the error names its full path: open
that file. The next write that succeeds renames it away.

If the report itself cannot be written (a full disk, a locked file), the run
stops before the next batch. stderr then prints the counts, the reason the run
stopped, and last the write failure, and the process exits with an error. The
counts on stderr are then the only record: keep them.

### Reconcile the report with the target

The count `written` holds only the products whose batch the target answered
as written. A product whose answer was lost, and that a read back then found
landed, or that a resend found `already there`, keeps its class
`already there` and carries `afterLostAnswer: true`. The summary counts those
apart, as `landedAfterLostAnswer`, and stderr prints "N more landed after a
lost answer".

So the products this run changed on the target are `written` plus
`landedAfterLostAnswer`. They are the products the target's `catalog_audit`
shows changed by the operator you signed in as, between the header's
`startedAt` and `endedAt`, unless someone else made the same edit there in the
meantime. Each of the `outcome unknown` products (counted as
`outcomeUnknown`) may be one more, and its audit row may come after
`endedAt`: run step 3 to see.

### 5. Dry run again

Run step 3 again. Every product that was sent is now `already there`.

### 6. Products whose identity changed

A product that was renamed or given another brand on the target is not written
by step 4. Look at the `identity changed` lines of the report. Put the ids of
the products that you want to send in a file, one id a line, then:

```sh
npx nx run luna-shopper/curation-cli:curate -- --replay-identity .curation-runs/<name>/<report>.json \
  --target-url <the same url> --only .curation-runs/<name>/ids.txt
```

That is the dry run. To write, add `--write --confirm-host <host name of that
url>`. A write of this pass needs `--only`: without it the run stops before it
signs in. The `expect` then carries the target's name and brand as the report
recorded them. A report written for another url is refused.

### Products left to the wash task

The wash count products of release task `0009` are not carried. Each one has
its own report line of class `excluded: wash task`, with the product id and,
under `washTask.text`, the source row text that excluded it. The summary
counts them. When such a product also has other edits (a name, a brand,
`packCount`, and so on), only its size is left out: `unitSize`, and
`defaultUnit` when the edit changes it too. The other fields are sent under
their guard, and the line carries a `washTask` that says the size was left to
the task. stderr counts those as "the size of N more left to the wash task".

When the edit also changed the unit (`defaultUnit`, for example from `UNIT` to
`KILOGRAM`), that change is dropped with the size, and release task `0009`
does not carry it either: the task only clears the size. The note under
`washTask.note` then says so, for example "the unit change (defaultUnit from
UNIT to KILOGRAM) was not carried, and release task 0009 will not carry it
either, because it only clears the size: set the unit on the target by hand".
Set the unit of each such product on the target by hand. A change to `UNIT`
needs nothing: the replay leaves a size to the task only when the target
product holds `UNIT`, so the note does not name that change.

After release task `0009` has run on the target, check each of these products
there. The task holds some products back, for example one whose other chain
states the same number as units. Such a product stays uncorrected, and a person
must decide its size.

### Queue decisions

Add `--decisions <decisions.jsonl>` to steps 3 and 4 to replay a suggestions
decisions file after the product changes. Every decided row must carry
`expect.observed` (backend plan 0277), or the file is refused whole. A decision
whose product the target does not hold is reported `no twin`. A part refused at
`VALIDATE` loses the refused rows, and the rest is sent again. A part refused
twice in a row without losing a row (the refusal names none of its rows) stops
the run: its rows are `refused` with the code `no_progress`, and the parts
after it are `not sent`. A part refused at any other step stops the run the
same way: its rows are `refused` with the step as the code, the parts after it
are `not sent`, the header names the step under `error`, and the process exits
with an error.

Each part holds at most 1,000 operations, the cap of the route. Add
`--decisions-part-size <n>` (1 to 1,000) to send smaller parts. A smaller part
takes less time on the target, so it is less likely to outlast the 15 second
proxy of a cluster. A `createItem` and every row that names its `ref` always
stay in one part, so a part size smaller than one such group is refused before
anything is sent.

The answer to a part is lost after a timeout, no answer, a 502, 503 or 504,
or a 2xx whose body could not be read. The run then never sends that part
again: the part is one transaction, and a second request while the first may
still run would create its products twice. Instead, the run reads each row of
the part back on the target by its own id, through
`GET /v1/admin/harvest/entries?entryId=<id>`, every 5 seconds, until no row of
the part is pending there (its status is still the one it was decided on), or
until `--lost-answer-wait <s>` seconds have passed (default 180, 0 to 3600; 0
reads once). A read back that fails is tried again in the next round within
the same wait, and proves nothing. The reads reuse the session of the run, so
they sign in no extra time.

- When every row of the part is no longer pending, each one is
  `decided on target`, with `afterLostAnswer: true`, the status it holds under
  `targetStatus`, and the product the row is bound to under `targetItemId`
  (for a `createItem`, the product the part made). The run goes on with the
  next part.
- When the wait ends and a row is still pending, the run stops. The rows read
  as decided are `decided on target`. The rest are `outcome unknown`, because
  the part may still land after the last read. The parts after it are
  `not sent`. The message says that the part was not sent again, and that a
  dry run settles it.
- After a 2xx whose body could not be read, the server had finished, so the
  run reads once and does not wait. A row still pending is plainly
  `not written`.
- Any other 5xx (a 500, for example) is the server's own error, not a proxy
  that gave up. The run reads the part back once, with no wait, and always
  stops, whatever it reads.

A row the target does not list is `outcome unknown` and ends the wait, because
the part cannot land with it. So is a row the last round could not read. So
is every row of the part in flight when Ctrl+C (or a `kill`) stops the run,
also during the wait, with the code `interrupted`.

`--request-timeout <s>` (default 30, 1 to 300) sets how long one request of
the replay may take before its answer counts as lost. A local slot has no 15
second proxy, so a rehearsal there can lower it to force the path above.

A decision row of class `outcome unknown` has the same meaning
as a product line of that class: it always carries `checked: false`,
`lastKnownClass` keeps the class it held before (`not written`), and its
`code` and `detail` say why its outcome is not known. The report counts these
rows as `decisions.counts.outcomeUnknown`, which is the count of the class, so
the two never differ, and stderr says "N rows were sent and their outcome is
not known, run the dry run again". Run the dry run again to settle them. A
report written before this class existed shows such a row as `not written`
with `checked: false`. The products the route created and could not delete
again are listed under `decisions.orphanedItemIds` of the report, and stderr counts them.

A queue row that you decided by hand in the back office leaves no decisions
file, so it is not carried.

### The classes of the report

| Class                 | What it means                                                                                                                                                                                                                                        |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `not carried`         | a product created, deleted or merged locally, or one whose only edits are to `ean`, `sku`, `imageUrl` or `productGroupId`                                                                                                                            |
| `local gap`           | someone not exported changed the product between two exported edits                                                                                                                                                                                  |
| `no twin`             | the target has no product with that id                                                                                                                                                                                                               |
| `merged on target`    | the target merged the product; the report names the survivor                                                                                                                                                                                         |
| `excluded: wash task` | a wash count that release task `0009` corrects; found by its rule, with the row text that matched. A unit change dropped with the size is not carried by anyone, and the note says so unless the change is to `UNIT`, which the target holds already |
| `identity changed`    | the target's name or brand is not the one the edit was made on                                                                                                                                                                                       |
| `already there`       | the target holds every new value                                                                                                                                                                                                                     |
| `conflict`            | a field holds neither the old nor the new value                                                                                                                                                                                                      |
| `apply`               | at least one field holds the old value and none holds a third one                                                                                                                                                                                    |
| `refused`             | the target refused the write, with its code and message                                                                                                                                                                                              |
| `not written`         | sent in the request the run stopped on, and not on the target after it; the line names the answer                                                                                                                                                    |
| `outcome unknown`     | sent in a request whose outcome nothing later proved: the target may hold it. Always `checked: false`, with the class it held before as `lastKnownClass`; a dry run settles it. A decision row uses this class too                                   |
| `not sent`            | never sent, because the run stopped before it                                                                                                                                                                                                        |

A dry run cannot predict a refusal of the write itself, such as an
unregistered brand, because the route has no dry run.

The replay never carries a merge, a deletion, a reject, prices, or a brand,
category or product group created locally. Edits to `ean`, `sku`, `imageUrl`
and `productGroupId` are listed in the report and never sent, because no
`expect` guards them.

## Build the change file of the catalog audit

Release task `0010-catalog-audit-import` (backend plan `0284`) imports the
catalog audit of 2026-10-27 on each cluster from one change file. This mode
builds that file. It reads files only, makes no request, and prints counts
only:

```sh
RUN=.curation-runs/2026-10-27-prod-catalog-audit
npx nx run luna-shopper/curation-cli:curate -- --build-audit-import \
  --proposals $RUN/proposals.json \
  --review $RUN/recheck-2026-12-04/review-decisions-2026-11-03.json \
  --recheck $RUN/recheck-2026-12-04/recheck.json \
  --owner $RUN/owner-decisions.json \
  --items $RUN/recheck-2026-12-04/items-2026-12-04.json \
  --out k8s/release-tasks/tasks/0010-catalog-audit-import/changes.jsonl
```

Each proposal lands in one group, checked in this order:

1. A proposal the owner decisions file names: a merge, an exclusion, a hold,
   or an amended `change`. The file overrides the review's flags.
2. A review flag of `drop`, `wrong` or `leave`: excluded.
3. `weight`: applied by release task 0006, never sent again.
4. A recheck status of `ALREADY_APPLIED`: production holds it already.
5. `broken` (one name for several rows), then `conflict` (two values for one
   field): held.
6. A verdict of `UNVERIFIED`: held.
7. A `SPLIT`: a split, whose first variant keeps the original product. A
   `DUPLICATE` the owner file does not name stops the build.
8. A size per piece beside the pack count every row holds: the audit's own
   report takes that size out when the proposal names the pack too, and this
   mode takes it out when it does not. A proposal with nothing else is held.
9. Every other proposal is an edit.

An edit takes the rules of plan `0237` section 2: a name goes to the first
row of a proposal only, a one half rename takes the other half from the row,
`(none)` is no brand, a pack of 0 or 1 is no pack, a `LITER` becomes
`MILLILITER` and a sized `KILOGRAM` becomes `GRAM`. A field whose `from`
equals its `to` (a brand that differs in case or accent only) is dropped, and
a product left with no field is not written. Two proposals that give one
field of one product two values stop the build, and so do two products that
would end with the same brand, Spanish name, size, unit and pack count. With
`--items`, a product of the dump counts too.

The owner decisions file is JSON:

- `proposals`: by number, `{ "change": {...} }` to amend, `{ "hold": "why" }`
  or `{ "exclude": "why" }`.
- `merges`: `{ "proposals": [n], "itemId": "<merged>", "intoItemId":
"<survivor>", "allowSecondArticle": true | false, "identities": {...} }`.
- `splits`: by number, `{ "keep": <index> }`, when the first variant does not
  keep the original.
- `brands`: `{ "label": "...", "canonicalLabel": null | "..." }`, a label to
  register or a spelling to link to its brand.

The file and the decisions name products, so both stay out of git, except
the change file itself, which the task directory commits.

## What a run directory holds

- `decisions.jsonl`: a header line, then one line per decided row. This is the
  file you apply. The `item` of a `CREATE` is sent as it was recorded. It
  carries `packCount` and `pieceCount` only when the decision stated them
  (suggestions plan 0007). An absent `packCount` takes the count the queue row
  read, and a `packCount` of `null` creates the product with none. A file
  recorded before that plan holds no `pieceCount` and no `null`, so it is sent
  as it always was.
- `state.json`: where the walk is. The decider owns it.
- `report.json`: the counts, every review with its issues, and the unregistered
  brands. It is written when the run ends, however it ends.
- `curation-run.json`: which decider ran, on what engine and model, and what
  the run opened with. A resume reads it.
- `brands.json`: the brand registry as the run read it (suggestions only).
- `rehearsal-catalog.sql`: the rehearsal catalog, dumped when a run fails.
