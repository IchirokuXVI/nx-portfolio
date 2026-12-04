import type { AiTextProvider } from '@portfolio/luna-shopper/contracts';
import type { AssistantConfig } from '../config/app-config';
import {
  attemptOf,
  attemptTimeoutMs,
  FallbackBinding,
  withAttempts,
  type FallbackOptions,
} from './fallback';
import {
  MODERATION_MAX_TOKENS,
  MODERATION_TIMEOUT_MS,
  ProviderUnavailableError,
  type ModelReply,
  type ModelRequest,
  type TextProvider,
} from './model-provider';
import {
  acceptedThinking,
  findModel,
  findProvider,
  mergeSettings,
  REGISTRY,
  rowSettings,
  type Capability,
  type ModelEntry,
  type ModelSettings,
  type ProviderEntry,
  type ProviderName,
  type Registry,
} from './registry';
import type {
  Transcriber,
  Transcription,
  TranscriptionRequest,
} from './transcriber';

/**
 * The jobs (plan 0226, section 3): what the service asks a model to do, which
 * capabilities that needs, and which chain of models may do it.
 *
 * Each job is resolved once, at boot, to the usable entries of its chain, and
 * each usable entry holds an instance built for its model. The service holds
 * one binding per job and nothing else about models, so a model that cannot
 * do a job is refused here, in a log line, and never in front of a person.
 */

export type JobName = 'turn' | 'moderation' | 'transcription';

export interface JobSpec {
  name: JobName;
  /** The provider kind the job's calls go to. */
  kind: ProviderEntry['kind'];
  needs: readonly Capability[];
  /** The env key an operator writes the chain in, or `null` when there is none. */
  env: string | null;
  /** The chain used when the operator wrote none. */
  defaultChain: string;
  /** The operator's chain, raw, from the config. Empty means the default. */
  chainOf(config: AssistantConfig): string;
  /**
   * True for a job that a minor's words reach: its provider must state
   * `termsAllowMinors` (plan 0236, section 9).
   */
  requiresMinorsTerms: boolean;
  /** Settings the job fixes, which win over every other layer. */
  fixed: Partial<ModelSettings>;
  /** The job's own deadline, or `null` for the provider's default. */
  timeoutMs: number | null;
}

export const JOBS: readonly JobSpec[] = [
  {
    // The evaluation of 2026-10-22 chose Haiku (plan 0224, section 10), and
    // with Gemini gone (plan 0236) the chain is Haiku alone.
    name: 'turn',
    kind: 'text',
    needs: ['tools'],
    env: 'ASSISTANT_MODEL',
    defaultChain: 'claude-haiku-5-5',
    chainOf: (config) => config.modelChain,
    requiresMinorsTerms: true,
    fixed: {},
    timeoutMs: null,
  },
  {
    // One word of output with thinking off (plan 0236, section 4.1), so the
    // smallest model is the right one, and a model that refuses thinking off
    // is refused here at boot rather than by a 400 after every turn.
    name: 'moderation',
    kind: 'text',
    needs: [],
    env: 'ASSISTANT_MODERATION_MODEL',
    defaultChain: 'claude-haiku-5-5',
    chainOf: (config) => config.moderationModelChain,
    requiresMinorsTerms: true,
    fixed: { effort: 'low', thinking: 'off', maxTokens: MODERATION_MAX_TOKENS },
    timeoutMs: MODERATION_TIMEOUT_MS,
  },
  {
    // The deployment's own transcriber (plan 0235). No env key: audio leaving
    // the server is what that plan ended, so no operator chain can send it to
    // a paid hearing model.
    name: 'transcription',
    kind: 'transcriber',
    needs: ['audio-in'],
    env: null,
    defaultChain: 'whisper',
    chainOf: () => '',
    requiresMinorsTerms: false,
    fixed: {},
    timeoutMs: null,
  },
];

export function jobSpec(name: JobName): JobSpec {
  const job = JOBS.find((entry) => entry.name === name);
  if (!job) {
    throw new Error(`no job is named ${name}`);
  }
  return job;
}

/** One entry of a chain as written: `[provider:]model`. */
export interface ChainEntry {
  /** The entry as the operator wrote it, trimmed, for the log. */
  raw: string;
  /** The prefix, or `null` when the entry named a row. */
  provider: string | null;
  modelId: string;
}

