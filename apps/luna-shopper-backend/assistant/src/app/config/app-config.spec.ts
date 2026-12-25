import {
  assistantConfiguration,
  assistantValidationSchema,
  DEFAULT_ALLOWANCE,
  DEFAULT_EMERGENCY_NUMBER,
  resolveAllowance,
} from './app-config';

/**
 * The empty values the chart and the slot script write, the chains of plan
 * 0226 section 3 read raw, and the stale keys plans 0226 and 0236 leave behind.
 */

describe('assistantValidationSchema', () => {
  const BASE = { NATS_URL: 'nats://x', GATEWAY_INTERNAL_URL: 'http://g' };

  it('accepts the empty values the chart and the slot script write', () => {
    const { error } = assistantValidationSchema.validate(
      {
        ...BASE,
        ANTHROPIC_API_KEY: '',
        ANTHROPIC_BASE_URL: '',
        ASSISTANT_CLAUDE_EFFORT: '',
        ASSISTANT_CLAUDE_THINKING: '',
        ASSISTANT_MODEL: '',
        ASSISTANT_MODERATION: '',
        ASSISTANT_MODERATION_MODEL: '',
        ASSISTANT_EMERGENCY_NUMBER: '',
        TRANSCRIBER_URL: '',
      },
      { allowUnknown: true }
    );

    expect(error).toBeUndefined();
  });

  it('defaults to no transcriber, and to the timeouts of plan 0235', () => {
    const { value } = assistantValidationSchema.validate(BASE, {
      allowUnknown: true,
    });

    expect(value.TRANSCRIBER_URL).toBe('');
    expect(value.TRANSCRIBER_TURN_TIMEOUT_MS).toBe(45000);
    expect(value.TRANSCRIBER_COMMENT_TIMEOUT_MS).toBe(110000);
  });

  it('defaults to no turn text in the logs, and refuses a word that is not a boolean', () => {
    const { value } = assistantValidationSchema.validate(BASE, {
      allowUnknown: true,
    });
    expect(value.ASSISTANT_LOG_TURN_TEXT).toBe(false);

    const { error } = assistantValidationSchema.validate(
      { ...BASE, ASSISTANT_LOG_TURN_TEXT: 'sometimes' },
      { allowUnknown: true }
    );
    expect(error).toBeDefined();
  });

  it('fills no Claude override in, and defaults moderation on', () => {
    // An absent effort or thinking is no override, so the model rows decide
    // (plan 0226, section 2.3). A default here would override every row.
    const { value } = assistantValidationSchema.validate(BASE, {
      allowUnknown: true,
    });
    expect(value.ASSISTANT_CLAUDE_EFFORT).toBeUndefined();
    expect(value.ASSISTANT_CLAUDE_THINKING).toBeUndefined();
    expect(value.ASSISTANT_MODERATION).toBe('on');

    expect(
      assistantValidationSchema.validate(
        { ...BASE, ASSISTANT_CLAUDE_THINKING: 'sometimes' },
        { allowUnknown: true }
      ).error
    ).toBeDefined();

    const { error } = assistantValidationSchema.validate(
      { ...BASE, ASSISTANT_MODERATION: 'maybe' },
      { allowUnknown: true }
    );
    expect(error).toBeDefined();
  });

  it('still validates an environment that carries the keys plans 0226 and 0236 removed', () => {
    // A slot `.env` written before plan 0236 keeps them, and a cluster Secret
    // keeps its key until the next provisioning run (section 6.2). The module
    // validates with `allowUnknown: true`, as here.
    const { error } = assistantValidationSchema.validate(
      {
        ...BASE,
        GEMINI_API_KEY: 'x',
        GEMINI_BASE_URL: 'http://stale.invalid',
        ASSISTANT_PROVIDER: 'gemini',
        ASSISTANT_TRANSCRIPTION_MODEL: 'gemini-3.5-flash-lite',
      },
      { allowUnknown: true, abortEarly: false }
    );

    expect(error).toBeUndefined();
  });
});

