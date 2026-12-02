'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FlowStore, MAX_RUNS } = require('../src/store');

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowforge-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const DEF = {
  name: 'demo',
  trigger: { type: 'manual' },
  nodes: [{ id: 'a', type: 'log', message: 'hi' }],
};

test('workflows persist across store instances', (t) => {
  const dir = tmpDir(t);
  const store = new FlowStore(dir).load();
  store.saveWorkflow(DEF);
  assert.equal(store.getWorkflow('demo').trigger.type, 'manual');
  assert.equal(store.listWorkflows().length, 1);

  const reopened = new FlowStore(dir).load();
  assert.deepEqual(reopened.getWorkflow('demo'), DEF);
  assert.equal(reopened.deleteWorkflow('demo'), true);
  assert.equal(reopened.deleteWorkflow('demo'), false);
  assert.equal(new FlowStore(dir).load().listWorkflows().length, 0);
});

test('invalid workflows are rejected and not stored', (t) => {
  const dir = tmpDir(t);
  const store = new FlowStore(dir).load();
  assert.throws(
    () => store.saveWorkflow({ name: 'bad', trigger: { type: 'manual' }, nodes: [] }),
    /invalid workflow/,
  );
  assert.equal(store.listWorkflows().length, 0);
});

test('runs are stored newest-first and capped', (t) => {
  const dir = tmpDir(t);
  const store = new FlowStore(dir).load();
  for (let i = 0; i < MAX_RUNS + 5; i++) {
    store.addRun({ id: `run-${i}`, workflow: i % 2 === 0 ? 'demo' : 'other', status: 'succeeded' });
  }
  assert.equal(store.listRuns().length, MAX_RUNS);
  assert.equal(store.listRuns()[0].id, `run-${MAX_RUNS + 4}`);
  assert.equal(store.listRuns('demo').every((r) => r.workflow === 'demo'), true);
  assert.equal(store.getRun('run-1'), null); // evicted by the cap
  assert.equal(store.getRun(`run-${MAX_RUNS + 4}`).status, 'succeeded');

  const reopened = new FlowStore(dir).load();
  assert.equal(reopened.listRuns().length, MAX_RUNS);
});

test('a corrupted store file fails loudly on load', (t) => {
  const dir = tmpDir(t);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'flowforge.json'), '{not json');
  assert.throws(() => new FlowStore(dir).load(), SyntaxError);
});
