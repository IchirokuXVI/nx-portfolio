import { MODERATION_PROMPT } from '../assistant/moderation';
import type { AssistantConfig } from '../config/app-config';
import {
  CLAUDE_MAX_TOKENS,
  MODERATION_MAX_TOKENS,
} from '../provider/claude.provider';
import type { ModelJobs, TextJobBinding } from '../provider/jobs';
import { priceRowFor, type PriceRow } from '../provider/prices';

/**
 * The input of one model call of a turn, in tokens (plan 0234, section 5.2):
 * the figure of plan 0224 section 10, about 4,300 cached and 2,100 fresh
 * tokens a turn. It is a measured average and not a cap, which is why the
 * worst case below prices all of it as fresh input. A turn with a full
 * transcript and six large tool results can send more; the settle then charges
 * what it really cost, and only this one turn runs past its reservation.
 */
export const TURN_INPUT_TOKENS_PER_CALL = 6_400;

/**
 * The longest message a person can type, in characters: the gateway's
 * `AssistantTurnDto` refuses a longer one. Counted here as that many tokens,
 * which overcounts, because a token is about four characters.
 */
export const TURN_MESSAGE_MAX_CHARS = 2_000;

/**
 * A typical worst case of one turn, call by call, in integer micro dollars:
 * every call at its output ceiling, every call at the typical input.
 */
export interface TypicalWorstTurn {
  /** One call to begin with, plus one per tool round. */
  calls: number;
  perCallMicroUsd: number;
  /** The check of the reply after the turn (plan 0236), zero when it is off. */
  moderationMicroUsd: number;
  totalMicroUsd: number;
}

function priced(row: PriceRow, input: number, output: number): number {
  return Math.ceil(
    (input * row.inputMicroUsdPerMTok + output * row.outputMicroUsdPerMTok) /
      1_000_000
  );
}

/** The model a call went to: its id, and its provider when it is known. */
export interface CalledModel {
  modelId: string;
  provider?: string;
}

/** The input of one moderation check at its ceiling, one token per character. */
const MODERATION_INPUT_TOKENS =
  MODERATION_PROMPT.length + TURN_MESSAGE_MAX_CHARS + CLAUDE_MAX_TOKENS;

/**
 * The worst case of one turn call to `model` (plan 0226, section 5): what a
 * call that failed after it may have run is charged. Priced at that model's
 * row, or at the dearest row when it has none.
 */
export function turnCallWorstMicroUsd(model: CalledModel): number {
  return priced(
    priceRowFor(model.modelId, model.provider),
    TURN_INPUT_TOKENS_PER_CALL,
    CLAUDE_MAX_TOKENS
  );
}

/** The worst case of one moderation check by `model`, the same way. */
export function moderationCallWorstMicroUsd(model: CalledModel): number {
  return priced(
    priceRowFor(model.modelId, model.provider),
    MODERATION_INPUT_TOKENS,
    MODERATION_MAX_TOKENS
  );
}

/**
 * The dearest call one job can make (plan 0226, section 5): the usable entry
 * of its chain whose call costs most. Every usable entry counts, not only the
 * one that serves, so a fallback to a later entry (plan 0227) cannot outrun
 * the reserve. A job with no usable entry makes no call and contributes 0.
 */
function dearestCall(
  job: TextJobBinding,
  worstOf: (model: CalledModel) => number
): number {
  return Math.max(0, ...job.usable.map(worstOf));
}

/**
 * The worst output at the typical input (section 5.2), recomputed from the
 * caps and the price table, so a cap or a price that moves fails
 * `reserve-amount.spec.ts` instead of drifting.
 *
 * Seven calls at the default caps: one, plus `ASSISTANT_MAX_TOOL_CALLS` of
 * six, each priced at the dearest usable entry of the turn chain, and the
 * moderation call at the dearest of its own. Each writes at most
 * `CLAUDE_MAX_TOKENS` and reads
 * {@link TURN_INPUT_TOKENS_PER_CALL}, all priced as fresh input. The moderation
 * call reads its prompt, the message and the reply, each counted as one token
 * per character or at its ceiling, and writes at most `MODERATION_MAX_TOKENS`.
 * A spoken turn reserves the same: the transcriber is ours, and a
 * transcription costs no money (plan 0235).
 *
 * **It is not a cap on a turn.** The input is a measured average, and a later
 * call of a turn reads the earlier calls' outputs again, so a turn can cost
 * more. The settle charges what a turn really cost, and the one turn in flight
 * rule bounds the overrun to about one turn per person (section 15, item 2).
 *
 * It is what the boot compares the reserve against, and never a charge: a
 * failed call is charged the worst case of the model it went to, through
 * {@link turnCallWorstMicroUsd} and {@link moderationCallWorstMicroUsd}.
 */
export function worstOutputAtTypicalInput(
  config: Pick<AssistantConfig, 'moderation' | 'maxToolCalls'>,
  jobs: Pick<ModelJobs, 'turn' | 'moderation'>
): TypicalWorstTurn {
  const calls = 1 + config.maxToolCalls;
  const perCallMicroUsd = dearestCall(jobs.turn, turnCallWorstMicroUsd);
  const moderationMicroUsd = config.moderation
    ? dearestCall(jobs.moderation, moderationCallWorstMicroUsd)
    : 0;
  return {
    calls,
    perCallMicroUsd,
    moderationMicroUsd,
    totalMicroUsd: calls * perCallMicroUsd + moderationMicroUsd,
  };
}

/**
 * The worst case the boot warns about: the worst output at the typical input
 * when it is above the turn reserve, or `null`. A deployment whose turn job is
 * unavailable makes no call, so it answers `null` whatever the reserve says.
 */
export function reserveShortfall(
  config: Pick<AssistantConfig, 'moderation' | 'maxToolCalls' | 'allowance'>,
  jobs: Pick<ModelJobs, 'turn' | 'moderation'>
): TypicalWorstTurn | null {
  if (!jobs.turn.available) {
    return null;
  }
  const worst = worstOutputAtTypicalInput(config, jobs);
  return worst.totalMicroUsd > config.allowance.turnReserveMicroUsd
    ? worst
    : null;
}
