/**
 * The locally installed Claude Code CLI, one spawn per call (plan 0001).
 *
 * It is the default adapter because it bills the operator's logged in session.
 * The model sees the prompt and the standing half and nothing else: no url, no
 * token, no slot number, no remaining count.
 *
 * Zero npm dependencies, Node built ins only. Not browser reachable.
 */

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_EFFORT, DEFAULT_MODEL } from './claude-models.mjs';
import { IMAGE_EXTENSIONS, checkImages } from './images.mjs';
import {
  RETRY_DELAYS,
  askEachInOrder,
  askManyInOrder,
  defaultSleep,
  stopReason,
  withRetries,
} from './retry.mjs';
import { addUsage } from './usage.mjs';

/** One model call has this long to answer before the run gives up on it. */
export const CLAUDE_TIMEOUT_MS = 120000;

/**
 * The flags that empty a `claude -p` call of everything except the task.
 *
 * A default call carries Claude Code's tool schemas, its skills, and the
 * `CLAUDE.md` and memory index of whatever directory it runs in. Measured from
 * this repository, a call whose whole reply is the word `ok` costs **45,805**
 * input tokens; with these flags and a scratch cwd it costs **2,546**.
 *
 * Both halves are needed and neither substitutes for the other: the flags do
 * not stop `CLAUDE.md` loading (24,034 tokens from the repo root with them) and
 * a scratch cwd does not strip the tool schemas (23,244 tokens with those). The
 * cwd half is `scratchDir` below.
 *
 * `--safe-mode` is the third piece, and it is about the operator's own machine
 * rather than about this repository: a `SessionStart` hook fires on every
 * `claude -p` call, and a plugin that injects text is then billed once per row.
 * One installed here cost a measured **1,980 input tokens a call**, which is
 * more than the packet. The flag drops hooks, plugins and output styles and
 * leaves session authentication alone, so nothing this engine needs goes with
 * them. It does **not** stop the structured output retry below.
 *
 * `--bare` looks like the one flag for all of this and must not be used: it
 * skips `CLAUDE.md` discovery and auto-memory, but it also refuses OAuth and
 * demands `ANTHROPIC_API_KEY`, which is the billing this engine exists to
 * avoid. A `--bare` call with no key set returns an empty reply and zero usage.
 */
export const MINIMAL_ARGS = [
  '--tools',
  '',
  '--disable-slash-commands',
  '--strict-mcp-config',
  '--no-session-persistence',
  '--safe-mode',
];

/**
 * What `--json-schema` costs when the model gets the call shape wrong.
 *
 * `--json-schema` is not a response format here. The CLI turns it into a
 * synthetic tool named `StructuredOutput` and makes the model call it, so a
 * tool input that fails the schema comes back as an error tool result and the
 * CLI **sends the whole prompt a second time**. That second request is billed
 * and is nearly invisible: `is_error` stays false, `stop_reason` stays
 * `tool_use`, and `usage.iterations[]` lists only the last request, so the one
 * signal is `usage.input_tokens` exceeding `iterations[0].input_tokens` by
 * about a whole prompt.
 *
 * Measured on the suggestions prompt and schema, six calls each: sonnet 5
 * retried **five times out of six** and haiku 4.5 **none**. Over a thirty row
 * run it was 21 of 30, and 39% of the sonnet dollars. What sonnet sends on the
 * failing call is the right decision in the wrong wrapper: the payload
 * stringified under `parameters`, `input` or `StructuredOutput`, or the literal
 * `{"$PARAMETER_NAME":"$PARAMETER_VALUE"}` template. It is a serialization
 * failure and not a judgment one.
 *
 * These four sentences fix it: measured 0 retries in 16 calls afterwards, the
 * same decisions, and $0.0367 a call down to $0.0157 with `--safe-mode`. There
 * is no flag for retry count or for validation strictness, so a sentence is the
 * whole of the fix. It is sent only when a schema is, because without one there
 * is no tool to name, and it belongs to this adapter rather than to a decider's
 * `prompt.md` because the Messages API adapter has no such tool.
 */
