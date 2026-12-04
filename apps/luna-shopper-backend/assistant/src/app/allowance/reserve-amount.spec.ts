import { DEFAULT_ALLOWANCE } from '../config/app-config';
import { CLAUDE_MAX_TOKENS } from '../provider/claude.provider';
import { fakeJobs } from '../provider/fake-jobs';
import { FakeModelProvider } from '../provider/fake-model.provider';
import { textBinding, type ModelJobs } from '../provider/jobs';
import { DEAREST_ROW, priceRowFor } from '../provider/prices';
import {
  moderationCallWorstMicroUsd,
  reserveShortfall,
  TURN_INPUT_TOKENS_PER_CALL,
  turnCallWorstMicroUsd,
  worstOutputAtTypicalInput,
} from './reserve-amount';

/**
 * The worst output at the typical input, plan 0234 section 5.2, recomputed
 * from the caps and the price table. A cap or a price that moves fails here
 * instead of drifting past the reserve.
 *
 * It proves that every call at its output ceiling fits the reserve when each
 * reads the typical input. It does not prove a cap on a turn: the input is a
 * measured average, and the settle charges what a turn really cost.
 */
const shipped = {
  moderation: true,
  // ASSISTANT_MAX_TOOL_CALLS, as app-config defaults it.
  maxToolCalls: 6,
};

/** The shipped chains: Haiku alone for the turn and for the check. */
const shippedJobs = fakeJobs(new FakeModelProvider());

/** The jobs with the turn on `modelIds`, in chain order, all usable. */
function turnOn(...modelIds: string[]): ModelJobs {
  const fake = new FakeModelProvider();
  return {
    ...shippedJobs,
    turn: textBinding(
      'turn',
      modelIds.flatMap(
        (modelId) => fakeJobs(fake, { turn: { modelId } }).turn.usable
      )
    ),
  };
}

/**
 * Informational, asserted only to be finite: the same turn when call `k`
 * also reads the outputs of the `k` calls before it again, which is how a tool
 * loop grows its input. About 28,239 micro dollars at the Haiku row
 * (130,816 input and 28,672 output tokens, plus the moderation call), above
 * the 20,000 default reserve. Raising the reserve is the owner's call
 * (section 15, item 2).
 */
function withGrowingInput(): number {
  const worst = worstOutputAtTypicalInput(shipped, shippedJobs);
  const row = priceRowFor('claude-haiku-5-5');
  let input = 0;
  for (let k = 0; k < worst.calls; k += 1) {
    input += TURN_INPUT_TOKENS_PER_CALL + k * CLAUDE_MAX_TOKENS;
  }
  const output = worst.calls * CLAUDE_MAX_TOKENS;
  return (
    Math.ceil(
      (input * row.inputMicroUsdPerMTok + output * row.outputMicroUsdPerMTok) /
        1_000_000
    ) + worst.moderationMicroUsd
  );
}

describe('the worst output at the typical input', () => {
  it('fits the default turn reserve', () => {
    const worst = worstOutputAtTypicalInput(shipped, shippedJobs);

    expect(worst.calls).toBe(7);
    // 6,400 input at $0.10 and 4,096 output at $0.50 per million.
    expect(worst.perCallMicroUsd).toBe(
      Math.ceil(
        (TURN_INPUT_TOKENS_PER_CALL * 100_000 + CLAUDE_MAX_TOKENS * 500_000) /
          1_000_000
      )
    );
    expect(worst.perCallMicroUsd).toBe(2688);
    expect(worst.totalMicroUsd).toBe(7 * 2688 + worst.moderationMicroUsd);
    expect(worst.totalMicroUsd).toBeLessThanOrEqual(
      DEFAULT_ALLOWANCE.turnReserveMicroUsd
    );
  });

  it(`with the earlier outputs read again as input, reaches ${withGrowingInput()} micro dollars (informational)`, () => {
    expect(Number.isFinite(withGrowingInput())).toBe(true);
  });

  it('counts the moderation call only when it runs', () => {
    expect(
      worstOutputAtTypicalInput(shipped, shippedJobs).moderationMicroUsd
    ).toBeGreaterThan(0);
    expect(
      worstOutputAtTypicalInput({ ...shipped, moderation: false }, shippedJobs)
        .moderationMicroUsd
    ).toBe(0);
  });

  it('grows with the caps and the model, so a move shows here', () => {
    expect(
      worstOutputAtTypicalInput({ ...shipped, maxToolCalls: 8 }, shippedJobs)
        .totalMicroUsd
    ).toBeGreaterThan(DEFAULT_ALLOWANCE.turnReserveMicroUsd);
    expect(
      worstOutputAtTypicalInput(shipped, turnOn('claude-sonnet-5-5'))
        .totalMicroUsd
    ).toBeGreaterThan(DEFAULT_ALLOWANCE.turnReserveMicroUsd);
  });
});

