import { AiTextProvider } from '@portfolio/luna-shopper/contracts';
import type { AssistantConfig } from '../config/app-config';
import { CLAUDE_MAX_TOKENS, ClaudeProvider } from './claude.provider';
import type { TextProvider } from './model-provider';
import type { Transcriber, TranscriberInstanceOptions } from './transcriber';
import { WhisperTranscriber } from './whisper.transcriber';

/**
 * The registry of providers and models (plan 0226, section 2).
 *
 * A **provider** is a wire adapter and the facts about it: whether this
 * deployment configured it, what its terms allow, what it is called in the
 * legal documents, and how an instance is built from the config. A **model**
 * is one row: its capabilities, the settings it needs on top of its provider's
 * defaults, and its prices. Adding a provider is one adapter class and one row
 * in {@link PROVIDERS}; adding a model is one row in {@link MODELS}. Nothing
 * outside this file and `jobs.ts` names a provider, so nothing else changes.
 */

/**
 * What a model can do, as far as a job asks (plan 0226, section 2.1).
 *
 * Exactly the members a job reads today. The plan that adds a job with a new
 * need adds its member here, because a member nobody checks is a promise
 * nobody tests.
 */
export type Capability = 'tools' | 'audio-in';

/** How hard a text model works before it answers. */
export type Effort = 'low' | 'medium' | 'high';

/**
 * Whether a text model thinks before it answers. `off` cost the evaluation
 * twelve points of pass rate (plan 0224, section 10), and only the moderation
 * job, which writes one word, runs it.
 */
export type Thinking = 'adaptive' | 'off';

/**
 * The settings of one text instance, in a vocabulary of our own rather than a
 * vendor's: each adapter maps them to its wire. A provider row holds a full
 * set as its defaults, and every later layer may override some (section 2.3).
 */
export interface ModelSettings {
  effort: Effort;
  thinking: Thinking;
  maxTokens: number;
}

/** What a text provider instance is built from (plan 0226, section 2.2). */
export interface TextInstanceOptions {
  apiKey: string;
  baseUrl: string;
  /** The id sent on the wire, also for an id with no row. */
  model: string;
  timeoutMs: number;
  /** Already merged by {@link mergeSettings}. */
  settings: ModelSettings;
}

interface ProviderEntryBase<N extends string> {
  name: N;
  /**
   * What a model with no row is assumed to do when the chain names it with this
   * provider's prefix (`claude:claude-haiku-6`), so a model released tomorrow
   * can be tried with an env edit and a restart (section 3.2).
   */
  assumedCapabilities: readonly Capability[];
  /** Whether this deployment can reach the provider at all. */
  configured(config: AssistantConfig): boolean;
  /** The reason a chain entry is skipped when {@link configured} is false. */
  unconfiguredReason: string;
  /**
   * The day the provider's terms were checked to allow a service that minors
   * use, or `null` when nobody checked (plan 0236, section 9). A job that a
   * minor's words reach refuses a provider with `null` here.
   */
  termsAllowMinors: { checkedOn: string } | null;
  /** The name the privacy policy uses for it (plan 0231, section 3), if any. */
  legalName: AiTextProvider | null;
}

export interface TextProviderEntry<
  N extends string = string,
> extends ProviderEntryBase<N> {
  kind: 'text';
  /** The first layer of {@link mergeSettings}: a full set. */
  defaults: ModelSettings;
  /** The operator's overrides of every row of this provider, from the config. */
  overrides(config: AssistantConfig): Partial<ModelSettings>;
  /** The key, the base url and the default deadline, from the config. */
  connection(
    config: AssistantConfig
  ): Pick<TextInstanceOptions, 'apiKey' | 'baseUrl' | 'timeoutMs'>;
  create(options: TextInstanceOptions): TextProvider;
}

export interface TranscriberProviderEntry<
  N extends string = string,
> extends ProviderEntryBase<N> {
  kind: 'transcriber';
  options(config: AssistantConfig): TranscriberInstanceOptions;
  create(options: TranscriberInstanceOptions): Transcriber;
}

export type ProviderEntry = TextProviderEntry | TranscriberProviderEntry;

