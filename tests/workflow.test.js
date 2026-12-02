'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateWorkflow, startNodeId } = require('../src/workflow');

function base(overrides = {}) {
  return {
    name: 'demo',
    trigger: { type: 'manual' },
    nodes: [
      { id: 'a', type: 'log', message: 'hi', next: 'b' },
      { id: 'b', type: 'log', message: 'bye' },
    ],
    ...overrides,
  };
}

test('a minimal valid workflow passes', () => {
  assert.deepEqual(validateWorkflow(base()), []);
  assert.equal(startNodeId(base()), 'a');
});

test('name and trigger are required and well-formed', () => {
  assert.ok(validateWorkflow(base({ name: '' })).length > 0);
  assert.ok(validateWorkflow(base({ name: 'bad name!' })).length > 0);
  assert.ok(validateWorkflow(base({ trigger: { type: 'cron' } })).length > 0);
  assert.ok(validateWorkflow(base({ trigger: { type: 'interval', everyMs: 500 } })).length > 0);
  assert.ok(validateWorkflow(base({ trigger: { type: 'interval', everyMs: 60000 } })).length === 0);
  assert.ok(validateWorkflow({}) .length > 0);
  assert.ok(validateWorkflow(null).length > 0);
});

test('duplicate ids, unknown types and bad node fields are rejected', () => {
  assert.ok(validateWorkflow(base({ nodes: [
    { id: 'a', type: 'log', message: 'x', next: 'a' },
    { id: 'a', type: 'log', message: 'y' },
  ] })).some((e) => e.includes('duplicate')));
  assert.ok(validateWorkflow(base({ nodes: [{ id: 'a', type: 'email' }] }))
    .some((e) => e.includes('unknown type')));
  assert.ok(validateWorkflow(base({ nodes: [{ id: 'a', type: 'delay', ms: 999999 }] }))
    .some((e) => e.includes('delay')));
  assert.ok(validateWorkflow(base({ nodes: [{ id: 'a', type: 'http' }] }))
    .some((e) => e.includes('url')));
  assert.ok(validateWorkflow(base({ nodes: [{ id: 'a', type: 'branch', if: 'nonsense', then: 'a', else: 'a' }] }))
    .some((e) => e.includes('condition')));
});

test('dangling edges and branch arity are rejected', () => {
  assert.ok(validateWorkflow(base({ nodes: [
    { id: 'a', type: 'log', message: 'x', next: 'ghost' },
  ] })).some((e) => e.includes('unknown node')));
  assert.ok(validateWorkflow(base({ nodes: [
    { id: 'a', type: 'branch', if: '$.x exists', then: 'b' },
    { id: 'b', type: 'log', message: 'y' },
  ] })).some((e) => e.includes('both "then" and "else"')));
  assert.ok(validateWorkflow(base({ nodes: [
    { id: 'a', type: 'log', message: 'x', next: 'b', then: 'b' },
    { id: 'b', type: 'log', message: 'y' },
  ] })).some((e) => e.includes('only branch nodes')));
});

test('cycles are rejected', () => {
  const def = base({ nodes: [
    { id: 'a', type: 'log', message: 'x', next: 'b' },
    { id: 'b', type: 'log', message: 'y', next: 'a' },
  ] });
  assert.ok(validateWorkflow(def).some((e) => e.includes('cycle')));
});

test('two start nodes and unreachable nodes are rejected', () => {
  const twoStarts = base({ nodes: [
    { id: 'a', type: 'log', message: 'x' },
    { id: 'b', type: 'log', message: 'y' },
  ] });
  assert.ok(validateWorkflow(twoStarts).some((e) => e.includes('2 start nodes')));

  const unreachable = base({ nodes: [
    { id: 'a', type: 'log', message: 'x', next: 'b' },
    { id: 'b', type: 'log', message: 'y' },
    { id: 'c', type: 'log', message: 'z', next: 'b' },
  ] });
  // c is a second start node, so the start-node check fires first
  assert.ok(validateWorkflow(unreachable).length > 0);
});

test('branch workflows validate and pick the right start node', () => {
  const def = {
    name: 'branched',
    trigger: { type: 'webhook' },
    nodes: [
      { id: 'check', type: 'branch', if: '$.trigger.ok == true', then: 'yes', else: 'no' },
      { id: 'yes', type: 'log', message: 'yes' },
      { id: 'no', type: 'log', message: 'no' },
    ],
  };
  assert.deepEqual(validateWorkflow(def), []);
  assert.equal(startNodeId(def), 'check');
});