describe('assistantConfiguration', () => {
  const saved = { ...process.env };

  afterEach(() => {
    process.env = { ...saved };
  });

  it('reads no stale key, and leaves an empty chain and an empty override empty', () => {
    process.env = {
      ...saved,
      NATS_URL: 'nats://x',
      GATEWAY_INTERNAL_URL: 'http://g',
      GEMINI_API_KEY: 'x',
      ASSISTANT_PROVIDER: 'gemini',
      ASSISTANT_TRANSCRIPTION_MODEL: 'gemini-3.5-flash-lite',
      ASSISTANT_MODEL: '',
      ASSISTANT_MODERATION: '',
      ASSISTANT_MODERATION_MODEL: '',
      ASSISTANT_EMERGENCY_NUMBER: '',
      ASSISTANT_CLAUDE_EFFORT: '',
      ASSISTANT_CLAUDE_THINKING: ' ',
    };

    const config = assistantConfiguration();

    // Empty is the job's default chain, which `resolveJobs` fills in (plan
    // 0226, section 3.2), so the config carries the raw value.
    expect(config.modelChain).toBe('');
    expect(config.moderationModelChain).toBe('');
    expect(config.claudeEffort).toBeNull();
    expect(config.claudeThinking).toBeNull();
    expect(config.moderation).toBe(true);
    expect(config.emergencyNumber).toBe(DEFAULT_EMERGENCY_NUMBER);
    expect(Object.keys(config).join(' ')).not.toMatch(
      /gemini|transcriptionModel/i
    );
    expect(config).not.toHaveProperty('provider');
  });

  it('carries a chain trimmed and unparsed, and an override as written', () => {
    process.env = {
      ...saved,
      NATS_URL: 'nats://x',
      GATEWAY_INTERNAL_URL: 'http://g',
      ASSISTANT_MODEL: ' claude-sonnet-5-5, claude-haiku-5-5 ',
      ASSISTANT_MODERATION_MODEL: 'claude:claude-haiku-6',
      ASSISTANT_CLAUDE_EFFORT: 'medium',
      ASSISTANT_CLAUDE_THINKING: 'off',
    };

    const config = assistantConfiguration();

    expect(config.modelChain).toBe('claude-sonnet-5-5, claude-haiku-5-5');
    expect(config.moderationModelChain).toBe('claude:claude-haiku-6');
    expect(config.claudeEffort).toBe('medium');
    expect(config.claudeThinking).toBe('off');
  });

  it('logs no turn text unless ASSISTANT_LOG_TURN_TEXT is true (k8s plan 0018, D3)', () => {
    const base = {
      ...saved,
      NATS_URL: 'nats://x',
      GATEWAY_INTERNAL_URL: 'http://g',
    };

    process.env = { ...base };
    expect(assistantConfiguration().logTurnText).toBe(false);
    process.env = { ...base, ASSISTANT_LOG_TURN_TEXT: 'false' };
    expect(assistantConfiguration().logTurnText).toBe(false);
    process.env = { ...base, ASSISTANT_LOG_TURN_TEXT: 'true' };
    expect(assistantConfiguration().logTurnText).toBe(true);
  });

  it('offers the assistant unless ASSISTANT_ENABLED is false', () => {
    const base = {
      ...saved,
      NATS_URL: 'nats://x',
      GATEWAY_INTERNAL_URL: 'http://g',
    };

    process.env = { ...base };
    expect(assistantConfiguration().enabled).toBe(true);
    process.env = { ...base, ASSISTANT_ENABLED: 'true' };
    expect(assistantConfiguration().enabled).toBe(true);
    process.env = { ...base, ASSISTANT_ENABLED: 'false' };
    expect(assistantConfiguration().enabled).toBe(false);
  });

  it('turns moderation off only on `off`, and takes an operator number', () => {
    process.env = {
      ...saved,
      NATS_URL: 'nats://x',
      GATEWAY_INTERNAL_URL: 'http://g',
      ASSISTANT_MODERATION: 'off',
      ASSISTANT_EMERGENCY_NUMBER: '911',
    };

    const config = assistantConfiguration();

    expect(config.moderation).toBe(false);
    expect(config.emergencyNumber).toBe('911');
  });
});