/**
 * The keywords the Messages API refuses at the top level of a tool schema.
 *
 * `--json-schema` is not a response format (see above): the CLI turns it into a
 * synthetic tool named `StructuredOutput`, and a tool's `input_schema` is held
 * to a narrower subset of JSON Schema than a response format is. An alternation
 * at the root of one is rejected outright:
 *
 *     API Error: 400 tools.11.custom.input_schema: input_schema does not
 *     support oneOf, allOf, or anyOf at the top level
 *
 * What that looks like from here is not an error message. The CLI answers
 * `terminal_reason: api_error` with zero tokens and exits 1 with an empty
 * stderr, so a run dies on its first row after three retries having been told
 * nothing at all.
 */
export const ROOT_ALTERNATION_KEYWORDS = ['anyOf', 'oneOf', 'allOf'];

/**
 * A schema this adapter can send, which is the caller's minus a root
 * alternation.
 *
 * Nothing is lost by dropping it. A decider that writes one writes it beside a
 * root that already describes every field of every answer, precisely so that an
 * engine which cannot read the alternatives is no worse off than it was before
 * they existed (`curation-suggestions`, plan 0003). Ollama is the engine the
 * alternation is for: llama.cpp reads `anyOf` before `properties` and builds a
 * grammar that cannot emit a wrong shape at all, which took the re-asks of an
 * eighty row run from 31 to 8. This adapter is held to the loose root and to
 * the validators behind it, exactly as it was before the alternatives existed.
 *
 * Only the root is touched. An alternation nested inside a property is what the
 * API refuses only at the top level, so it is left alone, and a schema with no
 * root alternation is passed through as it arrived.
 */
export function toolInputSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return schema;
  }
  if (!ROOT_ALTERNATION_KEYWORDS.some((keyword) => keyword in schema)) {
    return schema;
  }
  const copy = { ...schema };
  for (const keyword of ROOT_ALTERNATION_KEYWORDS) {
    delete copy[keyword];
  }
  return copy;
}

export const TOOL_SHAPE_HINT = [
  '',
  '## How to send your answer',
  '',
  'You answer by calling the `StructuredOutput` tool exactly once. The object',
  'described above **is** the argument set of that call: pass every field of it',
  'as a top level argument. Never wrap them under a `parameter`, `parameters`,',
  '`input` or `StructuredOutput` key, and never pass the object as a JSON',
  'string. Never emit a placeholder name such as `$PARAMETER_VALUE`, and do not',
  'write the JSON as text before you call the tool.',
].join('\n');

/**
 * A directory with no `CLAUDE.md`, which is what the spawn runs in.
 *
 * One per engine rather than one per call: the flags and the system prompt are
 * identical on every call, so an unchanging prefix is what lets the server side
 * cache serve it. Measured across three separate processes, the 2,546 token
 * prefix came back as `read 2544, write 0` every time, at $0.00055 a call.
 */
export function makeScratchDir() {
  return mkdtempSync(join(tmpdir(), 'curation-claude-'));
}

/**
 * The pictures of one call, written into the scratch directory (plan 0004).
 *
 * `claude -p` has no image flag. There is no `--image`, and `--file` downloads
 * a file resource by id, which is not this. The only way a picture reaches the
 * model is the **Read tool** pointed at a path, so the bytes the caller handed
 * over as base64 are written to disk here and the paths are what the prompt
 * names.
 *
 * They go in the scratch directory the engine already makes and the caller
 * already removes, so the pictures are removed with it and nothing new has to
 * be cleaned up. The names are `image_1` upwards, in the order the caller
 * passed them, with the extension of the media type, because the Read tool
 * decides what a file is from its extension.
 */
export function writeImages(dir, images) {
  return images.map((image, index) => {
    const path = join(
      dir,
      `image_${index + 1}${IMAGE_EXTENSIONS[image.mediaType]}`
    );
    writeFileSync(path, Buffer.from(image.data, 'base64'));
    return path;
  });
}

/**
 * `MINIMAL_ARGS` with the Read tool put back, and the scratch directory
 * allowed.
 *
 * This is the one place plan 0001's work is undone, and only for a call that
 * carries a picture. `--tools ''` is half of why a call whose whole reply is
 * `ok` costs 2,546 input tokens rather than 45,805, so exactly one tool comes
 * back and every call with no image keeps the empty list. `--add-dir` is
 * needed beside it because the scratch directory is the cwd of the spawn but
 * the Read tool is still held to the directories it was given.
 */
export function imageToolArgs(dir) {
  const args = [...MINIMAL_ARGS];
  args[args.indexOf('--tools') + 1] = 'Read';
  return [...args, '--add-dir', dir];
}

