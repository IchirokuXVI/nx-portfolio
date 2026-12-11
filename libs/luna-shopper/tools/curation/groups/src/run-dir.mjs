/**
 * The run directory: the only state this library keeps (plan 0001).
 *
 * The same layout as `curation-suggestions`, with one difference: the walk is
 * one cursor rather than one per chain, because ungrouped products are a single
 * list and not a queue per supermarket.
 *
 * A killed run resumes for free because everything a subcommand needs is on
 * disk between invocations. There are two files and nothing else:
 *
 * - `state.json`: the run's identity, the two urls and the walk cursor.
 * - `decisions.jsonl`: a header line, then one line per decided product.
 *
 * The decided ids live in `state.json` *and* are recoverable from the JSONL, on
 * purpose. `state.json` is rewritten whole and could be lost to a kill between
 * the append and the rewrite, so `loadRun` reconciles the two and the JSONL
 * wins. A product already in the file is never asked about again.
 */

import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  appendDurably,
  readJsonlTolerant,
  readJsonOrNull,
  replaceFileDurably,
} from '../../auth/src/durable-file.mjs';

const STATE_FILE = 'state.json';
const DECISIONS_FILE = 'decisions.jsonl';
const REPORT_FILE = 'report.json';

export function statePath(dir) {
  return join(dir, STATE_FILE);
}

export function decisionsPath(dir) {
  return join(dir, DECISIONS_FILE);
}

export function reportPath(dir) {
  return join(dir, REPORT_FILE);
}

/**
 * Every non empty line of a JSONL file, parsed.
 *
 * A broken last line, the one write a crash can cut short, is left out: see
 * `readJsonlTolerant`. `loadRun` is what removes it from the file.
 */
export function readJsonl(path) {
  return readJsonlTolerant(path).lines;
}

function appendJsonl(path, value) {
  appendDurably(path, `${JSON.stringify(value)}\n`);
}

/**
 * The state a run starts with, from its header line.
 *
 * The header carries, under `start`, every field of the first state that a
 * later step cannot read back from the decisions. A `state.json` that a crash
 * left unreadable is rebuilt from it: the cursor starts again at the top of the
 * list, and every product the decisions file already holds is skipped.
 */
function initialState(header) {
  const { mainUser, local, total, limit } = header.start;
  return {
    runId: header.runId,
    mainUrl: header.mainUrl,
    rehearsalUrl: header.rehearsalUrl,
    // The username, never the password. A run directory is an ordinary
    // directory an operator may keep, copy or attach to a report.
    mainUser: mainUser ?? null,
    model: header.model ?? null,
    // Whether the model answering this run is on this machine. Recorded so a
    // report says what answered it, and so a resumed run reads the same answer.
    local: local === true,
    startedAt: header.startedAt,
    total: total ?? 0,
    // How many products this run will ask about, when the operator capped it.
    limit: limit ?? null,
    // The walk: the cursor of the page `next` is standing on, and whether the
    // list has run out.
    cursor: null,
    exhausted: false,
    decidedIds: [],
    createdRefs: {},
  };
}

/**
 * Starts a run directory, or refuses to overwrite one.
 *
 * A second `start` against a directory that already holds a run is an error
 * rather than a reset: the decisions in it are the expensive part of a run, and
 * silently truncating them is the one mistake nothing else could undo.
 */
export function createRun(
  dir,
  {
    runId,
    mainUrl,
    rehearsalUrl,
    mainUser,
    model,
    local = false,
    total,
    limit = null,
  }
) {
  mkdirSync(dir, { recursive: true });
  if (existsSync(statePath(dir))) {
    throw new Error(
      `${statePath(dir)} already holds run ${readJsonOrNull(statePath(dir))?.runId ?? '(unreadable)'}. Point --run-dir at a new directory, or continue this run with: npx nx run luna-shopper/curation-cli:curate -- --resume ${dir}`
    );
  }

  const header = {
    header: true,
    runId,
    mainUrl,
    rehearsalUrl,
    model: model ?? null,
    startedAt: new Date().toISOString(),
    start: {
      mainUser: mainUser ?? null,
      local: local === true,
      total: total ?? 0,
      limit,
    },
  };
  appendJsonl(decisionsPath(dir), header);

  const state = initialState(header);
  writeState(dir, state);
  return state;
}

export function writeState(dir, state) {
  replaceFileDurably(statePath(dir), `${JSON.stringify(state, null, 2)}\n`);
}

/**
 * The state, or the state rebuilt from the header when the file is broken.
 *
 * A missing file is still an error: no run was started there. A file that is
 * there and does not parse is what a crash leaves behind, from before the
 * writes went through a rename. It is rebuilt and written back, and the caller
 * reconciles it with the decisions as on every load.
 */
export function readState(dir) {
  const path = statePath(dir);
  if (!existsSync(path)) {
    throw new Error(`${path} does not exist. Start a run there first.`);
  }
  const state = readJsonOrNull(path);
  if (state !== null) {
    return state;
  }
  const header =
    readJsonl(decisionsPath(dir)).find((line) => line.header) ?? null;
  if (!header?.start) {
    throw new Error(
      `${path} is not readable, and the decisions file of this run has no start record to rebuild it from (runs started before 2026-12-10 lack it). Write a state by hand from the header of decisions.jsonl, with the cursor null: the decided products are read back from decisions.jsonl.`
    );
  }
  const rebuilt = initialState(header);
  writeState(dir, rebuilt);
  return rebuilt;
}

/**
 * The state, reconciled with what the decisions file actually holds.
 *
 * The JSONL is the record of truth for what was decided, because it is
 * appended before the state is rewritten. A broken last line is removed from
 * the file here, before the next append would turn it into a broken line in the
 * middle; its product was never recorded, and is decided again.
 */
export function loadRun(dir) {
  const state = readState(dir);
  const path = decisionsPath(dir);
  const { lines, torn } = readJsonlTolerant(path);
  if (torn) {
    replaceFileDurably(
      path,
      lines.map((line) => `${JSON.stringify(line)}\n`).join('')
    );
  }
  const header = lines.find((line) => line.header) ?? null;
  const records = lines.filter((line) => !line.header);

  const decidedIds = new Set(state.decidedIds ?? []);
  const createdRefs = { ...(state.createdRefs ?? {}) };
  for (const record of records) {
    decidedIds.add(record.itemId);
    if (record.ref && record.rehearsalGroupId) {
      createdRefs[record.ref] = record.rehearsalGroupId;
    }
  }

  return {
    state: { ...state, decidedIds: [...decidedIds], createdRefs },
    header,
    records,
  };
}

/** Appends one decided product and rewrites the state in that order. */
export function appendDecision(dir, state, record) {
  appendJsonl(decisionsPath(dir), record);
  const decidedIds = new Set(state.decidedIds ?? []);
  decidedIds.add(record.itemId);
  const createdRefs = { ...(state.createdRefs ?? {}) };
  if (record.ref && record.rehearsalGroupId) {
    createdRefs[record.ref] = record.rehearsalGroupId;
  }
  const next = { ...state, decidedIds: [...decidedIds], createdRefs };
  writeState(dir, next);
  return next;
}

export function writeReport(dir, report) {
  const path = reportPath(dir);
  replaceFileDurably(path, `${JSON.stringify(report, null, 2)}\n`);
  return path;
}
