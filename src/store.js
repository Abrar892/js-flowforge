'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { validateWorkflow } = require('./workflow');

const MAX_RUNS = 200;

/**
 * JSON file store for workflows and run history.
 * Layout: { workflows: { name: def }, runs: [ newest-first run records ] }
 * Writes are atomic: write to a temp file in the same directory, then rename.
 */
class FlowStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'flowforge.json');
    this.data = { workflows: {}, runs: [] };
  }

  load() {
    if (fs.existsSync(this.file)) {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        this.data.workflows = parsed.workflows && typeof parsed.workflows === 'object' ? parsed.workflows : {};
        this.data.runs = Array.isArray(parsed.runs) ? parsed.runs : [];
      }
    }
    return this;
  }

  save() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(this.data, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, this.file);
  }

  listWorkflows() {
    return Object.values(this.data.workflows);
  }

  getWorkflow(name) {
    return this.data.workflows[name] || null;
  }

  /** Validate and persist a workflow definition. Throws on validation errors. */
  saveWorkflow(def) {
    const errors = validateWorkflow(def);
    if (errors.length > 0) {
      const err = new Error(`invalid workflow: ${errors.join('; ')}`);
      err.validationErrors = errors;
      throw err;
    }
    this.data.workflows[def.name] = def;
    this.save();
    return def;
  }

  deleteWorkflow(name) {
    if (!this.data.workflows[name]) return false;
    delete this.data.workflows[name];
    this.save();
    return true;
  }

  addRun(run) {
    this.data.runs.unshift(run);
    if (this.data.runs.length > MAX_RUNS) this.data.runs.length = MAX_RUNS;
    this.save();
    return run;
  }

  listRuns(workflowName) {
    if (!workflowName) return this.data.runs;
    return this.data.runs.filter((r) => r.workflow === workflowName);
  }

  getRun(id) {
    return this.data.runs.find((r) => r.id === id) || null;
  }
}

module.exports = { FlowStore, MAX_RUNS };