/**
 * A chain, split (section 3.2): comma separated, each entry trimmed, empty
 * entries dropped, and an empty chain is the default chain.
 */
export function parseChain(raw: string, defaultChain: string): ChainEntry[] {
  const split = (value: string) =>
    value
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
      .map((entry): ChainEntry => {
        const colon = entry.indexOf(':');
        return colon === -1
          ? { raw: entry, provider: null, modelId: entry }
          : {
              raw: entry,
              provider: entry.slice(0, colon).trim(),
              modelId: entry.slice(colon + 1).trim(),
            };
      });
  const entries = split(raw);
  return entries.length > 0 ? entries : split(defaultChain);
}

/**
 * One usable entry of a chain, with the instance built for it (section 3.3).
 * Plan 0227 walks these when the first fails.
 */
export interface ResolvedEntry<I = TextProvider | Transcriber> {
  /** The id as the chain named it, also for an id with no row. */
  modelId: string;
  /** The row, or `null` for a `provider:` entry with no row. */
  model: ModelEntry | null;
  provider: ProviderName;
  /** The provider's name in the legal documents, if it has one. */
  legalName: AiTextProvider | null;
  /** The merged settings of a text entry, `null` for a transcriber. */
  settings: ModelSettings | null;
  instance: I;
}

interface JobBindingBase<I> {
  readonly job: JobName;
  /** False when no entry of the chain could serve: every call answers 501. */
  readonly available: boolean;
  /** The entry that serves, the first of {@link usable}. */
  readonly entry: ResolvedEntry<I> | null;
  /** Every usable entry, in chain order. */
  readonly usable: readonly ResolvedEntry<I>[];
  /** {@link usable} after the first, which a fallback binding walks (plan 0227). */
  readonly next: readonly ResolvedEntry<I>[];
}

/** What a caller may ask of one call of a text job (plan 0227, section 2). */
export interface TextCallOptions {
  /**
   * The entry that must answer, by the `servedBy` of an earlier reply: every
   * round of a turn after its first stays on the entry that served the first
   * (section 2.2). A fallback binding then calls that entry alone and never
   * walks; the plain binding has one entry and ignores it.
   */
  pin?: { provider: string; model: string };
  /**
   * When the caller stops waiting, in epoch milliseconds (section 2.6). Each
   * attempt is given what is left as its per call timeout, and a fallback
   * binding starts no further attempt once less than
   * `ATTEMPT_FLOOR_MS` is left.
   */
  deadlineAt?: number;
}

export interface TextJobBinding extends JobBindingBase<TextProvider> {
  /** The serving instance's reply, with `servedBy` set. */
  generate(
    request: ModelRequest,
    options?: TextCallOptions
  ): Promise<ModelReply>;
}

export interface TranscriptionJobBinding extends JobBindingBase<Transcriber> {
  transcribe(request: TranscriptionRequest): Promise<Transcription>;
}

export interface ModelJobs {
  turn: TextJobBinding;
  moderation: TextJobBinding;
  transcription: TranscriptionJobBinding;
}

/** The injection token, so nothing above this layer names a provider. */
export const MODEL_JOBS = Symbol('MODEL_JOBS');

function unavailable(job: JobName): ProviderUnavailableError {
  return new ProviderUnavailableError(`no model can serve the ${job} job`);
}

/**
 * A text binding over resolved entries. Exported so `fake-jobs.ts` builds the
 * same object the boot does, `servedBy` included.
 */
export function textBinding(
  job: JobName,
  usable: readonly ResolvedEntry<TextProvider>[]
): TextJobBinding {
  const entry = usable[0] ?? null;
  return {
    job,
    available: entry !== null,
    entry,
    usable,
    next: usable.slice(1),
    // `pin` is ignored: with one entry, every round is on it already.
    async generate(request, options = {}) {
      if (!entry) {
        throw unavailable(job);
      }
      let reply: ModelReply;
      try {
        // The same budget a fallback binding gives its first attempt (plan
        // 0227, section 2.6). The one entry is always called, as before.
        reply = await (options.deadlineAt === undefined
          ? entry.instance.generate(request)
          : entry.instance.generate(request, {
              timeoutMs: attemptTimeoutMs(options.deadlineAt, Date.now()),
            }));
      } catch (error) {
        // The same list a fallback binding throws (plan 0227, section 3), so
        // the service charges a failed call one way whichever binding it has.
        throw withAttempts(error, [attemptOf(entry, error)]);
      }
      return {
        ...reply,
        servedBy: { provider: entry.provider, model: entry.modelId },
      };
    },
  };
}

