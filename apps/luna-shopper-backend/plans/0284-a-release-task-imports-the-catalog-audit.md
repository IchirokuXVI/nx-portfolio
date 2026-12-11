> **PR:** [#1192](https://github.com/IchirokuXVI/nx-portfolio/pull/1192)

# 0284: a release task imports the catalog audit

> Asked for by the owner on 2026-12-04. The catalog audit of 2026-10-27 kept 879 proposals over
> the production catalog. The owner reviewed them on 2026-11-03, and none has reached production.
> This plan imports every proposal the owner has settled. A release task does the work, so it
> runs on staging first, and a person checks staging before production is armed.
>
> **It changes one earlier decision.** Plan `0237` recorded on 2026-10-29 that an audit "is not
> a tool" and is applied by hand from its instructions. Its section 5 left "Run the audit" to "a
> data plan of its own". This is that plan. On 2026-12-04 the owner asked for a task instead of
> hand work, and for a check on staging before production.
>
> Every anchor below was read on `origin/dev` at `4271bb3ef` on 2026-12-04.
>
> Prerequisite reading: plan `0237` (sections 1, 2 and 3; the rules of each operation),
> plan `0239` (the merge), plan `0244` section 7 and release task `0006` (the pattern this task
> copies), `k8s/release-tasks/README.md`, and plan `0006` of
> `libs/luna-shopper/tools/curation/cli/plans/` (the replay, whose classes this task reuses).

## Brief for the agent

### Objective

Build release task `0010-catalog-audit-import`. It reads one change file that the repository
pins. On each cluster it sorts every change by what that cluster holds now, and it writes only
the changes whose products still hold what the audit read. It writes through the ordinary
catalog messages, under an `expect`. It runs on staging first. Production stays disarmed
until a person has checked staging.

### Context

What the audit holds, and what the owner decided:

- **The proposals.** 879, each with `kind` (`RENAME`, `RECATEGORIZE`, `SIZE`, `BRAND`, `SPLIT`,
  `DUPLICATE`, `OTHER`), `verdict` (`ACCEPT`, `AMEND`, `UNVERIFIED`), a `change` object and the
  rows as the audit read them (`id`, `nameEs`, `nameEn`, `brand`, `size`, `unit`, `pack`,
  `categories`). The file is `proposals.json` in `.curation-runs/2026-10-27-prod-catalog-audit/`
  of the main checkout. It is not in git.
- **The owner's review of 2026-11-03.** The review page "Velista Audit Review" stores it on each
  proposal as `review.flags` and `review.notes`. A copy is
  `recheck-2026-12-04/review-decisions-2026-11-03.json` in the same run folder. The flags:
  `drop` 14, `wrong` 1, `leave` 4, `confirmed` 6, `amend` 2, `conflict` 22, `broken` 3,
  `brand` 47, `weight` 13. 774 proposals carry no flag.
- **The recheck of 2026-12-04 against production** (`recheck-2026-12-04/recheck.json`).
  Production holds 22,209 products. No product of the audit is gone, and none is merged. No
  name, brand or category changed since the audit. 681 products changed size, unit or pack
  count through release tasks `0006` to `0009`. The 13 proposals held for the approximate
  weight are now applied by task `0006`.
- **The owner's decisions of 2026-12-04.** Proposal 140 stays dropped (production holds it as
  the owner wants). Proposals 1565 and 1607 are merges: each product has a twin with the same
  name, no brand and `KILOGRAM`, and Mercadona sells one of each. The brand "Succoco" is a
  misprint of "Succoso", a line of San Benedetto (decision D6 says how it is stored).

What the API carries today. Each line was verified in the code and in `openapi.json`, and
PRs #885, #886 and #1113 are in `velista-v0.20.0`, which production runs:

- **An edit under a guard.** `item.updateMany` (`item.service.ts` line 759) takes entries of
  `UpdateItemInput` with an `expect` of nine fields: `name`, `brand`, `unitSize`,
  `approxWeight`, `quantityStep`, `defaultUnit`, `packCount`, `pieceCount`, `categorySlugs`
  (`ItemExpectationDto` in `catalog.dto.ts`). One mismatch refuses the whole request with
  `item_expectation_failed`, and `details.failures` names each product and field. The request
  also takes `requireRegisteredBrands` (refuses with `brand_unregistered`) and `categorySlugs`.
  The unit rules refuse `LITER`, `PACK` and a sized `KILOGRAM` (`item_unit_not_base`,
  `item_kilogram_has_size`).
