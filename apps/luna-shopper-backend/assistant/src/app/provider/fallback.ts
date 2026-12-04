import type {
  JobName,
  ResolvedEntry,
  TextCallOptions,
  TextJobBinding,
} from './jobs';
import {
  mayHaveBeenBilled,
  ModelTurnRole,
  ProviderRateLimitedError,
  ProviderUnavailableError,
  type FailedAttempt,
  type ModelReply,
  type ModelRequest,
  type ProviderFaultKind,
  type TextProvider,
} from './model-provider';

/**
 * A text job that falls back to its next model behind a breaker (plan 0227).
 *
 * The call itself is the check: a healthy chain makes exactly the calls it made
 * before this file existed, one `generate` per round and nothing else. A fault
 * that is about the key, the account, the model or the provider opens a breaker
 * on its entry, the same request goes to the next entry, and while the breaker
 * is open no call reaches the entry at all. A probe in the background, never on
 * a person's call, closes it again.
 *
 * Nothing here names a provider. A rule about "the same provider" compares the
 * entries' `provider` fields, so a second text provider needs no change here.
 */

/** One second, in the milliseconds the clock counts. */
const SECOND_MS = 1000;

/**
 * The floor on a rate limited cooldown (plan 0227, section 2.3): a provider
 * that says "retry in 1 s" is still rate limiting, and a probe every second
 * would spend the quota it is waiting for.
 */
export const RATE_LIMITED_FLOOR_SECONDS = 30;

/**
 * The cap on a rate limited cooldown (section 2.3): a daily quota can answer
 * hours, and a cap keeps the probe asking in case the provider was pessimistic.
 */
export const RATE_LIMITED_CAP_SECONDS = 10 * 60;

/**
 * `auth`, `billing` and `not-found` (section 2.3): nothing but a person fixes a
 * key, a balance or a retired model, and a probe every quarter hour is cheap.
 */
export const PERSON_FIXES_COOLDOWN_SECONDS = 15 * 60;

/**
 * `overloaded`, `server`, `network` and `timeout` (section 2.3): these clear by
 * themselves, and the probe finds out when.
 */
export const CLEARS_ITSELF_COOLDOWN_SECONDS = 60;

/**
 * The probe request (section 2.4): the smallest request a text model answers,
 * with no tools, so what it checks is the key, the account, the model and the
 * host, and nothing about a person's conversation.
 */
export const PROBE_REQUEST: ModelRequest = {
  system: 'Answer with the single word OK.',
  turns: [{ role: ModelTurnRole.USER, text: 'ok' }],
  tools: [],
  locale: 'en',
};

/**
 * The least time an attempt after a failed one is started with (plan 0227,
 * section 2.6). Below a second no provider answers a turn or a check, so a
 * call started with less would be a request that may be billed and whose
 * answer arrives after its caller stopped waiting.
 */
export const ATTEMPT_FLOOR_MS = 1000;

/**
 * The per call timeout of an attempt that starts at `now` under a caller's
 * `deadlineAt`: what is left, and never less than {@link ATTEMPT_FLOOR_MS}, so
 * an attempt that is made at all has the time to answer. The instance takes
 * the smaller of this and its own deadline.
 */
export function attemptTimeoutMs(deadlineAt: number, now: number): number {
  return Math.max(ATTEMPT_FLOOR_MS, deadlineAt - now);
}

/** A tripping fault, the reason a breaker opened. */
export type TrippingKind = ProviderFaultKind | 'rate-limited';

/** The state of one breaker (plan 0227, section 2.1). */
export type BreakerState =
  | { state: 'closed' }
  | { state: 'open'; until: number; kind: TrippingKind }
  | { state: 'probing'; kind: TrippingKind };

/**
 * One chain entry's breaker (section 2.1).
 *
 * A closed breaker lets calls through. An open one lets none through until its
 * cooldown ends. A probing one lets none through either: it is the moment
 * between the cooldown's end and the probe's answer, and it exists so that two
 * ways of ending a cooldown never send two probes.
 *
 * `epoch` counts every change, so a probe that answers after the breaker was
 * opened by a call or a sibling's fault does not close it on stale news.
 *
 * An open or probing breaker remembers the fault it opened for, so a chain
 * whose every breaker is open can still answer a rate limit with seconds
 * (section 2.2, rule A5).
 */
