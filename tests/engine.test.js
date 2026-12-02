'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { runWorkflow } = require('../src/engine');

function stubFetch(response, seen) {
  return async (url, opts) => {
    if (seen) seen.push({ url, opts });
    return response;
  };
}

test('linear workflow runs every node and records per-step output', async () => {
  const def = {
    name: 'linear',
    trigger: { type: 'manual' },
    nodes: [
      { id: 'pick', type: 'transform', expr: '$.trigger.user', next: 'say' },
      { id: 'say', type: 'log', message: 'hello {{$.pick}}' },
    ],
  };
  const run = await runWorkflow(def, { trigger: { type: 'manual', payload: { user: 'ada' } } });
  assert.equal(run.status, 'succeeded');
  assert.equal(run.workflow, 'linear');
  assert.equal(run.steps.length, 2);
  assert.equal(run.steps[0].output, 'ada');
  assert.deepEqual(run.log, ['hello ada']);
  assert.equal(run.output.message, 'hello ada');
  assert.ok(run.durationMs >= 0);
  assert.ok(run.id.length > 0);
});

test('branch follows then on true and else on false', async () => {
  const def = {
    name: 'branched',
    trigger: { type: 'manual' },
    nodes: [
      { id: 'check', type: 'branch', if: '$.trigger.score > 10', then: 'big', else: 'small' },
      { id: 'big', type: 'log', message: 'big' },
      { id: 'small', type: 'log', message: 'small' },
    ],
  };
  const hi = await runWorkflow(def, { trigger: { type: 'manual', payload: { score: 42 } } });
  assert.equal(hi.status, 'succeeded');
  assert.deepEqual(hi.steps.map((s) => s.node), ['check', 'big']);
  assert.equal(hi.steps[0].output.taken, true);

  const lo = await runWorkflow(def, { trigger: { type: 'manual', payload: { score: 2 } } });
  assert.deepEqual(lo.steps.map((s) => s.node), ['check', 'small']);
  assert.equal(lo.steps[0].output.taken, false);
});

test('set stores vars and later nodes read them via $.vars', async () => {
  const def = {
    name: 'vars',
    trigger: { type: 'manual' },
    nodes: [
      { id: 'put', type: 'set', key: 'greeting', value: 'hi {{$.trigger.name}}', next: 'say' },
      { id: 'say', type: 'log', message: '{{$.vars.greeting}}!' },
    ],
  };
  const run = await runWorkflow(def, { trigger: { type: 'manual', payload: { name: 'bob' } } });
  assert.equal(run.status, 'succeeded');
  assert.deepEqual(run.log, ['hi bob!']);
});

test('a failing node stops the run and is recorded', async () => {
  const failingFetch = async () => { throw new Error('connection refused'); };
  const def = {
    name: 'fails',
    trigger: { type: 'manual' },
    nodes: [
      { id: 'fetch', type: 'http', url: 'http://127.0.0.1:9/x', next: 'say' },
      { id: 'say', type: 'log', message: 'never reached' },
    ],
  };
  const run = await runWorkflow(def, { httpFetch: failingFetch });
  assert.equal(run.status, 'failed');
  assert.equal(run.steps.length, 1);
  assert.equal(run.steps[0].status, 'failed');
  assert.match(run.steps[0].error, /connection refused/);
  assert.deepEqual(run.log, []);
});

test('http node sends method, headers and interpolated body', async () => {
  const seen = [];
  const def = {
    name: 'http-node',
    trigger: { type: 'manual' },
    nodes: [
      {
        id: 'post', type: 'http', method: 'POST',
        url: 'https://example.test/echo/{{$.trigger.id}}',
        headers: { 'X-Trace': '{{$.trigger.trace}}' },
        body: '{"n": {{$.trigger.n}}}',
      },
    ],
  };
  const run = await runWorkflow(def, {
    trigger: { type: 'manual', payload: { id: '7', trace: 't-1', n: 3 } },
    httpFetch: stubFetch({ status: 201, ok: true, headers: {}, body: { saved: true } }, seen),
  });
  assert.equal(run.status, 'succeeded');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'https://example.test/echo/7');
  assert.equal(seen[0].opts.method, 'POST');
  assert.equal(seen[0].opts.headers['X-Trace'], 't-1');
  assert.equal(seen[0].opts.body, '{"n": 3}');
  assert.equal(seen[0].opts.headers['Content-Type'], 'application/json');
  assert.deepEqual(run.output.body, { saved: true });
});

test('delay node waits at least the requested time', async () => {
  const def = {
    name: 'delays',
    trigger: { type: 'manual' },
    nodes: [{ id: 'wait', type: 'delay', ms: 50, next: 'done' }, { id: 'done', type: 'log', message: 'ok' }],
  };
  const started = Date.now();
  const run = await runWorkflow(def);
  assert.equal(run.status, 'succeeded');
  assert.ok(Date.now() - started >= 45);
  assert.equal(run.steps[0].output.delayedMs, 50);
});

test('default fetch transport works against a real local server', async (t) => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ hello: 'world' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = server.address().port;
  const def = {
    name: 'real-http',
    trigger: { type: 'manual' },
    nodes: [
      { id: 'get', type: 'http', url: `http://127.0.0.1:${port}/ping`, next: 'pick' },
      { id: 'pick', type: 'transform', expr: '$.get.body.hello' },
    ],
  };
  const run = await runWorkflow(def);
  assert.equal(run.status, 'succeeded');
  assert.equal(run.output, 'world');
});
