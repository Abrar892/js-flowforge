'use strict';

const { runWorkflow } = require('./engine');

/**
 * Interval-trigger scheduler.
 *
 * Ticks every `tickMs` (default 1000ms), finds workflows whose trigger is
 * `{ type: 'interval', everyMs }`, and runs any that are due. Each
 * workflow's next run time is tracked in memory; a workflow first seen
 * is scheduled one interval from now so a server restart does not fire
 * a burst of backlogged runs.
 */
class Scheduler {
  constructor(store, options = {}) {
    this.store = store;
    this.tickMs = options.tickMs || 1000;
    this.httpFetch = options.httpFetch;
    this.timer = null;
    this.nextRunAt = new Map(); // workflow name -> epoch ms
  }

  tick(now = Date.now()) {
    const due = [];
    for (const def of this.store.listWorkflows()) {
      if (!def.trigger || def.trigger.type !== 'interval') continue;
      if (!this.nextRunAt.has(def.name)) {
        this.nextRunAt.set(def.name, now + def.trigger.everyMs);
        continue;
      }
      if (now >= this.nextRunAt.get(def.name)) {
        this.nextRunAt.set(def.name, now + def.trigger.everyMs);
        due.push(def);
      }
    }
    for (const def of due) {
      runWorkflow(def, { trigger: { type: 'interval', payload: null }, httpFetch: this.httpFetch })
        .then((run) => this.store.addRun(run))
        .catch(() => {
          // A failed run is recorded by runWorkflow itself (status: failed);
          // a store write failure must not kill the scheduler loop.
        });
    }
    return due.map((d) => d.name);
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.tickMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

module.exports = { Scheduler };
