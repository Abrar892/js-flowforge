'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePath, getPath, evalExpr, parseCondition, evalCondition } = require('../src/template');

test('parsePath splits dotted and indexed segments', () => {
  assert.deepEqual(parsePath('$.a.b[0].c'), ['a', 'b', 0, 'c']);
  assert.deepEqual(parsePath('$.trigger.body'), ['trigger', 'body']);
  assert.equal(parsePath('a.b'), null);
  assert.equal(parsePath('$.a..b'), null);
  assert.equal(parsePath('$.a b'), null);
  assert.equal(parsePath(''), null);
});

test('getPath reads nested values and returns undefined when missing', () => {
  const ctx = { trigger: { body: { items: [{ name: 'x' }] } }, count: 3 };
  assert.equal(getPath(ctx, '$.count'), 3);
  assert.equal(getPath(ctx, '$.trigger.body.items[0].name'), 'x');
  assert.equal(getPath(ctx, '$.trigger.missing'), undefined);
  assert.equal(getPath(ctx, '$.trigger.body.items[5]'), undefined);
  assert.equal(getPath(ctx, 'not-a-path'), undefined);
});

test('evalExpr returns the raw value for a bare path', () => {
  const ctx = { fetch: { body: { n: 42, tags: ['a'] } } };
  assert.equal(evalExpr(ctx, '$.fetch.body.n'), 42);
  assert.deepEqual(evalExpr(ctx, '$.fetch.body.tags'), ['a']);
  assert.equal(evalExpr(ctx, '$.missing'), undefined);
});

test('evalExpr interpolates templates and stringifies objects', () => {
  const ctx = { trigger: { name: 'ada' }, pick: { a: 1 } };
  assert.equal(evalExpr(ctx, 'hello {{$.trigger.name}}!'), 'hello ada!');
  assert.equal(evalExpr(ctx, 'data: {{$.pick}}'), 'data: {"a":1}');
  assert.equal(evalExpr(ctx, 'missing: {{$.nope}} end'), 'missing:  end');
  assert.equal(evalExpr(ctx, 'plain string'), 'plain string');
  assert.equal(evalExpr(ctx, 7), 7);
});

test('parseCondition accepts all operators and rejects malformed input', () => {
  assert.deepEqual(parseCondition('$.count > 3'), { path: '$.count', op: '>', value: 3 });
  assert.deepEqual(parseCondition('$.name == "done"'), { path: '$.name', op: '==', value: 'done' });
  assert.deepEqual(parseCondition('$.flag exists'), { path: '$.flag', op: 'exists', value: undefined });
  assert.deepEqual(parseCondition('$.flag not exists'), { path: '$.flag', op: 'not exists', value: undefined });
  assert.deepEqual(parseCondition('$.note contains "urgent"'), { path: '$.note', op: 'contains', value: 'urgent' });
  assert.equal(parseCondition('$.a ~= 1'), null);
  assert.equal(parseCondition('$.a == '), null);
  assert.equal(parseCondition('$.a == not-json'), null);
  assert.equal(parseCondition('count > 3'), null);
  assert.equal(parseCondition('$.a exists extra'), null);
});

test('evalCondition evaluates comparisons, existence and contains', () => {
  const ctx = { n: 5, s: 'hello world', missing: undefined };
  assert.equal(evalCondition(ctx, { path: '$.n', op: '>', value: 3 }), true);
  assert.equal(evalCondition(ctx, { path: '$.n', op: '<=', value: 5 }), true);
  assert.equal(evalCondition(ctx, { path: '$.n', op: '==', value: 5 }), true);
  assert.equal(evalCondition(ctx, { path: '$.n', op: '!=', value: 5 }), false);
  assert.equal(evalCondition(ctx, { path: '$.s', op: 'contains', value: 'world' }), true);
  assert.equal(evalCondition(ctx, { path: '$.s', op: 'contains', value: 'xyz' }), false);
  assert.equal(evalCondition(ctx, { path: '$.missing', op: 'exists', value: undefined }), false);
  assert.equal(evalCondition(ctx, { path: '$.missing', op: 'not exists', value: undefined }), true);
  assert.equal(evalCondition(ctx, { path: '$.s', op: '>', value: 3 }), false); // non-number
});