export class Breaker {
  private current: BreakerState = { state: 'closed' };
  private changes = 0;

  get state(): BreakerState {
    return this.current;
  }

  get epoch(): number {
    return this.changes;
  }

  get closed(): boolean {
    return this.current.state === 'closed';
  }

  open(until: number, kind: TrippingKind): void {
    this.set({ state: 'open', until, kind });
  }

  probe(): void {
    if (this.current.state === 'closed') {
      return;
    }
    this.set({ state: 'probing', kind: this.current.kind });
  }

  close(): void {
    this.set({ state: 'closed' });
  }

  private set(next: BreakerState): void {
    this.current = next;
    this.changes += 1;
  }
}

/** A timer the binding can cancel. */
export interface ScheduledProbe {
  cancel(): void;
}

export interface FallbackOptions {
  /** The clock, `Date.now` by default. */
  now?: () => number;
  /**
   * Runs `run` after `ms`. The default is a `setTimeout` that is `unref`'d, so
   * a stopping process never waits for a probe (section 2.4).
   */
  schedule?: (run: () => void, ms: number) => ScheduledProbe;
}

export interface BreakerLogger {
  log(message: string): void;
}

/** A thrown value's attempts, set where the binding throws it. */
const ATTEMPTS = new WeakMap<object, readonly FailedAttempt[]>();

/**
 * Every entry that was skipped or failed in the call that threw `error`, in
 * chain order, the entry whose error is thrown included (plan 0227, section 3).
 * Empty for an error a binding did not throw, and for a value that is not an
 * object.
 */
export function attemptsOf(error: unknown): readonly FailedAttempt[] {
  return (
    (typeof error === 'object' && error !== null
      ? ATTEMPTS.get(error)
      : undefined) ?? []
  );
}

/**
 * Sets the attempts a thrown error carries. Exported for the plain binding of
 * `jobs.ts`, so a caller reads one list whichever binding threw.
 */
export function withAttempts<E>(
  error: E,
  attempts: readonly FailedAttempt[]
): E {
  if (typeof error === 'object' && error !== null) {
    ATTEMPTS.set(error, attempts);
  }
  return error;
}

/**
 * The attempt a failed call of `entry` is, as the service charges it: a fault's
 * own kind, `rate-limited` for a 429, and `server` for an error of no provider,
 * which {@link mayHaveBeenBilled} counts as billed.
 */
export function attemptOf(
  entry: { provider: string; modelId: string },
  error: unknown
): FailedAttempt {
  return {
    provider: entry.provider,
    model: entry.modelId,
    kind:
      error instanceof ProviderRateLimitedError
        ? 'rate-limited'
        : error instanceof ProviderUnavailableError
          ? error.kind
          : 'server',
    mayBeBilled: mayHaveBeenBilled(error),
  };
}

/**
 * The fault a tripping error is, or `null` for one that does not trip
 * (section 2.2): a `request` fault, whose request no other entry should be
 * handed, and any error that is not one of the two provider errors.
 */
function trippingKind(
  error: unknown
): ProviderFaultKind | 'rate-limited' | null {
  if (error instanceof ProviderRateLimitedError) {
    return 'rate-limited';
  }
  if (error instanceof ProviderUnavailableError && error.kind !== 'request') {
    return error.kind;
  }
  return null;
}

/** The cooldown of a tripping fault, in seconds (section 2.3). */
export function cooldownSeconds(
  kind: ProviderFaultKind | 'rate-limited',
  error?: unknown
): number {
  switch (kind) {
    case 'rate-limited': {
      const hint =
        error instanceof ProviderRateLimitedError
          ? error.retryAfterSeconds
          : undefined;
      return Math.min(
        RATE_LIMITED_CAP_SECONDS,
        Math.max(RATE_LIMITED_FLOOR_SECONDS, hint ?? 0)
      );
    }
    case 'auth':
    case 'billing':
    case 'not-found':
      return PERSON_FIXES_COOLDOWN_SECONDS;
    default:
      return CLEARS_ITSELF_COOLDOWN_SECONDS;
  }
}