/** Claude over the Messages API (plan 0224), the one text provider today. */
const CLAUDE = {
  name: 'claude' as const,
  kind: 'text' as const,
  assumedCapabilities: ['tools'],
  configured: (config) => config.anthropicApiKey.length > 0,
  unconfiguredReason: 'no key',
  // Checked on the day plan 0236 was written: Anthropic's terms allow a
  // service that minors use under the safeguards that plan builds.
  termsAllowMinors: { checkedOn: '2026-10-27' },
  legalName: AiTextProvider.ANTHROPIC,
  // The evaluation of 2026-10-22 chose effort low with adaptive thinking
  // (plan 0224, section 10): effort medium scored the same and was slower.
  defaults: {
    effort: 'low',
    thinking: 'adaptive',
    maxTokens: CLAUDE_MAX_TOKENS,
  },
  // `ASSISTANT_CLAUDE_EFFORT` and `ASSISTANT_CLAUDE_THINKING`, when not empty,
  // override every Claude row (section 2.3). A job's fixed settings still win.
  overrides: (config) => ({
    ...(config.claudeEffort ? { effort: config.claudeEffort } : {}),
    ...(config.claudeThinking ? { thinking: config.claudeThinking } : {}),
  }),
  connection: (config) => ({
    apiKey: config.anthropicApiKey,
    baseUrl: config.anthropicBaseUrl,
    timeoutMs: config.providerTimeoutMs,
  }),
  create: (options) => new ClaudeProvider(options),
} satisfies TextProviderEntry<'claude'>;

/**
 * The deployment's own Whisper server (plan 0235). Our own pod, so there are
 * no terms to check and no legal name: no job that needs either binds to it,
 * and no recording leaves the cluster.
 */
const WHISPER = {
  name: 'whisper' as const,
  kind: 'transcriber' as const,
  assumedCapabilities: ['audio-in'],
  configured: (config) => config.transcriberUrl.length > 0,
  unconfiguredReason: 'no TRANSCRIBER_URL',
  termsAllowMinors: null,
  legalName: null,
  options: (config) => ({
    baseUrl: config.transcriberUrl,
    turnTimeoutMs: config.transcriberTurnTimeoutMs,
    commentTimeoutMs: config.transcriberCommentTimeoutMs,
  }),
  create: (options) => new WhisperTranscriber(options),
} satisfies TranscriberProviderEntry<'whisper'>;

export const PROVIDERS = [CLAUDE, WHISPER] as const;

export type ProviderName = (typeof PROVIDERS)[number]['name'];

/**
 * What a model costs, per million tokens, in integer micro dollars (plan 0234,
 * section 2.2): the vendor's dollar price with six zeros, so no amount of money
 * is ever a float. `prices.ts` reads these and holds the formula.
 */
export interface ModelPrices {
  inputMicroUsdPerMTok: number;
  outputMicroUsdPerMTok: number;
  cacheReadMicroUsdPerMTok: number;
  /** The day the row was read from the vendor's price list. */
  asOf: string;
}

interface ModelEntryBase {
  id: string;
  capabilities: readonly Capability[];
  prices: ModelPrices;
  /**
   * Lines appended to the system prompt for this model only (section 2.3).
   * Empty on every row: each failure that looked model specific was better
   * fixed in the shared prompt (plan 0225), so a row gains a line only with a
   * harness result in the PR that adds it.
   */
  promptLines: readonly string[];
}

export interface ClaudeModelEntry extends ModelEntryBase {
  provider: 'claude';
  /** This model's own settings on top of the provider's defaults. */
  settings: Partial<ModelSettings>;
  /**
   * What the model takes, so a pairing it refuses with a 400 is refused at
   * boot with a sentence that names the row instead (section 2.3).
   */
  accepts: { thinking: readonly Thinking[] };
}

export interface WhisperModelEntry extends ModelEntryBase {
  provider: 'whisper';
}

/** One row per model, a union on `provider` so a knob cannot land on the wrong row. */
export type ModelEntry = ClaudeModelEntry | WhisperModelEntry;

/**
 * The Claude rows read their prices from the vendor's list on 2026-10-29 (plan
 * 0234, section 2.2). Sonnet 5.5 and Fable 5.2 were read again on 2026-12-04:
 * Sonnet reads its cache at $0.10, and Fable 5.2 replaced Fable 5.1, so each
 * of those two rows carries its own date. Opus 5.5 and Fable 5.2 are here
 * although no cluster runs them, so that an operator who names one is priced
 * at its own row and not at a cheaper one.
 *
 * `accepts.thinking` was measured for Haiku and Sonnet only (plan 0224, section
 * 10): Haiku takes thinking disabled, Sonnet answers it with a 400. Opus and
 * Fable were not measured and are written as Sonnet is, because refusing a
 * pairing at boot is cheaper than learning it from a 400 on a person's turn.
 */
