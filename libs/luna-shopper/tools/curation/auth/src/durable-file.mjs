/**
 * Run directory writes that a crash or a power cut cannot leave half done.
 *
 * Every curation tool keeps its run in files, and every one of them is read
 * back by a resume. A plain `writeFileSync` over an existing file is not safe
 * for that: the file is truncated first and filled after, and the operating
 * system may hold the new bytes in memory for seconds. A power cut in that
 * window left a `state.json` of zero bytes on 2026-12-09, and the resume
 * refused the run. So:
 *
 * - A file that is rewritten whole goes to a temporary file beside it, is
 *   flushed to the disk, and only then renamed over the old one. A rename is
 *   all or nothing on NTFS and on the Linux filesystems, so a reader finds the
 *   old file or the new one, never a mix and never an empty one.
 * - A line appended to a JSONL file is flushed before the call returns, so a
 *   decision the caller was told is recorded survives a power cut.
 * - A JSONL file read back drops a broken last line: the one write a crash can
 *   cut short in an append only file. A broken line anywhere else is real
 *   damage and still throws.
 *
 * It lives in this library because every curation tool already depends on it.
 */

import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from 'node:fs';

/** How often a rename is tried while another process holds the file open. */
const RENAME_TRIES = 5;
const RENAME_WAIT_MS = 50;

/** The codes Windows answers while a scanner or a reader holds the target. */
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);

function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function writeAndFlush(path, flags, text) {
  const fd = openSync(path, flags);
  try {
    writeSync(fd, text, null, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Writes a file whole: to `<path>.tmp`, flushed, then renamed over `path`.
 *
 * `rename` is injectable for the tests, which make it fail to show the old
 * file survives.
 */
export function replaceFileDurably(path, text, { rename = renameSync } = {}) {
  const temporary = `${path}.tmp`;
  writeAndFlush(temporary, 'w', text);
  for (let attempt = 1; ; attempt += 1) {
    try {
      rename(temporary, path);
      return;
    } catch (error) {
      if (!BUSY.has(error?.code) || attempt >= RENAME_TRIES) {
        throw error;
      }
      pause(RENAME_WAIT_MS * attempt);
    }
  }
}

/** Appends `text` to `path` and flushes it before returning. */
export function appendDurably(path, text) {
  writeAndFlush(path, 'a', text);
}

/**
 * The lines of a JSONL file, parsed, and whether its last line was broken.
 *
 * A power cut during an append can leave the last line cut short, or padded
 * with zero bytes where the filesystem had reserved the space. That line was
 * never recorded as far as the writer knew, so it is dropped and its row is
 * simply decided again. A line that does not parse anywhere before the last
 * one throws, with its number, because no crash produces that.
 */
export function readJsonlTolerant(path) {
  if (!existsSync(path)) {
    return { lines: [], torn: null };
  }
  const raw = readFileSync(path, 'utf8').split('\n');
  const numbered = raw
    .map((text, index) => ({
      text: text.replace(/\0/g, '').trim(),
      number: index + 1,
    }))
    .filter(({ text }) => text !== '');
  const lines = [];
  let torn = null;
  numbered.forEach(({ text, number }, index) => {
    try {
      lines.push(JSON.parse(text));
    } catch (error) {
      if (index < numbered.length - 1) {
        throw new Error(
          `${path} line ${number} is not JSON, and it is not the last line, so it is not a write a crash cut short: ${error.message}`
        );
      }
      torn = { number, text: text.slice(0, 200) };
    }
  });
  return { lines, torn };
}

/**
 * A JSON file, or `null` when it exists and does not parse.
 *
 * `null` means a broken file, the case a caller can rebuild from elsewhere. A
 * missing file throws as `readFileSync` does, because that is a different
 * problem: the run never started there.
 */
export function readJsonOrNull(path) {
  const text = readFileSync(path, 'utf8');
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
