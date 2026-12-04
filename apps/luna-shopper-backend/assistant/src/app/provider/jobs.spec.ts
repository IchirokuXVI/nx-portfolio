import { AiTextProvider } from '@portfolio/luna-shopper/contracts';
import { DEFAULT_ALLOWANCE, type AssistantConfig } from '../config/app-config';
import { ClaudeProvider } from './claude.provider';
import { fakeJobs } from './fake-jobs';
import { FakeModelProvider } from './fake-model.provider';
import { ATTEMPT_FLOOR_MS, FallbackBinding } from './fallback';
import {
  jobSpec,
  parseChain,
  resolveJob,
  resolveJobs,
  textBinding,
  type JobSpec,
  type ResolveJobsOptions,
} from './jobs';
import {
  MODERATION_MAX_TOKENS,
  MODERATION_TIMEOUT_MS,
  ProviderUnavailableError,
  type ModelRequest,
  type ProviderCallOptions,
  type TextProvider,
} from './model-provider';
import {
  findProvider,
  MODELS,
  PROVIDERS,
  type Registry,
  type TextInstanceOptions,
  type TextProviderEntry,
} from './registry';
import { WhisperTranscriber } from './whisper.transcriber';

/**
 * The jobs and their chains (plan 0226, section 3.4), with Claude as the one
 * text provider and the deployment's own transcriber as the one that hears
 * (plans 0235 and 0236). Nothing reaches a network (rule A4): instances are
 * built and never called, or called through providers of the spec's own.
 */

const TRANSCRIBER = 'http://luna-shopper-backend-transcriber:3007';

const BASE = {
  anthropicApiKey: 'test-key',
  anthropicBaseUrl: 'http://provider.invalid/v1',
  providerTimeoutMs: 30000,
  claudeEffort: null,
  claudeThinking: null,
  modelChain: '',
  moderationModelChain: '',
  transcriberUrl: TRANSCRIBER,
  transcriberTurnTimeoutMs: 45000,
  transcriberCommentTimeoutMs: 110000,
  allowance: DEFAULT_ALLOWANCE,
} as unknown as AssistantConfig;

function configOf(overrides: Partial<AssistantConfig> = {}): AssistantConfig {
  return { ...BASE, ...overrides };
}

function recorder() {
  const lines = { log: [] as string[], warn: [] as string[] };
  return {
    lines,
    logger: {
      log: (message: string) => lines.log.push(message),
      warn: (message: string) => lines.warn.push(message),
    },
  };
}

// No boot probe unless a case asks for one: a probe is a call, and a chain of
// real rows would send it to the network (plan 0227, section 2.4).
function resolve(
  overrides: Partial<AssistantConfig> = {},
  registry?: Registry,
  options: ResolveJobsOptions = { probeAtBoot: false }
) {
  const { lines, logger } = recorder();
  const jobs = resolveJobs(configOf(overrides), logger, registry, options);
  return { jobs, lines };
}

const REQUEST: ModelRequest = {
  system: 'you are the assistant',
  turns: [],
  tools: [],
  locale: 'es',
};

/** A registry whose Claude row records the options of each instance it builds. */
function recordingClaude(): {
  registry: Registry;
  built: TextInstanceOptions[];
} {
  const built: TextInstanceOptions[] = [];
  const claude = findProvider('claude') as TextProviderEntry;
  const recording: TextProviderEntry = {
    ...claude,
    create: (options) => {
      built.push(options);
      return { generate: async () => FakeModelProvider.says('ok') };
    },
  };
  return {
    built,
    registry: {
      providers: PROVIDERS.map((entry) =>
        entry.name === 'claude' ? recording : entry
      ),
      models: MODELS,
    },
  };
}

/** A text provider row of the spec's own, answering with a fixed reply. */
function testProvider(
  name: string,
  overrides: Partial<TextProviderEntry> = {}
): TextProviderEntry {
  const claude = findProvider('claude') as TextProviderEntry;
  return {
    ...claude,
    name,
    configured: () => true,
    legalName: null,
    create: (): TextProvider => ({
      generate: async () => ({
        text: 'hola',
        toolCalls: [],
        usage: null,
      }),
    }),
    ...overrides,
  };
}

