import assert from 'node:assert/strict';
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  appendDecision,
  createRun,
  decisionsPath,
  loadRun,
  readJsonl,
  statePath,
} from './run-dir.mjs';

const DIA = { supermarketId: 's-dia', name: 'Dia' };
const DEZA = { supermarketId: 's-deza', name: 'Deza' };

/** A run two rows into its first chain, the second row a CREATE. */
function walkedRun() {
  const dir = mkdtempSync(join(tmpdir(), 'curation-suggestions-run-'));
  let state = createRun(dir, {
    runId: 'r1',
    mainUrl: 'http://main',
    rehearsalUrl: 'http://rehearsal',
    mainUser: 'auto-curator',
    model: 'claude-sonnet-5-5',
    local: false,
    chains: [DIA, DEZA],
    supermarkets: [{ id: 's-dia' }, { id: 's-deza' }],
    total: 40,
  });
  state = appendDecision(dir, state, { entryId: 'e1', decision: 'REVIEW' });
  appendDecision(dir, state, {
    entryId: 'e2',
    decision: 'CREATE',
    ref: 'ref-e2',
    rehearsalItemId: 'item-2',
  });
  return dir;
}

test('a state a power cut left as zero bytes is rebuilt from the header', () => {
  const dir = walkedRun();
  writeFileSync(statePath(dir), '\0'.repeat(400));

  const { state, records } = loadRun(dir);

  assert.equal(state.runId, 'r1');
  assert.equal(state.mainUser, 'auto-curator');
  assert.equal(state.model, 'claude-sonnet-5-5');
  assert.equal(state.total, 40);
  assert.deepEqual(state.supermarkets, [{ id: 's-dia' }, { id: 's-deza' }]);
  // Every chain starts again from its top, and the decided rows are skipped.
  assert.deepEqual(
    state.chains.map((chain) => [chain.supermarketId, chain.cursor]),
    [
      ['s-dia', null],
      ['s-deza', null],
    ]
  );
  assert.equal(state.chainIndex, 0);
  assert.deepEqual(state.decidedIds, ['e1', 'e2']);
  assert.deepEqual(state.createdRefs, { 'ref-e2': 'item-2' });
  assert.equal(records.length, 2);
  // The rebuilt state is on disk, so the next step reads it as usual.
  assert.equal(JSON.parse(readFileSync(statePath(dir), 'utf8')).runId, 'r1');
});

test('a broken state of a run with no start record says how to rebuild it', () => {
  const dir = walkedRun();
  const [header, ...rest] = readJsonl(decisionsPath(dir));
  delete header.start;
  writeFileSync(
    decisionsPath(dir),
    [header, ...rest].map((line) => `${JSON.stringify(line)}\n`).join('')
  );
  writeFileSync(statePath(dir), '');

  assert.throws(() => loadRun(dir), /no start record to rebuild it from/);
});

test('a decision cut short at the end is dropped and the next one lands on a line of its own', () => {
  const dir = walkedRun();
  appendFileSync(decisionsPath(dir), '{"entryId":"e3","decis');

  const { state } = loadRun(dir);
  assert.deepEqual(state.decidedIds, ['e1', 'e2']);

  // e3 is decided again, and the file reads whole afterwards.
  appendDecision(dir, state, { entryId: 'e3', decision: 'LINK' });
  assert.deepEqual(
    readJsonl(decisionsPath(dir)).map((line) => line.entryId ?? 'header'),
    ['header', 'e1', 'e2', 'e3']
  );
});

test('a run directory holding a run is refused, even with its state broken', () => {
  const dir = walkedRun();
  writeFileSync(statePath(dir), '');

  assert.throws(
    () =>
      createRun(dir, {
        runId: 'r2',
        mainUrl: 'http://main',
        rehearsalUrl: 'http://rehearsal',
        chains: [DIA],
      }),
    /already holds run \(unreadable\)/
  );
});
