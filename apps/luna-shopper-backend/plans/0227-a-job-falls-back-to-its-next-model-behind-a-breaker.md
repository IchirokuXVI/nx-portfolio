> **PR:** [#1156](https://github.com/IchirokuXVI/nx-portfolio/pull/1156), built by Claude Opus 5.5

# 0227: a job falls back to its next model behind a breaker

> Plan `0226` resolves each job to a chain of models and serves with the first usable
> entry. A model can stop answering after boot: the provider is overloaded, one model hits
> its own rate limit, a 5xx or a timeout lasts a minute, or the vendor retires the model.
> Before this plan each of those failed the turn, and the person who asked for milk was
> told to try later while a second model the operator had named sat in the same pod.
>
> This plan makes the next entry serve. It does it without a check before each call,
> because the owner asked on 2026-10-23 that no latency be added to a healthy turn: the
> call itself is the check. A fault that is about the model, the provider or the key opens
> a **breaker** on that entry for a cooldown, the same request is answered by the next
> entry, and while the breaker is open no call reaches the entry at all. A small probe in
> the background, never on anybody's turn, closes the breaker again when the model
> answers. One probe per entry at boot means a model that is dead on arrival costs no turn
> either.
>
> Claude is the only text provider today, and the design still assumes more will be
> added. Nothing in the fallback names a provider: a rule about "the same provider"
> compares the `provider` fields of two entries, so a second text provider needs a row in
> the registry and nothing here.
>
> _Note on this file._ The first version of this plan, written on 2026-10-23, fell back
> from a Claude model to a model of a second vendor, Gemini. Plans `0235` and `0236` removed
> that vendor before this plan was built: hearing moved onto the deployment's own Whisper server, and Claude became
> the one text provider because its terms allow a service that minors use. The plan was
> amended on 2026-12-04 to describe what was built.
>
> Prerequisite reading: `0226` sections 3 to 5 (the chain, the bindings, the record and the
> cost), `0234` sections 5 and 12 (the settle, and that a fallback cannot escape the
> allowance), `0236` sections 4 and 10 (moderation fails closed, and how this plan fits),
> `0235` (audio never leaves the server), `0039` section 9 (rule A5: a 429 answers with
> `retryAfterSeconds`), and in the code `provider/fallback.ts`, `provider/jobs.ts`,
> `provider/model-provider.ts`, `provider/claude.provider.ts` and
> `assistant/assistant.service.ts`.

## Brief for the agent

### Objective

In `apps/luna-shopper-backend/assistant/src/app/`, give every `ProviderUnavailableError` a
`kind`, add `provider/fallback.ts` with a `Breaker` per chain entry and a `FallbackBinding`
that implements `TextJobBinding` over the whole chain, make `resolveJobs` return a
`FallbackBinding` for a text job with two or more usable entries, probe each entry once at
boot and once per cooldown in the background, keep every round of a turn on the entry that
served its first, keep a walk inside its caller's time budget, charge every attempt of a
call that may have been billed, and record every fallback and every breaker change.

### Context

Every statement below is about the code as plan `0226` left it.

- A `TextJobBinding` holds its usable entries in chain order, `entry` (the first) and
  `next` (the rest). Its `generate` called the first entry's instance and nothing else,
  and set `servedBy` on the reply. The transcription binding is the same shape over one
  `Transcriber`.
- `ProviderRateLimitedError` carries `retryAfterSeconds`. `ProviderUnavailableError`
  carried a message and, for a thrown `fetch` or an abort, a `cause`, and nothing that said
  whether the key, the request or the network failed.
- `AssistantService.ask` charged a failed turn call one call's worst case at the first
  entry, unless the error was a 429 or a `ProviderUnavailableError` with no `cause` (a
  status the provider answered). The moderation check charged every failed check the
  worst case of its first entry.
- The turn loop pushes a `MODEL` turn with the reply's tool calls and a `TOOL` turn with
  their results after each round. A tool call carries `signature`, which for Claude is the
  raw content of the reply including its thinking blocks. The transcript between turns is
  plain text with roles, so a conversation that began on one model continues on another.

### Target state

- `npx nx lint`, `test` and `build` of `luna-shopper-backend-assistant` pass.
- With the default chains nothing changes: each text chain has one entry, so each text job
  is a plain binding, no breaker exists and no probe runs.
- Two live checks on a slot with `ASSISTANT_MODEL=claude-haiku-5-5,claude-sonnet-5-5`,
  which the orchestrator runs after the build:
  - **(a) a wrong key.** Boot with a wrong `ANTHROPIC_API_KEY`. The boot probes open both
    breakers with `kind: auth`, each an `assistant.breaker` event, and the first turn makes
    no provider call: it answers what a single unavailable provider answers.
  - **(b) an overloaded model.** Point `ANTHROPIC_BASE_URL` at a local stand in that answers
    529 for `claude-haiku-5-5` and passes every other request to the real API. Sonnet serves
    the turn, the turn record carries `fellBackFrom: ["claude-haiku-5-5"]`, and Haiku's
    breaker opens with `kind: overloaded` for 60 s. After the stand in stops failing, the
    probe closes the breaker (`state: closed`) and Haiku serves the next turn again.
- A healthy chain makes exactly the calls it made before this plan: one `generate` per
  round, no probe on a turn.

### Scope

- Work only in: `apps/luna-shopper-backend/assistant/src/app/provider/**`,
  `assistant/assistant.service.ts` and its specs, `assistant/moderation.ts` and its spec,
  `assistant/assistant.module.ts`, `src/main.ts`, and this plan file.
- Do NOT touch: the contracts, the gateway, the chart, the scripts, any `.env`,
  `package.json`, `package-lock.json`, `config/app-config.ts`.

### Constraints

- No new dependency and no new configuration key. The cooldowns are constants with a
  reason beside each (section 2.3). A second entry in an existing chain key is the only
  switch.
- No test reaches a provider (rule A4). The breaker is specified with fake providers that
  throw, and Jest fake timers stand in for every cooldown.
- The wire contract does not change, and no error code is added. Rule A5 holds: when every
  entry of a chain is rate limited, the problem body carries the first entry's
  `retryAfterSeconds`, and on the turns after it, while every breaker is still open, the
  seconds left on the first entry's breaker.
- Nothing outside `provider/registry.ts` and `provider/jobs.ts` names or compares a
  provider by name.
- Prettier on each changed file, never on a directory.
- Only make the changes this plan asks for.

### Acceptance criteria

- [x] `ProviderUnavailableError` has `kind: ProviderFaultKind`, `ClaudeProvider` sets it by
      the table of section 1, and its spec asserts the mapping for 401, 403, a 400 credit
      balance body, 404, 500, 503, 529, a thrown `fetch` and an abort.
- [x] `fallback.ts` holds `Breaker` and `FallbackBinding` with the behaviour of section 2,
      and `fallback.spec.ts` holds the cases of section 2.7.
- [x] `resolveJobs` returns a `FallbackBinding` for a text job with two or more usable
      entries and a plain binding otherwise, and transcription is always plain; a
      `jobs.spec.ts` case asserts each.
- [x] Each entry of a fallback binding is probed once in the background at boot and once
      per cooldown while open, through `generate` with the fixed probe request of
      section 2.4, never on a turn.
- [x] A failed call is charged through one path, `FailedAttempt` (section 3), for the turn
      and the moderation check alike, and the existing amounts of a one entry chain do not
      change.
- [x] The turn record names `fellBackFrom`, and every breaker change is an
      `assistant.breaker` log event (section 4).
- [x] The rule of section 2.2 that a turn stays on the entry that served its first round
      is specified: a pinned call never walks, whether its entry opened between the
      rounds or another entry served the first round and the first entry closed again; a
      failure of the pinned entry opens its breaker and is rethrown; and a request with a
      `TOOL` turn and no pin still never reaches a later entry.
- [x] The time budget of section 2.6 is specified: each attempt gets what is left as its
      per call timeout, no attempt after a failed one starts with less than the floor
      left, the moderation check and the turn pass their deadlines, and a one entry chain
      calls its entry as before.
- [x] While every breaker of a chain is open and the first opened for a rate limit, a call
      answers a rate limit with the seconds left on that breaker (section 2.2).
- [ ] The two live checks of the target state. The orchestrator runs them. Result:
      recorded in the PR body.

### Action boundaries

- Proceed with in-scope edits, specs, lint and build. The live checks spend a few Claude
  requests and are allowed.
- Stop and ask before adding a configuration key, changing a contract, or touching a file
  outside the scope.

### Progress evidence

Report when the suite passes and when the live checks are in. Ground each claim in a
command's output.

## 1. A failure says what failed

`ProviderUnavailableError` gains `readonly kind: ProviderFaultKind`, `server` when a
construction says nothing more:

| kind         | what Claude answered                                   | trips | cooldown |
| ------------ | ------------------------------------------------------ | ----- | -------- |
| `auth`       | 401, 403: the key is wrong, expired or lacks a right    | yes   | 15 min   |
| `billing`    | a 400 whose error message names the credit balance     | yes   | 15 min   |
| `not-found`  | 404: the model is retired or misspelled                | yes   | 15 min   |
| `request`    | any other 4xx: our request is wrong                    | no    | none     |
| `overloaded` | 529, or a 503 of type `overloaded_error`               | yes   | 60 s     |
| `server`     | any other 5xx                                          | yes   | 60 s     |
| `network`    | the fetch threw before a response                      | yes   | 60 s     |
| `timeout`    | the deadline fired                                     | yes   | 60 s     |

A 429 stays `ProviderRateLimitedError` and trips as a fault of its own, `rate-limited`.

`ClaudeProvider.readError` reads the status and, for the two text checks, the API's
`error.type` and `error.message` out of the JSON body. The message is read for the billing
check only and goes nowhere else, because it can echo the prompt. The warning line still
names only the status and the type. The two errors that carried a `cause` before this plan,
the abort and the thrown `fetch`, are exactly the two that now carry `timeout` and
`network`, so what may have been billed (section 3) is unchanged for a real deployment.

**`not-found` is its own kind, and a 404 trips.** A retired model answers 404, and moving to
the next entry is what a chain is for. A misspelled id is still loud: the boot probe opens
its breaker before the first turn and logs the event with `kind: not-found`.

**`request` is the kind that trips nothing.** A 400 from a thinking mode a model refuses or
a 413 from an oversized request would reach the next entry unchanged, and answering a
malformed request with a different model hides the bug that made it. The turn fails as
before and the warning names the status.

The Whisper transcriber sets `timeout` and `network` the same way, `request` for a 4xx and
`server` otherwise, so every provider error has a kind. Transcription never falls back
(section 2.5), so its kinds are read only by the charge.

## 2. The breaker, `provider/fallback.ts`

### 2.1 State

One `Breaker` per chain entry, with `closed`, `open` with an `until` timestamp and the
fault it opened for, and `probing`, which keeps that fault. A closed breaker lets calls through. An open one lets none through. A probing one
lets none through either; it is the moment between the cooldown's end and the probe's
answer, and it exists so that a cooldown never sends two probes. Each change bumps an
`epoch`, so a probe that answers after a call opened the breaker again does not close it on
stale news.

### 2.2 The call

`TextJobBinding.generate(request, options?)` takes an optional second argument,
`{ pin?: { provider: string; model: string }; deadlineAt?: number }`. The pin is this
section's; the deadline is section 2.6's. With no pin, `FallbackBinding.generate` walks the
chain's entries in order:

- The breaker is not closed: the entry is skipped with no call, and recorded as an attempt
  of kind `open`.
- The entry answers: the reply is returned with `servedBy` naming the entry and, when an
  earlier entry was skipped or failed, `fellBackFrom` listing those attempts.
- The entry throws a tripping fault (a 429, or a `ProviderUnavailableError` of any kind but
  `request`): its breaker opens for the cooldown of section 2.3, the event is logged, and
  the walk continues to the next entry, unless the request holds a `TOOL` turn or the
  caller's time budget is spent (section 2.6).
- The entry throws anything else: rethrown at once.

When every closed entry failed, or the budget ended the walk, the first error seen is
thrown with every attempt made. That is what keeps rule A5 across a chain: a chain whose
every entry is rate limited answers with the first entry's `retryAfterSeconds`, exactly as
a single model did.

When no entry was closed, there was no call and so no error to throw. If the first entry
of the chain is open because it was rate limited, the binding throws a
`ProviderRateLimitedError` whose `retryAfterSeconds` is the whole seconds left on that
breaker, rounded up and at least 1, so rule A5 holds on every turn of the cooldown and not
only on the turn that found the limit. A breaker remembers the fault it opened for for this
reason. Otherwise a `ProviderUnavailableError` of kind `server` names the job and the open
entries. Either way the attempts list every entry as `open`, and the service answers as it
answered a single rate limited or unavailable provider before this plan: no new error
code, no contract change.

**A fault that arrives for a breaker that is not closed changes nothing on it.** A call that
was in flight when a sibling's fault opened its entry fails a moment later. The breaker
already has its cooldown and its one `open` event, so it logs no second event and its
cooldown does not restart. The provider wide rule below still opens the entries of the
same provider that were closed.

**A fault that is about the key opens every entry of its provider.** `auth` and `billing`
are about the account the provider's entries share. An expired key or an empty balance on
Haiku is the same key and the same balance on Sonnet, so the breaker opens every closed
entry of the binding whose `provider` is the failing entry's, and the walk moves on to an
entry of another provider, if the chain has one. An entry whose probe is in flight is left
to its probe, which meets the same key a moment later. Otherwise each turn would pay one failed call per
entry before it reached anything that can answer.

So a fallback to another model of the same provider covers an overloaded model, a rate
limit of one model, a 5xx, a timeout and a retired model. It does not cover an expired key
or an empty balance: with one text provider, those open every text entry, and the job
answers as a single unavailable provider until a person fixes the account.

**A turn stays on the entry that served its first round.** The second and every later
round of a turn carry the `MODEL` turns of the earlier rounds, and their tool calls carry
signatures. A signature is minted by one model and only that model reads it: for Claude it
is the raw content of the reply with its thinking blocks, and another model answers it
with a 400. The tools of those rounds also ran already. So the service passes
`pin: reply.servedBy` of the previous round on every round after the first, and nothing
on the first. With a pin the binding calls the pinned entry and no other:

- its breaker is not closed: the binding throws at once, with no call, a
  `ProviderUnavailableError` whose attempts list that entry as `open`;
- it answers: the reply is returned, with no `fellBackFrom`;
- it throws a tripping fault: its breaker opens, and the error is rethrown;
- it throws anything else: rethrown.

The pin is what makes the rule hold whichever way the chain moved between the rounds. If
the pinned entry opened while the tools ran, because another person's call failed on it,
the round does not go to the next entry carrying its signatures. If the first round was
served by the second entry and a probe closed the first entry before the second round, the
round still goes to the second entry and not back to the first. A pin that names no entry
of the chain is answered as an entry that cannot serve.

**The `TOOL` turn check is the backstop.** A request with a `TOOL` turn and no pin is a
later round from a caller that passed none. A failure of such a request opens the breaker
and is rethrown, and no later entry sees it. The plain binding has one entry, so it
accepts the pin and ignores it.

When a round after the first fails, the turn ends as it did before this plan. The next
turn of the conversation starts on the next closed entry with a plain text transcript. The
cost is one failed turn per cooldown at most, and only when the fault arrives between
rounds.

### 2.3 Cooldowns

Constants in `fallback.ts`, each with its reason:

| fault                                | cooldown                                               | why                                                                       |
| ------------------------------------ | ------------------------------------------------------ | ------------------------------------------------------------------------- |
| rate limited                         | the provider's `retryAfterSeconds`, at least 30 s, at most 10 min | the provider said; the floor spares the quota, the cap keeps the probe asking |
| auth, billing, not-found             | 15 min                                                 | only a person fixes a key, a balance or a retired model, and a probe every quarter hour is cheap |
| overloaded, server, network, timeout | 60 s                                                   | these clear by themselves, and the probe finds out when                    |

### 2.4 The probe

When a cooldown ends, the breaker moves to `probing` and a probe runs in the background: one
`generate` with `system` `'Answer with the single word OK.'`, one `USER` turn `'ok'`, no
tools, locale `'en'`. It goes straight to the entry's instance, outside the service's
concurrency gate, because it is not a person's call and must not queue behind one. **Any
reply closes the breaker**, an empty one included: the model answered, which is all the
probe asks. A tripping fault opens it again for the fault's cooldown, with one `open`
event. **A probe that meets a `request` fault, or an error of no provider, opens it again
for 60 s**: the probe request is fixed and minimal, so such a fault says the entry cannot
answer even it, and asking again in a minute costs little while a longer wait would hide a
fix.

The timer is `unref`'d, so a stopping process never waits for it. The module does not call
`stop()` on shutdown: an `unref`'d timer holds nothing open, and a probe already in flight
ends at the provider's own deadline. `stop()` cancels every timer and schedules none after
it, so a probe in flight that fails after `stop()` opens its breaker and arms nothing.

A probe answer counts only if the breaker did not change while the probe ran. A boot probe
whose entry a person's call opened meanwhile, or a probe that a sibling's fault overtook,
is ignored: the newer news stands.

**At boot**, `resolveJobs` starts every fallback binding, which probes each entry once, so a
dead key or a retired model is open before the first turn arrives. **The breakers stay
closed while the boot probes run**: a turn that arrives in that moment is served as it
would have been, and only a probe that fails changes anything. A plain binding is never
probed: with nowhere to fall back to, the first turn is the probe, as before.

**The cost of a probe is charged to nobody.** No person asked for it, so no allowance pays
for it. On Haiku it is about a hundred tokens, under a hundredth of a cent, at most one per
entry per cooldown.

### 2.5 Which jobs fall back

**Only the text jobs**, `turn` and `moderation`, and only when their chain has two or more
usable entries.

**Transcription never falls back.** Its chain is the constant `whisper` (plan `0226`,
section 3.1), one entry by construction, because plan `0235` forbids audio leaving the
server, and a fallback to a hearing model elsewhere would send it out. It stays a plain
binding with no breaker and no probe. A plan that adds a second engine on our own servers
adds a transcription walk with it.

**The moderation check fails closed, never to "skip".** Its binding falls back like the
turn's, over its own chain. When every entry is open or failed, the binding throws,
`checkReply` turns the throw into the verdict `error`, and the reply is replaced exactly as
a check that could not run (plan `0236`, section 4.2). Nothing answers a moderation request
without a model. The check's eight seconds are the whole budget of its walk (section 2.6),
so a check falls back on a fast failure (a 529, a 5xx, a 404) and not on a timeout.

### 2.6 The time budget

A walk must not outlive its caller. Each caller states when it stops waiting, and the
binding keeps every attempt inside it.

**The rule.** `deadlineAt` is a time in epoch milliseconds. The binding gives each attempt
what is left of it as a per call timeout, `TextProvider.generate(request, { timeoutMs })`.
The instance uses that when it is smaller than the deadline it was built with, which stays
the ceiling, so `ClaudeProvider` aborts at the smaller of the two. An attempt after a failed
one is not started when less than `ATTEMPT_FLOOR_MS`, one second, is left: no provider
answers a turn or a check in less, and a call started with less may be billed while its
answer arrives after the caller stopped waiting. The first attempt of a call is always made,
with at least the floor, as the plain binding always makes its one. When the budget ends
the walk, the error thrown is the first error seen, with every attempt made. The plain
binding passes the same budget to its one entry, so a one entry chain calls its entry as
it did, with a timeout that is the instance's own whenever the budget is longer.

**The moderation check.** `checkReply` passes `deadlineAt` as its start plus
`MODERATION_TIMEOUT_MS`, eight seconds. Before this rule, each moderation instance had the
same eight second deadline as the check's race: after the first entry timed out, the race
had already failed closed, while the binding went on to call the second entry. That call
could be billed, its answer was thrown away, and nobody charged its attempt, which plan
`0234`, section 12, forbids. Now a first entry that times out at the deadline leaves less
than the floor, so no second call starts, and the error the binding throws names the one
attempt the service charges. A first entry that fails fast leaves the rest of the eight
seconds to the second. The race stays as a backstop for a call that does not end at its
deadline, and fires `MODERATION_RACE_GRACE_MS`, 250 ms, later, so the binding's own error,
which carries the right attempts, normally wins.

**The turn.** `ask` passes `deadlineAt` as the turn's deadline plus
`ASSISTANT_PROVIDER_TIMEOUT_MS`. `config/app-config.ts` documents that a call can outlive
`ASSISTANT_TURN_TIMEOUT_MS` by at most one provider timeout, and the allowance reservation
holds for the turn's deadline plus a minute (plan `0234`, section 5.4). A walk after a
provider timeout would stack a second and a third provider timeout on top of that ceiling;
with the budget, the walk ends at it.

### 2.7 Cases for `fallback.spec.ts`

Fake providers that answer from a script, a probe counter, Jest fake timers:

- the first entry answers: the second is never called, no event, no `fellBackFrom`;
- `auth` on the first: the second answers, one `open` event with `kind: auth` and
  `cooldownSeconds: 900`, `fellBackFrom` names the first;
- `timeout` on the first: the second answers, and the attempt says it may have been billed;
- `request` on the first: rethrown, nothing trips, the second is never called;
- an error of no provider: rethrown at once, as billed;
- `not-found`: trips for 15 minutes;
- `auth` opens every entry of that provider, and an entry of another provider still serves;
- a fault mid turn with no pin: rethrown, the breaker is open, and the next request goes to
  the second;
- a pinned call whose entry is open: thrown at once as an `open` attempt, the second never
  called;
- a pinned call to the second entry after the first closed again: it still goes to the
  second;
- a pinned call that fails: its breaker opens, the error is rethrown, nobody else is
  called;
- an open entry is skipped without a call, as an attempt of kind `open`;
- rate limited on every entry: the error thrown carries the first's `retryAfterSeconds`;
- every breaker open after a rate limit on the first: a rate limit with the seconds left
  on the first's breaker, every attempt `open`;
- every breaker open for any other first fault: a `server` fault naming the job;
- a first entry that times out with less than the floor left: no walk, the timeout thrown;
  with budget left: the walk goes on, and the second entry's timeout is the remainder; with
  exactly the floor left the second is called; with no deadline no timeout is handed;
- a late fault on a breaker already open: no second event, the cooldown unchanged; a late
  `auth` still opens the closed siblings;
- the cooldown ends: exactly one probe, a reply closes the breaker; a probe fault opens it
  again with one event; a probe `request` fault opens it for 60 s;
- a probe answer after the breaker changed is ignored; a sibling's `auth` that lands while
  a probe is in flight leaves the probing entry to its probe;
- after `stop()`, a probe in flight that fails arms no timer;
- boot: one probe per entry, and nothing logged when every probe answers.

`jobs.spec.ts` asserts a fallback binding for two usable entries, the plain binding for
one, the moderation job falling back over its own chain, transcription always plain, the
boot probe on by default and off with `probeAtBoot: false`, and that the plain binding
ignores a pin, hands its one entry what is left of a budget, and calls it even with less
than the floor left. `claude.provider.spec.ts` asserts that a per call timeout shorter than
the instance's aborts the call, and a longer one does not lengthen it.

The service specs assert, over a real `FallbackBinding` of fakes: a turn whose first entry
opened between its rounds ends as a mid turn failure and the second entry never sees its
`TOOL` turn; a turn whose first round the second entry served stays on it after the first
closed; a round whose first entry times out with less than the floor left does not walk,
and with budget left the second entry's timeout is the remainder; a moderation chain whose
first entry times out at the deadline makes no second call and is charged for the first
alone; a first check entry that answers 529 after three seconds leaves the second entry
the other five and its verdict is used; and the turns after every entry was rate limited
carry the seconds left on the first entry's breaker in the problem body.

## 3. A failed attempt is charged, and a fallback cannot escape the allowance

```ts
export interface FailedAttempt {
  provider: string;
  model: string;
  kind: ProviderFaultKind | 'rate-limited' | 'open';
  mayBeBilled: boolean;
}
```

One attempt is one entry that did not serve one call: skipped because its breaker was not
closed (`open`, never billed, because no request left), or failed. `mayBeBilled` is
`mayHaveBeenBilled(error)`: true for `timeout`, `network` and any error that is not one of
the two provider errors (a 200 whose body could not be read), false for a 429 and for every
status the provider answered. Counting too much is the safe error.

A reply carries the attempts before it in `fellBackFrom`. A thrown error carries every
attempt of the call, its own included, read with `attemptsOf(error)`. The plain binding
attaches its one attempt to a thrown error too, so the service reads one list whichever
binding it holds.

**The service charges through one path.** For a turn call that answered, the reply is
priced at the model that served it, and each attempt in `fellBackFrom` with `mayBeBilled`
is charged that model's `turnCallWorstMicroUsd`. For a turn call that threw, each attempt of
`attemptsOf(error)` with `mayBeBilled` is charged the same way; the charge is taken before
rule A5 maps a 429 to its own error, which carries no attempts. An error that no binding
threw has no attempts, and is charged as before this plan: one attempt at the binding's
first entry, billed when `mayHaveBeenBilled` says so. The moderation check is charged the
same way with `moderationCallWorstMicroUsd`. `checkReply` still never throws: it answers a
failed check with what was thrown, and the service reads the attempts from it.

So a fallback is another call inside the same turn, counted by the same settle (plan
`0234`, section 12), and a turn counts against a person exactly when one of its calls was
billed or may have been. With a one entry chain every amount is what it was before this
plan, with one correction: a moderation check that failed with a status the provider
answered, or a 429, is no longer charged the worst case, which is the rule the turn call
already followed.

The allowance reserve already prices a turn at the dearest usable entry of the turn chain
and the check at the dearest of the moderation chain (plan `0226`, section 5), so naming a
second, dearer model raises the reserve with it.

## 4. The record and the log

The `assistant.turn` record gains `fellBackFrom: string[] | null`: the model ids of the turn
chain, in chain order and once each, that did not serve one of the turn's calls, skipped
because open or failed, and `null` when the first entry served every call. `provider` and
`model` still name the model that served the last call. When a check fell back, the record
also carries `moderationFellBackFrom` beside `moderatedBy`, in the same shape; it is absent
otherwise.

Every breaker change is one log event, a JSON line through the `ModelJobs` logger at log
level, which reaches pino as a plain message like every other record of this service:

```json
{ "event": "assistant.breaker", "job": "turn", "model": "claude-haiku-5-5",
  "provider": "claude", "state": "open", "kind": "overloaded", "cooldownSeconds": 60 }
```

with `state: closed` and no `kind` when a probe closes it. The number to watch is `open`
events per day per model: one a week is a provider's bad minute, one an hour is a key or a
model that needs the owner.

## 5. Turning it on, and what it costs

The default chains have one entry (`claude-haiku-5-5` for both text jobs), so on a
deployment with the shipped values the breaker is inert: each text job is a plain binding,
nothing is probed, and the calls are the calls of plan `0226`. An operator turns the
fallback on by naming a second model:

```sh
ASSISTANT_MODEL=claude-haiku-5-5,claude-sonnet-5-5
```

and the same for `ASSISTANT_MODERATION_MODEL`, whose second entry must accept thinking off
(plan `0226`, section 2.3), or boot skips it with a warning.

- A healthy chain pays nothing: the calls of a turn are the calls of a turn.
- The turn that discovers a fault pays that fault once: about 300 ms for a status, up to
  `ASSISTANT_PROVIDER_TIMEOUT_MS` for a host that does not answer. The cooldown then keeps
  every later turn off that entry, and the probe, not a turn, finds out when it is back.
- A model that is dead at boot costs no turn at all.
- A turn served by the second entry is priced at the second entry's row, so a dearer
  second model costs the person more of their allowance for that turn.

## 6. What this plan does not do

- No retry on the same entry. A person waiting on a turn is better served by the next entry
  in two seconds than by a backoff in thirty.
- No re-run of a turn on the next entry after its tools ran (section 2.2).
- No fallback for transcription (section 2.5), and no fallback of moderation to "skip".
- No budget per job, and no configuration key for the cooldowns.
- No health endpoint field. `/health/live` keeps saying the process is up; a breaker's
  state is a log event, and a readiness probe that fails because a vendor is slow would
  take the pod out for the vendor's fault.