- **A read of many products.** `item.getMany` in pages of 500. A merged id answers the
  survivor's view with `mergedInto` set (`item.service.ts` lines 1402 to 1441).
- **A merge.** `item.merge` (`catalog.controller.ts` line 419, `item.service.ts` line 926;
  gateway `POST /v1/admin/catalog/items/:id/merge`) with `intoItemId`, `dryRun`,
  `allowSecondArticle` and `allowFormatDifference`. The answer names what moved. The event
  `catalog.itemMerged` moves the queue rows in the harvester and the shoppers' lines in core.
- **Brands.** `brand.registerMany` (`brand.service.ts` line 200) and `brand.update` with
  `canonicalBrandId` for a spelling.
- **A service may write.** Every one of these calls `PlatformAdminService.requireAdmin`, which
  accepts an id of `SERVICE_ACTOR_IDS` as a service. The harvester's actor id is one of them,
  which is how tasks `0006` to `0009` write (`kilo-pieces.ts` sends `item.update` with it).
- **A release task that writes catalog.** Task `0006` runs `node kilo-pieces.js` in the
  harvester pod from `post.sh`. `webpack.config.js` of the harvester (lines 43 to 48) emits the
  extra entry beside `main.js`. `check.sh` runs `--count` and refuses above the ceilings of
  `task.env`.
- **The replay of the curation CLI** (`cli/src/replay.mjs`, plan `0006` of the CLI). It
  defines the classes this task reuses (its section 4.1) and wrote 26 fixes to production on
  2026-11-27. It runs from a person's machine against a gateway, not from a deploy.

### Target state

1. A change file, `k8s/release-tasks/tasks/0010-catalog-audit-import/changes.jsonl`, built by a
   new CLI mode from the three inputs above and an owner decisions file (section 2).
2. `apps/luna-shopper-backend/harvester/src/audit-import.ts`, emitted as `audit-import.js`, with
   the logic in `src/app/release-tasks/audit-import.ts` (section 3).
3. The task directory with `task.env`, `check.sh` and `post.sh` (section 4). Production is
   disarmed (`RUN_UNTIL_PRODUCTION="never"`) in the PR that adds the task.
4. Specs for each class, each phase and each refusal path (section 6).
5. After a person has checked staging (section 5), a second PR arms production.

### Scope

- `libs/luna-shopper/tools/curation/cli/src/`: the builder (`audit-import.mjs` and its test),
  the flag in `cli.mjs`, and a section of `cli/README.md`.
- `apps/luna-shopper-backend/harvester/`: `src/audit-import.ts`,
  `src/app/release-tasks/audit-import.ts` and its specs, and the entry in `webpack.config.js`.
- `k8s/release-tasks/tasks/0010-catalog-audit-import/`.
- Do NOT touch: catalog, core, the gateway, any contract, `openapi.json`, any migration, any
  earlier release task, the back office.

### Constraints

- Every write goes through a catalog message, never SQL. Every edit carries an `expect`.
- The task writes only what the change file names. It infers nothing from names.
- The task prints counts only. A workflow prints its output, and the repository's Actions logs
  are public, so no product id or name goes to stdout or stderr. The `--verify` mode of section
  5 prints product ids, and only a person runs it, over SSH.
- The task is safe to run again (rule 2 of the README): a second run finds every change it
  wrote as `already there`.
- The builder has zero npm dependencies, as every file of the CLI.

### Action boundaries

- Rehearse only on a local ephemeral Luna slot, restored from a production nightly dump.
- Never run the task, `--verify` or any write against staging or production by hand. Staging
  runs it through its deploy. Production is armed only by the owner's PR.
- Stop and ask before you change catalog, core or the gateway, or before you add a dependency.
- Stop and ask when the builder finds a proposal that the owner decisions file does not settle
  and that section 2 does not place.

### Progress evidence

