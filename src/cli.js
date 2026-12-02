#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { validateWorkflow } = require('./workflow');
const { runWorkflow } = require('./engine');
const { FlowStore } = require('./store');
const { startServer } = require('./server');
const { Scheduler } = require('./scheduler');

const USAGE = `flowforge — tiny workflow automation engine

Usage:
  flowforge validate <workflow.json>        validate a workflow definition
  flowforge run <workflow.json> [--input <json>] [--input-file <file>]
                                            run a workflow once
  flowforge serve [--port <n>] [--data <dir>] [--token <token>]
                                            start the HTTP API + interval scheduler
  flowforge list [--data <dir>]             list stored workflows
  flowforge runs [--data <dir>] [--workflow <name>]
                                            show recent run history
  flowforge help                            show this help
`;

function fail(message) {
  console.error(`flowforge: ${message}`);
  process.exit(1);
}

function parseFlags(args) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      if (i + 1 >= args.length || args[i + 1].startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = args[++i];
      }
    } else {
      rest.push(arg);
    }
  }
  return { flags, rest };
}

function loadDefinition(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    fail(`cannot read ${file}`);
  }
  let def;
  try {
    def = JSON.parse(raw);
  } catch (err) {
    fail(`${file} is not valid JSON: ${err.message}`);
  }
  const errors = validateWorkflow(def);
  if (errors.length > 0) {
    console.error(`invalid workflow ${file}:`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  return def;
}

function defaultDataDir() {
  return process.env.FLOWFORGE_DATA || path.join(process.cwd(), '.flowforge');
}

async function cmdValidate(file) {
  if (!file) fail('validate needs a workflow file');
  loadDefinition(file);
  console.log(`${file}: valid`);
}

async function cmdRun(file, flags) {
  if (!file) fail('run needs a workflow file');
  const def = loadDefinition(file);
  let payload = null;
  if (flags.input) {
    try {
      payload = JSON.parse(flags.input);
    } catch {
      fail('--input must be valid JSON');
    }
  } else if (flags['input-file']) {
    try {
      payload = JSON.parse(fs.readFileSync(flags['input-file'], 'utf8'));
    } catch (err) {
      fail(`cannot read --input-file: ${err.message}`);
    }
  }
  const run = await runWorkflow(def, { trigger: { type: 'manual', payload } });
  console.log(JSON.stringify(run, null, 2));
  if (run.status !== 'succeeded') process.exit(1);
}

async function cmdServe(flags) {
  const port = Number(flags.port || process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail('--port must be 1-65535');
  const dataDir = flags.data || defaultDataDir();
  const token = flags.token || process.env.FLOWFORGE_TOKEN || null;
  const store = new FlowStore(dataDir).load();
  const server = await startServer(store, { port, token });
  const scheduler = new Scheduler(store);
  scheduler.start();
  console.log(`flowforge listening on http://127.0.0.1:${port} (data: ${dataDir})`);
  console.log(`workflows: ${store.listWorkflows().length}, runs stored: ${store.listRuns().length}`);
  const shutdown = () => {
    scheduler.stop();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function cmdList(flags) {
  const store = new FlowStore(flags.data || defaultDataDir()).load();
  const workflows = store.listWorkflows();
  if (workflows.length === 0) {
    console.log('no workflows stored');
    return;
  }
  for (const def of workflows) {
    console.log(`${def.name}\t${def.trigger.type}\t${def.nodes.length} nodes`);
  }
}

async function cmdRuns(flags) {
  const store = new FlowStore(flags.data || defaultDataDir()).load();
  const runs = store.listRuns(flags.workflow || null).slice(0, 20);
  if (runs.length === 0) {
    console.log('no runs stored');
    return;
  }
  for (const run of runs) {
    console.log(`${run.id}\t${run.workflow}\t${run.status}\t${run.durationMs}ms\t${run.startedAt}`);
  }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { flags, rest: positional } = parseFlags(rest);
  switch (cmd) {
    case 'validate':
      await cmdValidate(positional[0]);
      break;
    case 'run':
      await cmdRun(positional[0], flags);
      break;
    case 'serve':
      await cmdServe(flags);
      break;
    case 'list':
      await cmdList(flags);
      break;
    case 'runs':
      await cmdRuns(flags);
      break;
    case 'help':
    case '--help':
    case '-h':
    case undefined:
      console.log(USAGE);
      break;
    default:
      console.error(USAGE);
      fail(`unknown command: ${cmd}`);
  }
}

main().catch((err) => {
  console.error(`flowforge: ${err.message}`);
  process.exit(1);
});