describe('the chain a call is priced at (plan 0226, section 5)', () => {
  it('prices a turn at the dearest usable entry, wherever it sits in the chain', () => {
    const sonnetFirst = worstOutputAtTypicalInput(
      shipped,
      turnOn('claude-sonnet-5-5')
    );
    const sonnetSecond = worstOutputAtTypicalInput(
      shipped,
      turnOn('claude-haiku-5-5', 'claude-sonnet-5-5')
    );

    expect(sonnetSecond.perCallMicroUsd).toBe(sonnetFirst.perCallMicroUsd);
    expect(sonnetSecond.perCallMicroUsd).toBeGreaterThan(
      worstOutputAtTypicalInput(shipped, shippedJobs).perCallMicroUsd
    );
  });

  it('counts nothing for a job with no usable entry, which makes no call', () => {
    const none = fakeJobs(new FakeModelProvider(), {
      turn: { available: false },
      moderation: { available: false },
    });
    const worst = worstOutputAtTypicalInput(shipped, none);

    expect(worst.perCallMicroUsd).toBe(0);
    expect(worst.moderationMicroUsd).toBe(0);
  });

  it('prices a usable entry with no row of its own at the dearest row', () => {
    expect(
      worstOutputAtTypicalInput(shipped, turnOn('claude-somebody-9'))
        .perCallMicroUsd
    ).toBe(
      worstOutputAtTypicalInput(shipped, turnOn(DEAREST_ROW.model))
        .perCallMicroUsd
    );
  });
});

describe('the worst case of one call (plan 0226, section 5)', () => {
  it('prices a failed call at the model that was tried, not the dearest of the chain', () => {
    const haiku = turnCallWorstMicroUsd({
      modelId: 'claude-haiku-5-5',
      provider: 'claude',
    });
    const fable = turnCallWorstMicroUsd({
      modelId: 'claude-fable-5-2',
      provider: 'claude',
    });

    expect(haiku).toBe(2688);
    expect(fable).toBeGreaterThan(haiku);
    // The chain's dearest entry is the reserve's business and nothing else.
    expect(
      worstOutputAtTypicalInput(
        shipped,
        turnOn('claude-haiku-5-5', 'claude-fable-5-2')
      ).perCallMicroUsd
    ).toBe(fable);
  });

  it('prices a failed check at the model that was tried', () => {
    const haiku = moderationCallWorstMicroUsd({ modelId: 'claude-haiku-5-5' });

    expect(haiku).toBe(
      worstOutputAtTypicalInput(shipped, shippedJobs).moderationMicroUsd
    );
    expect(
      moderationCallWorstMicroUsd({ modelId: 'claude-fable-5-2' })
    ).toBeGreaterThan(haiku);
  });
});

describe('the boot warning about the reserve', () => {
  const config = { ...shipped, allowance: DEFAULT_ALLOWANCE };

  it('says nothing on a deployment whose turn job is unavailable', () => {
    const none = fakeJobs(new FakeModelProvider(), {
      turn: { available: false },
      moderation: { available: false },
    });

    expect(reserveShortfall(config, none)).toBeNull();
  });

  it('says nothing when the shipped chains fit the reserve', () => {
    expect(reserveShortfall(config, shippedJobs)).toBeNull();
  });

  it('names the worst case when the turn chain outruns the reserve', () => {
    expect(
      reserveShortfall(config, turnOn('claude-sonnet-5-5'))?.totalMicroUsd
    ).toBeGreaterThan(DEFAULT_ALLOWANCE.turnReserveMicroUsd);
  });
});