describe('parseChain (plan 0226, section 3.2)', () => {
  it('splits, trims and reads the prefix form', () => {
    expect(
      parseChain(' claude-haiku-5-5 , claude:claude-haiku-6,', 'x')
    ).toEqual([
      { raw: 'claude-haiku-5-5', provider: null, modelId: 'claude-haiku-5-5' },
      {
        raw: 'claude:claude-haiku-6',
        provider: 'claude',
        modelId: 'claude-haiku-6',
      },
    ]);
  });

  it('reads an empty chain as the default chain', () => {
    expect(parseChain(' , ', 'claude-haiku-5-5')).toEqual([
      { raw: 'claude-haiku-5-5', provider: null, modelId: 'claude-haiku-5-5' },
    ]);
  });
});

describe('resolveJobs (plan 0226, section 3.4)', () => {
  it('binds the defaults with a key and a transcriber, and warns about nothing', () => {
    const { jobs, lines } = resolve();

    expect(jobs.turn.available).toBe(true);
    expect(jobs.turn.entry).toMatchObject({
      modelId: 'claude-haiku-5-5',
      provider: 'claude',
      legalName: AiTextProvider.ANTHROPIC,
      settings: { effort: 'low', thinking: 'adaptive', maxTokens: 4096 },
    });
    expect(jobs.turn.entry?.model?.id).toBe('claude-haiku-5-5');
    expect(jobs.turn.entry?.instance).toBeInstanceOf(ClaudeProvider);
    expect(jobs.turn.next).toEqual([]);

    expect(jobs.moderation.entry).toMatchObject({
      modelId: 'claude-haiku-5-5',
      provider: 'claude',
      settings: {
        effort: 'low',
        thinking: 'off',
        maxTokens: MODERATION_MAX_TOKENS,
      },
    });

    expect(jobs.transcription.entry).toMatchObject({
      modelId: 'whisper',
      provider: 'whisper',
      legalName: null,
      settings: null,
    });
    expect(jobs.transcription.entry?.instance).toBeInstanceOf(
      WhisperTranscriber
    );

    expect(lines.warn).toEqual([]);
    expect(lines.log).toEqual([
      'turn: claude-haiku-5-5 (claude)',
      'moderation: claude-haiku-5-5 (claude)',
      'transcription: whisper (whisper)',
    ]);
  });

  it('builds the turn instance with the operator override and the moderation one with its fixed settings', () => {
    const { registry, built } = recordingClaude();

    resolve({ claudeEffort: 'high', claudeThinking: 'adaptive' }, registry);

    expect(built).toEqual([
      {
        apiKey: 'test-key',
        baseUrl: 'http://provider.invalid/v1',
        model: 'claude-haiku-5-5',
        timeoutMs: 30000,
        settings: { effort: 'high', thinking: 'adaptive', maxTokens: 4096 },
      },
      {
        apiKey: 'test-key',
        baseUrl: 'http://provider.invalid/v1',
        model: 'claude-haiku-5-5',
        timeoutMs: MODERATION_TIMEOUT_MS,
        settings: {
          effort: 'low',
          thinking: 'off',
          maxTokens: MODERATION_MAX_TOKENS,
        },
      },
    ]);
  });

  it('makes the two text jobs unavailable with no key, and leaves hearing to the url', async () => {
    const { jobs, lines } = resolve({ anthropicApiKey: '' });

    expect(jobs.turn.available).toBe(false);
    expect(jobs.turn.entry).toBeNull();
    expect(jobs.moderation.available).toBe(false);
    expect(jobs.transcription.available).toBe(true);
    expect(lines.warn).toEqual([
      'turn: skipped claude-haiku-5-5, no key',
      'moderation: skipped claude-haiku-5-5, no key',
    ]);
    expect(lines.log).toContain(
      'turn: unavailable, no usable entry in claude-haiku-5-5'
    );
    await expect(jobs.turn.generate(REQUEST)).rejects.toBeInstanceOf(
      ProviderUnavailableError
    );
  });

  it('makes transcription unavailable with no TRANSCRIBER_URL, and nothing else', async () => {
    const { jobs, lines } = resolve({ transcriberUrl: '' });

    expect(jobs.turn.available).toBe(true);
    expect(jobs.moderation.available).toBe(true);
    expect(jobs.transcription.available).toBe(false);
    expect(lines.warn).toEqual([
      'transcription: skipped whisper, no TRANSCRIBER_URL',
    ]);
    await expect(
      jobs.transcription.transcribe({
        audio: new Uint8Array([1]),
        mimeType: 'audio/webm',
        locale: 'es',
        purpose: 'turn',
      })
    ).rejects.toBeInstanceOf(ProviderUnavailableError);
  });

  it('runs an id with no row on provider defaults when written with its prefix', () => {
    const { jobs, lines } = resolve({ modelChain: 'claude:claude-haiku-6' });

    expect(jobs.turn.entry).toMatchObject({
      modelId: 'claude-haiku-6',
      model: null,
      provider: 'claude',
      settings: { effort: 'low', thinking: 'adaptive', maxTokens: 4096 },
    });
    expect(lines.warn).toEqual([]);
  });

  it('reads a prefixed id that has a row as that row', () => {
    const { jobs } = resolve({ modelChain: 'claude:claude-sonnet-5-5' });

    expect(jobs.turn.entry?.model?.id).toBe('claude-sonnet-5-5');
  });

  it('skips an id with no row and no prefix, and shows the prefix form', () => {
    const { jobs, lines } = resolve({ modelChain: 'claude-haiku-6' });

    expect(jobs.turn.available).toBe(false);
    expect(lines.warn).toEqual([
      'turn: skipped claude-haiku-6, unknown model, write claude:claude-haiku-6 to run it on provider defaults',
    ]);
  });

  it('skips a Gemini model left in an old environment (plan 0236)', () => {
    const { jobs, lines } = resolve({ modelChain: 'gemini-3.5-flash-lite' });
    expect(jobs.turn.available).toBe(false);
    expect(lines.warn[0]).toMatch(
      /^turn: skipped gemini-3.5-flash-lite, unknown model/
    );

    const prefixed = resolve({ modelChain: 'gemini:gemini-3.5-flash-lite' });
    expect(prefixed.jobs.turn.available).toBe(false);
    expect(prefixed.lines.warn).toEqual([
      'turn: skipped gemini:gemini-3.5-flash-lite, unknown provider',
    ]);
  });

  it('skips an entry named twice, also when once with its prefix and once without', () => {
    const twice = resolve({
      modelChain: 'claude-haiku-5-5, claude-haiku-5-5',
    });
    expect(twice.jobs.turn.usable).toHaveLength(1);
    expect(twice.lines.warn).toEqual([
      'turn: skipped claude-haiku-5-5, named twice',
    ]);

    const prefixed = resolve({
      modelChain: 'claude-haiku-5-5,claude:claude-haiku-5-5',
    });
    expect(prefixed.jobs.turn.usable).toHaveLength(1);
    expect(prefixed.lines.warn).toEqual([
      'turn: skipped claude:claude-haiku-5-5, named twice',
    ]);
  });

  it('skips a prefix entry with no model id or no provider, and says which', () => {
    const { jobs, lines } = resolve({
      modelChain: 'claude:, :claude-haiku-5-5, claude-haiku-5-5',
    });

    expect(jobs.turn.usable.map((entry) => entry.modelId)).toEqual([
      'claude-haiku-5-5',
    ]);
    expect(lines.warn).toEqual([
      'turn: skipped claude:, no model id after the colon',
      'turn: skipped :claude-haiku-5-5, no provider before the colon',
    ]);
  });

  it('skips Sonnet when the operator turns thinking off, and the next entry serves', () => {
    const { jobs, lines } = resolve({
      modelChain: 'claude-sonnet-5-5,claude-haiku-5-5',
      claudeThinking: 'off',
    });

    expect(jobs.turn.entry).toMatchObject({
      modelId: 'claude-haiku-5-5',
      settings: { thinking: 'off' },
    });
    expect(lines.warn).toEqual([
      'turn: skipped claude-sonnet-5-5, thinking off is not accepted by claude-sonnet-5-5',
    ]);
  });

  it('serves the third of a chain whose first two cannot, with nothing next', () => {
    const { jobs, lines } = resolve({
      modelChain: 'claude-haiku-6, whisper, claude-opus-5-5',
    });

    expect(jobs.turn.entry?.modelId).toBe('claude-opus-5-5');
    expect(jobs.turn.next).toEqual([]);
    expect(jobs.turn.usable).toHaveLength(1);
    expect(lines.warn).toHaveLength(2);
  });

  it('keeps every usable entry in order, the first serving and the rest next', () => {
    const { jobs, lines } = resolve({
      modelChain: 'claude-haiku-5-5,claude-sonnet-5-5',
    });

    expect(jobs.turn.usable.map((entry) => entry.modelId)).toEqual([
      'claude-haiku-5-5',
      'claude-sonnet-5-5',
    ]);
    expect(jobs.turn.next.map((entry) => entry.modelId)).toEqual([
      'claude-sonnet-5-5',
    ]);
    expect(lines.log[0]).toBe(
      'turn: claude-haiku-5-5 (claude), then claude-sonnet-5-5 (claude)'
    );
  });

  it('refuses moderation on Sonnet, which cannot run the thinking off the job fixes', () => {
    const { jobs, lines } = resolve({
      moderationModelChain: 'claude-sonnet-5-5',
    });

    expect(jobs.moderation.available).toBe(false);
    expect(jobs.turn.available).toBe(true);
    expect(lines.warn).toEqual([
      'moderation: skipped claude-sonnet-5-5, thinking off is not accepted by claude-sonnet-5-5',
    ]);
  });

  it('skips the transcriber named in the turn chain, for lacking tools', () => {
    const { jobs, lines } = resolve({ modelChain: 'whisper' });

    expect(jobs.turn.available).toBe(false);
    expect(lines.warn).toEqual(['turn: skipped whisper, lacks tools']);
  });

  it('skips a text model named for transcription, for lacking audio-in', () => {
    const job: JobSpec = {
      ...jobSpec('transcription'),
      chainOf: () => 'claude-haiku-5-5, claude:claude-haiku-6',
    };

    const { usable, skipped } = resolveJob(job, configOf());

    expect(usable).toEqual([]);
    expect(skipped).toEqual([
      { entry: 'claude-haiku-5-5', reason: 'lacks audio-in' },
      { entry: 'claude:claude-haiku-6', reason: 'lacks audio-in' },
    ]);
  });

  it('refuses a provider whose terms are not known to allow minors, for the turn', () => {
    const registry: Registry = {
      providers: [
        ...PROVIDERS,
        testProvider('unvetted', { termsAllowMinors: null }),
      ],
      models: MODELS,
    };

    const { jobs, lines } = resolve(
      { modelChain: 'unvetted:some-model' },
      registry
    );

    expect(jobs.turn.available).toBe(false);
    expect(lines.warn).toEqual([
      "turn: skipped unvetted:some-model, unvetted's terms are not known to allow a service that minors use",
    ]);
  });

  it('sets servedBy on every reply of a binding, which the provider never does', async () => {
    const registry: Registry = {
      providers: [...PROVIDERS, testProvider('vetted')],
      models: MODELS,
    };

    const { jobs } = resolve({ modelChain: 'vetted:model-x' }, registry);
    const reply = await jobs.turn.generate(REQUEST);

    expect(reply).toEqual({
      text: 'hola',
      toolCalls: [],
      usage: null,
      servedBy: { provider: 'vetted', model: 'model-x' },
    });
  });
});

