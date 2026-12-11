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

/** A run two products in, the second a CREATE_GROUP. */
function walkedRun() {
  const dir = mkdtempSync(join(tmpdir(), 'curation-groups-run-'));
  let state = createRun(dir, {
    runId: 'g1',
    mainUrl: 'http://main',
    rehearsalUrl: 'http://rehearsal',
    mainUser: 'auto-curator',
    model: 'claude-sonnet-5-5',
    total: 12,
    limit: 5,
  });
  state = appendDecision(dir, state, { itemId: 'i1', decision: 'REVIEW' });
  appendDecision(dir, state, {
    itemId: 'i2',
    decision: 'CREATE_GROUP',
    ref: 'ref-i2',
    rehearsalGroupId: 'group-2',
  });
  return dir;
}

test('a state a power cut left as zero bytes is rebuilt from the header', () => {
  const dir = walkedRun();
  writeFileSync(statePath(dir), '\0'.repeat(200));

  const { state } = loadRun(dir);

  assert.equal(state.runId, 'g1');
  assert.equal(state.mainUser, 'auto-curator');
  assert.equal(state.total, 12);
  assert.equal(state.limit, 5);
  assert.equal(state.cursor, null);
  assert.deepEqual(state.decidedIds, ['i1', 'i2']);
  assert.deepEqual(state.createdRefs, { 'ref-i2': 'group-2' });
  assert.equal(JSON.parse(readFileSync(statePath(dir), 'utf8')).runId, 'g1');
});

test('a decision cut short at the end is dropped and the next one lands on a line of its own', () => {
  const dir = walkedRun();
  appendFileSync(decisionsPath(dir), '{"itemId":"i3"');

  const { state } = loadRun(dir);
  appendDecision(dir, state, { itemId: 'i3', decision: 'REVIEW' });

  assert.deepEqual(
    readJsonl(decisionsPath(dir)).map((line) => line.itemId ?? 'header'),
    ['header', 'i1', 'i2', 'i3']
  );
});
