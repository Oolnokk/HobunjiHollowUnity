(() => {
  'use strict';

  // ZoneBuildDriver - runs a resumable build (a generator that yields between phases) either all the way in one call or
  // one phase per call, keeping at most one build in flight per key. game.js uses it for buildZoneScene:
  //
  //   * run(key, ...args)   the synchronous path every existing caller uses (enterZone behind its loading overlay, load,
  //                         lookups that need the scene now). With nothing in flight it is exactly the old function: one
  //                         fresh build driven to completion. If a stepped build of the same key is part-way, it FINISHES that
  //                         one instead of starting a second, so a zone is never built twice.
  //   * step(key, ...args)  the co-op host's guest-zone build (no loading overlay to hide behind): advance one phase and
  //                         return, so the game keeps rendering between phases instead of freezing for the whole build.
  //
  // Nothing about the build itself lives here; makeStages(key, ...args) supplies the generator. A throwing phase clears the
  // in-flight record (the next call starts over, as a throw out of the old single function did). A run() that arrives while
  // the build is itself executing (a builder that looks the same zone up again) is not allowed to resume a running generator:
  // it falls back to an independent build, which is what the old function did for that case too.

  function create({ makeStages, onAdopt = null } = {}) {
    if (typeof makeStages !== 'function') throw new TypeError('ZoneBuildDriver.create needs makeStages(key, ...args)');
    const pending = new Map(); // key -> { stages, running, phases }
    const stats = { started: 0, completed: 0, adopted: 0, failed: 0, nested: 0, phases: 0 };

    function advance(key, record) {
      record.running = true;
      let result;
      try {
        result = record.stages.next();
        record.phases++; stats.phases++;
      } catch (error) {
        if (pending.get(key) === record) pending.delete(key);
        stats.failed++;
        throw error;
      } finally {
        record.running = false;
      }
      if (result.done) {
        if (pending.get(key) === record) pending.delete(key);
        stats.completed++;
        return { done: true, value: result.value };
      }
      return { done: false, value: undefined };
    }

    function step(key, ...args) {
      let record = pending.get(key);
      if (record?.running) { stats.nested++; return { done: false, value: undefined, nested: true }; }
      if (!record) {
        record = { stages: makeStages(key, ...args), running: false, phases: 0 };
        pending.set(key, record);
        stats.started++;
      }
      return advance(key, record);
    }

    function run(key, ...args) {
      const record = pending.get(key);
      if (record && !record.running) {
        stats.adopted++;
        let result;
        do { result = advance(key, record); } while (!result.done);
        if (typeof onAdopt === 'function') onAdopt(key, result.value, ...args);
        return result.value;
      }
      if (record) stats.nested++;
      const stages = makeStages(key, ...args);
      stats.started++;
      let result;
      try { while (!(result = stages.next()).done); }
      catch (error) { stats.failed++; throw error; }
      stats.completed++;
      return result.value;
    }

    return Object.freeze({
      run,
      step,
      isPending: key => pending.has(key),
      snapshot: () => ({ ...stats, pending: [...pending].map(([key, record]) => ({ key, phases: record.phases, running: record.running })) }),
    });
  }

  // createPhaseCollector - gathers registry entries (camera obstacles, canopy zones, cullables) from what each PHASE of a stepped build
  // created, ignoring whatever was already in the scene when the phase began. A one-task build collects them from the finished
  // scene in one traversal, so assets that load asynchronously never make it in (they land afterwards). A stepped build lets frames
  // pass between phases, so those assets land mid-build; collecting from the finished scene would register things the one-task build
  // never does (path-brick chunks carry a cullSphere but have their own culling). Call begin() when a phase starts, end() when it
  // finishes (end() is idempotent); `found` holds one array per picker. pickers: { name: object => value | undefined }.
  function createPhaseCollector(scene, pickers) {
    const seen = new Set();
    const found = {};
    for (const name of Object.keys(pickers)) found[name] = [];
    return {
      found,
      begin() { seen.clear(); scene.traverse(object => seen.add(object)); },
      end() {
        scene.traverse(object => {
          if (seen.has(object)) return;
          seen.add(object); // A second end() without a begin() must not collect the same object twice.
          for (const name of Object.keys(pickers)) {
            const value = pickers[name](object);
            if (value !== undefined && value !== null && value !== false) found[name].push(value);
          }
        });
      },
    };
  }

  window.ZoneBuildDriver = Object.freeze({ create, createPhaseCollector });
})();