describe('resolveJobs and the fallback binding (plan 0227, section 2)', () => {
  /** Two entries of a provider of the spec's own, which counts its calls. */
  function counted() {
    const calls: ModelRequest[] = [];
    const registry: Registry = {
      providers: [
        ...PROVIDERS,
        testProvider('vetted', {
          create: (): TextProvider => ({
            generate: async (request) => {
              calls.push(request);
              return FakeModelProvider.says('OK');
            },
          }),
        }),
      ],
      models: MODELS,
    };
    return { calls, registry, modelChain: 'vetted:model-a,vetted:model-b' };
  }

  it('binds a text job with two usable entries to a fallback binding', () => {
    const { jobs } = resolve({
      modelChain: 'claude-haiku-5-5,claude-sonnet-5-5',
    });

    expect(jobs.turn).toBeInstanceOf(FallbackBinding);
    expect(jobs.turn.usable.map((entry) => entry.modelId)).toEqual([
      'claude-haiku-5-5',
      'claude-sonnet-5-5',
    ]);
  });

  it('binds a text job with one usable entry to the plain binding', () => {
    const { jobs } = resolve();

    expect(jobs.turn).not.toBeInstanceOf(FallbackBinding);
    expect(jobs.moderation).not.toBeInstanceOf(FallbackBinding);
  });

  it('falls the moderation job back too, over its own chain', () => {
    const { jobs } = resolve({
      moderationModelChain: 'claude-haiku-5-5,claude:claude-haiku-6',
    });

    expect(jobs.moderation).toBeInstanceOf(FallbackBinding);
  });

  it('keeps transcription a plain binding', () => {
    const { jobs } = resolve();

    expect(jobs.transcription).not.toBeInstanceOf(FallbackBinding);
    expect(jobs.transcription.usable).toHaveLength(1);
  });

  it('probes each entry once at boot by default, and never when turned off', async () => {
    const off = counted();
    resolve({ modelChain: off.modelChain }, off.registry);
    await Promise.resolve();
    expect(off.calls).toHaveLength(0);

    const on = counted();
    resolve({ modelChain: on.modelChain }, on.registry, {});
    await Promise.resolve();
    expect(on.calls).toHaveLength(2);
    expect(on.calls[0].system).toBe('Answer with the single word OK.');
  });
});