/**
 * The one line put in front of the prompt, naming the files in order.
 *
 * The model is holding a prompt about a page and a tool that reads files, and
 * nothing joins the two unless the prompt says where the page is. One line is
 * the whole of it: the caller's prompt is about the picture and does not need
 * rewriting to mention a path.
 */
export function imagePromptLine(paths) {
  return `Read these image files with the Read tool before you answer, in this order: ${paths.join(', ')}`;
}

/**
 * The child environment a `claude -p` call runs in.
 *
 * `ANTHROPIC_API_KEY` is deleted, so the call bills the operator's logged in
 * Claude session even when a key is exported globally. An operator who wants
 * the key billed says so with `--engine api`, and types a word to prove it.
 *
 * **`DISABLE_PROMPT_CACHING` is set, and the cache is a loss here without it.**
 * `claude -p` puts its cache breakpoint at the end of the request, after the
 * packet, and it takes no flag that moves it. Every row is a different packet,
 * so the prefix never matches: measured over four consecutive rows, every call
 * wrote about 3,478 tokens and read **zero**. A write is $4 per MTok against $2
 * for ordinary input, so paying it for an entry nothing ever reads doubles the
 * bill. With the variable set the same four rows sent 3,478 as plain input and
 * wrote nothing.
 *
 * An earlier reading of `read 2544, write 0` came from asking the same question
 * four times, where the whole request matched byte for byte. That is not this
 * workload. The api engine is the one that caches properly, because it can put
 * `cache_control` on the system block alone and leave the packet outside it.
 */
export function claudeChildEnv(env) {
  const copy = { ...env };
  const hadKey =
    typeof copy.ANTHROPIC_API_KEY === 'string' && copy.ANTHROPIC_API_KEY !== '';
  delete copy.ANTHROPIC_API_KEY;
  copy.DISABLE_PROMPT_CACHING = '1';
  return { env: copy, hadKey };
}

/**
 * The reply text of a `claude -p --output-format json` envelope.
 *
 * The shape was read off one live call rather than assumed: the envelope is one
 * JSON object carrying `type: "result"`, `subtype`, `is_error`, a `usage` block
 * in the Messages API's own snake case, and the reply text in `result`.
 */
export function readClaudeEnvelope(stdout) {
  const text = String(stdout ?? '').trim();
  if (text === '') {
    return { ok: false, error: 'the CLI answered nothing on stdout' };
  }
  let envelope;
  try {
    envelope = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      error: `the CLI answered something that is not JSON: ${String(error.message ?? error)}`,
    };
  }
  if (envelope?.is_error === true || envelope?.subtype === 'error') {
    return {
      ok: false,
      error: `the CLI reported an error: ${envelope?.result ?? envelope?.subtype ?? 'no detail'}`,
    };
  }
  if (typeof envelope?.result !== 'string') {
    return { ok: false, error: 'the envelope carried no result text' };
  }
  return { ok: true, text: envelope.result, usage: envelope.usage ?? null };
}

/**
 * The reason a failed call's JSON envelope gives, or an empty string when the
 * output is not one.
 */
export function envelopeReason(stdout) {
  try {
    const envelope = JSON.parse(stdout);
    return typeof envelope?.result === 'string' ? envelope.result.trim() : '';
  } catch {
    return '';
  }
}

/**
 * The default engine: one locally installed Claude Code CLI per call.
 *
 * `spawn` is injected in every test and answers `{ code, stdout, stderr }` for
 * a command, its arguments, its stdin and its environment.
 */
