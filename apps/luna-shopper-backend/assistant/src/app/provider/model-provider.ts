/**
 * The seam between the assistant and whichever model answers it (plan 0039,
 * section 9).
 *
 * It exists for **rule A4**: no test in this repository may reach a model
 * provider. Everything above this interface is exercised against
 * {@link FakeModelProvider} with no network, which is the only way the suite
 * stays worth running — a test that depends on a rate limited free tier is a test
 * that gets deleted the first week it is flaky.
 *
 * The shape here is deliberately close to what a tool calling chat API actually
 * exchanges (a conversation of typed parts, a catalog of function declarations,
 * a reply that is either text or a request to call something), rather than an
 * abstraction over "an assistant". Adding a provider is a new implementation of
 * {@link TextProvider} and one row in `registry.ts` (plan 0226, section 2), once
 * that provider's terms allow a service that minors use (plan 0236, section 9).
 *
 * Hearing is a separate seam, `Transcriber` in `transcriber.ts`, because a
 * recording is a different job with a different engine (plan 0235).
 */

/** A JSON Schema fragment describing one tool's arguments. Hand written. */
export type ToolParameterSchema = Record<string, unknown>;

export interface ModelToolDeclaration {
  name: string;
  /** What the tool does, in the words the model reads to decide to call it. */
  description: string;
  parameters: ToolParameterSchema;
}

/** One thing the model asked to have done. */
export interface ModelToolCall {
  name: string;
  args: Record<string, unknown>;
  /**
   * The provider's own handle for this call, when it gave one.
   *
   * Carried so that the result of a call can be returned against the call it
   * answers rather than against a name. One turn can ask for the same tool twice
   * ("is there milk, and is there bread on the office list" is two `query_lists`
   * calls), and matching those by name is a coin toss the moment their results
   * differ.
   */
  id?: string;
  /**
   * An opaque token the provider attached to this call and expects to receive
   * back, unread and unchanged, when the call's result is fed in.
   *
   * It is deliberately untyped beyond `string` and this layer never looks inside
   * one. Claude carries the raw content of its reply here, thinking blocks
   * included, and **rejects the next request with a 400 when a replayed tool
   * using turn has lost them**. The first provider this seam had did the same
   * with what it called a thought signature, which is what made every turn that
   * actually did something answer 500. Another provider may call it something
   * else or nothing at all, which is why it is optional and why the name here
   * describes the job rather than the vendor.
   *
   * Not every call in a turn carries one: Claude puts it on the first call of a
   * reply and leaves the rest bare. So this round trips **per call, as it
   * arrived**, never invented and never copied from a sibling.
   */
  signature?: string;
}

/**
 * One entry of the conversation the provider is handed.
 *
 * `TOOL` is the result of a call the model made, fed back so it can answer with
 * it. It is not something a caller can ever put there: the transcript that
 * arrives from the client only carries user and assistant text (rule A2).
 */
export enum ModelTurnRole {
  USER = 'USER',
  MODEL = 'MODEL',
  TOOL = 'TOOL',
}

export interface ModelTurn {
  role: ModelTurnRole;
  /** Present for USER and MODEL turns. */
  text?: string;
  /** Present on a MODEL turn that asked for tools. */
  toolCalls?: ModelToolCall[];
  /** Present on a TOOL turn: what each call returned, in call order. */
  toolResults?: { id?: string; name: string; result: unknown }[];
}

export interface ModelRequest {
  /**
   * The operator prompt. It is separate from the conversation rather than
   * prepended to it, because the two have different trust: this is ours, and
   * everything in `turns` came from a person or from a tool we ran.
   */
  system: string;
  turns: ModelTurn[];
  tools: ModelToolDeclaration[];
  /** BCP 47, from `Accept-Language` (section 7). The reply is in this language. */
  locale: string;
}

/**
 * The ceiling on a moderation answer (plan 0236, section 4.1): one word, `ok`
 * or a category, and room for nothing else. The moderation job fixes it (plan
 * 0226, section 3.1), and the allowance reserves for it.
 */
export const MODERATION_MAX_TOKENS = 16;

/**
 * How long a moderation request may take before the reply it checks is dropped
 * (plan 0236, section 4.2). The moderation job gives its provider instance this
 * deadline (plan 0226, section 3.1), and the service fails closed.
 *
 * Eight seconds, not the five the build started with: in about 121 checks the
 * build measured one at 4.3 s, one at 4.7 s and one that hit 5 s and dropped
 * a good reply (section 13). The chart's `slowPaths` budget for the assistant
 * counts it.
 */
export const MODERATION_TIMEOUT_MS = 8000;

/** What the provider reports it spent, when it reports anything (section 10). */
export interface ModelUsage {
  promptTokens: number | null;
  responseTokens: number | null;
  totalTokens: number | null;
  /**
   * How much of the prompt the provider read from its own cache rather than
   * paying for it again (plan 0224, section 8).
   *
   * Logged in the turn record so a dashboard can tell a cached prefix from a
   * paid one, which is the number that decides whether the cache breakpoint on
   * the tool catalog earns its place. `null` when the provider reported nothing.
   */
  cachedPromptTokens: number | null;
}

