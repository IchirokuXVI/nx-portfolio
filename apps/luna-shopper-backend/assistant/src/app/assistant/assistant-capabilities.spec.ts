import type { ConfigService } from '@nestjs/config';
import { AiTextProvider } from '@portfolio/luna-shopper/contracts';
import { DEFAULT_ALLOWANCE, type AssistantConfig } from '../config/app-config';
import { ClaudeProvider } from '../provider/claude.provider';
import { resolveJobs } from '../provider/jobs';
import { WhisperTranscriber } from '../provider/whisper.transcriber';
import { AssistantService } from './assistant.service';

/**
 * What the assistant says it can do (plan 0231, section 3), with and without
 * its key and with and without a transcriber (plan 0235). The jobs come from
 * `resolveJobs`, as the module builds them (plan 0226, section 4), so the
 * answer is computed from the same bindings that decide the 501s.
 */

const BASE: AssistantConfig = {
  port: 3006,
  natsUrl: 'nats://unused',
  logLevel: 'silent',
  gatewayInternalUrl: 'http://gateway.invalid',
  anthropicApiKey: '',
  anthropicBaseUrl: 'http://provider.invalid',
  claudeEffort: null,
  claudeThinking: null,
  modelChain: '',
  moderation: true,
  moderationModelChain: '',
  emergencyNumber: '112',
  logTurnText: true,
  enabled: true,
  transcriberUrl: '',
  transcriberTurnTimeoutMs: 45000,
  transcriberCommentTimeoutMs: 110000,
  audioMaxBytes: 2 * 1024 * 1024,
  audioMimeTypes: ['audio/webm'],
  maxTurns: 20,
  maxChars: 8000,
  maxToolCalls: 6,
  turnsPerMinute: 8,
  concurrency: 2,
  retryAfterFallbackSeconds: 30,
  providerTimeoutMs: 30000,
  turnTimeoutMs: 60000,
  allowance: DEFAULT_ALLOWANCE,
};

const TRANSCRIBER = 'http://luna-shopper-backend-transcriber:3007';

const SILENT = { log: () => undefined, warn: () => undefined };

/** The jobs, resolved exactly as the module's factory resolves them. */
function jobsOf(overrides: Partial<AssistantConfig>) {
  return resolveJobs({ ...BASE, ...overrides }, SILENT);
}

function capabilitiesOf(overrides: Partial<AssistantConfig>) {
  const config = { ...BASE, ...overrides };
  return new AssistantService(
    { getOrThrow: () => config } as unknown as ConfigService,
    resolveJobs(config, SILENT),
    {} as never,
    {} as never,
    {} as never
  ).capabilities();
}

describe('resolveJobs, as the module wires it (plan 0226, section 4)', () => {
  it('answers every turn with Claude whenever its key is set', () => {
    for (const overrides of [
      { anthropicApiKey: 'a' },
      { anthropicApiKey: 'a', transcriberUrl: TRANSCRIBER },
    ]) {
      const { turn, moderation } = jobsOf(overrides);
      expect(turn.entry?.instance).toBeInstanceOf(ClaudeProvider);
      expect(moderation.entry?.instance).toBeInstanceOf(ClaudeProvider);
    }
  });

  it('hears with nothing when no transcriber runs', () => {
    expect(jobsOf({ anthropicApiKey: 'a' }).transcription.available).toBe(
      false
    );
  });

  it('hears with the transcriber when one runs', () => {
    expect(
      jobsOf({ transcriberUrl: TRANSCRIBER }).transcription.entry?.instance
    ).toBeInstanceOf(WhisperTranscriber);
  });
});

describe('AssistantService.capabilities (plan 0231, section 3)', () => {
  it('with its key and a transcriber answers with Anthropic and hears', () => {
    expect(
      capabilitiesOf({ anthropicApiKey: 'a', transcriberUrl: TRANSCRIBER })
    ).toEqual({
      answers: true,
      hears: true,
      textProvider: AiTextProvider.ANTHROPIC,
    });
  });

  it('with its key and no transcriber answers and does not hear', () => {
    // A key alone never turns the microphone on (plan 0235).
    expect(capabilitiesOf({ anthropicApiKey: 'a' })).toEqual({
      answers: true,
      hears: false,
      textProvider: AiTextProvider.ANTHROPIC,
    });
  });

  it('switched off answers nothing and still hears, for voice comments', () => {
    expect(
      capabilitiesOf({
        enabled: false,
        anthropicApiKey: 'a',
        transcriberUrl: TRANSCRIBER,
      })
    ).toEqual({ answers: false, hears: true, textProvider: null });
  });

  it('without its key does neither, whatever hears, as its 501s say', () => {
    expect(capabilitiesOf({ transcriberUrl: TRANSCRIBER })).toEqual({
      answers: false,
      hears: false,
      textProvider: null,
    });
  });
});
