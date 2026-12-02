'use strict';

/**
 * Template and path helpers.
 *
 * A path looks like `$.trigger.body.title` or `$.fetch.body.items[0].name`.
 * A template is a string containing `{{$.path}}` placeholders, e.g.
 * `"Hello {{$.trigger.body.name}}"`.
 */

const PATH_RE = /^\$\.([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*|\[\d+\])*)$/;
const TEMPLATE_RE = /\{\{\s*(\$\.[^}]+?)\s*\}\}/g;

/** Split a `$.a.b[0].c` path into segments: ['a', 'b', 0, 'c']. Returns null if invalid. */
function parsePath(path) {
  if (typeof path !== 'string' || !PATH_RE.test(path.trim())) return null;
  const body = path.trim().slice(2);
  const segments = [];
  for (const part of body.split('.')) {
    const m = part.match(/^([A-Za-z_$][\w$]*)((?:\[\d+\])*)$/);
    if (!m) return null;
    segments.push(m[1]);
    for (const idx of m[2].match(/\d+/g) || []) segments.push(Number(idx));
  }
  return segments;
}

/** Read a value out of a context object by path. Returns undefined when missing. */
function getPath(context, path) {
  const segments = parsePath(path);
  if (!segments) return undefined;
  let cur = context;
  for (const seg of segments) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[seg];
  }
  return cur;
}

/**
 * Evaluate an expression:
 * - a bare `$.path` returns the raw value at that path (any type);
 * - anything else is treated as a template string: every `{{$.path}}`
 *   is replaced with the value at that path (objects become JSON).
 */
function evalExpr(context, expr) {
  if (typeof expr !== 'string') return expr;
  const trimmed = expr.trim();
  if (parsePath(trimmed)) return getPath(context, trimmed);
  return expr.replace(TEMPLATE_RE, (_, path) => {
    const value = getPath(context, path.trim());
    if (value === undefined) return '';
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
  });
}

/**
 * Parse a branch condition such as:
 *   `$.pick == "done"`  `$.count > 3`  `$.user exists`
 *   `$.note contains "urgent"`  `$.flag not exists`
 * Returns { path, op, value } or null when the condition is malformed.
 */
function parseCondition(text) {
  if (typeof text !== 'string') return null;
  const m = text.trim().match(
    /^(\$\.[^\s]+)\s+(==|!=|>=|<=|>|<|contains|exists|not exists)\s*(.*)$/,
  );
  if (!m) return null;
  const [, path, op, raw] = m;
  if (!parsePath(path)) return null;
  if (op === 'exists' || op === 'not exists') {
    if (raw.trim() !== '') return null;
    return { path, op, value: undefined };
  }
  let value;
  try {
    value = JSON.parse(raw.trim());
  } catch {
    return null;
  }
  return { path, op, value };
}

/** Evaluate a parsed condition against a context object. */
function evalCondition(context, cond) {
  const actual = getPath(context, cond.path);
  switch (cond.op) {
    case 'exists':
      return actual !== undefined;
    case 'not exists':
      return actual === undefined;
    case '==':
      return actual === cond.value;
    case '!=':
      return actual !== cond.value;
    case '>':
      return typeof actual === 'number' && actual > cond.value;
    case '>=':
      return typeof actual === 'number' && actual >= cond.value;
    case '<':
      return typeof actual === 'number' && actual < cond.value;
    case '<=':
      return typeof actual === 'number' && actual <= cond.value;
    case 'contains':
      return typeof actual === 'string' && typeof cond.value === 'string'
        && actual.includes(cond.value);
    default:
      return false;
  }
}

module.exports = { parsePath, getPath, evalExpr, parseCondition, evalCondition };
