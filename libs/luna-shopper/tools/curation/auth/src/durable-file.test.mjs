import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  appendDurably,
  readJsonlTolerant,
  readJsonOrNull,
  replaceFileDurably,
} from './durable-file.mjs';

function scratch() {
  return mkdtempSync(join(tmpdir(), 'curation-durable-'));
}

test('a whole file write replaces the old file and leaves no temporary', () => {
  const path = join(scratch(), 'state.json');
  writeFileSync(path, '{"step":1}\n');

  replaceFileDurably(path, '{"step":2}\n');

  assert.equal(readFileSync(path, 'utf8'), '{"step":2}\n');
  assert.equal(existsSync(`${path}.tmp`), false);
});

test('a write cut short before the rename leaves the old file whole', () => {
  const path = join(scratch(), 'state.json');
  writeFileSync(path, '{"step":1}\n');
  const crash = Object.assign(new Error('power cut'), { code: 'EIO' });

  assert.throws(
    () =>
      replaceFileDurably(path, '{"step":2}\n', {
        rename: () => {
          throw crash;
        },
      }),
    /power cut/
  );

  // The reader after the crash finds the last state that was complete.
  assert.equal(readFileSync(path, 'utf8'), '{"step":1}\n');
});

test('a rename refused while another process holds the file is tried again', () => {
  const path = join(scratch(), 'state.json');
  writeFileSync(path, '{"step":1}\n');
  let tries = 0;

  replaceFileDurably(path, '{"step":2}\n', {
    rename: (from, to) => {
      tries += 1;
      if (tries < 3) {
        throw Object.assign(new Error('busy'), { code: 'EPERM' });
      }
      renameSync(from, to);
    },
  });

  assert.equal(tries, 3);
  assert.equal(readFileSync(path, 'utf8'), '{"step":2}\n');
});

test('an append adds its line after the ones already there', () => {
  const path = join(scratch(), 'decisions.jsonl');
  appendDurably(path, '{"a":1}\n');
  appendDurably(path, '{"a":2}\n');

  assert.equal(readFileSync(path, 'utf8'), '{"a":1}\n{"a":2}\n');
});

test('a last line a crash cut short is dropped and reported', () => {
  const path = join(scratch(), 'decisions.jsonl');
  writeFileSync(path, '{"a":1}\n{"a":2}\n{"a":3,"na');

  const { lines, torn } = readJsonlTolerant(path);

  assert.deepEqual(lines, [{ a: 1 }, { a: 2 }]);
  assert.equal(torn.number, 3);
});

test('zero bytes a power cut left at the end are no line at all', () => {
  const path = join(scratch(), 'decisions.jsonl');
  writeFileSync(path, `{"a":1}\n${'\0'.repeat(64)}`);

  assert.deepEqual(readJsonlTolerant(path), { lines: [{ a: 1 }], torn: null });
});

test('a broken line before the last one is damage, not a crash, and throws', () => {
  const path = join(scratch(), 'decisions.jsonl');
  writeFileSync(path, '{"a":1}\n{"a":\n{"a":3}\n');

  assert.throws(() => readJsonlTolerant(path), /line 2 is not JSON/);
});

test('a missing JSONL file is no lines', () => {
  assert.deepEqual(readJsonlTolerant(join(scratch(), 'none.jsonl')), {
    lines: [],
    torn: null,
  });
});

test('a JSON file of zero bytes reads as null, a missing one throws', () => {
  const dir = scratch();
  const broken = join(dir, 'state.json');
  writeFileSync(broken, '\0'.repeat(32));

  assert.equal(readJsonOrNull(broken), null);
  assert.throws(() => readJsonOrNull(join(dir, 'none.json')), /ENOENT/);
});