/**
 * `auth` and `billing` are about the key the provider's entries share, so they
 * open every entry of that provider in the binding: otherwise each turn would
 * pay one failed call per entry before it reached another provider.
 */
function sharesTheKey(kind: ProviderFaultKind | 'rate-limited'): boolean {
  return kind === 'auth' || kind === 'billing';
}

/** An entry skipped with no call, because its breaker was not closed. */
function openAttempt(entry: {
  provider: string;
  modelId: string;
}): FailedAttempt {
  return {
    provider: entry.provider,
    model: entry.modelId,
    kind: 'open',
    mayBeBilled: false,
  };
}

function defaultSchedule(run: () => void, ms: number): ScheduledProbe {
  const timer = setTimeout(run, ms);
  timer.unref?.();
  return { cancel: () => clearTimeout(timer) };
}

/**
 * A text job over every usable entry of its chain (plan 0227, section 2.2).
 *
 * It is built only for a chain of two or more usable entries: with nowhere to
 * fall back to, the first turn is the check, as it was before this plan.
 */
export class FallbackBinding implements TextJobBinding {
  readonly available = true;
  readonly entry: ResolvedEntry<TextProvider>;
  readonly next: readonly ResolvedEntry<TextProvider>[];

  private readonly breakers: Breaker[];
  private readonly timers: (ScheduledProbe | null)[];
  private readonly now: () => number;
  private readonly schedule: (run: () => void, ms: number) => ScheduledProbe;
  private stopped = false;

  constructor(
    readonly job: JobName,
    readonly usable: readonly ResolvedEntry<TextProvider>[],
    private readonly logger: BreakerLogger,
    options: FallbackOptions = {}
  ) {
    if (usable.length === 0) {
      throw new Error(`the ${job} job has no entry to fall back over`);
    }
    this.entry = usable[0];
    this.next = usable.slice(1);
    this.breakers = usable.map(() => new Breaker());
    this.timers = usable.map(() => null);
    this.now = options.now ?? Date.now;
    this.schedule = options.schedule ?? defaultSchedule;
  }

  /** The breaker of the entry at `index` in {@link usable}, for the spec. */
  breakerAt(index: number): BreakerState {
    return this.breakers[index].state;
  }

  /**
   * Probes every entry once, in the background (section 2.4), so a dead key or
   * a retired model is open before the first turn arrives. The breakers stay
   * closed while the boot probes run, so a turn that arrives meanwhile is
   * served as before; only a probe that fails changes anything.
   *
   * The promise settles when every probe has, and never rejects. The module
   * does not wait for it; a spec does.
   */
  start(): Promise<void> {
    return Promise.all(
      this.usable.map((_, index) => this.runProbe(index, { boot: true }))
    ).then(() => undefined);
  }

  /**
   * Cancels every pending probe timer, for a spec or a stopping module, and
   * schedules none after it: a probe still in flight that fails afterwards
   * opens its breaker and arms no timer.
   */
  stop(): void {
    this.stopped = true;
    this.timers.forEach((timer, index) => {
      timer?.cancel();
      this.timers[index] = null;
    });
  }

