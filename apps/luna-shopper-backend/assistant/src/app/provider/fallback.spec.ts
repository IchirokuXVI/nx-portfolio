import {
  attemptsOf,
  CLEARS_ITSELF_COOLDOWN_SECONDS,
  FallbackBinding,
  PERSON_FIXES_COOLDOWN_SECONDS,
  PROBE_REQUEST,
  RATE_LIMITED_CAP_SECONDS,
  RATE_LIMITED_FLOOR_SECONDS,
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
 * The breaker and the fallback (plan 0227, section 2.5), against hand built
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

type Answer = ModelReply | Error;

/**
 * An entry whose instance answers each call with the next scripted answer, and
 * with the fallback answer once the script is spent. Calls and probes are
 * counted apart, so a case can say a probe ran and no person's call did.
 */
function entry(
  modelId: string,
  provider = 'alpha',
  script: Answer[] = [],
  otherwise: Answer = says('hola')
) {
  const calls: ModelRequest[] = [];
  const probes: ModelRequest[] = [];
  const instance: TextProvider = {
    generate: async (request) => {
      (request === PROBE_REQUEST ? probes : calls).push(request);
      const answer = script.length > 0 ? script.shift() : otherwise;
      if (answer instanceof Error) {
        throw answer;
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
    script,
    /** Replaces what every later call answers. */
    answer(next: Answer) {
      script.length = 0;
      otherwise = next;
    },
  };
}

function binding(...entries: ReturnType<typeof entry>[]) {
  const lines: string[] = [];
  const fallback = new FallbackBinding(
    'turn',
    entries.map((each) => each.resolved),
    { log: (message) => lines.push(message) }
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
});
