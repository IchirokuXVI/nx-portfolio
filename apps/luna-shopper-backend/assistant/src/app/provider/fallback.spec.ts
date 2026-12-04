import {
  ATTEMPT_FLOOR_MS,
  attemptsOf,
  CLEARS_ITSELF_COOLDOWN_SECONDS,
  FallbackBinding,
  PERSON_FIXES_COOLDOWN_SECONDS,
  PROBE_REQUEST,
  RATE_LIMITED_CAP_SECONDS,
  RATE_LIMITED_FLOOR_SECONDS,
  type FallbackOptions,
} from './fallback';
import type { ResolvedEntry } from './jobs';
import {
  ModelTurnRole,
  ProviderRateLimitedError,
  ProviderUnavailableError,
  type ModelReply,
  type ModelRequest,
  type ProviderFaultKind,
  type TextProvider,
} from './model-provider';
import type { ProviderName } from './registry';

/**
 * The breaker and the fallback (plan 0227, section 2.7), against hand built
 * entries whose instances answer from a script. Nothing reaches a network
 * (rule A4), and Jest's fake timers stand in for every cooldown.
 */

const REQUEST: ModelRequest = {
  system: 'you are the assistant',
  turns: [{ role: ModelTurnRole.USER, text: 'apunta leche' }],
  tools: [],
  locale: 'es',
};

/** A request that already ran its tools: the second call of a turn. */
const MID_TURN: ModelRequest = {
  ...REQUEST,
  turns: [
    ...REQUEST.turns,
    {
      role: ModelTurnRole.MODEL,
      toolCalls: [{ id: 't1', name: 'upsert_lines', args: {}, signature: 's' }],
    },
    {
      role: ModelTurnRole.TOOL,
      toolResults: [{ id: 't1', name: 'upsert_lines', result: { ok: true } }],
    },
  ],
};

function says(text: string): ModelReply {
  return { text, toolCalls: [], usage: null };
}

function fault(kind: ProviderFaultKind): ProviderUnavailableError {
  return new ProviderUnavailableError(`failed with ${kind}`, { kind });
}

/** A reply, an error to throw, or a call that settles when it chooses. */
type Answer = ModelReply | Error | (() => Promise<ModelReply>);

/** An answer that throws `error` after `ms` of the fake clock. */
function after(ms: number, error: Error): () => Promise<ModelReply> {
  return () => new Promise((_, reject) => setTimeout(() => reject(error), ms));
}

/** An answer that waits until the spec settles it. */
function held() {
  let settle!: (answer: ModelReply | Error) => void;
  const answer = () =>
    new Promise<ModelReply>((resolve, reject) => {
      settle = (value) =>
        value instanceof Error ? reject(value) : resolve(value);
    });
  return { answer, settle: (value: ModelReply | Error) => settle(value) };
}

/**
 * An entry whose instance answers each call with the next scripted answer, and
 * with the fallback answer once the script is spent. Calls and probes are
 * counted apart, so a case can say a probe ran and no person's call did.
 * `timeouts` holds the per call timeout each person's call was handed.
 */
function entry(
  modelId: string,
  provider = 'alpha',
  script: Answer[] = [],
  otherwise: Answer = says('hola')
) {
  const calls: ModelRequest[] = [];
  const probes: ModelRequest[] = [];
  const timeouts: (number | undefined)[] = [];
  const instance: TextProvider = {
    generate: async (request, options) => {
      if (request === PROBE_REQUEST) {
        probes.push(request);
      } else {
        calls.push(request);
        timeouts.push(options?.timeoutMs);
      }
      const answer = script.length > 0 ? script.shift() : otherwise;
      if (answer instanceof Error) {
        throw answer;
      }
      if (typeof answer === 'function') {
        return answer();
      }
      return answer as ModelReply;
    },
  };
  const resolved: ResolvedEntry<TextProvider> = {
    modelId,
    model: null,
    provider: provider as ProviderName,
    legalName: null,
    settings: null,
    instance,
  };
  return {
    resolved,
    calls,
    probes,
    timeouts,
    script,
    /** Replaces what every later call answers. */
    answer(next: Answer) {
      script.length = 0;
      otherwise = next;
    },
  };
}