describe('the plain binding and a caller budget (plan 0227, section 2.6)', () => {
  function plain() {
    const seen: (ProviderCallOptions | undefined)[] = [];
    const binding = textBinding('turn', [
      {
        modelId: 'model-a',
        model: null,
        provider: 'claude',
        legalName: null,
        settings: null,
        instance: {
          generate: async (_request, options) => {
            seen.push(options);
            return FakeModelProvider.says('hola');
          },
        },
      },
    ]);
    return { binding, seen };
  }

  afterEach(() => jest.restoreAllMocks());

  it('calls its one entry as before when the caller names no deadline, and ignores a pin', async () => {
    const { binding, seen } = plain();

    await binding.generate(REQUEST);
    const reply = await binding.generate(REQUEST, {
      pin: { provider: 'beta', model: 'model-z' },
    });

    expect(seen).toEqual([undefined, undefined]);
    expect(reply.servedBy).toEqual({ provider: 'claude', model: 'model-a' });
  });

  it('hands its one entry what is left of the budget, and calls it even with less than the floor left', async () => {
    const now = 1_000_000;
    jest.spyOn(Date, 'now').mockReturnValue(now);
    const { binding, seen } = plain();

    await binding.generate(REQUEST, { deadlineAt: now + 5000 });
    await binding.generate(REQUEST, { deadlineAt: now + 10 });

    expect(seen).toEqual([
      { timeoutMs: 5000 },
      { timeoutMs: ATTEMPT_FLOOR_MS },
    ]);
  });
});