const CLAUDE_ROW_SETTINGS: Partial<ModelSettings> = {
  effort: 'low',
  thinking: 'adaptive',
  maxTokens: 4096,
};

export const MODELS: readonly ModelEntry[] = [
  {
    id: 'claude-haiku-5-5',
    provider: 'claude',
    capabilities: ['tools'],
    settings: CLAUDE_ROW_SETTINGS,
    accepts: { thinking: ['adaptive', 'off'] },
    prices: {
      inputMicroUsdPerMTok: 100_000,
      outputMicroUsdPerMTok: 500_000,
      cacheReadMicroUsdPerMTok: 10_000,
      asOf: '2026-10-29',
    },
    promptLines: [],
  },
  {
    id: 'claude-sonnet-5-5',
    provider: 'claude',
    capabilities: ['tools'],
    settings: CLAUDE_ROW_SETTINGS,
    accepts: { thinking: ['adaptive'] },
    prices: {
      inputMicroUsdPerMTok: 2_000_000,
      outputMicroUsdPerMTok: 10_000_000,
      cacheReadMicroUsdPerMTok: 100_000,
      asOf: '2026-12-04',
    },
    promptLines: [],
  },
  {
    id: 'claude-opus-5-5',
    provider: 'claude',
    capabilities: ['tools'],
    settings: CLAUDE_ROW_SETTINGS,
    accepts: { thinking: ['adaptive'] },
    prices: {
      inputMicroUsdPerMTok: 4_000_000,
      outputMicroUsdPerMTok: 20_000_000,
      cacheReadMicroUsdPerMTok: 200_000,
      asOf: '2026-10-29',
    },
    promptLines: [],
  },
  {
    id: 'claude-fable-5-2',
    provider: 'claude',
    capabilities: ['tools'],
    settings: CLAUDE_ROW_SETTINGS,
    accepts: { thinking: ['adaptive'] },
    prices: {
      inputMicroUsdPerMTok: 8_000_000,
      outputMicroUsdPerMTok: 40_000_000,
      cacheReadMicroUsdPerMTok: 200_000,
      asOf: '2026-12-04',
    },
    promptLines: [],
  },
  {
    // Our own server: a transcription costs nothing but the pod (plan 0235,
    // section 13), so its prices are zero and it never becomes the dearest row.
    id: 'whisper',
    provider: 'whisper',
    capabilities: ['audio-in'],
    prices: {
      inputMicroUsdPerMTok: 0,
      outputMicroUsdPerMTok: 0,
      cacheReadMicroUsdPerMTok: 0,
      asOf: '2026-12-04',
    },
    promptLines: [],
  },
];

/** The two tables together, so a spec can resolve against rows of its own. */
export interface Registry {
  providers: readonly ProviderEntry[];
  models: readonly ModelEntry[];
}

export const REGISTRY: Registry = { providers: PROVIDERS, models: MODELS };

export function findProvider(
  name: string,
  registry: Registry = REGISTRY
): ProviderEntry | null {
  return registry.providers.find((entry) => entry.name === name) ?? null;
}

export function findModel(
  id: string,
  registry: Registry = REGISTRY
): ModelEntry | null {
  return registry.models.find((row) => row.id === id) ?? null;
}

/** A row's own settings, or none for a row whose provider has no settings. */
export function rowSettings(row: ModelEntry | null): Partial<ModelSettings> {
  return row && 'settings' in row ? row.settings : {};
}

/** The thinking modes a row accepts, or `null` when the row states none. */
export function acceptedThinking(
  row: ModelEntry | null
): readonly Thinking[] | null {
  return row && 'accepts' in row ? row.accepts.thinking : null;
}

/**
 * The one place the order of the settings is written (plan 0226, section
 * 2.3): the provider's defaults, then the model row, then the operator's
 * override, then the job's fixed settings. The job comes last because a job's
 * settings are what the job is: a moderation check that thought at length
 * would not be a one word check any more.
 */
export function mergeSettings(
  providerDefaults: ModelSettings,
  row: Partial<ModelSettings>,
  operator: Partial<ModelSettings>,
  job: Partial<ModelSettings>
): ModelSettings {
  const merged: ModelSettings = { ...providerDefaults };
  for (const layer of [row, operator, job]) {
    for (const key of Object.keys(layer) as (keyof ModelSettings)[]) {
      if (layer[key] !== undefined) {
        Object.assign(merged, { [key]: layer[key] });
      }
    }
  }
  return merged;
}
