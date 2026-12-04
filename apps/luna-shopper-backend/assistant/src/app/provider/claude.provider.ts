import { Logger } from '@nestjs/common';
import {
  MODERATION_MAX_TOKENS,
  ModelTurnRole,
  ProviderRateLimitedError,
  ProviderUnavailableError,
  type ModelReply,
  type ModelRequest,
  type ModelToolCall,
  type ModelTurn,
  type ModelUsage,
  type ProviderCallOptions,
  type ProviderFaultKind,
  type TextProvider,
} from './model-provider';
import type { Effort, TextInstanceOptions, Thinking } from './registry';

/**
 * Kept as an export of this file because the allowance reads it from here; the
 * number is the moderation job's (plan 0226, section 3.1) and lives beside the
 * other moderation constant in `model-provider.ts`.
 */
export { MODERATION_MAX_TOKENS };

/**
 * The pinned API version. The Messages API changes shape only behind this
 * header, so a request that names it keeps meaning what it meant when written.
 */
export const ANTHROPIC_VERSION = '2023-06-01';

/**
 * Enough for the thinking that precedes a tool call as well as the text. A reply
 * is one or two sentences, so the number is a ceiling and not a budget anybody
 * spends (plan 0224, section 2.1). The Claude provider row's default.
 */
export const CLAUDE_MAX_TOKENS = 4096;

/** What {@link toClaudeRequest} needs beyond the neutral request. */
export interface ClaudeRequestOptions {
  model: string;
  effort: Effort;
  thinking: Thinking;
  /** {@link CLAUDE_MAX_TOKENS} when absent. */
  maxTokens?: number;
}

/**
 * Claude, over the Messages API with Node's global fetch (plan 0224).
 *
 * **No SDK**: the repository's third party clients are fetch and fixtures, and
 * the {@link TextProvider} interface is where a swap happens.
 *
 * **One instance is one model with one set of settings** (plan 0226, section
 * 2.2). The job binding builds it from the registry: the turn job's instance
 * carries the row's settings and the operator's override, the moderation job's
 * instance carries thinking off, effort low, a one word ceiling and its own
 * deadline. So nothing here asks what a request is for.
 *
 * **It cannot hear.** The Messages API has no audio content block, so no
 * Claude row has the `audio-in` capability and the transcription job never
 * binds to this class (plan 0235).
 */
export class ClaudeProvider implements TextProvider {
  private readonly logger = new Logger(ClaudeProvider.name);

  constructor(private readonly options: TextInstanceOptions) {}

  /**
   * One call, aborted at `options.timeoutMs` when that is sooner than the
   * deadline this instance was built with (plan 0227, section 2.6), and at the
   * built deadline otherwise, which stays the ceiling.
   */
  async generate(
    request: ModelRequest,
    options: ProviderCallOptions = {}
  ): Promise<ModelReply> {
    const { model, settings } = this.options;
    const timeoutMs = Math.min(
      this.options.timeoutMs,
      options.timeoutMs ?? Number.POSITIVE_INFINITY
    );
    return readClaudeReply(
      await this.post(
        toClaudeRequest(request, {
          model,
          effort: settings.effort,
          thinking: settings.thinking,
          maxTokens: settings.maxTokens,
        }),
        timeoutMs
      )
    );
  }