export function makeClaudeEngine({
  spawn,
  env = process.env,
  model = DEFAULT_MODEL,
  effort = DEFAULT_EFFORT,
  timeoutMs = CLAUDE_TIMEOUT_MS,
  stderr = process.stderr,
  usage = null,
  sleep = defaultSleep,
  retryDelays = RETRY_DELAYS,
  scratchDir = null,
  signal = null,
  writeFile = writeFileSync,
}) {
  const { env: childEnv, hadKey } = claudeChildEnv(env);
  let noticed = false;
  // Made on the first call rather than here, so constructing an engine that is
  // never asked anything leaves no directory behind.
  let cwd = scratchDir;
  // The system prompt goes to a file rather than an argument: a whole
  // vocabulary of categories and private labels passes the 32 KB a Windows
  // command line holds, and the spawn then fails with ENAMETOOLONG before the
  // CLI starts. One file per distinct text, written on its first use.
  const systemFiles = new Map();
  function systemFileFor(text) {
    let path = systemFiles.get(text);
    if (path === undefined) {
      path = join(cwd, `system-${systemFiles.size + 1}.md`);
      writeFile(path, text);
      systemFiles.set(text, path);
    }
    return path;
  }

  async function ask(
    prompt,
    { system = null, schema = null, images = [] } = {}
  ) {
    // Before the scratch directory is made, so a call refused for a media type
    // this library does not carry leaves nothing behind.
    const pictures = checkImages(images);
    if (hadKey && !noticed) {
      noticed = true;
      stderr.write(
        'ANTHROPIC_API_KEY is set and is being ignored: this run bills your Claude session. Use --engine api to bill the key.\n'
      );
    }

    if (cwd === null) {
      cwd = makeScratchDir();
    }

    // `--system-prompt-file` replaces Claude Code's own system prompt rather than
    // appending to it, which is what makes the decider's rules the whole of
    // the model's standing context. `--append-system-prompt` would keep both.
    const withHint =
      system && schema ? `${system}\n${TOOL_SHAPE_HINT}` : system;
    // A text ask is unchanged byte for byte: the files are not written, the
    // arguments are `MINIMAL_ARGS` as they were, and the prompt is the
    // caller's own. Everything about the picture path costs nothing when there
    // is no picture.
    const paths = pictures.length ? writeImages(cwd, pictures) : [];
    const stdin = paths.length
      ? `${imagePromptLine(paths)}\n\n${prompt}`
      : prompt;
    const args = [
      '-p',
      '--output-format',
      'json',
      '--model',
      model,
      ...(effort ? ['--effort', effort] : []),
      ...(withHint ? ['--system-prompt-file', systemFileFor(withHint)] : []),
      // The schema goes through `toolInputSchema` and never raw: a root
      // alternation is a 400 from the API and an empty stderr from the CLI.
      ...(schema
        ? ['--json-schema', JSON.stringify(toolInputSchema(schema))]
        : []),
      ...(paths.length ? imageToolArgs(cwd) : MINIMAL_ARGS),
    ];

    const text = await withRetries(
      async () => {
        let answer;
        try {
          answer = await spawn('claude', args, {
            input: stdin,
            env: childEnv,
            cwd,
            timeoutMs,
            signal,
          });
        } catch (error) {
          if (signal?.aborted) {
            throw stopReason(signal);
          }
          return { ok: false, error: String(error?.message ?? error) };
        }
        if (answer.code !== 0) {
          // Ctrl+C reaches the whole terminal, so the child of the attempt in
          // flight dies of the same keystroke. That is a stop, not a failure
          // worth retrying.
          if (signal?.aborted) {
            throw stopReason(signal);
          }
          // `--output-format json` reports its own failures on stdout, with
          // an empty stderr: an expired sign in is `exit 1` and nothing more
          // unless the envelope's reason is read too.
          const reason =
            (answer.stderr || '').trim() || envelopeReason(answer.stdout);
          return {
            ok: false,
            error: `exit ${answer.code}: ${reason.slice(0, 500)}`,
          };
        }
        const read = readClaudeEnvelope(answer.stdout);
        if (!read.ok) {
          return { ok: false, error: read.error };
        }
        if (usage) {
          addUsage(usage, read.usage);
        }
        return { ok: true, value: read.text };
      },
      { name: 'claude', sleep, retryDelays, signal }
    );

    return { text };
  }

  return {
    name: 'claude',
    model,
    effort,
    // One call is one `claude -p` process with a session behind it, and this
    // adapter has no measurement saying that several of them at once answer
    // sooner. One is the honest answer, and the two list calls below are the
    // shared defaults rather than a pool this adapter invented for itself.
    batchSize: 1,
    // A round of one, for the same reason. A round wider than the pool is worth
    // having where the pool refills itself while the caller is busy, and a pool
    // of one has nothing to refill: every row of a wider round would sit in a
    // queue here rather than be worked on sooner.
    roundSize: 1,
    ask,
    askEach: (prompts, options = {}) =>
      askEachInOrder(ask, prompts, options, signal),
    askMany: (prompts, options = {}) =>
      askManyInOrder(ask, prompts, options, signal),
  };
}
