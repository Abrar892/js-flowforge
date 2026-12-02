'use strict';

const { parsePath, parseCondition } = require('./template');

const NODE_TYPES = ['http', 'transform', 'branch', 'delay', 'log', 'set'];
const TRIGGER_TYPES = ['manual', 'webhook', 'interval'];
const MAX_DELAY_MS = 60000;
const MAX_NODES = 200;

/**
 * Validate a workflow definition. Returns an array of error strings
 * (empty when the definition is valid). A workflow is:
 *
 *   {
 *     name: "my-flow",
 *     trigger: { type: "manual" }
 *            | { type: "webhook" }            // POST /hooks/<name>
 *            | { type: "interval", everyMs: 60000 },
 *     nodes: [
 *       { id: "fetch", type: "http", url: "https://...", method: "GET",
 *         headers: {}, timeoutMs: 5000, next: "pick" },
 *       { id: "pick", type: "transform", expr: "$.fetch.body.title", next: "check" },
 *       { id: "check", type: "branch", if: "$.pick == \"done\"",
 *         then: "log-ok", else: "log-no" },
 *       { id: "log-ok", type: "log", message: "done: {{$.pick}}" }
 *     ]
 *   }
 *
 * Edges come from `next` (single successor) and `then`/`else` (branch).
 * The graph must be a DAG with exactly one start node and every node
 * reachable from it.
 */
function validateWorkflow(def) {
  const errors = [];
  if (!def || typeof def !== 'object' || Array.isArray(def)) {
    return ['workflow must be an object'];
  }
  if (typeof def.name !== 'string' || def.name.trim() === '') {
    errors.push('workflow.name must be a non-empty string');
  } else if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(def.name)) {
    errors.push('workflow.name may only contain letters, digits, "-" and "_"');
  }

  const trigger = def.trigger;
  if (!trigger || typeof trigger !== 'object') {
    errors.push('workflow.trigger is required');
  } else if (!TRIGGER_TYPES.includes(trigger.type)) {
    errors.push(`trigger.type must be one of: ${TRIGGER_TYPES.join(', ')}`);
  } else if (trigger.type === 'interval') {
    if (!Number.isInteger(trigger.everyMs) || trigger.everyMs < 1000) {
      errors.push('trigger.everyMs must be an integer of at least 1000');
    }
    if (trigger.everyMs > 24 * 60 * 60 * 1000) {
      errors.push('trigger.everyMs must be at most 86400000 (24h)');
    }
  }

  if (!Array.isArray(def.nodes) || def.nodes.length === 0) {
    errors.push('workflow.nodes must be a non-empty array');
    return errors;
  }
  if (def.nodes.length > MAX_NODES) {
    errors.push(`workflow.nodes must have at most ${MAX_NODES} nodes`);
  }

  const ids = new Set();
  for (const node of def.nodes) {
    if (!node || typeof node !== 'object') {
      errors.push('every node must be an object');
      continue;
    }
    if (typeof node.id !== 'string' || node.id.trim() === '') {
      errors.push('every node needs a non-empty string id');
      continue;
    }
    if (ids.has(node.id)) errors.push(`duplicate node id: ${node.id}`);
    ids.add(node.id);
    if (!NODE_TYPES.includes(node.type)) {
      errors.push(`node ${node.id}: unknown type "${node.type}" (expected one of: ${NODE_TYPES.join(', ')})`);
      continue;
    }
    validateNodeFields(node, errors);
  }

  // Edge references must point at real nodes.
  for (const node of def.nodes) {
    if (!node || typeof node !== 'object' || !ids.has(node.id)) continue;
    for (const key of ['next', 'then', 'else']) {
      if (node[key] !== undefined && node[key] !== null && !ids.has(node[key])) {
        errors.push(`node ${node.id}: ${key} refers to unknown node "${node[key]}"`);
      }
    }
    if (node.type === 'branch' && (node.then === undefined || node.else === undefined)) {
      errors.push(`node ${node.id}: branch needs both "then" and "else"`);
    }
    if (node.type !== 'branch' && (node.then !== undefined || node.else !== undefined)) {
      errors.push(`node ${node.id}: only branch nodes may use "then"/"else"`);
    }
  }
  if (errors.length > 0) return errors;

  // Exactly one start node (in-degree 0) and full reachability.
  const incoming = new Map([...ids].map((id) => [id, 0]));
  for (const node of def.nodes) {
    for (const key of ['next', 'then', 'else']) {
      if (node[key]) incoming.set(node[key], incoming.get(node[key]) + 1);
    }
  }
  const starts = [...incoming.entries()].filter(([, n]) => n === 0).map(([id]) => id);
  if (starts.length === 0) errors.push('workflow has no start node (every node has an incoming edge)');
  if (starts.length > 1) errors.push(`workflow has ${starts.length} start nodes (${starts.join(', ')}); exactly one is allowed`);

  // Cycle detection (iterative DFS over successor edges).
  const successors = new Map();
  for (const node of def.nodes) {
    const next = [];
    if (node.next) next.push(node.next);
    if (node.then) next.push(node.then);
    if (node.else) next.push(node.else);
    successors.set(node.id, next);
  }
  const state = new Map(); // 0 = unvisited, 1 = on stack, 2 = done
  const visit = (id) => {
    state.set(id, 1);
    for (const nxt of successors.get(id) || []) {
      if (state.get(nxt) === 1) {
        errors.push(`cycle detected: ${nxt} is reachable from itself`);
        return;
      }
      if (!state.get(nxt)) visit(nxt);
    }
    state.set(id, 2);
  };
  // Visit from every node, not just the start: a pure cycle has no start
  // node at all, and it still has to be reported as a cycle.
  for (const id of ids) {
    if (!state.get(id)) visit(id);
  }

  // Reachability from the start node.
  if (starts.length === 1 && errors.length === 0) {
    const seen = new Set();
    const stack = [starts[0]];
    while (stack.length > 0) {
      const id = stack.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...(successors.get(id) || []));
    }
    for (const id of ids) {
      if (!seen.has(id)) errors.push(`node ${id} is not reachable from the start node`);
    }
  }
  return errors;
}

