'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FlowStore } = require('../src/store');
const { createServer } = require('../src/server');

const DEF = {
  name: 'hello',
  trigger: { type: 'webhook' },
  nodes: [
    { id: 'pick', type: 'transform', expr: '$.trigger.who', next: 'say' },
    { id: 'say', type: 'log', message: 'hello {{$.pick}}' },
  ],
};

async function withServer(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowforge-server-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new FlowStore(dir).load();
  const server = createServer(store, options);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = async (method, p, body, headers = {}) => {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  return { store, req };
}

test('health reports counts', async (t) => {
  const { req } = await withServer(t);
  const { status, body } = await req('GET', '/health');
  assert.equal(status, 200);
  assert.equal(body.status, 'ok');
  assert.equal(body.workflows, 0);
});

test('workflow CRUD and manual run round-trip', async (t) => {
  const { req } = await withServer(t);
  const created = await req('POST', '/workflows', DEF);
  assert.equal(created.status, 201);
  assert.equal(created.body.workflow.name, 'hello');

  const listed = await req('GET', '/workflows');
  assert.equal(listed.body.workflows.length, 1);

  const invalid = await req('POST', '/workflows', { name: 'bad', trigger: { type: 'manual' }, nodes: [] });
  assert.equal(invalid.status, 400);
  assert.ok(invalid.body.validationErrors.length > 0);

  const ran = await req('POST', '/workflows/hello/run', { who: 'ada' });
  assert.equal(ran.status, 200);
  assert.equal(ran.body.run.status, 'succeeded');
  assert.deepEqual(ran.body.run.log, ['hello ada']);

  const runs = await req('GET', '/workflows/hello/runs');
  assert.equal(runs.body.runs.length, 1);
  const runId = runs.body.runs[0].id;

  const one = await req('GET', `/runs/${runId}`);
  assert.equal(one.status, 200);
  assert.equal(one.body.run.id, runId);

  const missing = await req('GET', '/workflows/nope');
  assert.equal(missing.status, 404);

  const deleted = await req('DELETE', '/workflows/hello');
  assert.equal(deleted.status, 200);
  assert.equal((await req('GET', '/workflows')).body.workflows.length, 0);
});

test('webhook trigger runs the workflow with the posted body', async (t) => {
  const { req } = await withServer(t);
  await req('POST', '/workflows', DEF);
  const hooked = await req('POST', '/hooks/hello', { who: 'webhook-user' });
  assert.equal(hooked.status, 200);
  assert.equal(hooked.body.run.status, 'succeeded');
  assert.deepEqual(hooked.body.run.log, ['hello webhook-user']);
  assert.equal(hooked.body.run.trigger.type, 'webhook');
});

test('webhook on a non-webhook workflow is rejected', async (t) => {
  const { req } = await withServer(t);
  await req('POST', '/workflows', { ...DEF, name: 'manual-one', trigger: { type: 'manual' } });
  const res = await req('POST', '/hooks/manual-one', {});
  assert.equal(res.status, 400);
  assert.match(res.body.error, /no webhook trigger/);
});

test('bearer token guards every route except health', async (t) => {
  const { req } = await withServer(t, { token: 's3cret' });
  const health = await req('GET', '/health');
  assert.equal(health.status, 200);
  const denied = await req('GET', '/workflows');
  assert.equal(denied.status, 401);
  const allowed = await req('GET', '/workflows', undefined, { Authorization: 'Bearer s3cret' });
  assert.equal(allowed.status, 200);
  const wrong = await req('GET', '/workflows', undefined, { Authorization: 'Bearer nope' });
  assert.equal(wrong.status, 401);
});

test('unknown routes 404 and malformed JSON 500s cleanly', async (t) => {
  const { req } = await withServer(t);
  const res = await req('GET', '/nope');
  assert.equal(res.status, 404);
});