  /**
   * One call of the job (section 2.2).
   *
   * With `pin`, only the pinned entry is called, and the call never walks: a
   * later round of a turn holds tool call signatures that the entry of its
   * first round minted, and only that model reads them. Without it, the walk
   * goes down the chain, and a request with a `TOOL` turn still never leaves
   * the entry it failed on, as a backstop for a caller that passes no pin.
   *
   * With `deadlineAt`, each attempt is given what is left of the caller's
   * budget as its timeout (section 2.6), and no attempt after a failed one is
   * started with less than {@link ATTEMPT_FLOOR_MS} left.
   */
  async generate(
    request: ModelRequest,
    options: TextCallOptions = {}
  ): Promise<ModelReply> {
    if (options.pin) {
      return this.generatePinned(request, options.pin, options.deadlineAt);
    }

    const midTurn = request.turns.some(
      (turn) => turn.role === ModelTurnRole.TOOL
    );
    const attempts: FailedAttempt[] = [];
    let firstError: { error: unknown } | null = null;

    for (const [index, entry] of this.usable.entries()) {
      if (!this.breakers[index].closed) {
        attempts.push(openAttempt(entry));
        continue;
      }
      // The first attempt of a call is always made, as the plain binding makes
      // its one. A later one is not started when the caller would stop
      // waiting before it could answer: it may be billed, and nobody would read
      // its answer.
      if (
        firstError !== null &&
        options.deadlineAt !== undefined &&
        options.deadlineAt - this.now() < ATTEMPT_FLOOR_MS
      ) {
        break;
      }

      try {
        const reply = await this.call(index, request, options.deadlineAt);
        return {
          ...reply,
          servedBy: { provider: entry.provider, model: entry.modelId },
          ...(attempts.length > 0 ? { fellBackFrom: attempts } : {}),
        };
      } catch (error) {
        attempts.push(attemptOf(entry, error));
        const kind = trippingKind(error);
        if (kind === null) {
          throw withAttempts(error, attempts);
        }
        this.trip(index, kind, error);
        if (midTurn) {
          throw withAttempts(error, attempts);
        }
        // Rule A5 survives a chain: when every entry is rate limited, the
        // first entry's error, with its retryAfterSeconds, is what is thrown.
        firstError ??= { error };
      }
    }

    if (firstError) {
      throw withAttempts(firstError.error, attempts);
    }
    throw withAttempts(this.everyBreakerOpen(), attempts);
  }

  /**
   * The pinned entry alone (section 2.2): an open breaker throws at once with
   * no call, a tripping fault opens it and is rethrown, and no other entry is
   * ever asked. A pin that names no entry of this chain is answered as an
   * entry that cannot serve, because no other entry may take its place.
   */
  private async generatePinned(
    request: ModelRequest,
    pin: { provider: string; model: string },
    deadlineAt: number | undefined
  ): Promise<ModelReply> {
    const index = this.usable.findIndex(
      (entry) => entry.provider === pin.provider && entry.modelId === pin.model
    );
    const entry = index === -1 ? null : this.usable[index];
    if (entry === null || !this.breakers[index].closed) {
      throw withAttempts(
        new ProviderUnavailableError(
          `${pin.model} (${pin.provider}) began this turn of the ${this.job} job ` +
            `and cannot answer its next round`,
          { kind: 'server' }
        ),
        entry === null ? [] : [openAttempt(entry)]
      );
    }

    try {
      const reply = await this.call(index, request, deadlineAt);
      return {
        ...reply,
        servedBy: { provider: entry.provider, model: entry.modelId },
      };
    } catch (error) {
      const kind = trippingKind(error);
      if (kind !== null) {
        this.trip(index, kind, error);
      }
      throw withAttempts(error, [attemptOf(entry, error)]);
    }
  }

  /** One attempt at one entry, with what is left of the caller's budget. */
  private call(
    index: number,
    request: ModelRequest,
    deadlineAt: number | undefined
  ): Promise<ModelReply> {
    const instance = this.usable[index].instance;
    return deadlineAt === undefined
      ? instance.generate(request)
      : instance.generate(request, {
          timeoutMs: attemptTimeoutMs(deadlineAt, this.now()),
        });
  }

  /**
   * What a call answers when no entry was closed (section 2.2). When the first
   * entry is open because it was rate limited, a rate limit with the whole
   * seconds left on its breaker, so rule A5 holds on every turn of the
   * cooldown and not only on the one that found it. Otherwise a `server`
   * fault that names the job and its entries.
   */
  private everyBreakerOpen(): Error {
    const first = this.breakers[0].state;
    if (first.state !== 'closed' && first.kind === 'rate-limited') {
      const left = first.state === 'open' ? first.until - this.now() : 0;
      return new ProviderRateLimitedError(
        `every model of the ${this.job} job is behind an open breaker, ` +
          `the first rate limited`,
        Math.max(1, Math.ceil(left / SECOND_MS))
      );
    }
    const open = this.usable
      .map((entry) => `${entry.modelId} (${entry.provider})`)
      .join(', ');
    return new ProviderUnavailableError(
      `every model of the ${this.job} job is behind an open breaker: ${open}`,
      { kind: 'server' }
    );
  }