export interface ModelReply {
  /** Free form text. Empty when the model only asked for tools. */
  text: string;
  toolCalls: ModelToolCall[];
  usage: ModelUsage | null;
  /**
   * The provider and the model that answered (plan 0226, section 5).
   *
   * A provider never sets it; the job binding sets it on every reply it
   * returns. So the service prices each call at the model that actually
   * answered, which after plan 0227 need not be the first of the chain.
   */
  servedBy?: { provider: string; model: string };
  /**
   * Every entry of the chain that was skipped or failed before the one that
   * served, in chain order (plan 0227, section 3). Absent when the first entry
   * served. A fallback binding sets it, so the service can charge each attempt
   * that may have been billed and the allowance never lets a fallback escape it
   * (plan 0234, section 12).
   */
  fellBackFrom?: readonly FailedAttempt[];
}

/**
 * What failed (plan 0227, section 1), as the breaker reads it.
 *
 * `not-found` is its own kind and not `request`, because a retired model
 * answers 404 and moving to the next entry is what a chain is for. A
 * misspelled id is still loud: the boot probe logs it.
 */
export type ProviderFaultKind =
  /** 401, 403: the key is wrong, expired or lacks the permission. */
  | 'auth'
  /** A 400 whose error message says the credit balance is too low. */
  | 'billing'
  /** 404: the model is gone or misspelled. */
  | 'not-found'
  /** Any other 4xx: our request is wrong, and no other entry fixes that. */
  | 'request'
  /** 529, or a 503 the provider marks as overloaded. */
  | 'overloaded'
  /** Any other 5xx. */
  | 'server'
  /** The fetch threw before a response arrived. */
  | 'network'
  /** The deadline fired. */
  | 'timeout';

/**
 * One entry of a chain that did not serve a call (plan 0227, section 3).
 *
 * `kind` is the fault, `'rate-limited'` for a 429, or `'open'` for an entry
 * skipped because its breaker was not closed, which never reached the
 * provider. `mayBeBilled` is {@link mayHaveBeenBilled} of the error, so the
 * service charges the attempt at that model's worst case when it is true.
 */
export interface FailedAttempt {
  provider: string;
  model: string;
  kind: ProviderFaultKind | 'rate-limited' | 'open';
  mayBeBilled: boolean;
}

/**
 * The provider said no, for a reason that is about quota rather than about the
 * request.
 *
 * `retryAfterSeconds` is optional here and mandatory by the time it reaches the
 * client (rule A5): the service fills in a number when the provider gave none,
 * so nothing downstream ever has to parse prose to find one.
 */
export class ProviderRateLimitedError extends Error {
  constructor(
    message: string,
    readonly retryAfterSeconds?: number
  ) {
    super(message);
    this.name = 'ProviderRateLimitedError';
  }
}

/**
 * One text model, already chosen (plan 0226, section 2.2).
 *
 * An instance is built for one model with its merged settings, so the request
 * says nothing about which model or how hard to think: a moderation binding is
 * its own instance, built with the moderation job's fixed settings. Whether the
 * deployment can answer at all is the job binding's `available`, decided at
 * boot from the provider row, and never a question asked of an instance.
 *
 * Throws {@link ProviderRateLimitedError} and {@link ProviderUnavailableError},
 * which the service maps to its answers (rule A5).
 */
export interface TextProvider {
  generate(
    request: ModelRequest,
    options?: ProviderCallOptions
  ): Promise<ModelReply>;
}

/**
 * What one call may ask of an instance beyond the request (plan 0227, section
 * 2.6).
 *
 * `timeoutMs` is the time this call may take. The instance uses it when it is
 * smaller than the deadline it was built with, which stays the ceiling: a
 * fallback binding hands each attempt what is left of its caller's budget, and
 * a long budget never makes one call wait longer than its own deadline.
 */
export interface ProviderCallOptions {
  timeoutMs?: number;
}

/**
 * The provider failed for any other reason: a timeout, a 5xx, a bad payload.
 *
 * `kind` says what failed (plan 0227, section 1), and the fallback binding
 * decides from it whether the next entry may answer. It defaults to `server`,
 * the kind that trips the shortest cooldown, for a construction that says
 * nothing more.
 */
export class ProviderUnavailableError extends Error {
  readonly kind: ProviderFaultKind;

  constructor(
    message: string,
    options?: { cause?: unknown; kind?: ProviderFaultKind }
  ) {
    super(message);
    this.name = 'ProviderUnavailableError';
    this.kind = options?.kind ?? 'server';
    if (options?.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

/**
 * Whether a failed provider call may have been billed (plan 0234, section 15,
 * item 4, and section 12 for a fallback).
 *
 * A 429 and any status the provider answered carry no bill. A call that never
 * got an answer (a dropped connection, a deadline) may have run at the
 * provider, and so may any error that is not one of the two provider errors,
 * such as a 200 whose body could not be read. Counting too much is the safe
 * error.
 */
export function mayHaveBeenBilled(error: unknown): boolean {
  if (error instanceof ProviderRateLimitedError) {
    return false;
  }
  if (error instanceof ProviderUnavailableError) {
    return error.kind === 'network' || error.kind === 'timeout';
  }
  return true;
}