The output of `npx nx test luna-shopper-backend-harvester`, `npx nx test
luna-shopper/curation-cli` and both lints. The builder's summary (counts per kind and per
reason left out). A rehearsal log of section 5.1 with the counts of `--count`, of the write and
of a second `--count`, kept in `tmp/` of the main checkout and summarized in the PR by counts
only.

## 1. What the task carries, and what it does not

| Group | Proposals | What happens |
| --- | --- | --- |
| Field edits | 682 | Carried (section 3.2) |
| Field edits that need a brand registered | 42 | Carried after phase 3.1 registers the brand |
| Splits | 13 | Carried (section 3.3) |
| Merges | 5 duplicates, plus 1565 and 1607 | Carried (section 3.4) |
| Excluded by the owner (`drop`, `wrong`, `leave`) | 18 | Never carried |
| Already on production | 48 | Nothing to do. The file leaves them out. |
| `UNVERIFIED`, not settled otherwise | 46 | Held (D3) |
| Two values for one field (`conflict`) | 21 | Held until the owner picks (D7) |
| Group renames with one name for every row (`broken`) | 3 | Held until the owner writes a name per row (D7) |
| Proposal 199, which conflicts with production | 1 | Held (D7) |

The 724 field edit proposals touch 886 products. 37 products appear in two or more of them.
Each of those becomes one entry, as plan `0237` section 2.5 says. Where two proposals give one
field two values, the proposal is in the `conflict` group already.

The task never carries a price, a queue row decision, a barcode, an image or a product group.

## 2. The change file and its builder

### 2.1 The builder

```sh
npx nx run luna-shopper/curation-cli:curate -- --build-audit-import \
  --proposals <run folder>/proposals.json \
  --review <run folder>/recheck-2026-12-04/review-decisions-2026-11-03.json \
  --owner <run folder>/owner-decisions.json \
  --out k8s/release-tasks/tasks/0010-catalog-audit-import/changes.jsonl
```

It reads files only and makes no request. It writes the change file and prints a summary of
counts per kind and per reason left out.

`owner-decisions.json` is written once by hand from the review notes and the decisions of
2026-12-04, and kept in the run folder. It holds what the flags do not: the two amendments
(1254 and 1323, with the values their notes give), the merge pairs with their survivors (D5),
the keeper of each split (D4), the brands to register and the spellings to link (3.1), and any
answer the owner gives to a held proposal (D7). A proposal it names overrides its flags.

### 2.2 The rules the builder applies

- **Which proposals.** Section 1. A flag of `drop`, `wrong` or `leave` excludes. A held group
  stays out unless the owner decisions file settles the proposal.
- **Fields.** `nameEs` and `nameEn` become `name` with both halves. A change of one half takes
  the other from the audit's row (plan `0237`, R17). `size` becomes `unitSize`, `unit`
  becomes `defaultUnit`, `pack` becomes `packCount` (0 means `null`), `categories` stay slugs,
  and `brand` stays a label (`"(none)"` means `null`).
- **Several rows.** A name of a proposal with several rows goes to its first row only. That is
  the trap the review found: applied to every row, it renames other flavours. Every other field
  goes to each row of the proposal.
- **The base unit rules.** A `LITER` becomes `MILLILITER` times 1,000 and a sized `KILOGRAM`
  becomes `GRAM` times 1,000, as plan `0237` section 2.3 says. Today no proposal in scope needs
  either. The builder still applies the rule and counts it.
- **No two products end equal.** The builder refuses to write a file in which two products of
  the file would end with the same brand, Spanish name, size, unit and pack count. The owner
  rule says such a pair is a merge, so the owner names it in the decisions file.
- **From and to.** Each field of an entry holds `from`, the value the audit read, and `to`, the
  value to write. A field whose `from` equals its `to` is dropped.

### 2.3 The file

JSON lines. The first line is a header:

```json
{ "header": true, "kind": "catalog-audit-import", "audit": "2026-10-27",
  "builtAt": "...", "counts": { "brand": 0, "edit": 0, "split": 0, "merge": 0 } }
```

Then one line per change, in the order of the phases:

- `{ "op": "brand", "label": "...", "canonicalLabel": null | "..." }`: register a label, or
  link it as a spelling of another brand.