/** Each person's allowance (plan 0234, sections 7 and 11). */
describe('the allowance keys', () => {
  const BASE = { NATS_URL: 'nats://x', GATEWAY_INTERNAL_URL: 'http://g' };

  it('defaults every limit to the numbers of section 7, guests lower', () => {
    expect(DEFAULT_ALLOWANCE.registered).toEqual({
      turnsPerDay: 60,
      turnsPerMonth: 600,
      assistantAudioSecondsPerDay: 900,
      assistantAudioSecondsPerMonth: 9000,
      commentAudioSecondsPerDay: 1800,
      commentAudioSecondsPerMonth: 18000,
      costPerDayMicroUsd: 100_000,
      costPerMonthMicroUsd: 1_000_000,
      deploymentCostPerDayMicroUsd: 3_000_000,
      deploymentCostPerMonthMicroUsd: 30_000_000,
    });
    expect(DEFAULT_ALLOWANCE.guest).toEqual({
      turnsPerDay: 20,
      turnsPerMonth: 100,
      assistantAudioSecondsPerDay: 300,
      assistantAudioSecondsPerMonth: 1500,
      commentAudioSecondsPerDay: 600,
      commentAudioSecondsPerMonth: 3000,
      costPerDayMicroUsd: 40_000,
      costPerMonthMicroUsd: 200_000,
      // The deployment is one deployment, whoever asks.
      deploymentCostPerDayMicroUsd: 3_000_000,
      deploymentCostPerMonthMicroUsd: 30_000_000,
    });
    expect(DEFAULT_ALLOWANCE.turnReserveMicroUsd).toBe(20_000);
    expect(DEFAULT_ALLOWANCE.timezone).toBe('UTC');
  });

  it('reads a guest key apart from its registered key', () => {
    const allowance = resolveAllowance({
      ASSISTANT_TURNS_PER_DAY: '5',
      ASSISTANT_TURNS_PER_DAY_GUEST: '1',
      ASSISTANT_ALLOWANCE_TIMEZONE: 'Europe/Madrid',
    });
    expect(allowance.registered.turnsPerDay).toBe(5);
    expect(allowance.guest.turnsPerDay).toBe(1);
    expect(allowance.timezone).toBe('Europe/Madrid');
  });

  it('refuses a limit below one, a fraction, and an unknown timezone', () => {
    for (const bad of [
      { ASSISTANT_TURNS_PER_DAY: '0' },
      { COMMENT_AUDIO_SECONDS_PER_DAY_GUEST: '1.5' },
      { ASSISTANT_TURN_RESERVE_MICRO_USD: '-1' },
      { ASSISTANT_ALLOWANCE_TIMEZONE: 'Mars/Olympus' },
    ]) {
      expect(
        assistantValidationSchema.validate({ ...BASE, ...bad }).error
      ).toBeDefined();
    }
    expect(
      assistantValidationSchema.validate({
        ...BASE,
        ASSISTANT_ALLOWANCE_TIMEZONE: 'Europe/Madrid',
        ASSISTANT_DEPLOYMENT_COST_PER_MONTH_MICRO_USD: '30000000',
      }).error
    ).toBeUndefined();
  });

  it('has no guest form of a deployment key', () => {
    expect(
      assistantValidationSchema.describe().keys[
        'ASSISTANT_DEPLOYMENT_COST_PER_DAY_MICRO_USD_GUEST'
      ]
    ).toBeUndefined();
    expect(
      assistantValidationSchema.describe().keys['ASSISTANT_TURNS_PER_DAY_GUEST']
    ).toBeDefined();
  });
});
