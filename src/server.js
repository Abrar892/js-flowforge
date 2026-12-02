'use strict';

const http = require('node:http');
const { runWorkflow } = require('./engine');

/**
 * HTTP API.
 *
 *   GET  /health
 *   GET  /workflows                  list workflow definitions
 *   POST /workflows                  create/replace (JSON body = definition)
 *   GET  /workflows/:name
 *   DELETE /workflows/:name
 *   POST /workflows/:name/run        manual run, optional JSON body = trigger payload
 *   GET  /workflows/:name/runs       run history for one workflow
 *   GET  /runs/:id
 *   POST /hooks/:name                webhook trigger (workflow must use a webhook trigger)
 *
 * When `token` is set, every route except /health requires
 * `Authorization: Bearer <token>`.
 */

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) });
  res.end(payload);
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.trim() === '') return resolve(null);
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error('request body is not valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function createServer(store, options = {}) {
  const token = options.token || null;

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const parts = url.pathname.split('/').filter(Boolean);

      if (url.pathname !== '/health' && token) {
        const auth = req.headers.authorization || '';
        if (auth !== `Bearer ${token}`) {
          sendJson(res, 401, { error: 'unauthorized' });
          return;
        }
      }

      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, { status: 'ok', workflows: store.listWorkflows().length, runs: store.listRuns().length });
        return;
      }

      if (parts[0] === 'workflows') {
        if (req.method === 'GET' && parts.length === 1) {
          sendJson(res, 200, { workflows: store.listWorkflows() });
          return;
        }
        if (req.method === 'POST' && parts.length === 1) {
          const def = await readBody(req);
          if (!def || typeof def !== 'object') {
            sendJson(res, 400, { error: 'body must be a workflow definition object' });
            return;
          }
          try {
            store.saveWorkflow(def);
          } catch (err) {
            sendJson(res, 400, { error: err.message, validationErrors: err.validationErrors || [] });
            return;
          }
          sendJson(res, 201, { workflow: def });
          return;
        }
        if (parts.length === 2) {
          const name = decodeURIComponent(parts[1]);
          const def = store.getWorkflow(name);
          if (req.method === 'GET') {
            if (!def) return sendJson(res, 404, { error: `no workflow named "${name}"` });
            return sendJson(res, 200, { workflow: def });
          }
          if (req.method === 'DELETE') {
            if (!store.deleteWorkflow(name)) return sendJson(res, 404, { error: `no workflow named "${name}"` });
            return sendJson(res, 200, { deleted: name });
          }
        }
        if (parts.length === 3 && parts[2] === 'run' && req.method === 'POST') {
          const name = decodeURIComponent(parts[1]);
          const def = store.getWorkflow(name);
          if (!def) return sendJson(res, 404, { error: `no workflow named "${name}"` });
          const payload = await readBody(req);
          const run = await runWorkflow(def, { trigger: { type: 'manual', payload } });
          store.addRun(run);
          return sendJson(res, 200, { run });
        }
        if (parts.length === 3 && parts[2] === 'runs' && req.method === 'GET') {
          const name = decodeURIComponent(parts[1]);
          return sendJson(res, 200, { runs: store.listRuns(name) });
        }
        return sendJson(res, 404, { error: 'not found' });
      }

      if (parts[0] === 'runs' && parts.length === 2 && req.method === 'GET') {
        const run = store.getRun(decodeURIComponent(parts[1]));
        if (!run) return sendJson(res, 404, { error: 'no such run' });
        return sendJson(res, 200, { run });
      }

      if (parts[0] === 'hooks' && parts.length === 2 && req.method === 'POST') {
        const name = decodeURIComponent(parts[1]);
        const def = store.getWorkflow(name);
        if (!def) return sendJson(res, 404, { error: `no workflow named "${name}"` });
        if (!def.trigger || def.trigger.type !== 'webhook') {
          return sendJson(res, 400, { error: `workflow "${name}" has no webhook trigger` });
        }
        const payload = await readBody(req);
        const run = await runWorkflow(def, { trigger: { type: 'webhook', payload } });
        store.addRun(run);
        return sendJson(res, 200, { run });
      }

      return sendJson(res, 404, { error: 'not found' });
    } catch (err) {
      sendJson(res, 500, { error: err.message || 'internal error' });
    }
  });

  return server;
}

function startServer(store, { port = 3000, host = '127.0.0.1', token = null } = {}) {
  const server = createServer(store, { token });
  return new Promise((resolve) => {
    server.listen(port, host, () => resolve(server));
  });
}

module.exports = { createServer, startServer };
