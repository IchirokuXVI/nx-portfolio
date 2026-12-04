import type { ModelUsage } from './model-provider';
import { MODELS, type ModelPrices } from './registry';

/**
 * What a model costs, per million tokens, in integer micro dollars (plan 0234,
 * section 2.2).
 *
 * One dollar per million tokens is one micro dollar per token, so a row reads
 * as the vendor's price list with six zeros: Haiku's $0.10 input is 100,000
 * micro dollars per million tokens. Integers all the way, so no amount of money
 * is ever a float, in a computation or in a log.
 */
export interface PriceRow extends ModelPrices {
  model: string;
  /** The provider the row belongs to, so another provider's id never prices. */
  provider: string;
}

/**
 * The price table, read from the registry's model rows (plan 0226, section
 * 2.3), so a model's price and its other facts live in one row. The formula
 * below is plan 0234's and did not move.
 *
 * Haiku 5.5 bills a prompt above 100,000 tokens at five times its rates. No
 * turn reaches that: the transcript is capped at 8,000 characters and the
 * catalog and the system prompt are a few thousand tokens more.
 *
 * Cache writes are not priced, because the provider seam does not report them
 * (`ModelUsage` has no field for `cache_creation_input_tokens`). Section 15 of
 * plan 0234 names the gap.
 */
export const PRICE_TABLE: readonly PriceRow[] = MODELS.map((row) => ({
  model: row.id,
  provider: row.provider,
  ...row.prices,
}));

/**
 * The dearest row, by output price, which an unknown model is priced at. A
 * zero priced row (the transcriber's) can never be it while one priced row
 * exists, and the strict comparison keeps the first of equal rows.
 */
export const DEAREST_ROW: PriceRow = PRICE_TABLE.reduce((dearest, row) =>
  row.outputMicroUsdPerMTok > dearest.outputMicroUsdPerMTok ? row : dearest
);

/**
 * The row of `model`, or the dearest row when the table has none: counting
 * too much is the safe error (plan 0234, constraints). The boot log names a
 * configured model that has no row.
 *
 * With `provider`, a row of another provider is not the model's row: the
 * entry `claude:whisper` is a text call on Claude and is never priced at the
 * transcriber's zero row. Without it the id alone decides, as before.
 */
export function priceRowFor(model: string, provider?: string): PriceRow {
  return findRow(model, provider) ?? DEAREST_ROW;
}

/** Whether `model` has a row of its own, of `provider` when one is named. */
export function hasPriceRow(model: string, provider?: string): boolean {
  return findRow(model, provider) !== undefined;
}

function findRow(model: string, provider?: string): PriceRow | undefined {
  return PRICE_TABLE.find(
    (row) =>
      row.model === model &&
      (provider === undefined || row.provider === provider)
  );
}

/**
 * `prompt * in + cached * cacheRead + response * out`, per million tokens, in
 * micro dollars, rounded up (section 2.2).
 *
 * `promptTokens` is what the provider billed as fresh input. Claude reports it
 * that way: `input_tokens` excludes the tokens read from the cache, which
 * arrive apart as `cache_read_input_tokens`. So the formula's "uncached
 * prompt" is `promptTokens` itself, never `promptTokens - cachedPromptTokens`.
 *
 * Answers `null` when the provider reported no usage or left a count unknown,
 * which the caller charges as the reservation in full.
 */
export function costMicroUsd(
  model: string,
  usage: ModelUsage | null | undefined,
  provider?: string
): number | null {
  if (!usage || usage.promptTokens === null || usage.responseTokens === null) {
    return null;
  }
  const row = priceRowFor(model, provider);
  const cached = usage.cachedPromptTokens ?? 0;
  const perMillion =
    usage.promptTokens * row.inputMicroUsdPerMTok +
    cached * row.cacheReadMicroUsdPerMTok +
    usage.responseTokens * row.outputMicroUsdPerMTok;
  return Math.ceil(perMillion / 1_000_000);
}