describe('fakeJobs', () => {
  it('backs all three jobs with one fake, each through its own method', async () => {
    const fake = new FakeModelProvider([FakeModelProvider.says('Hola.')])
      .willHear('añade leche')
      .willModerate('violence');
    const jobs = fakeJobs(fake);

    const turn = await jobs.turn.generate(REQUEST);
    const check = await jobs.moderation.generate(REQUEST);
    const heard = await jobs.transcription.transcribe({
      audio: new Uint8Array([1]),
      mimeType: 'audio/webm',
      locale: 'es',
      purpose: 'turn',
    });

    expect(turn).toMatchObject({
      text: 'Hola.',
      servedBy: { provider: 'claude', model: 'claude-haiku-5-5' },
    });
    expect(check).toMatchObject({
      text: 'violence',
      servedBy: { provider: 'claude', model: 'claude-haiku-5-5' },
    });
    expect(heard.text).toBe('añade leche');
    expect(fake.requests).toHaveLength(1);
    expect(fake.moderations).toHaveLength(1);
    expect(fake.transcriptions).toHaveLength(1);
    expect(jobs.turn.entry?.legalName).toBe(AiTextProvider.ANTHROPIC);
    expect(jobs.transcription.entry?.modelId).toBe('whisper');
  });

  it('calls the fake at call time, so a spec may replace a method after building', async () => {
    const fake = new FakeModelProvider();
    const jobs = fakeJobs(fake);
    fake.moderate = async () => FakeModelProvider.says('replaced');

    expect((await jobs.moderation.generate(REQUEST)).text).toBe('replaced');
  });

  it('makes a job unavailable, or serves another model, on request', async () => {
    const fake = new FakeModelProvider([FakeModelProvider.says('Hola.')]);
    const jobs = fakeJobs(fake, {
      turn: { modelId: 'claude-sonnet-5-5' },
      transcription: { available: false },
    });

    expect(jobs.transcription.available).toBe(false);
    expect(jobs.turn.entry?.model?.id).toBe('claude-sonnet-5-5');
    expect((await jobs.turn.generate(REQUEST)).servedBy?.model).toBe(
      'claude-sonnet-5-5'
    );

    const none = fakeJobs(fake, { turn: { available: false } });
    await expect(none.turn.generate(REQUEST)).rejects.toBeInstanceOf(
      ProviderUnavailableError
    );
  });

  it('takes a fake per job', async () => {
    const turn = new FakeModelProvider([FakeModelProvider.says('a')]);
    const moderation = new FakeModelProvider().willModerate('b');
    const jobs = fakeJobs({ turn, moderation });

    expect((await jobs.turn.generate(REQUEST)).text).toBe('a');
    expect((await jobs.moderation.generate(REQUEST)).text).toBe('b');
    expect(turn.moderations).toHaveLength(0);
    expect(moderation.requests).toHaveLength(0);
  });
});