- `{ "op": "edit", "itemId": "...", "fields": { "<field>": { "from": ..., "to": ... } },
  "identity": { "name": { "es": "...", "en": "..." }, "brand": "..." }, "proposals": [n] }`.
- `{ "op": "split", "itemId": "...", "identity": {...}, "keep": { "es": "...", "en": "..." },
  "create": [ { "es": "...", "en": "..." } ], "proposals": [n] }`.
- `{ "op": "merge", "itemId": "<merged>", "intoItemId": "<survivor>",
  "identities": { "<id>": {...} }, "allowSecondArticle": true | false, "proposals": [n] }`.

`task.env` holds the file's `sha256`. `check.sh` refuses a file whose hash differs, so a file
edited after review never runs.

## 3. The command

`node audit-import.js` reads the change file on stdin. It connects to NATS and to nothing else,
with `NATS_URL` and `HARVESTER_ACTOR_ID`, as `kilo-pieces.ts` does.

- `--count`: reads every product of the file with `item.getMany`, sorts each change into a
  class and prints the counts per phase and class. It writes nothing.
- `--max-brand N --max-edit N --max-split N --max-merge N`: the write run. It counts first and
  refuses before any write when a count of class `apply` is above its ceiling.
- `--verify`: as `--count`, and it also prints one line per change with the product id, the
  class and the field values. Only a person runs it (section 5).

### 3.1 Phase 1, brands

For each `brand` line, the command asks `brand.list` with the label. A registered key, or a
spelling already linked to the named canonical brand, is `already there`. Otherwise it sends
`brand.registerMany` (or `brand.update` with `canonicalBrandId` for a spelling). Today's list
holds the 16 labels the review flagged and that production still lacks, the decision on
"Succoso" (D6), and the brands of the two amendments.

### 3.2 Phase 2, field edits

The classes are those of the replay (CLI plan `0006`, section 4.1), checked in this order:

| Class | When |
| --- | --- |
| `missing` | `item.getMany` does not answer the id |
| `merged on target` | the answer carries `mergedInto` |
| `identity changed` | the product's name or brand is not the entry's `identity` |
| `already there` | every field holds its `to` |
| `conflict` | a field holds neither its `from` nor its `to` |
| `apply` | every field holds `from` or `to`, and at least one holds `from` |

Values are compared as catalog compares them: both halves of a name, trimmed; numbers as
numbers; `null` as no value; categories as an ordered list; a brand by key on the server, and
case blind and trimmed on the client.

In class `apply`, the fields that hold `to` already are dropped. The rest goes in
`item.updateMany` requests of at most 100 entries, with `requireRegisteredBrands: true`. Each
entry's `expect` holds the `from` of every field sent, and the identity's `name` and `brand`.

- On `item_expectation_failed`, each product the failure names leaves the batch, as
  `identity changed` when the field is `name` or `brand`, else as `conflict`. The rest is sent
  again.
- On any other refusal with a problem code, the batch is split in halves until the refused
  product is alone. It is counted `refused` with its code.
- On a lost answer, the products are read again. A product that holds its `to` is `already
  there`. The rest is sent again, at most three times, then the command exits 1. The `expect`
  turns a second send of a landed product into a refusal, never into a second write.

A product that is not `apply` is not written and is counted. Those counts are the normal end of
the phase, not a failure: the command exits 0.

### 3.3 Phase 3, splits

For each `split` line, after the classes of 3.2 on the original (name and brand only):

1. Each name of `create` is looked up in the original's brand, with its size, unit and pack
   count. A product that matches exactly is the one an earlier run made, and is used.
2. The command creates the missing ones with `item.createMany`, copying the original's brand,
   size, unit, pack count and categories as they stand now.
3. It renames the original to `keep`, under an `expect` of its identity.

A split whose original holds `keep` already and whose variants all exist is `already there`.
The chain lists one article, so its queue row and its prices stay on the original. The new
variants have no source and no price until a harvest binds one (plan `0237` section 2.6).

### 3.4 Phase 4, merges

For each `merge` line:

1. Both products are read. A merged product that answers `mergedInto` equal to the survivor is
   `already there`. A product that is missing, merged elsewhere, or whose name or brand is not
   its identity is held, with the class.