  /**
   * One request to the Messages API, with a deadline and the error mapping: a
   * hung socket must not hold a NATS reply open until the client gives up.
   *
   * The key goes in `x-api-key` and nowhere else. It is never in the url, so it
   * cannot reach an access log, and never in an error message.
   */
  private async post(
    body: Record<string, unknown>,
    timeoutMs: number
  ): Promise<unknown> {
    const abort = new AbortController();
    const deadline = setTimeout(() => abort.abort(), timeoutMs);

    let response: Response;
    try {
      response = await fetch(`${this.options.baseUrl}/messages`, {
        method: 'POST',
        signal: abort.signal,
        headers: {
          'x-api-key': this.options.apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
    } catch (error) {
      const aborted = abort.signal.aborted;
      throw new ProviderUnavailableError(
        aborted
          ? `the model did not answer within ${timeoutMs}ms`
          : 'the model could not be reached',
        { cause: error, kind: aborted ? 'timeout' : 'network' }
      );
    } finally {
      clearTimeout(deadline);
    }

    if (!response.ok) {
      throw await this.readError(response, body);
    }

    return response.json();
  }

  /**
   * A 429 becomes {@link ProviderRateLimitedError} with the provider's own
   * `retry-after` when it gave one, and the service supplies the number when it
   * did not (rule A5). Every other status becomes
   * {@link ProviderUnavailableError} with the kind {@link faultKindOf} reads
   * from it (plan 0227, section 1).
   */
  private async readError(
    response: Response,
    sent: Record<string, unknown>
  ): Promise<Error> {
    const body = await response.text();

    if (response.status === 429) {
      return new ProviderRateLimitedError(
        'the model provider is rate limiting this deployment',
        readRetryAfterSeconds(response.headers.get('retry-after'))
      );
    }

    // The status, the API's error type and the settings that shaped the request
    // go in the log, and never the body: it can echo the prompt, and the prompt
    // carries what a person typed about their groceries. The settings are there
    // because the one 400 an operator can cause is a pairing (thinking `off` on a
    // model that refuses it), and this line has to name it. They are read off the
    // request that was sent, so a failed moderation call names its own settings.
    const thinking = (sent['thinking'] as { type?: unknown } | undefined)?.type;
    const effort = (sent['output_config'] as { effort?: unknown } | undefined)
      ?.effort;
    const error = readApiError(body);
    this.logger.warn(
      `claude responded ${response.status} ${error.type} ` +
        `(model ${String(sent['model'])}, thinking ${String(thinking)}, ` +
        `effort ${String(effort)})`
    );
    return new ProviderUnavailableError(
      `the model provider answered ${response.status}`,
      { kind: faultKindOf(response.status, error) }
    );
  }
}

/**
 * The fault kind of a status Claude answered (plan 0227, section 1).
 *
 * The API's `error.message` is read only for the billing check and goes
 * nowhere else: it can echo the prompt. The sentence the API returns when the
 * credit balance runs out names it, and it arrives as a 400, which would
 * otherwise read as our request being wrong. Exported for its own spec.
 */
export function faultKindOf(
  status: number,
  error: { type: string; message: string }
): ProviderFaultKind {
  if (status === 401 || status === 403) {
    return 'auth';
  }
  if (status === 400 && error.message.includes('credit balance')) {
    return 'billing';
  }
  if (status === 404) {
    return 'not-found';
  }
  if (status >= 400 && status < 500) {
    return 'request';
  }
  if (status === 529 || (status === 503 && error.type === 'overloaded_error')) {
    return 'overloaded';
  }
  return 'server';
}

/**
 * The wire shape, mapped from the neutral one (plan 0224, section 2.1).
 *
 * No `temperature`, `top_p`, `top_k`, `tool_choice` or prefill: the current
 * models reject every one of them. Exported for its own spec.
 */
export function toClaudeRequest(
  request: ModelRequest,
  options: ClaudeRequestOptions
): Record<string, unknown> {
  const tools = request.tools.map((tool, index) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters,
    // One cache breakpoint, on the last declaration: the prefix up to it is the
    // tool catalog, identical for every turn of a catalog (section 7). The
    // system prompt after it ends with the caller's own zones and lists, so a
    // breakpoint there would write an entry nobody reads.
    ...(index === request.tools.length - 1
      ? { cache_control: { type: 'ephemeral' } }
      : {}),
  }));

  const messages = request.turns
    .map(toClaudeMessage)
    .filter((message): message is Record<string, unknown> => !!message);
  // The API requires the first message to be the user's. The transcript is cut
  // to its newest entries, so the cut can land on an assistant reply, which
  // without its question says nothing the model needs.
  const firstUser = messages.findIndex((message) => message['role'] === 'user');

  return {
    model: options.model,
    max_tokens: options.maxTokens ?? CLAUDE_MAX_TOKENS,
    system: [{ type: 'text', text: request.system }],
    ...(tools.length > 0 ? { tools } : {}),
    messages: firstUser === -1 ? [] : messages.slice(firstUser),
    thinking:
      options.thinking === 'off' ? { type: 'disabled' } : { type: 'adaptive' },
    output_config: { effort: options.effort },
  };
}

// `ModelTurn` itself rather than the shape written out again: a copy goes stale
// the day a field is added.
function toClaudeMessage(turn: ModelTurn): Record<string, unknown> | null {
  if (turn.role === ModelTurnRole.TOOL) {
    return {
      role: 'user',
      // Every result of a round in one message. Results split across messages
      // teach the model to stop calling tools in parallel.
      content: (turn.toolResults ?? []).map((entry) => ({
        type: 'tool_result',
        tool_use_id: entry.id,
        content: JSON.stringify(entry.result),
      })),
    };
  }

  if (turn.role === ModelTurnRole.USER) {
    // The API rejects a text block that is empty or only whitespace, and the
    // gateway's transcript DTO does not stop a client from sending one. Kept,
    // it would fail every later turn of the conversation as unavailable.
    return turn.text?.trim()
      ? { role: 'user', content: [{ type: 'text', text: turn.text }] }
      : null;
  }

  // The raw content the model produced, back unchanged (section 2.3). It carries
  // the thinking blocks that precede a tool call, and the API refuses to continue
  // a tool using turn whose replayed assistant message has lost them.
  const raw = readRawContent(turn.toolCalls?.[0]?.signature);
  if (raw) {
    return { role: 'assistant', content: raw };
  }

  // A turn from the client's transcript: prose and no calls, which the API
  // accepts with no thinking block.
  const content: Record<string, unknown>[] = [];
  if (turn.text?.trim()) {
    content.push({ type: 'text', text: turn.text });
  }
  for (const call of turn.toolCalls ?? []) {
    content.push({
      type: 'tool_use',
      id: call.id,
      name: call.name,
      input: call.args,
    });
  }
  // An empty or whitespace text block is rejected, and so is an empty content
  // array. A model turn with nothing in it says nothing, so it is left out; the API joins the
  // two user messages on either side of the gap into one turn.
  return content.length > 0 ? { role: 'assistant', content } : null;
}

function readRawContent(signature: string | undefined): unknown[] | null {
  if (signature === undefined) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(signature);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Reads the neutral reply out of a Messages API response (plan 0224, section
 * 2.2).
 *
 * The JSON of the whole `content` array goes into the signature of the **first**
 * tool call and of no other: {@link toClaudeRequest} replays the turn from it, so
 * one copy is the whole message and a second would be sent twice. The loop never
 * reads a signature, and the turn record keeps only a call's name and arguments,
 * so the thinking in it is never logged.
 *
 * A `stop_reason` of `refusal` reads as an empty reply, which the service answers
 * with its "got stuck" sentence. Exported for its own spec.
 */
export function readClaudeReply(payload: unknown): ModelReply {
  const body = (payload ?? {}) as {
    content?: unknown;
    stop_reason?: unknown;
  };
  const usage = readUsage(payload);

  if (body.stop_reason === 'refusal') {
    return { text: '', toolCalls: [], usage };
  }

  const blocks = Array.isArray(body.content)
    ? (body.content as Record<string, unknown>[])
    : [];

  const text = blocks
    .map((block) =>
      block['type'] === 'text' && typeof block['text'] === 'string'
        ? block['text']
        : ''
    )
    .join('')
    .trim();

  const toolCalls: ModelToolCall[] = [];
  for (const block of blocks) {
    if (block['type'] !== 'tool_use' || typeof block['name'] !== 'string') {
      continue;
    }
    const input = block['input'];
    toolCalls.push({
      name: block['name'],
      args:
        input && typeof input === 'object'
          ? (input as Record<string, unknown>)
          : {},
      ...(typeof block['id'] === 'string' ? { id: block['id'] } : {}),
      ...(toolCalls.length === 0 ? { signature: JSON.stringify(blocks) } : {}),
    });
  }

  return { text, toolCalls, usage };
}

function readUsage(payload: unknown): ModelUsage | null {
  const usage = (payload as { usage?: Record<string, unknown> })?.usage;
  if (!usage) {
    return null;
  }
  const read = (key: string): number | null =>
    typeof usage[key] === 'number' ? (usage[key] as number) : null;
  const promptTokens = read('input_tokens');
  const responseTokens = read('output_tokens');
  return {
    promptTokens,
    responseTokens,
    totalTokens:
      promptTokens === null && responseTokens === null
        ? null
        : (promptTokens ?? 0) + (responseTokens ?? 0),
    cachedPromptTokens: read('cache_read_input_tokens'),
  };
}

/**
 * The `retry-after` header as whole seconds, rounded up, or nothing.
 *
 * Only the number of seconds form is read. The HTTP date form is ignored rather
 * than parsed, because a clock skew between us and the provider would turn it
 * into a wrong number, and a missing one is filled in by the service (rule A5).
 * Exported for its own spec.
 */
export function readRetryAfterSeconds(
  raw: string | null | undefined
): number | undefined {
  if (!raw || !/^\s*\d+(\.\d+)?\s*$/.test(raw)) {
    return undefined;
  }
  const seconds = Math.ceil(Number(raw));
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

/**
 * The API's `error.type`, for the log line, or `unknown`, and its
 * `error.message`, for the billing check only, or empty.
 */
function readApiError(body: string): { type: string; message: string } {
  try {
    const parsed = JSON.parse(body) as {
      error?: { type?: unknown; message?: unknown };
    };
    return {
      type:
        typeof parsed.error?.type === 'string' ? parsed.error.type : 'unknown',
      message:
        typeof parsed.error?.message === 'string' ? parsed.error.message : '',
    };
  } catch {
    return { type: 'unknown', message: '' };
  }
}
