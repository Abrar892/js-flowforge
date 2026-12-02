'use strict';

const { randomUUID } = require('node:crypto');
const { evalExpr, evalCondition, parseCondition, getPath } = require('./template');
const { startNodeId, successorOf } = require('./workflow');

const MAX_STEPS = 1000;
const DEFAULT_HTTP_TIMEOUT_MS = 10000;

/** Default HTTP transport: the global fetch with an abort timeout. */
async function defaultFetch(url, { method, headers, body, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method, headers, body, signal: controller.signal });
    const text = await res.text();
    let parsed = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // keep raw text
    }
    const outHeaders = {};
    for (const [k, v] of res.headers.entries()) outHeaders[k] = v;
    return { status: res.status, ok: res.ok, headers: outHeaders, body: parsed };
  } finally {
    clearTimeout(timer);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Execute one node against the run context.
 * Returns { output, branchTaken?, log? }.
 * `httpFetch` is an injectable transport (url, options) => response object,
 * which keeps the engine testable without the network.
 */
async function executeNode(node, context, { httpFetch }) {
  switch (node.type) {
    case 'http': {
      const url = evalExpr(context, node.url);
      if (typeof url !== 'string' || url === '') {
        throw new Error(`http node ${node.id}: url evaluated to an empty string`);
      }
      const method = (node.method || 'GET').toUpperCase();
      const headers = {};
      for (const [k, v] of Object.entries(node.headers || {})) {
        headers[k] = evalExpr(context, v);
      }
      let body;
      if (node.body !== undefined && method !== 'GET' && method !== 'HEAD') {
        const evaluated = evalExpr(context, node.body);
        body = typeof evaluated === 'string' ? evaluated : JSON.stringify(evaluated);
        if (!headers['Content-Type'] && !headers['content-type']) {
          headers['Content-Type'] = 'application/json';
        }
      }
      const res = await httpFetch(url, {
        method,
        headers,
        body,
        timeoutMs: node.timeoutMs || DEFAULT_HTTP_TIMEOUT_MS,
      });
      if (!res || typeof res.status !== 'number') {
        throw new Error(`http node ${node.id}: transport returned no status`);
      }
      return { output: res };
    }
    case 'transform': {
      return { output: evalExpr(context, node.expr) };
    }
    case 'branch': {
      const cond = parseCondition(node.if);
      const taken = evalCondition(context, cond);
      return { output: { condition: node.if, taken }, branchTaken: taken };
    }
    case 'delay': {
      await sleep(node.ms);
      return { output: { delayedMs: node.ms } };
    }
    case 'log': {
      const message = evalExpr(context, node.message);
      return { output: { message }, log: String(message) };
    }
    case 'set': {
      const value = evalExpr(context, node.value);
      context.vars[node.key] = value;
      return { output: value };
    }
    default:
      throw new Error(`unknown node type: ${node.type}`);
  }
}

/**
 * Run a workflow definition once.
 *
 *   runWorkflow(def, { trigger: { type: 'manual', payload: {...} }, httpFetch })
 *
 * Returns the run record:
 *   { id, workflow, trigger, status: 'succeeded' | 'failed',
 *     startedAt, finishedAt, durationMs, steps: [...], log: [...],
 *     output: <last node's output> }
 * A failing node stops the run; the error is recorded on the failed step.
 */
async function runWorkflow(def, options = {}) {
  const httpFetch = options.httpFetch || defaultFetch;
  const trigger = options.trigger || { type: 'manual', payload: null };
  const byId = new Map(def.nodes.map((n) => [n.id, n]));
  const context = { trigger: trigger.payload ?? null, vars: {} };

  const run = {
    id: randomUUID(),
    workflow: def.name,
    trigger: { type: trigger.type },
    status: 'succeeded',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    durationMs: null,
    steps: [],
    log: [],
    output: null,
  };
  const started = Date.now();

  let currentId = startNodeId(def);
  let guard = 0;
  while (currentId) {
    if (++guard > MAX_STEPS) {
      run.status = 'failed';
      run.steps.push({
        node: currentId, type: 'engine', status: 'failed',
        error: `step limit (${MAX_STEPS}) exceeded`,
        durationMs: 0,
      });
      break;
    }
    const node = byId.get(currentId);
    const stepStarted = Date.now();
    const step = {
      node: node.id, type: node.type, status: 'succeeded',
      startedAt: new Date(stepStarted).toISOString(), durationMs: 0,
    };
    try {
      const result = await executeNode(node, context, { httpFetch });
      step.durationMs = Date.now() - stepStarted;
      step.output = result.output;
      if (result.log !== undefined) run.log.push(result.log);
      context[node.id] = result.output;
      run.steps.push(step);
      run.output = result.output;
      currentId = successorOf(node, result.branchTaken);
    } catch (err) {
      step.durationMs = Date.now() - stepStarted;
      step.status = 'failed';
      step.error = err && err.message ? err.message : String(err);
      run.steps.push(step);
      run.status = 'failed';
      break;
    }
  }

  run.finishedAt = new Date().toISOString();
  run.durationMs = Date.now() - started;
  return run;
}

/** Read a value out of a run context (convenience re-export for callers). */
function readContext(context, path) {
  return getPath(context, path);
}

module.exports = { runWorkflow, executeNode, readContext, defaultFetch, MAX_STEPS };
