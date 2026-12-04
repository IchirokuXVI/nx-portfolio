> **PR:** [#1155](https://github.com/IchirokuXVI/nx-portfolio/pull/1155), built by Claude Opus 5.5

# 0226: a registry of providers, models and jobs

> The assistant chose its model with an `if` on a provider name in the module factory, and
> a second hearing provider sat beside it in a split. Plans `0235` and `0236` then changed
> what the assistant calls. `0235` moved hearing onto the deployment's own Whisper server,
> so no recording leaves the cluster. `0236` made Claude the one text provider, because it
> is the provider whose terms allow a service that minors use, and it added a third kind of
> call, the moderation check of every reply. The service now asks three different things of
> three bindings, and the old shape could not say which model did which.
>
> This plan gives the assistant the answer the curation toolchain found in
> `libs/shared/model-engines` plan `0001`: one table in which an entry is the whole of what a
> provider is, and nothing above the table asks `if (name === 'claude')` again. A
> **provider** adapter owns the wire, a **model** row owns the facts about one model and may
> override the provider's settings, and a **job** names what the service asks a model to do
> and which capabilities that needs. Three jobs exist: `turn`, `moderation` and
> `transcription`. Each is resolved once at boot from a chain of model names, and the
> service holds one binding per job and nothing else about models.
>
> Claude is the only text provider today, and the design assumes more will be added. A model
> that cannot do a job is refused at boot, in a log line, and never in front of a person.
>
> _Note on this file._ The first version of this plan, written on 2026-10-23, kept Gemini as
> a second text provider and as the hearing model. Plans `0235` and `0236` removed Gemini
> before this plan was built, so the plan was amended on 2026-12-04 to describe what was
> built.
>
> Prerequisite reading: `0224` sections 1 to 5 and 10 (the Claude provider and the
> evaluation of 2026-10-22), `0234` sections 2 and 5 (micro dollars and the reserve), `0235`
> sections 7 and 13 (the transcriber), `0236` sections 4, 9 and 10 (moderation, the terms
> that allow minors, and how this plan fits), `0039` sections 9 to 11, `0026` (an absent key
> is a supported deployment), and `libs/shared/model-engines/plans/0001` for its reasoning.

## Brief for the agent

### Objective

Put a registry in `apps/luna-shopper-backend/assistant/src/app/provider/`: a table of
providers, a table of models with capabilities, settings and prices, and a table of jobs
with the capabilities each needs. Resolve each job at boot to the usable entries of its
chain, each with an instance built for its model. Port the turn, the moderation check and
the transcription onto those bindings, delete the split and the hearing stand in, and carry
the job, the provider, the model and an integer cost in micro dollars in the records.

### Context

- Before this plan, `assistant.module.ts` built a `SplitModelProvider` of a
  `ClaudeProvider` and either a `WhisperProvider` or a `NoHearing`, and the service read one
  `ModelProvider` with `configured`, `transcriptionSupported`, `generate` and `transcribe`.
  A moderation request was a `ModelRequest` with `purpose: 'moderation'`, and
  `ClaudeProvider` picked the moderation model, the thinking and the deadline from it.
- `ClaudeProvider` and the Whisper adapter read their key, url, model and timeout from
  `ConfigService`, so one instance answered for one configured model.
- `AssistantConfig` held `model` and `moderationModel` already resolved to a default by
  `resolveAssistantModels`, and `main.ts` warned about an empty key, an empty
  `TRANSCRIBER_URL`, a model with no price row and a model that is not a Claude model.
- `prices.ts` held a price table of its own in integer micro dollars (`0234`), and the
  allowance reserve priced every turn at `config.model`.
- The turn record named no model and no cost.

### Target state

- `npx nx lint`, `test` and `build` of `luna-shopper-backend-assistant` pass, and
  `helm template` of the velista chart with `values.staging.yaml` renders with no
  `ASSISTANT_PROVIDER` and no key of a removed provider.
- With a key and a transcriber and every chain empty, boot logs
  `turn: claude-haiku-5-5 (claude)`, `moderation: claude-haiku-5-5 (claude)` and
  `transcription: whisper (whisper)`. With the key empty, the two text jobs log that they
  are unavailable and one warning per skipped entry says `no key`.
- The `assistant.turn` record carries `job`, `provider`, `model` and `costMicroUsd`, and
  the voice comment path writes an `assistant.transcription` record.
- Three live turns on a slot behave as before (section 9).

### Scope

- Work only in `apps/luna-shopper-backend/assistant/src/**`, the assistant's
  `.env.example`, the chart and script places of section 7,
  `k8s/e2e/luna-shopper-backend/parallel-worktree-testing.md`, and this plan file.
- Do not touch `libs/luna-shopper/contracts`, the gateway, `libs/shared/model-engines`,
  `package.json`, `package-lock.json`, the curation or leaflet tools.

### Constraints

- No new dependency, no new env key, no contract change, no NATS pattern change, no gateway
  change, so no OpenAPI regeneration.
- No test reaches a provider (rule A4). Every spec runs against `fakeJobs`.
- No fallback at run time. Plan `0227` adds it, on the shape this plan builds.
- Nothing outside `provider/registry.ts` and `provider/jobs.ts` names a provider or
  compares a provider name. The adapters name their own wire, and the config names its keys.

### Acceptance criteria

- [x] `provider/registry.ts` holds `PROVIDERS`, `MODELS` and `Capability`, with the rows of
      section 2 and their prices dated, and `registry.spec.ts` asserts the invariants of
      section 2.5.
- [x] `provider/jobs.ts` holds `JOBS`, the chain parser, `resolveJobs` and the bindings,
      with the cases of section 3.5 in `jobs.spec.ts`.
- [x] `ClaudeProvider` and `WhisperTranscriber` are built from an options object and no
      longer read `ConfigService`.
- [x] `SplitModelProvider`, `NoHearing`, `ModelProvider`, `MODEL_PROVIDER`,
      `ModelRequest.purpose`, `resolveAssistantModels` and the four provider warnings of
      `main.ts` are gone, and nothing in `src/` compares a provider name outside
      `registry.ts` and `jobs.ts`.
- [x] `AssistantService` takes `ModelJobs` and reads `jobs.turn`, `jobs.moderation` and
      `jobs.transcription` (section 4); the specs build it through `fakeJobs`, and the
      capabilities spec through `resolveJobs`.
- [x] Moderation on with the moderation job unavailable fails closed.
- [x] `buildSystemPrompt` appends the model row's `promptLines`, empty on every row, after
      the shared rules, with one spec case.
- [x] The allowance reserve prices a turn at the dearest usable entry of the turn chain and
      the check at the dearest of the moderation chain.
- [x] The records carry the fields of section 5, and each reply is priced at the model
      that answered it.
- [x] The chart and script places of section 7 describe the chains.
- [ ] Three live turns on a slot, s01, s15 and s17 of the evaluation of 2026-10-22, replace
      the harness run this plan first asked for. The orchestrator runs them. Result:
      recorded in the PR body.

### Action boundaries

- Proceed with in-scope edits, specs, lint, build and `helm template`.
- Stop and ask before changing a contract, a NATS pattern, a tool description, an env key,
  or any file outside the scope.

### Progress evidence

Report when the suite passes, when `helm template` renders, and when the live turns are in.
Ground each claim in a command's output.

## 1. Vocabulary

- A **provider** is a wire adapter and the facts about it: whether this deployment
  configured it, what its terms allow, its name in the legal documents, and how an instance
  is built. `claude` (the Messages API) and `whisper` (the deployment's own transcriber)
  are the two.
- A **model** is one row: an id, its provider, its capabilities, the settings it needs on
  top of the provider's defaults, its prices, and the prompt lines it needs, if any.
- A **job** is one thing the service asks a model to do, with the capabilities that needs:
  `turn` needs `tools`, `moderation` needs nothing beyond a text provider, `transcription`
  needs `audio-in`.
- A **chain** is the models an operator names for a job, in order of preference.
- A **binding** is a job resolved at boot: its usable entries in chain order, each with an
  instance built for its model. The first entry serves; the rest are `next`, logged here
  and used by plan `0227`.

## 2. The registry, `provider/registry.ts`

### 2.1 Capabilities

```ts
export type Capability = 'tools' | 'audio-in';
```

Exactly the members a job reads today. The plan that adds a job with a new need adds its
member, because a member nobody checks is a promise nobody tests.

### 2.2 Providers

A provider row is a `TextProviderEntry` or a `TranscriberProviderEntry`, told apart by
`kind`. Both state `name`, `assumedCapabilities` (what an id with no row is assumed to do
when the chain names it with the provider's prefix), `configured(config)`,
`unconfiguredReason`, `termsAllowMinors` and `legalName`. A text row adds its `defaults`,
the operator's `overrides(config)`, its `connection(config)` (key, base url and default
deadline) and `create(options)`. A transcriber row adds `options(config)` and `create`.

**`termsAllowMinors`** is `{ checkedOn }`, the day somebody read the provider's terms and
found that they allow a service that minors use, or `null` when nobody did. Velista is for
every age (`0236`), so a job that a minor's words reach, `turn` and `moderation`, refuses a
provider with `null` here at boot. It is on the provider row and not on a model row because
terms bind a vendor, not one of its models, and it is a date rather than a flag so that a
review can see how old the check is. `claude` states `2026-10-27`. `whisper` states `null`:
it is our own pod, no job that needs the terms binds to it, and no recording leaves the
cluster.

**`legalName`** is the provider's member of `AiTextProvider`, the name the privacy policy
uses (`0231`), or `null`. The capabilities route answers the legal name of the provider that
serves the turn job.

**Two seams, one per kind.** `TextProvider` in `model-provider.ts` has one method,
`generate`. `Transcriber` in `transcriber.ts` has one method, `transcribe`, which answers
`{ text, audioSeconds }`. `WhisperTranscriber` is its one implementation. A text instance
is built for one model with its merged settings, so a request says nothing about which
model or how hard to think, and `ModelRequest` no longer has a `purpose`.

### 2.3 Models

```ts
interface ModelEntryBase {
  id: string;
  capabilities: readonly Capability[];
  prices: ModelPrices;
  promptLines: readonly string[];
}
export interface ClaudeModelEntry extends ModelEntryBase {
  provider: 'claude';
  settings: Partial<ModelSettings>; // effort, thinking, maxTokens
  accepts: { thinking: readonly Thinking[] };
}
export interface WhisperModelEntry extends ModelEntryBase {
  provider: 'whisper';
}

export interface ModelPrices {
  inputMicroUsdPerMTok: number;
  outputMicroUsdPerMTok: number;
  cacheReadMicroUsdPerMTok: number;
  asOf: string;
}
```

A union on `provider`, so a knob cannot land on the wrong row. Settings are written in a
vocabulary of our own (`effort`, `thinking`, `maxTokens`) that each adapter maps to its
wire. The order is provider default, then row, then the operator's
`ASSISTANT_CLAUDE_EFFORT` and `ASSISTANT_CLAUDE_THINKING` when not empty, then the job's
fixed settings, and `mergeSettings` is the one place that order is written. The job comes
last because a job's settings are what the job is: a moderation check that thought at
length would not be a one word check.

`accepts.thinking` is why a Claude row has settings at all: Sonnet answers thinking off with
a 400 and Haiku takes it (`0224` section 10). The row turns that 400 into a boot warning
that names the row.

Prices are integer micro dollars per million tokens (`0234` section 2.2): the vendor's
dollar price with six zeros, so no amount of money is ever a float. `prices.ts` reads them
from the rows and keeps the formula.

The rows, prices read on 2026-10-29 (Sonnet 5.5 and Fable 5.2 read again on 2026-12-04):

| id                  | capabilities | accepts thinking | micro dollars per million tokens: in, out, cache read |
| ------------------- | ------------ | ---------------- | ----------------------------------------------------- |
| `claude-haiku-5-5`  | tools        | adaptive, off    | 100,000; 500,000; 10,000                              |
| `claude-sonnet-5-5` | tools        | adaptive         | 2,000,000; 10,000,000; 100,000                        |
| `claude-opus-5-5`   | tools        | adaptive         | 4,000,000; 20,000,000; 200,000                        |
| `claude-fable-5-2`  | tools        | adaptive         | 8,000,000; 40,000,000; 200,000                        |
| `whisper`           | audio-in     | not a text row   | 0; 0; 0                                               |

Every Claude row sets effort low, thinking adaptive and 4,096 output tokens. Opus and Fable
are there although no cluster runs them, so an operator who names one is priced at its own
row and not at a cheaper one; their thinking was not measured and is written as Sonnet's,
because refusing a pairing at boot is cheaper than a 400 on a person's turn. The `whisper`
row is zero priced, so it can never be the dearest row.

`promptLines` is empty on every row. The evaluation found every failure that looked model
specific was better fixed in the shared prompt (`0225`), so a row gains a line only with a
measured result in the PR that adds it. `buildSystemPrompt({ context, locale,
emergencyNumber, modelLines })` appends the serving row's lines after the shared rules in
both prompt variants. The child safety block of `0236` stays first: it belongs to the turn
job, not to a row, so every model that ever serves a turn gets it.

### 2.4 What adding a provider takes

Inside this service: one adapter class that implements `TextProvider` or `Transcriber`, one
row in `PROVIDERS` with its terms checked and dated, and its model rows in `MODELS`. Nothing
else in `src/` changes. Outside this plan, a text provider that a person can be served by
also needs a member in `AiTextProvider` in the contracts, a regenerated `openapi.json` and
admin wire types, and the privacy policy naming it. Until its terms allow minors it cannot
serve the turn or the moderation job.

### 2.5 Invariants, in `registry.spec.ts`

Ids are unique; every row's provider is in `PROVIDERS`; every row has at least one
capability; every price is an integer and every `asOf` a date; no row has prompt lines yet;
no row names a model of a removed provider; only Haiku accepts thinking off; each job's default chain
names rows that exist, can do the job and sit on a provider of the job's kind.

## 3. The jobs, `provider/jobs.ts`

### 3.1 The table

| job             | kind        | needs    | chain key                    | default chain      | minors' terms | fixed settings                                    |
| --------------- | ----------- | -------- | ---------------------------- | ------------------ | ------------- | ------------------------------------------------- |
| `turn`          | text        | tools    | `ASSISTANT_MODEL`            | `claude-haiku-5-5` | required      | none                                              |
| `moderation`    | text        | none     | `ASSISTANT_MODERATION_MODEL` | `claude-haiku-5-5` | required      | effort low, thinking off, 16 tokens, 8 s deadline |
| `transcription` | transcriber | audio-in | none                         | `whisper`          | not required  | none                                              |

The turn chain is Haiku alone: the owner chose Haiku on the evaluation's numbers, and with
one text provider there is no second entry to keep an unkeyed deployment answering.
Moderation is the smallest model because it writes one word with thinking off (`0236`
section 4.1).

**Transcription has no env key.** `0235` ended audio leaving the server, so no operator
chain may send a recording to a paid hearing model. The chain is the constant `whisper`,
and `TRANSCRIBER_URL` alone decides whether it serves.

**There is one transcription job and no comment job.** A spoken turn and a voice comment
both call it, and the request carries `purpose: 'turn' | 'comment'`. The transcriber picks
the model and the lane for each purpose from its own settings (`0235` section 4). A second
job with its own row here would be a second copy of that choice, and the two could
disagree. `0235` section 13 sketched two Whisper rows and a comment job; this plan does not
build them, for that reason.

### 3.2 The chain syntax

A chain is a comma separated list, each entry `[provider:]model`. `claude-haiku-5-5` is a
row. `claude:claude-haiku-6` is not a row: it runs on the provider's defaults with the
provider's `assumedCapabilities`, so a model released tomorrow can be tried with an env edit
and a restart. An entry with no prefix that matches no row is skipped with a warning that
shows the prefix form. So an unprefixed id with no row, a dated snapshot id for example, is
skipped and its job answers 501 when nothing else in the chain serves; before this plan it
was sent and priced at the dearest row. An entry named twice (also once with its prefix and
once without) is skipped as `named twice`, and an entry with nothing before or after its
colon is skipped with a reason that names the missing part. Whitespace around entries is
trimmed; an empty value is the default
chain. `AssistantConfig` holds the raw chains, `modelChain` and `moderationModelChain`, and
`claudeEffort` and `claudeThinking` are `null` when empty.

### 3.3 Resolution, at boot

`resolveJobs(config, logger)` answers `ModelJobs`:

```ts
export interface ModelJobs {
  turn: TextJobBinding;
  moderation: TextJobBinding;
  transcription: TranscriptionJobBinding;
}
```

Each binding holds `job`, `available`, `entry` (the first usable entry or `null`), `usable`
and `next`, and `generate` or `transcribe`. A `ResolvedEntry` holds `modelId` (as the chain
named it, also with no row), `model` (the row or `null`), `provider`, `legalName`,
`settings` and the instance. `generate` sets `servedBy: { provider, model }` on every reply,
which a provider never does, so the service prices each reply at the model that answered.
An unavailable binding throws `ProviderUnavailableError`.

An entry is usable when its provider exists, its capabilities hold every one the job needs,
its provider is of the job's kind, its provider's terms allow minors where the job requires
it, its provider is configured, and a text row accepts the merged thinking. Each other entry
is a warning with its reason, such as `no key`, `no TRANSCRIBER_URL`, `lacks audio-in`,
`unknown model, write claude:<id> to run it on provider defaults` or
`thinking off is not accepted by claude-sonnet-5-5`. A job with no usable entry is
`available: false`, which is `0026`'s rule: the pod boots and the route answers 501.

Resolution happens once, in the module factory, with a Nest logger, and logs one line per
job. Nothing is read again per call.

### 3.4 What answers 501

`turn` unavailable: the typed and the spoken turn and the voice comment answer
`not_configured`, and the capabilities say `answers: false`. `transcription` unavailable:
the spoken turn and the voice comment answer `not_configured`, a typed turn still answers,
and the capabilities say `hears: false`. `moderation` unavailable while moderation is on:
every reply the model writes fails closed, exactly as a check that could not run (`0236`
section 4.2), and no call is made or charged. Moderation off skips the check as before.

### 3.5 Cases in `jobs.spec.ts`

The defaults with a key and a transcriber, and no warning; the operator override on the
turn instance and the fixed settings on the moderation instance; both text jobs unavailable
with no key while hearing follows the url; transcription unavailable with no url and
nothing else; a prefixed id with no row on provider defaults; a prefixed id that has a row
read as that row; an unprefixed unknown id skipped with the prefix hint; an entry named
twice skipped; a prefix entry with no model id or no provider skipped; a model of a removed provider left
in an old environment skipped; Sonnet skipped when the operator turns thinking off, and the
next entry serves; the third of a chain serving when the first two cannot; every usable
entry kept in order; moderation refused on Sonnet; the transcriber named in the turn chain
skipped for lacking tools; a text model named for transcription skipped for lacking
audio-in; a provider whose terms are not known refused for the turn; `servedBy` set on
every reply; and `fakeJobs` itself.

## 4. The service

`AssistantService` takes `@Inject(MODEL_JOBS) jobs: ModelJobs` in place of the provider.

- `requireConfigured` and `capabilities().answers` read `jobs.turn.available`. `hears` is
  `answers && jobs.transcription.available`. `textProvider` is
  `jobs.turn.entry?.legalName ?? null` when `answers`, else `null`. The wire shape did not
  change.
- `ask` calls `jobs.turn.generate`, the check calls `jobs.moderation.generate` through
  `checkReply`, and the spoken turn and the voice comment call
  `jobs.transcription.transcribe`.
- The prompt gets `jobs.turn.entry?.model?.promptLines ?? []`.
- `viaProvider`, the limiter and the gate are unchanged. A budget per job is a later plan.

The module factory is
`useFactory: (configService) => resolveJobs(config, new Logger('ModelJobs'))`, with no `if`
on a provider name. `main.ts` keeps the moderation off warning and the reserve warning,
which reads the jobs through `app.get(MODEL_JOBS)`, and names each usable entry that has no
price row, from the bindings. The other warnings it printed are now the job lines.

`fake-jobs.ts` exports `fakeJobs(fake | { turn?, moderation?, transcription? }, options)`.
It builds the same bindings as `resolveJobs`, backed by `FakeModelProvider`: the turn job
calls `fake.generate`, the moderation job `fake.moderate` and the transcription job
`fake.transcribe`. Per job, `available: false` makes the job unavailable and `modelId`
serves another row. `FakeModelProvider` lost `configured` and `transcriptionSupported`.

## 5. The record and the cost

Money is integer micro dollars throughout (`0234`).

**Each reply is priced at the model that answered it**:
`meter.add(reply.servedBy?.model ?? <the binding's first entry>, reply.usage)`, for each
turn call and for the check. After plan `0227` the answering model need not be the first of
the chain, and the allowance still counts what was spent.

**The reserve prices the dearest usable entry.** `worstOutputAtTypicalInput(config, jobs)`
prices each turn call at the usable entry of the turn chain whose call costs most, and the
check at the dearest of the moderation chain. Every usable entry counts, not only the one
that serves, so a fallback cannot outrun the reserve. A job with no usable entry makes no
call and counts 0, and `main.ts` prints no reserve warning when the turn job is
unavailable; only a usable entry with no price row of its own is priced at the dearest row.
For the default chains the numbers are those of `0234`: 2,688 micro dollars a call, seven
calls, and the check.

**A failed call is charged at the model it went to, not at the dearest entry.** The dearest
usable entry is only what the boot warning compares the reserve against. A call that failed
after it may have run is charged `turnCallWorstMicroUsd` or `moderationCallWorstMicroUsd` of
the entry that was tried (`jobs.turn.entry` or `jobs.moderation.entry` here; plan `0227`
passes the entry its fallback tried). A price row is looked up by model id and provider, so
a text entry such as `claude:whisper` is never priced at the transcriber's zero row.

**The `assistant.turn` record** gains `job: 'turn'`, `provider` and `model` (the model that
served the turn's last answered call; when no call answered, the binding's first entry),
and `costMicroUsd`, an integer: what `TurnMeter` knows of the turn's calls and its check,
each failed call at its worst case, or `null` when the cost of any call is unknown. Cache
writes are not in `ModelUsage`, so the number is a floor by that share. Beside the existing
moderation fields, `moderatedBy: { provider, model }` names the check's model when a check
ran. A spoken turn adds `transcription: { provider, model }` and `latencyMs.transcription`,
which is also inside `latencyMs.provider` as before.

**The voice comment path**, which transcribes and runs no turn, writes its own
`assistant.transcription` record: `job: 'transcription'`, `provider`, `model`,
`costMicroUsd: 0` (the transcriber is our own server), `userId`, `purpose`, an `outcome` of
`heard`, `unheard` or `failed`, the measured `audioSeconds` and the latency. It never holds
a word of the recording, whatever `ASSISTANT_LOG_TURN_TEXT` says: that switch is about what
a person typed to the assistant, and a comment was written to the people on a list.

## 6. The adapters

`ClaudeProvider` takes `TextInstanceOptions`, `{ apiKey, baseUrl, model, timeoutMs,
settings }`, and maps `effort`, `thinking` and `maxTokens` to the Messages API. A moderation
binding is its own instance with the job's fixed settings and deadline, so the adapter no
longer reads a purpose. `WhisperTranscriber` takes `{ baseUrl, turnTimeoutMs,
commentTimeoutMs }` and keeps its two lanes. Neither reads `ConfigService`; their specs
construct them from an options literal.

## 7. The chart and the scripts

No key is added or removed. The comments change:

- `k8s/helm/velista/values.yaml`, the `assistant` block: `model` is the turn job's chain,
  with the syntax, the default `claude-haiku-5-5`, and that a second entry only serves once
  plan `0227` is in; `moderationModel` is the moderation job's chain.
- `configmap.yaml.tpl` near `ASSISTANT_MODEL` and `ASSISTANT_MODERATION_MODEL`: the chains
  and the defaults.
- `_env.tpl`, the `ANTHROPIC_API_KEY` comment: the key serves whenever a Claude model is in
  a chain, which the default chains are.
- The assistant's `.env.example` and the assistant block of `luna-slot.sh`: the chain
  syntax. The `luna-slot.sh` block also says that a pasted `ANTHROPIC_API_KEY` is all a slot
  needs to answer.
  `DERIVED_KEYS` does not change: no chain depends on the slot.
- `compose.apps.yml` names no model key and needs no change.

## 8. What this plan does not do

- No fallback at run time. A key that dies after boot fails the turn as before. Plan
  `0227` adds the breaker over `next`, and its moderation breaker fails closed, never to
  skip.
- No new job and no new capability. `schema`, `embed` and `session` are added by the plans
  that need them.
- No budget per job. The limiter and the gate stay as they are.
- No hearing by a text model. The transcript is a field the client shows (`0041` section 3),
  and audio stays on the server (`0235`).
- No rename of the service. The chart, the queue group and the contracts carry its name,
  and a rename is its own plan.

## 9. The live check

The harness of `0224` section 10 lived outside the repository and constructed the service
by hand. It is replaced by three live turns on a slot with a key, s01, s15 and s17 of the
evaluation of 2026-10-22, each once on the default chain, which the orchestrator runs after
the build. Their result and the boot log of the three job lines are recorded in the PR
body.