/** A transcription binding over resolved entries, exported for the same reason. */
export function transcriptionBinding(
  job: JobName,
  usable: readonly ResolvedEntry<Transcriber>[]
): TranscriptionJobBinding {
  const entry = usable[0] ?? null;
  return {
    job,
    available: entry !== null,
    entry,
    usable,
    next: usable.slice(1),
    transcribe(request) {
      return entry
        ? entry.instance.transcribe(request)
        : Promise.reject(unavailable(job));
    },
  };
}

export interface ResolvedJob {
  usable: ResolvedEntry[];
  skipped: { entry: string; reason: string }[];
}

/**
 * One job's chain, resolved (section 3.3). An entry is usable when its
 * provider exists and is configured, its capabilities hold every one the job
 * needs, its provider's kind is the job's, the provider's terms allow minors
 * where the job requires it, and the row accepts the merged thinking. Every
 * other entry is skipped with its reason.
 *
 * Exported for its spec, which resolves job specs and rows of its own.
 */
export function resolveJob(
  job: JobSpec,
  config: AssistantConfig,
  registry: Registry = REGISTRY
): ResolvedJob {
  const resolved: ResolvedJob = { usable: [], skipped: [] };

  for (const named of parseChain(job.chainOf(config), job.defaultChain)) {
    const outcome = resolveEntry(job, named, config, registry);
    if (typeof outcome === 'string') {
      resolved.skipped.push({ entry: named.raw, reason: outcome });
    } else if (
      // Compared after resolution, so `claude:claude-haiku-5-5` and
      // `claude-haiku-5-5` are one entry.
      resolved.usable.some(
        (earlier) =>
          earlier.provider === outcome.provider &&
          earlier.modelId === outcome.modelId
      )
    ) {
      resolved.skipped.push({ entry: named.raw, reason: 'named twice' });
    } else {
      resolved.usable.push(outcome);
    }
  }
  return resolved;
}

/** The entry, usable, or the reason it is not. */
function resolveEntry(
  job: JobSpec,
  named: ChainEntry,
  config: AssistantConfig,
  registry: Registry
): ResolvedEntry | string {
  let provider: ProviderEntry | null;
  let model: ModelEntry | null;

  if (named.provider === null) {
    model = findModel(named.modelId, registry);
    if (!model) {
      // The prefix form runs an id with no row on its provider's defaults, so
      // the hint names each provider that could do this job.
      const hint = registry.providers
        .filter((entry) => entry.kind === job.kind)
        .map((entry) => `${entry.name}:${named.modelId}`)
        .join(' or ');
      return hint
        ? `unknown model, write ${hint} to run it on provider defaults`
        : 'unknown model';
    }
    provider = findProvider(model.provider, registry);
    if (!provider) {
      return 'unknown provider';
    }
  } else {
    if (named.provider === '') {
      return 'no provider before the colon';
    }
    if (named.modelId === '') {
      return 'no model id after the colon';
    }
    provider = findProvider(named.provider, registry);
    if (!provider) {
      return 'unknown provider';
    }
    const row = findModel(named.modelId, registry);
    model = row && row.provider === provider.name ? row : null;
  }

  const capabilities = model
    ? model.capabilities
    : provider.assumedCapabilities;
  const missing = job.needs.find((need) => !capabilities.includes(need));
  if (missing) {
    return `lacks ${missing}`;
  }
  if (provider.kind !== job.kind) {
    return `${provider.name} is not a ${job.kind} provider`;
  }
  if (job.requiresMinorsTerms && !provider.termsAllowMinors) {
    return `${provider.name}'s terms are not known to allow a service that minors use`;
  }
  if (!provider.configured(config)) {
    return provider.unconfiguredReason;
  }

  const base = {
    modelId: named.modelId,
    model,
    provider: provider.name as ProviderName,
    legalName: provider.legalName,
  };

  if (provider.kind === 'transcriber') {
    return {
      ...base,
      settings: null,
      instance: provider.create(provider.options(config)),
    };
  }

  const settings = mergeSettings(
    provider.defaults,
    rowSettings(model),
    provider.overrides(config),
    job.fixed
  );
  const accepted = acceptedThinking(model);
  if (accepted && !accepted.includes(settings.thinking)) {
    return `thinking ${settings.thinking} is not accepted by ${named.modelId}`;
  }

  const connection = provider.connection(config);
  return {
    ...base,
    settings,
    instance: provider.create({
      ...connection,
      timeoutMs: job.timeoutMs ?? connection.timeoutMs,
      model: named.modelId,
      settings,
    }),
  };
}

