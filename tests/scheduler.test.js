'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FlowStore } = require('../src/store');
const { Scheduler } = require('../src/scheduler');

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowforge-sched-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const INTERVAL_DEF = {
  name: 'ticker',
  trigger: { type: 'interval', everyMs: 60000 },
  nodes: [{ id: 'say', type: 'log', message: 'tick' }],
};

const MANUAL_DEF = {
  name: 'manual-one',
  trigger: { type: 'manual' },
  nodes: [{ id: 'say', type: 'log', message: 'hi' }],
};

test('scheduler ignores non-interval workflows', (t) => {
  const store = new FlowStore(tmpDir(t)).load();
  store.saveWorkflow(MANUAL_DEF);
  const sched = new Scheduler(store);
  assert.deepEqual(sched.tick(1000), []);
});

test('scheduler fires an interval workflow once it is due', async (t) => {
  const store = new FlowStore(tmpDir(t)).load();
  store.saveWorkflow(INTERVAL_DEF);
  const sched = new Scheduler(store);
  // First sighting only schedules it; nothing fires yet.
  assert.deepEqual(sched.tick(1000), []);
  assert.deepEqual(sched.tick(30000), []);
  // Past the first interval: fires, then re-arms for the next interval.
  assert.deepEqual(sched.tick(61001), ['ticker']);
  assert.deepEqual(sched.tick(61002), []);
  // Runs are recorded asynchronously; wait a tick for the promise chain.
  await new Promise((resolve) => setTimeout(resolve, 50));
  const runs = store.listRuns('ticker');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, 'succeeded');
  assert.deepEqual(runs[0].log, ['tick']);
});

test('scheduler start/stop controls the timer', (t) => {
  const store = new FlowStore(tmpDir(t)).load();
  const sched = new Scheduler(store, { tickMs: 50 });
  sched.start();
  assert.ok(sched.timer !== null);
  sched.stop();
  assert.equal(sched.timer, null);
});