function binding(...entries: ReturnType<typeof entry>[]) {
  return bindingWith({}, ...entries);
}

function bindingWith(
  options: FallbackOptions,
  ...entries: ReturnType<typeof entry>[]
) {
  const lines: string[] = [];
  const fallback = new FallbackBinding(
    'turn',
    entries.map((each) => each.resolved),
    { log: (message) => lines.push(message) },
    options
  );
  const events = () =>
    lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { fallback, events };
}

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('FallbackBinding (plan 0227, section 2)', () => {
  it('serves from the first entry and never calls the second when it answers', async () => {
    const first = entry('model-a');
    const second = entry('model-b');
    const { fallback, events } = binding(first, second);

    const reply = await fallback.generate(REQUEST);

    expect(reply.text).toBe('hola');
    expect(reply.servedBy).toEqual({ provider: 'alpha', model: 'model-a' });
    expect(reply).not.toHaveProperty('fellBackFrom');
    expect(second.calls).toHaveLength(0);
    expect(events()).toEqual([]);
  });

  it('answers an auth fault with the next entry, opens the first for 15 minutes, and names it', async () => {
    const first = entry('model-a', 'alpha', [fault('auth')]);
    const second = entry('model-b', 'beta', [says('desde b')]);
    const { fallback, events } = binding(first, second);

    const reply = await fallback.generate(REQUEST);

    expect(reply.text).toBe('desde b');
    expect(second.calls).toEqual([REQUEST]);
    expect(reply.servedBy).toEqual({ provider: 'beta', model: 'model-b' });
    expect(reply.fellBackFrom).toEqual([
      { provider: 'alpha', model: 'model-a', kind: 'auth', mayBeBilled: false },
    ]);
    expect(events()).toEqual([
      {
        event: 'assistant.breaker',
        job: 'turn',
        model: 'model-a',
        provider: 'alpha',
        state: 'open',
        kind: 'auth',
        cooldownSeconds: 900,
      },
    ]);
    expect(PERSON_FIXES_COOLDOWN_SECONDS).toBe(900);
  });

  it('answers a timeout with the next entry, and says the timeout may have been billed', async () => {
    const first = entry('model-a', 'alpha', [fault('timeout')]);
    const second = entry('model-b', 'beta');
    const { fallback, events } = binding(first, second);

    const reply = await fallback.generate(REQUEST);

    expect(reply.fellBackFrom).toEqual([
      {
        provider: 'alpha',
        model: 'model-a',
        kind: 'timeout',
        mayBeBilled: true,
      },
    ]);
    expect(events()[0]).toMatchObject({
      kind: 'timeout',
      cooldownSeconds: CLEARS_ITSELF_COOLDOWN_SECONDS,
    });
  });

  it('rethrows a request fault at once, trips nothing and never calls the second', async () => {
    const thrown = fault('request');
    const first = entry('model-a', 'alpha', [thrown]);
    const second = entry('model-b', 'beta');
    const { fallback, events } = binding(first, second);

    await expect(fallback.generate(REQUEST)).rejects.toBe(thrown);

    expect(second.calls).toHaveLength(0);
    expect(events()).toEqual([]);
    expect(fallback.breakerAt(0)).toEqual({ state: 'closed' });
    expect(attemptsOf(thrown)).toEqual([
      {
        provider: 'alpha',
        model: 'model-a',
        kind: 'request',
        mayBeBilled: false,
      },
    ]);
  });

  it('rethrows an error of no provider at once, as billed', async () => {
    const thrown = new SyntaxError('unreadable body');
    const first = entry('model-a', 'alpha', [thrown]);
    const second = entry('model-b', 'beta');
    const { fallback } = binding(first, second);

    await expect(fallback.generate(REQUEST)).rejects.toBe(thrown);

    expect(second.calls).toHaveLength(0);
    expect(attemptsOf(thrown)).toEqual([
      {
        provider: 'alpha',
        model: 'model-a',
        kind: 'server',
        mayBeBilled: true,
      },
    ]);
  });

  it('trips a not-found for 15 minutes, because a retired model answers 404', async () => {
    const first = entry('model-a', 'alpha', [fault('not-found')]);
    const second = entry('model-b', 'alpha');
    const { fallback, events } = binding(first, second);

    const reply = await fallback.generate(REQUEST);

    expect(reply.servedBy?.model).toBe('model-b');
    // A missing model is about the model, so its sibling stays closed.
    expect(events()).toEqual([
      expect.objectContaining({
        model: 'model-a',
        kind: 'not-found',
        cooldownSeconds: 900,
      }),
    ]);
    expect(fallback.breakerAt(1)).toEqual({ state: 'closed' });
  });

  it('opens every entry of the provider whose key failed, and another provider still serves', async () => {
    const thrown = fault('auth');
    const a = entry('model-a', 'alpha', [thrown]);
    const b = entry('model-b', 'alpha');
    const c = entry('model-c', 'alpha');
    const one = binding(a, b, c);

    await expect(one.fallback.generate(REQUEST)).rejects.toBe(thrown);
    expect(b.calls).toHaveLength(0);
    expect(c.calls).toHaveLength(0);
    expect(
      one.events().map((event) => [event['model'], event['kind']])
    ).toEqual([
      ['model-a', 'auth'],
      ['model-b', 'auth'],
      ['model-c', 'auth'],
    ]);
    expect(attemptsOf(thrown).map((attempt) => attempt.kind)).toEqual([
      'auth',
      'open',
      'open',
    ]);

    const d = entry('model-d', 'alpha', [fault('billing')]);
    const e = entry('model-e', 'alpha');
    const f = entry('model-f', 'beta', [says('desde beta')]);
    const two = binding(d, e, f);

    const reply = await two.fallback.generate(REQUEST);

    expect(e.calls).toHaveLength(0);
    expect(reply.servedBy).toEqual({ provider: 'beta', model: 'model-f' });
    expect(reply.fellBackFrom?.map((attempt) => attempt.kind)).toEqual([
      'billing',
      'open',
    ]);
  });

  it('rethrows a fault mid turn and opens the breaker, and the next turn starts on the second', async () => {
    const thrown = fault('auth');
    const first = entry('model-a', 'alpha', [thrown]);
    const second = entry('model-b', 'beta');
    const { fallback, events } = binding(first, second);

    await expect(fallback.generate(MID_TURN)).rejects.toBe(thrown);
    expect(second.calls).toHaveLength(0);
    expect(fallback.breakerAt(0)).toMatchObject({ state: 'open' });
    expect(events()).toHaveLength(1);

    const reply = await fallback.generate(REQUEST);

    expect(first.calls).toHaveLength(1);
    expect(reply.servedBy?.model).toBe('model-b');
  });

  it('skips an open entry without calling it, and says so', async () => {
    const first = entry('model-a', 'alpha', [fault('server')]);
    const second = entry('model-b', 'beta');
    const { fallback } = binding(first, second);
    await fallback.generate(REQUEST);

    const reply = await fallback.generate(REQUEST);

    expect(first.calls).toHaveLength(1);
    expect(reply.servedBy?.model).toBe('model-b');
    expect(reply.fellBackFrom).toEqual([
      { provider: 'alpha', model: 'model-a', kind: 'open', mayBeBilled: false },
    ]);
  });

  it("throws the first entry's rate limit when every entry is rate limited (rule A5)", async () => {
    const firstLimit = new ProviderRateLimitedError('slow down', 42);
    const first = entry('model-a', 'alpha', [firstLimit]);
    const second = entry('model-b', 'beta', [
      new ProviderRateLimitedError('slow down', 7),
    ]);
    const { fallback } = binding(first, second);

    const thrown = await fallback.generate(REQUEST).catch((error) => error);

    expect(thrown).toBe(firstLimit);
    expect(thrown.retryAfterSeconds).toBe(42);
    expect(attemptsOf(thrown)).toEqual([
      {
        provider: 'alpha',
        model: 'model-a',
        kind: 'rate-limited',
        mayBeBilled: false,
      },
      {
        provider: 'beta',
        model: 'model-b',
        kind: 'rate-limited',
        mayBeBilled: false,
      },
    ]);
  });

  it('throws a server fault naming the job when every breaker is open', async () => {
    const first = entry('model-a', 'alpha', [fault('overloaded')]);
    const second = entry('model-b', 'beta', [fault('server')]);
    const { fallback } = binding(first, second);
    await fallback.generate(REQUEST).catch(() => undefined);

    const thrown = await fallback.generate(REQUEST).catch((error) => error);

    expect(thrown).toBeInstanceOf(ProviderUnavailableError);
    expect(thrown.kind).toBe('server');
    expect(thrown.message).toContain('turn job');
    expect(thrown.message).toContain('model-a');
    expect(thrown.message).toContain('model-b');
    expect(attemptsOf(thrown).map((attempt) => attempt.kind)).toEqual([
      'open',
      'open',
    ]);
    expect(first.calls).toHaveLength(1);
    expect(second.calls).toHaveLength(1);
  });

  it('probes once when the cooldown ends, and a reply closes the breaker', async () => {
    const first = entry('model-a', 'alpha', [fault('server')]);
    const second = entry('model-b', 'beta');
    const { fallback, events } = binding(first, second);
    await fallback.generate(REQUEST);

    await jest.advanceTimersByTimeAsync(
      CLEARS_ITSELF_COOLDOWN_SECONDS * 1000 - 1
    );
    expect(first.probes).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(1);

    expect(first.probes).toEqual([PROBE_REQUEST]);
    expect(fallback.breakerAt(0)).toEqual({ state: 'closed' });
    expect(events().at(-1)).toEqual({
      event: 'assistant.breaker',
      job: 'turn',
      model: 'model-a',
      provider: 'alpha',
      state: 'closed',
    });

    const reply = await fallback.generate(REQUEST);
    expect(reply.servedBy?.model).toBe('model-a');
    expect(first.probes).toHaveLength(1);
    expect(second.probes).toHaveLength(0);
  });

  it('opens the breaker again with one event when the probe fails', async () => {
    const first = entry('model-a', 'alpha', [fault('server')]);
    const second = entry('model-b', 'beta');
    const { fallback, events } = binding(first, second);
    await fallback.generate(REQUEST);
    first.answer(fault('auth'));

    await jest.advanceTimersByTimeAsync(CLEARS_ITSELF_COOLDOWN_SECONDS * 1000);

    expect(first.probes).toHaveLength(1);
    expect(fallback.breakerAt(0)).toMatchObject({ state: 'open' });
    expect(events()).toHaveLength(2);
    expect(events()[1]).toMatchObject({
      model: 'model-a',
      state: 'open',
      kind: 'auth',
      cooldownSeconds: 900,
    });
  });

  it('opens the breaker for the short cooldown when the probe meets a request fault', async () => {
    const first = entry('model-a', 'alpha', [fault('server')]);
    const second = entry('model-b', 'beta');
    const { fallback, events } = binding(first, second);
    await fallback.generate(REQUEST);
    first.answer(fault('request'));

    await jest.advanceTimersByTimeAsync(CLEARS_ITSELF_COOLDOWN_SECONDS * 1000);

    expect(events()[1]).toMatchObject({
      state: 'open',
      kind: 'request',
      cooldownSeconds: CLEARS_ITSELF_COOLDOWN_SECONDS,
    });
  });

  it('probes every entry once at boot, and opens one that fails before any call', async () => {
    const first = entry('model-a', 'alpha', [fault('auth')]);
    const second = entry('model-b', 'beta');
    const { fallback, events } = binding(first, second);

    await fallback.start();

    expect(first.probes).toEqual([PROBE_REQUEST]);
    expect(second.probes).toEqual([PROBE_REQUEST]);
    expect(first.calls).toHaveLength(0);
    expect(events()).toEqual([
      expect.objectContaining({
        model: 'model-a',
        state: 'open',
        kind: 'auth',
      }),
    ]);

    const reply = await fallback.generate(REQUEST);
    expect(first.calls).toHaveLength(0);
    expect(reply.servedBy?.model).toBe('model-b');
  });

  it('logs nothing at boot when every probe answers', async () => {
    const { fallback, events } = binding(
      entry('model-a', 'alpha'),
      entry('model-b', 'beta')
    );

    await fallback.start();

    expect(events()).toEqual([]);
    expect(fallback.breakerAt(0)).toEqual({ state: 'closed' });
  });

  it.each([
    [1, RATE_LIMITED_FLOOR_SECONDS],
    [undefined, RATE_LIMITED_FLOOR_SECONDS],
    [120, 120],
    [11 * 60 * 60, RATE_LIMITED_CAP_SECONDS],
  ])(
    'opens a rate limit of %p seconds for %p seconds',
    async (retryAfterSeconds, cooldown) => {
      const first = entry('model-a', 'alpha', [
        new ProviderRateLimitedError('slow down', retryAfterSeconds),
      ]);
      const { fallback, events } = binding(first, entry('model-b', 'beta'));

      await fallback.generate(REQUEST);

      expect(events()[0]).toMatchObject({
        kind: 'rate-limited',
        cooldownSeconds: cooldown,
      });
      await jest.advanceTimersByTimeAsync(cooldown * 1000 - 1);
      expect(first.probes).toHaveLength(0);
      await jest.advanceTimersByTimeAsync(1);
      expect(first.probes).toHaveLength(1);
    }
  );

  describe('a turn stays on the entry that served its first round (section 2.2)', () => {
    const A = { provider: 'alpha', model: 'model-a' };
    const B = { provider: 'beta', model: 'model-b' };

    it('throws at once when the pinned entry is open, and never calls another', async () => {
      const first = entry('model-a', 'alpha', [fault('server')]);
      const second = entry('model-b', 'beta');
      const { fallback } = binding(first, second);
      await fallback.generate(REQUEST);
      expect(second.calls).toHaveLength(1);

      const thrown = await fallback
        .generate(MID_TURN, { pin: A })
        .catch((error) => error);

      expect(thrown).toBeInstanceOf(ProviderUnavailableError);
      expect(attemptsOf(thrown)).toEqual([
        { ...A, kind: 'open', mayBeBilled: false },
      ]);
      expect(first.calls).toHaveLength(1);
      expect(second.calls).toHaveLength(1);
    });

    it('keeps a turn on the second entry after the first closed again', async () => {
      const first = entry('model-a', 'alpha', [fault('server')]);
      const second = entry('model-b', 'beta');
      const { fallback } = binding(first, second);
      const roundOne = await fallback.generate(REQUEST);
      expect(roundOne.servedBy).toEqual(B);

      // The probe closes the first between the two rounds.
      await jest.advanceTimersByTimeAsync(
        CLEARS_ITSELF_COOLDOWN_SECONDS * 1000
      );
      expect(fallback.breakerAt(0)).toEqual({ state: 'closed' });

      const roundTwo = await fallback.generate(MID_TURN, { pin: B });

      expect(roundTwo.servedBy).toEqual(B);
      expect(roundTwo).not.toHaveProperty('fellBackFrom');
      expect(first.calls).toHaveLength(1);
      expect(second.calls).toEqual([REQUEST, MID_TURN]);
    });

    it('opens a pinned entry that fails and rethrows, and asks nobody else', async () => {
      const thrown = fault('overloaded');
      const first = entry('model-a', 'alpha', [says('primero'), thrown]);
      const second = entry('model-b', 'beta');
      const { fallback, events } = binding(first, second);
      await fallback.generate(REQUEST);

      await expect(fallback.generate(MID_TURN, { pin: A })).rejects.toBe(
        thrown
      );

      expect(second.calls).toHaveLength(0);
      expect(fallback.breakerAt(0)).toMatchObject({
        state: 'open',
        kind: 'overloaded',
      });
      expect(events()).toEqual([
        expect.objectContaining({ model: 'model-a', state: 'open' }),
      ]);
      expect(attemptsOf(thrown)).toEqual([
        { ...A, kind: 'overloaded', mayBeBilled: false },
      ]);
    });
  });

  describe("the walk keeps to the caller's budget (section 2.6)", () => {
    it('does not walk when the first entry times out with less than the floor left', async () => {
      const timedOut = fault('timeout');
      const first = entry('model-a', 'alpha', [after(8000, timedOut)]);
      const second = entry('model-b', 'beta');
      const { fallback } = binding(first, second);

      const pending = fallback
        .generate(REQUEST, { deadlineAt: Date.now() + 8000 })
        .catch((error) => error);
      await jest.advanceTimersByTimeAsync(8000);

      expect(await pending).toBe(timedOut);
      expect(first.timeouts).toEqual([8000]);
      expect(second.calls).toHaveLength(0);
      expect(attemptsOf(timedOut)).toEqual([
        {
          provider: 'alpha',
          model: 'model-a',
          kind: 'timeout',
          mayBeBilled: true,
        },
      ]);
      // It still opened, so the next call does not wait on it again.
      expect(fallback.breakerAt(0)).toMatchObject({ state: 'open' });
    });

    it('walks with budget left, and gives the next entry what is left', async () => {
      const first = entry('model-a', 'alpha', [
        after(10_000, fault('timeout')),
      ]);
      const second = entry('model-b', 'beta', [says('desde b')]);
      const { fallback } = binding(first, second);

      const pending = fallback.generate(REQUEST, {
        deadlineAt: Date.now() + 30_000,
      });
      await jest.advanceTimersByTimeAsync(10_000);

      expect((await pending).text).toBe('desde b');
      expect(first.timeouts).toEqual([30_000]);
      expect(second.timeouts).toEqual([20_000]);
    });

    it('starts a walk with exactly the floor left, and none with less', async () => {
      const first = entry('model-a', 'alpha', [
        after(7000, fault('overloaded')),
      ]);
      const second = entry('model-b', 'beta');
      const { fallback } = binding(first, second);

      const pending = fallback.generate(REQUEST, {
        deadlineAt: Date.now() + 7000 + ATTEMPT_FLOOR_MS,
      });
      await jest.advanceTimersByTimeAsync(7000);

      expect((await pending).servedBy?.model).toBe('model-b');
      expect(second.timeouts).toEqual([ATTEMPT_FLOOR_MS]);
    });

    it('hands no timeout when the caller names no deadline', async () => {
      const first = entry('model-a');
      const { fallback } = binding(first, entry('model-b', 'beta'));

      await fallback.generate(REQUEST);

      expect(first.timeouts).toEqual([undefined]);
    });
  });

  describe('every entry open after a rate limit (section 2.2, rule A5)', () => {
    it("answers later calls with the seconds left on the first entry's breaker", async () => {
      const first = entry('model-a', 'alpha', [
        new ProviderRateLimitedError('slow down', 120),
      ]);
      const second = entry('model-b', 'beta', [
        new ProviderRateLimitedError('slow down', 40),
      ]);
      const { fallback } = binding(first, second);
      await fallback.generate(REQUEST).catch(() => undefined);

      await jest.advanceTimersByTimeAsync(30_500);
      const thrown = await fallback.generate(REQUEST).catch((error) => error);

      expect(thrown).toBeInstanceOf(ProviderRateLimitedError);
      // 120 s less 30.5 s, rounded up.
      expect(thrown.retryAfterSeconds).toBe(90);
      expect(attemptsOf(thrown).map((attempt) => attempt.kind)).toEqual([
        'open',
        'open',
      ]);
      expect(first.calls).toHaveLength(1);
      expect(second.calls).toHaveLength(1);
    });

    it('answers a server fault when the first entry opened for anything else', async () => {
      const first = entry('model-a', 'alpha', [fault('overloaded')]);
      const second = entry('model-b', 'beta', [
        new ProviderRateLimitedError('slow down', 40),
      ]);
      const { fallback } = binding(first, second);
      await fallback.generate(REQUEST).catch(() => undefined);

      const thrown = await fallback.generate(REQUEST).catch((error) => error);

      expect(thrown).toBeInstanceOf(ProviderUnavailableError);
      expect(thrown.kind).toBe('server');
    });
  });

  describe('faults that arrive late (section 2.2 and 2.4)', () => {
    it('neither logs again nor restarts the cooldown for a breaker already open', async () => {
      const late = held();
      const first = entry('model-a', 'alpha', [late.answer, fault('server')]);
      const second = entry('model-b', 'beta');
      const { fallback, events } = binding(first, second);

      // One call is in flight on the first entry when a second call opens it.
      const inFlight = fallback.generate(REQUEST);
      await fallback.generate(REQUEST);
      const opened = fallback.breakerAt(0);
      expect(events()).toHaveLength(1);

      await jest.advanceTimersByTimeAsync(20_000);
      late.settle(fault('overloaded'));
      expect((await inFlight).servedBy?.model).toBe('model-b');

      expect(events()).toHaveLength(1);
      expect(fallback.breakerAt(0)).toEqual(opened);
      // The probe comes when the first cooldown ends, not 60 s after the late
      // fault.
      await jest.advanceTimersByTimeAsync(40_000);
      expect(first.probes).toHaveLength(1);
    });

    it('still opens the closed siblings of a late auth fault', async () => {
      const late = held();
      const a = entry('model-a', 'alpha', [late.answer, fault('server')]);
      const b = entry('model-b', 'alpha');
      const c = entry('model-c', 'beta');
      const { fallback, events } = binding(a, b, c);

      const inFlight = fallback.generate(REQUEST).catch((error) => error);
      await fallback.generate(REQUEST);
      late.settle(fault('auth'));
      await inFlight;

      expect(events().map((event) => [event['model'], event['kind']])).toEqual([
        ['model-a', 'server'],
        ['model-b', 'auth'],
      ]);
      expect(fallback.breakerAt(1)).toMatchObject({
        state: 'open',
        kind: 'auth',
      });
    });

    it('ignores a probe answer that arrives after the breaker changed', async () => {
      const probe = held();
      // The boot probe is held; a person's call meanwhile fails and opens it.
      const first = entry('model-a', 'alpha', [probe.answer, fault('server')]);
      const second = entry('model-b', 'beta');
      const { fallback, events } = binding(first, second);
      const booted = fallback.start();
      await fallback.generate(REQUEST);
      expect(fallback.breakerAt(0)).toMatchObject({ state: 'open' });

      probe.settle(says('OK'));
      await booted;

      expect(fallback.breakerAt(0)).toMatchObject({ state: 'open' });
      expect(events().map((event) => event['state'])).toEqual(['open']);
    });

    it("leaves a probing breaker to its probe when a sibling's auth lands", async () => {
      const probe = held();
      const a = entry('model-a', 'alpha', [fault('server')]);
      const b = entry('model-b', 'alpha', [says('b'), fault('auth')]);
      const { fallback, events } = binding(a, b);
      await fallback.generate(REQUEST);
      a.answer(probe.answer);

      await jest.advanceTimersByTimeAsync(
        CLEARS_ITSELF_COOLDOWN_SECONDS * 1000
      );
      expect(fallback.breakerAt(0)).toMatchObject({ state: 'probing' });

      await fallback.generate(REQUEST).catch(() => undefined);
      expect(fallback.breakerAt(1)).toMatchObject({
        state: 'open',
        kind: 'auth',
      });
      expect(fallback.breakerAt(0)).toMatchObject({ state: 'probing' });

      probe.settle(fault('auth'));
      await jest.advanceTimersByTimeAsync(0);

      expect(fallback.breakerAt(0)).toMatchObject({
        state: 'open',
        kind: 'auth',
      });
      expect(events().map((event) => [event['model'], event['kind']])).toEqual([
        ['model-a', 'server'],
        ['model-b', 'auth'],
        ['model-a', 'auth'],
      ]);
    });

    it('arms no timer after stop, even for a probe in flight that fails', async () => {
      const scheduled: number[] = [];
      const probe = held();
      const first = entry('model-a', 'alpha', [probe.answer]);
      const second = entry('model-b', 'beta');
      const { fallback } = bindingWith(
        {
          schedule: (_run, ms) => {
            scheduled.push(ms);
            return { cancel: () => undefined };
          },
        },
        first,
        second
      );

      const booted = fallback.start();
      fallback.stop();
      probe.settle(fault('server'));
      await booted;

      expect(fallback.breakerAt(0)).toMatchObject({ state: 'open' });
      expect(scheduled).toEqual([]);
    });
  });
});