  /**
   * Opens the entry's breaker for its fault's cooldown, and every closed entry
   * of the same provider too when the fault is about the key they share.
   *
   * A breaker that is no longer closed is left as it is: the fault belongs to a
   * call that was in flight when a sibling's fault opened it, and the
   * breaker's own cooldown and its one event already stand.
   */
  private trip(index: number, kind: TrippingKind, error: unknown): void {
    const seconds = cooldownSeconds(kind, error);
    if (this.breakers[index].closed) {
      this.open(index, kind, seconds);
    }
    if (sharesTheKey(kind)) {
      this.openSiblings(index, kind, seconds);
    }
  }

  /** Every closed entry of `index`'s provider but `index` itself. */
  private openSiblings(index: number, kind: TrippingKind, seconds: number) {
    const provider = this.usable[index].provider;
    this.usable.forEach((entry, other) => {
      if (
        other !== index &&
        entry.provider === provider &&
        this.breakers[other].closed
      ) {
        this.open(other, kind, seconds);
      }
    });
  }

  private open(index: number, kind: TrippingKind, seconds: number): void {
    this.breakers[index].open(this.now() + seconds * SECOND_MS, kind);
    this.event(index, { state: 'open', kind, cooldownSeconds: seconds });

    this.timers[index]?.cancel();
    this.timers[index] = null;
    if (this.stopped) {
      return;
    }
    this.timers[index] = this.schedule(() => {
      this.timers[index] = null;
      void this.runProbe(index, { boot: false });
    }, seconds * SECOND_MS);
  }

  /**
   * One probe of one entry (section 2.4), straight to the instance: it is not a
   * person's call, so it never queues behind the service's concurrency gate,
   * and its cost is charged to nobody, because no person asked for it. On
   * Haiku it is about a hundred tokens.
   *
   * Any reply closes the breaker, an empty one included: the provider answered,
   * which is all the probe asks. A tripping fault opens it again for that
   * fault's cooldown. A `request` fault or an unexpected error opens it for the
   * short cooldown: the probe request is fixed and minimal, so such a fault
   * says this entry cannot answer even it, and asking again in a minute costs
   * little while a longer wait would hide a fix.
   */
  private async runProbe(
    index: number,
    { boot }: { boot: boolean }
  ): Promise<void> {
    const breaker = this.breakers[index];
    if (!boot) {
      breaker.probe();
    }
    const epoch = breaker.epoch;

    let failure: { kind: TrippingKind; seconds: number };
    try {
      await this.usable[index].instance.generate(PROBE_REQUEST);
      if (breaker.epoch === epoch && !breaker.closed) {
        breaker.close();
        this.event(index, { state: 'closed' });
      }
      return;
    } catch (error) {
      const kind = trippingKind(error);
      failure =
        kind === null
          ? {
              kind:
                error instanceof ProviderUnavailableError
                  ? error.kind
                  : 'server',
              seconds: CLEARS_ITSELF_COOLDOWN_SECONDS,
            }
          : { kind, seconds: cooldownSeconds(kind, error) };
    }

    // A call or a sibling's fault changed the breaker while the probe ran; its
    // news is newer than the probe's.
    if (breaker.epoch !== epoch) {
      return;
    }
    this.open(index, failure.kind, failure.seconds);
    if (sharesTheKey(failure.kind)) {
      this.openSiblings(index, failure.kind, failure.seconds);
    }
  }

  /** One `assistant.breaker` event per change (plan 0227, section 4). */
  private event(
    index: number,
    change:
      | { state: 'open'; kind: string; cooldownSeconds: number }
      | { state: 'closed' }
  ): void {
    const entry = this.usable[index];
    this.logger.log(
      JSON.stringify({
        event: 'assistant.breaker',
        job: this.job,
        model: entry.modelId,
        provider: entry.provider,
        ...change,
      })
    );
  }
}
