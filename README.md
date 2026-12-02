# FlowForge — Tiny Workflow Automation Engine

A zero-dependency workflow automation engine in Node.js: define a
trigger-action DAG as JSON, and FlowForge runs it — on a schedule, on a
webhook, or on demand — recording every step of every run.

Think of it as a pocket-sized Zapier/n8n: no database, no queue, no
framework. Workflows and run history live in one JSON file; the whole
server is the Node standard library.

## What it does

- **Three trigger types** — `manual` (CLI or API), `webhook`
  (`POST /hooks/<name>`), and `interval` (run every N milliseconds).
- **Six node types** — `http`, `transform`, `branch`, `delay`, `log`,
  `set` — chained into a DAG.
- **A small expression language** — read values with `$.nodeId.body.field`,
  interpolate them into strings with `{{$.path}}`, branch on conditions
  like `$.count > 3` or `$.user exists`.
- **Full run history** — every run records per-node status, timing, output
  and errors, capped at the 200 most recent runs.
- **HTTP API + CLI** — manage workflows, trigger runs, inspect history,
  optionally behind a bearer token.

## Quick start

```bash
# Validate a workflow definition
node src/cli.js validate examples/webhook-logger.json

# Run it once, with a trigger payload
node src/cli.js run examples/webhook-logger.json --input '{"event":"ping"}'

# Start the server (API + interval scheduler) on port 3000
node src/cli.js serve --port 3000 --data ./.flowforge
```

## A workflow

```json
{
  "name": "poll-and-branch",
  "trigger": { "type": "interval", "everyMs": 60000 },
  "nodes": [
    { "id": "fetch", "type": "http", "method": "GET",
      "url": "https://api.github.com/repos/Abrar892/js-flowforge", "next": "count" },
    { "id": "count", "type": "transform", "expr": "$.fetch.body.stargazers_count", "next": "check" },
    { "id": "check", "type": "branch", "if": "$.count > 0", "then": "starred", "else": "none" },
    { "id": "starred", "type": "log", "message": "js-flowforge has {{$.count}} stars" },
    { "id": "none", "type": "log", "message": "js-flowforge has no stars yet" }
  ]
}
```

Edges come from `next` on ordinary nodes and `then`/`else` on branch
nodes. The graph must be a DAG with exactly one start node and every
node reachable from it — validation rejects cycles, dangling edges and
duplicate ids before anything runs.

### Node reference

| Node | Fields | Output |
| --- | --- | --- |
| `http` | `url`, `method` (default `GET`), `headers`, `body`, `timeoutMs` | `{ status, ok, headers, body }` (body parsed as JSON when possible) |
| `transform` | `expr` | the value at `$.path`, or a `{{...}}` template string |
| `branch` | `if`, `then`, `else` | `{ condition, taken }` |
| `delay` | `ms` (0–60000) | `{ delayedMs }` |
| `log` | `message` | `{ message }`, appended to the run log |
| `set` | `key`, `value` | the value, stored at `$.vars.<key>` |

Templates (`{{$.path}}`) work in `url`, `headers`, `body`, `message` and
`value`. Branch conditions support `==`, `!=`, `>`, `>=`, `<`, `<=`,
`contains`, `exists` and `not exists`; the right-hand side is a JSON
literal. A node's output is available to later nodes as `$.<nodeId>`,
and the trigger payload as `$.trigger`.

## HTTP API

| Route | Description |
| --- | --- |
| `GET /health` | server status, workflow and run counts |
| `GET /workflows` | list workflow definitions |
| `POST /workflows` | create/replace a workflow (validates first) |
| `GET /workflows/:name` | one workflow |
| `DELETE /workflows/:name` | delete a workflow |
| `POST /workflows/:name/run` | manual run; optional JSON body is the trigger payload |
| `GET /workflows/:name/runs` | run history for a workflow |
| `GET /runs/:id` | one run record |
| `POST /hooks/:name` | webhook trigger (workflow must use a `webhook` trigger) |

Set `FLOWFORGE_TOKEN` (or `--token`) and every route except `/health`
requires `Authorization: Bearer <token>`.

## Design decisions

1. **DAGs, not scripts.** A workflow is data, so it can be validated,
   stored, listed and reasoned about without executing it. Cycle and
   reachability checks run at save time, not mid-run.
2. **Zero dependencies.** The engine, server and store use only the Node
   standard library, so there is nothing to install and nothing to audit.
   The HTTP transport is an injectable seam (`httpFetch`), which keeps the
   engine fully testable without the network.
3. **One JSON file for state.** Workflows and runs live in
   `flowforge.json`, written atomically (temp file + rename) so a crash
   mid-write never corrupts the store. Runs are capped at 200 records.
4. **Fail fast, fail visibly.** A node that throws stops the run; the
   error, the step it happened on, and everything that ran before it are
   all in the run record.

## Project layout

```
src/
  cli.js        command-line interface (validate, run, serve, list, runs)
  engine.js     runWorkflow + node executors
  scheduler.js  interval-trigger scheduler
  server.js     HTTP API
  store.js      atomic JSON file store
  template.js   $.path resolution, {{...}} templates, branch conditions
  workflow.js   definition validation, DAG checks, start-node resolution
tests/          node:test suites (33 tests)
examples/       webhook-logger.json, poll-and-branch.json
```

## Running tests

```bash
npm test
```

Requires Node 18 or later. No dependencies to install.

## License

MIT