function label(entry: ResolvedEntry): string {
  return `${entry.modelId} (${entry.provider})`;
}

/**
 * Every job, resolved once at boot (section 3.3). The instances are built here
 * and held by the bindings, so nothing is read again per call.
 *
 * Logs one warning per skipped entry and one line per job: the entry that
 * serves and the ones after it, or that the job is unavailable. An unavailable
 * job is a supported deployment (plan 0026): the pod boots and the route
 * answers 501.
 */
export interface ResolveJobsOptions {
  /**
   * Whether a fallback binding probes each of its entries once at boot (plan
   * 0227, section 2.4). True by default, which is what the module wants; a spec
   * that resolves real provider rows turns it off, because a probe is a call.
   */
  probeAtBoot?: boolean;
  /** The clock and the timer of every fallback binding, for a spec. */
  fallback?: FallbackOptions;
}

/**
 * A text job's binding (plan 0227, section 2.2): a fallback binding over a
 * chain of two or more usable entries, and the plain binding otherwise, which
 * has nowhere to fall back to and so needs no breaker and no probe.
 */
function textJobBinding(
  job: JobName,
  usable: readonly ResolvedEntry<TextProvider>[],
  logger: { log(message: string): void },
  options: ResolveJobsOptions
): TextJobBinding {
  if (usable.length < 2) {
    return textBinding(job, usable);
  }
  const binding = new FallbackBinding(job, usable, logger, options.fallback);
  if (options.probeAtBoot !== false) {
    // In the background: the boot does not wait for a provider (section 2.4).
    void binding.start();
  }
  return binding;
}

export function resolveJobs(
  config: AssistantConfig,
  logger: { log(message: string): void; warn(message: string): void },
  registry: Registry = REGISTRY,
  options: ResolveJobsOptions = {}
): ModelJobs {
  const resolve = (name: JobName): ResolvedEntry[] => {
    const job = jobSpec(name);
    const { usable, skipped } = resolveJob(job, config, registry);
    for (const { entry, reason } of skipped) {
      logger.warn(`${name}: skipped ${entry}, ${reason}`);
    }
    if (usable.length === 0) {
      logger.log(
        `${name}: unavailable, no usable entry in ${parseChain(
          job.chainOf(config),
          job.defaultChain
        )
          .map((entry) => entry.raw)
          .join(', ')}`
      );
    } else {
      const [first, ...next] = usable;
      logger.log(
        `${name}: ${label(first)}` +
          (next.length > 0 ? `, then ${next.map(label).join(', ')}` : '')
      );
    }
    return usable;
  };

  // The kind check in resolveEntry makes each instance the kind its job calls.
  // The moderation job falls back like the turn job, and when every entry is
  // open or failed it throws, which the service answers by failing closed:
  // nothing here answers a moderation request without a model. Transcription
  // has one entry by construction (plan 0235) and stays a plain binding.
  return {
    turn: textJobBinding(
      'turn',
      resolve('turn') as ResolvedEntry<TextProvider>[],
      logger,
      options
    ),
    moderation: textJobBinding(
      'moderation',
      resolve('moderation') as ResolvedEntry<TextProvider>[],
      logger,
      options
    ),
    transcription: transcriptionBinding(
      'transcription',
      resolve('transcription') as ResolvedEntry<Transcriber>[]
    ),
  };
}
