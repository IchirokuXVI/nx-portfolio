import type { JobName, ResolvedEntry, TextJobBinding } from './jobs';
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

/** The state of one breaker (plan 0227, section 2.1). */
export type BreakerState =
  | { state: 'closed' }
  | { state: 'open'; until: number }
  | { state: 'probing' };

/**
 * One chain entry's breaker (section 2.1).
 *
 * A closed breaker lets calls through. An open one lets none through until its
 * cooldown ends. A probing one lets none through either: it is the moment
 * between the cooldown's end and the probe's answer, and it exists so that two
 * ways of ending a cooldown never send two probes.
 *
 * `epoch` counts every change, so a probe that answers after the breaker was
 * opened again by a sibling's fault does not close it on stale news.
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

  open(until: number): void {
    this.set({ state: 'open', until });
  }

  probe(): void {
    this.set({ state: 'probing' });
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

  /** Cancels every pending probe timer, for a spec or a stopping module. */
  stop(): void {
    this.timers.forEach((timer, index) => {
      timer?.cancel();
      this.timers[index] = null;
    });
  }

  async generate(request: ModelRequest): Promise<ModelReply> {
    // A request with a TOOL turn is the second or a later call of a turn
    // (section 2.2): its MODEL turns carry signatures the first entry minted,
    // and its tools already ran, so no later entry may see it.
    const midTurn = request.turns.some(
      (turn) => turn.role === ModelTurnRole.TOOL
    );
    const attempts: FailedAttempt[] = [];
    let firstError: { error: unknown } | null = null;

    for (const [index, entry] of this.usable.entries()) {
      if (!this.breakers[index].closed) {
        attempts.push({
          provider: entry.provider,
          model: entry.modelId,
          kind: 'open',
          mayBeBilled: false,
        });
        continue;
      }

      try {
        const reply = await entry.instance.generate(request);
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
    const open = this.usable
      .map((entry) => `${entry.modelId} (${entry.provider})`)
      .join(', ');
    throw withAttempts(
      new ProviderUnavailableError(
        `every model of the ${this.job} job is behind an open breaker: ${open}`,
        { kind: 'server' }
      ),
      attempts
    );
  }

  /**
   * Opens the entry's breaker for its fault's cooldown, and every entry of the
   * same provider too when the fault is about the key they share.
   */
  private trip(
    index: number,
    kind: ProviderFaultKind | 'rate-limited',
    error: unknown
  ): void {
    const seconds = cooldownSeconds(kind, error);
    const provider = this.usable[index].provider;
    this.usable.forEach((entry, other) => {
      if (
        other === index ||
        (sharesTheKey(kind) && entry.provider === provider)
      ) {
        this.open(other, kind, seconds);
      }
    });
  }

  private open(
    index: number,
    kind: ProviderFaultKind | 'rate-limited',
    seconds: number
  ): void {
    this.breakers[index].open(this.now() + seconds * SECOND_MS);
    this.event(index, { state: 'open', kind, cooldownSeconds: seconds });

    this.timers[index]?.cancel();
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

    let failure: { kind: ProviderFaultKind | 'rate-limited'; seconds: number };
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
    if (sharesTheKey(failure.kind)) {
      this.trip(index, failure.kind, undefined);
    } else {
      this.open(index, failure.kind, failure.seconds);
    }
  }

  /** One `assistant.breaker` event per change (plan 0227, section 3). */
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