function validateNodeFields(node, errors) {
  const id = node.id;
  switch (node.type) {
    case 'http': {
      if (typeof node.url !== 'string' || node.url.trim() === '') {
        errors.push(`node ${id}: http needs a url`);
      }
      if (node.method !== undefined && !/^(GET|POST|PUT|PATCH|DELETE|HEAD)$/i.test(node.method)) {
        errors.push(`node ${id}: unsupported http method "${node.method}"`);
      }
      if (node.timeoutMs !== undefined && (!Number.isInteger(node.timeoutMs) || node.timeoutMs < 1)) {
        errors.push(`node ${id}: timeoutMs must be a positive integer`);
      }
      if (node.headers !== undefined && (typeof node.headers !== 'object' || Array.isArray(node.headers))) {
        errors.push(`node ${id}: headers must be an object`);
      }
      break;
    }
    case 'transform': {
      if (typeof node.expr !== 'string' || node.expr.trim() === '') {
        errors.push(`node ${id}: transform needs an expr`);
      }
      break;
    }
    case 'branch': {
      if (typeof node.if !== 'string' || !parseCondition(node.if)) {
        errors.push(`node ${id}: branch "if" must be a condition like '$.count > 3'`);
      }
      break;
    }
    case 'delay': {
      if (!Number.isInteger(node.ms) || node.ms < 0 || node.ms > MAX_DELAY_MS) {
        errors.push(`node ${id}: delay ms must be an integer between 0 and ${MAX_DELAY_MS}`);
      }
      break;
    }
    case 'log': {
      if (typeof node.message !== 'string') errors.push(`node ${id}: log needs a message string`);
      break;
    }
    case 'set': {
      if (typeof node.key !== 'string' || !/^[A-Za-z_$][\w$]*$/.test(node.key)) {
        errors.push(`node ${id}: set needs a key that is a plain identifier`);
      }
      if (node.value === undefined) errors.push(`node ${id}: set needs a value`);
      break;
    }
    default:
      break;
  }
  if (node.next !== undefined && node.next !== null && typeof node.next !== 'string') {
    errors.push(`node ${id}: next must be a node id string`);
  }
}

/** Return the id of the workflow's start node (assumes a valid definition). */
function startNodeId(def) {
  const hasIncoming = new Set();
  for (const node of def.nodes) {
    for (const key of ['next', 'then', 'else']) {
      if (node[key]) hasIncoming.add(node[key]);
    }
  }
  return def.nodes.find((n) => !hasIncoming.has(n.id)).id;
}

/** Successor of a node after it ran: branch follows then/else, others follow next. */
function successorOf(node, branchTaken) {
  if (node.type === 'branch') return branchTaken ? node.then : node.else;
  return node.next || null;
}

module.exports = {
  NODE_TYPES,
  TRIGGER_TYPES,
  MAX_DELAY_MS,
  validateWorkflow,
  startNodeId,
  successorOf,
  // re-exported for callers that need it without a second import
  parsePath,
};