2. A dry run: `item.merge` with `dryRun: true` and the line's `allowSecondArticle`.
   `allowFormatDifference` is never sent. A refusal is counted `refused` with its code.
3. The same call with `dryRun: false`.

The merge moves prices, shop rows, barcodes and queue rows, and the event repoints the
shoppers' lines in core.

## 4. The task

`k8s/release-tasks/tasks/0010-catalog-audit-import/`, copied from task `0006`:

```sh
UNIT="velista"
RUN_UNTIL_STAGING="<the deploy of this PR, at most 14 days after the commit>"
RUN_UNTIL_PRODUCTION="never"
PRODUCTION_RELEASE=""
DATABASES="catalog harvester core"
CHANGES_SHA256="<sha256 of changes.jsonl>"
MAX_BRAND_STAGING="<the count of the file>"
MAX_EDIT_STAGING="<the count of the file>"
MAX_SPLIT_STAGING="<the count of the file>"
MAX_MERGE_STAGING="<the count of the file>"
MAX_BRAND_PRODUCTION=""
MAX_EDIT_PRODUCTION=""
MAX_SPLIT_PRODUCTION=""
MAX_MERGE_PRODUCTION=""
```

- `DATABASES` holds core because a merge repoints shoppers' lines there.
- A ceiling equals the number of lines of its kind in the file. A count of `apply` cannot exceed
  it unless the file changed, which the hash refuses already. The ceilings are the second lock.
- `check.sh` refuses when the hash differs, when the harvester pod has no `audit-import.js`, and
  when `--count` answers a count above a ceiling. It prints the counts.
- `post.sh` pipes the file into `kubectl exec -i deploy/luna-shopper-backend-harvester -- node
  audit-import.js` with the ceilings of the environment.

## 5. Staging first, then production

### 5.1 Before the PR merges

Rehearse on an ephemeral Luna slot restored from the newest production nightly dump of catalog,
harvester and core: `--count`, the write, then `--count` again. The second count holds no
`apply`. Between the first count and the write, change one product's name and another's size
through the back office of the slot. The first is then `identity changed` and the second
`conflict`, and neither is written.

### 5.2 On staging

Staging holds the production data of 2026-11-19, plus what changed there since. A product of
the audit has the same id on both clusters. The classes are decided on each cluster when the
task runs, so a difference between them is counted, never written over.

1. The PR merges into `dev`, and a rollup reaches `main`. The staging deploy takes the dumps
   and runs the task.
2. A person runs `--verify` on staging over SSH as `deploy`, with the file from the task
   directory. Every change written is `already there`. The person reads each `conflict`,
   `identity changed`, `refused` and `missing` line and writes down what follows.
3. The person opens a sample in the back office of staging: ten edits, every split and every
   merge, and checks the products, their prices and a shopper's line that held a merged product.
4. The person reads check A6 of plan `0237` section 1.5 on staging. It counts no new pair.

### 5.3 Arming production

The owner arms production in a second PR, after 5.2: `RUN_UNTIL_PRODUCTION` (at most 14 days
after that commit), `PRODUCTION_RELEASE` (the next velista version), and the production
ceilings. The production deploy then runs the task once, on the release it names. A person runs
`--verify` on production after it, as in 5.2 step 2.

**Armed on 2026-12-11.** The task ran on staging on 2026-12-08 and its ledger there says done.
The owner checked staging and decided to arm production. `task.env` now states
`PRODUCTION_RELEASE="0.21.1"`, `RUN_UNTIL_PRODUCTION="2026-12-18"` (seven days after the
commit) and the four production ceilings 29, 793, 13 and 7, each counted again from the lines
of `changes.jsonl` and equal to the staging ones. No script, not the file and not its hash
changed. The seven merges stay refused by design, and a person merges them in the back office
after the release.

## 6. Specs

- The builder (`node --test`, made up ids): each flag in or out as section 1 says; a name of a
  proposal with several rows goes to the first row only; a one half rename is completed; a
  `LITER` and a sized `KILOGRAM` are converted; two products that would end equal refuse the
  build; the owner file overrides a flag; the header counts agree with the lines.
- The command, against a fake catalog client: one product per class, and the order of the table
  when two apply; `item_expectation_failed` on two of five sends the other three again; a
  refusal in a batch of eight isolates the product; a lost answer reads back and does not send
  a landed product twice; a ceiling below the count refuses before any write; `--count` and the
  write print no id and no name.
