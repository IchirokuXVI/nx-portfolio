import { AiTextProvider } from '@portfolio/luna-shopper/contracts';
import { DEFAULT_ALLOWANCE, type AssistantConfig } from '../config/app-config';
import { JOBS, parseChain } from './jobs';
import {
  findModel,
  findProvider,
  mergeSettings,
  MODELS,
  PROVIDERS,
  type ModelSettings,
} from './registry';

/** The invariants of the registry (plan 0226, section 2.4). */

const CONFIG = {
  anthropicApiKey: '',
  transcriberUrl: '',
  allowance: DEFAULT_ALLOWANCE,
} as unknown as AssistantConfig;

describe('the model rows', () => {
  it('have unique ids, a provider that exists and at least one capability', () => {
    const ids = MODELS.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of MODELS) {
      expect(findProvider(row.provider)).not.toBeNull();
      expect(row.capabilities.length).toBeGreaterThan(0);
    }
  });

  it('have dated integer prices and no prompt lines yet', () => {
    for (const row of MODELS) {
      expect(row.prices.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      for (const price of [
        row.prices.inputMicroUsdPerMTok,
        row.prices.outputMicroUsdPerMTok,
        row.prices.cacheReadMicroUsdPerMTok,
      ]) {
        expect(Number.isSafeInteger(price)).toBe(true);
        expect(price).toBeGreaterThanOrEqual(0);
      }
      expect(row.promptLines).toEqual([]);
    }
  });

  it('name no Gemini model (plan 0236)', () => {
    expect(MODELS.map((row) => row.id).join(' ')).not.toMatch(/gemini/i);
    expect(PROVIDERS.map((entry) => entry.name)).toEqual(['claude', 'whisper']);
  });

  it('let Haiku alone run thinking off, which the moderation job needs', () => {
    expect(findModel('claude-haiku-5-5')).toMatchObject({
      accepts: { thinking: ['adaptive', 'off'] },
    });
    for (const id of [
      'claude-sonnet-5-5',
      'claude-opus-5-5',
      'claude-fable-5-2',
    ]) {
      expect(findModel(id)).toMatchObject({
        accepts: { thinking: ['adaptive'] },
      });
    }
  });
});

describe('the provider rows', () => {
  it('say configured from the key and from TRANSCRIBER_URL', () => {
    const claude = findProvider('claude');
    const whisper = findProvider('whisper');

    expect(claude?.configured(CONFIG)).toBe(false);
    expect(claude?.configured({ ...CONFIG, anthropicApiKey: 'k' })).toBe(true);
    expect(whisper?.configured(CONFIG)).toBe(false);
    expect(
      whisper?.configured({ ...CONFIG, transcriberUrl: 'http://t.invalid' })
    ).toBe(true);
  });

  it('state the terms and the legal name the capabilities answer with', () => {
    expect(findProvider('claude')).toMatchObject({
      termsAllowMinors: { checkedOn: '2026-10-27' },
      legalName: AiTextProvider.ANTHROPIC,
    });
    expect(findProvider('whisper')).toMatchObject({
      termsAllowMinors: null,
      legalName: null,
    });
  });
});

describe('the default chains', () => {
  it('name rows that exist, can do the job, and sit on a provider the job allows', () => {
    for (const job of JOBS) {
      for (const entry of parseChain('', job.defaultChain)) {
        const row = findModel(entry.modelId);
        expect(row).not.toBeNull();
        const provider = findProvider(row?.provider ?? '');
        expect(provider?.kind).toBe(job.kind);
        for (const need of job.needs) {
          expect(row?.capabilities).toContain(need);
        }
        if (job.requiresMinorsTerms) {
          expect(provider?.termsAllowMinors).not.toBeNull();
        }
      }
    }
  });
});

describe('mergeSettings', () => {
  const DEFAULTS: ModelSettings = {
    effort: 'low',
    thinking: 'adaptive',
    maxTokens: 4096,
  };

  it('layers provider, row, operator and job, in that order', () => {
    expect(
      mergeSettings(
        DEFAULTS,
        { maxTokens: 2048, effort: 'medium' },
        { effort: 'high', thinking: 'off' },
        { maxTokens: 16 }
      )
    ).toEqual({ effort: 'high', thinking: 'off', maxTokens: 16 });
  });

  it('lets the job win over the operator', () => {
    expect(
      mergeSettings(
        DEFAULTS,
        {},
        { effort: 'high', thinking: 'adaptive' },
        { effort: 'low', thinking: 'off' }
      )
    ).toEqual({ effort: 'low', thinking: 'off', maxTokens: 4096 });
  });

  it('ignores a key a layer leaves undefined', () => {
    expect(mergeSettings(DEFAULTS, { effort: undefined }, {}, {})).toEqual(
      DEFAULTS
    );
  });
});