- Splits and merges: a second run finds them `already there`; a variant made by an earlier run
  is used, not created again; a merge refused on its dry run is not sent.
- An integration spec on real Postgres, as `kilo-pieces.integration.spec.ts` does: a file of
  each op written to a seeded catalog, then a second run that writes nothing.

## 7. Acceptance criteria

- [ ] The builder writes the file from the three inputs, and its summary agrees with section 1,
      or names each difference and its reason.
- [ ] `--count` on the rehearsal slot writes nothing and prints counts only.
- [ ] A write run on the rehearsal slot changes only products of class `apply`, each with a
      `catalog_audit` row that names the harvester's actor.
- [ ] A second `--count` after the write holds no `apply`.
- [ ] A product changed between the count and the write is not written.
- [ ] `check.sh` refuses a file with another hash, and a count above a ceiling.
- [ ] Nothing committed names a product, except the change file itself (D1).
- [ ] `npx nx test` and `npx nx lint` pass for the harvester and the curation CLI.

## 8. What this plan does not do

- Settle the held proposals. D7 does, before the file is built.
- Fix the effective price rule "on the same date, the lowest". The owner asked for it on
  2026-11-03, and it is a change to `effective-price.service.ts` for its own plan.
- Merge the products that the audit did not name.
- Fix the paging of the admin product list when it is sorted by date. PR #1157 does.

## Open decisions for the owner

**D1. Where the change file lives.**

- **A. Committed in the task directory (recommended).** A reviewer sees every change in the PR,
  staging and production read the same bytes, and no step on a cluster is needed by hand. The
  file holds product ids and catalog names. Shoppers already see those names, but the replay's
  rule was that no product id is committed, so this is an exception to it.
- **B. A ConfigMap on each cluster, pinned by its hash in `task.env`.** Nothing about products in
  git. A person creates the ConfigMap on each cluster before the deploy. A deploy without it
  fails at `check.sh`.

**D2. How production is armed.**

- **A. In a second PR, after the check of 5.2 (recommended).** The first PR cannot reach
  production at all.
- **B. In the first PR, with the next release.** One PR less. The check of staging is then a
  promise only.

**D3. The 46 `UNVERIFIED` proposals.**

- **A. Held (recommended).** Plan `0237` section 5 says they stay out unless named. The owner
  can name some in the decisions file.
- **B. Carried with the others.**

**D4. Which variant of a split keeps the original product, its queue row and its prices.**

- **A. The first variant the proposal lists (recommended).** It is the one the chain's name
  names first.
- **B. The owner names it per split** in the decisions file (13 splits).

**D5. Which product of a merge survives.**

- **A. The product whose price the chain wrote most recently; on a tie, the one created first
  (recommended).** The owner rule of 2026-11-03 says "the most recent price wins", so the
  survivor is the product whose price a shopper sees today.
- **B. The owner names it per pair** (7 pairs).

**D6. "Succoso".** The chain prints "Succoco", and the registry holds the spelling
"SUCCOCO S.BENEDETTO" linked to San Benedetto.

- **A. Register "Succoso" as its own brand (recommended).** This follows the decision of
  2026-11-03 that a line is registered as its own brand (Super Ceys, Brico Fácil). The products
  then carry "Succoso", and the name loses the misprint.
- **B. Keep San Benedetto as the brand**, and correct the name to say "Succoso".

Either way, proposal 905 (its two products) is a group rename, so it waits for D7.

**D7. The 25 held proposals** (21 with two values for one field, 3 group renames, proposal 199).

- **A. The owner answers them before the file is built (recommended).** A task runs once per
  cluster. What is answered goes into this file, and nothing is left for later.
- **B. They stay out.** A person applies them later through the replay of the curation CLI, or
  in the back office.

**D8. The actor of the writes.**

- **A. The harvester's actor, as tasks `0006` to `0009` (recommended).** No new secret. The
  `catalog_audit` rows then name the harvester, at the time of the deploy.
- **B. A new service actor for release tasks.** The audit trail tells a task apart from a
  harvest. `provision-release.sh` and both clusters' Secrets change for it.
