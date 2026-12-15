(() => {
  'use strict';

  const COLS = 36, ROWS = 26; // Section size in world tiles.
  const PRICE_STEP = 5000, HOURS = 72; // Purchase price increment and excavation duration.
  const sections = [
    ['nw', 'Northwest', -1, 0], ['home', 'Original Farm', 0, 0], ['ne', 'Northeast', 1, 0],
    ['sw', 'Southwest', -1, 1], ['s', 'South', 0, 1], ['se', 'Southeast', 1, 1],
  ].map(([id, name, x, z]) => Object.freeze({ id, name, x, z, col: x * COLS, row: z * ROWS }));
  const home = sections[1]; // Existing farm coordinates stay fixed in every save.
  const workers = ['dzibim_khibu', 'nashka_khibu']; // Canonical database keys.
  const adjacent = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.z - b.z) === 1;
  const tileIndex = (col, row) => row * COLS * 3 + col + COLS; // Stable render slots, even as bounding dimensions change.
  const indexCol = index => index % (COLS * 3) - COLS;
  const indexRow = index => Math.floor(index / (COLS * 3));
  let deps = null; // Save, clock, and scene integration.
  let open = [home], job = null; // World-scoped purchased sections and current receipt.
  let bounds; // Rebuilt only when ownership changes.
  let targets = [], lastHour = NaN, lastAttempt = NaN; // Hourly worker destinations and save retry cadence.

  function updateBounds() {
    bounds = Object.freeze({
      minCol: Math.min(...open.map(section => section.col)),
      cols: Math.max(...open.map(section => section.col + COLS)),
      rows: Math.max(...open.map(section => section.row + ROWS)),
      tileCount: open.length * COLS * ROWS,
      sections: Object.freeze([...open]),
    });
  }
  updateBounds();

  function options() {
    return sections.filter(section => !open.includes(section) && open.some(parent => adjacent(parent, section)));
  }

  function serialize() {
    return { open: open.filter(section => section !== home).map(section => section.id), job: job && { ...job } };
  }

  function refreshWorkers() {
    targets = [];
    lastHour = lastAttempt = NaN;
    window.NpcScheduling?.registerTargetOverride('farm-expansion', job ? rec => targets[workers.indexOf(rec.id)] : null, 30);
  }

  function restore(state) {
    open = [home];
    const saved = new Set(Array.isArray(state?.open) ? state.open : []);
    for (let pass = 0; pass < sections.length; pass++) {
      for (const section of options()) if (saved.has(section.id)) open.push(section);
    }
    const pending = state?.job; // Accept only receipts for adjoining, unopened land.
    job = Number.isFinite(pending?.start) && options().some(section => section.id === pending.id)
      ? { id: pending.id, start: pending.start } : null;
    updateBounds();
    refreshWorkers();
  }

  function populateSection(grid, section, createTile) {
    for (let r = section.row; r < section.row + ROWS; r++) {
      const row = grid[r] ||= []; // Unpurchased parts of the rectangle have no tile entries.
      for (let c = section.col; c < section.col + COLS; c++) row[c] = createTile(c, r);
    }
  }

  function workCandidates(section) {
    const candidates = []; // Walkable standing tiles along the purchased side of each adjoining cliff.
    for (const parent of open) {
      if (!adjacent(parent, section)) continue;
      const dx = section.x - parent.x, dz = section.z - parent.z;
      for (let offset = 0; offset < (dx ? ROWS : COLS); offset++) {
        const c = parent.col + (dx ? (dx > 0 ? COLS - 1 : 0) : offset);
        const r = parent.row + (dz ? (dz > 0 ? ROWS - 1 : 0) : offset);
        if (deps.canStand(c, r)) candidates.push({ c, r, rotY: Math.atan2(dx, dz) * 180 / Math.PI });
      }
    }
    return candidates;
  }

  function updateWorkers(section, hour) {
    const candidates = workCandidates(section); // Scanned once per hour so new buildings or crops cannot strand a worker.
    const previous = targets;
    const seed = Math.imul(hour, 0x9e3779b1) ^ Math.imul(sections.indexOf(section) + 1, 0x85ebca6b);
    targets = [];
    for (let i = 0; i < workers.length && candidates.length; i++) {
      const prior = previous[i];
      const others = candidates.filter(point => point.c !== prior?.c || point.r !== prior?.r);
      const nearby = prior ? others.filter(point => Math.abs(point.c - prior.c) + Math.abs(point.r - prior.r) <= 8) : others;
      const pool = nearby.length ? nearby : others.length ? others : candidates; // Keep enough of the hour for picking after walking.
      const point = pool[((seed ^ (seed >>> (13 + i * 3))) >>> 0) % pool.length];
      candidates.splice(candidates.indexOf(point), 1);
      targets.push({ ...point, area: 'farm', label: 'Excavating the farm cliff', toolKey: 'pickshovel',
        toolFlip: true, toolAnimStyle: 'chop', toolIntervalSec: i ? 2.25 : 2 });
    }
  }

  function tick(now) {
    if (!job || !Number.isFinite(now)) return;
    const hour = Math.floor(now + 1e-7);
    if (hour === lastHour && (hour === lastAttempt || now + 1e-7 < job.start + HOURS)) return;
    const section = sections.find(entry => entry.id === job.id);
    if (now + 1e-7 >= job.start + HOURS && hour !== lastAttempt) {
      lastAttempt = hour;
      const receipt = job; // Failed writes preserve the paid receipt for retry.
      open.push(section);
      job = null;
      if (deps.save()) {
        updateBounds();
        refreshWorkers();
        deps.onComplete(section);
        return;
      }
      open.pop();
      job = receipt;
    }
    if (hour !== lastHour) {
      lastHour = hour;
      updateWorkers(section, hour);
    }
  }

  function buy(id) {
    if (!deps?.isOwner()) return { ok: false, message: 'Only the farm owner can buy an expansion.' };
    if (job) return { ok: false, message: 'Dzibim and Nashkha are already clearing a section.' };
    if (!options().some(section => section.id === id)) return { ok: false, message: 'Choose a section adjoining your farm.' };
    const previousGold = deps.inventory.gold;
    const gold = Number(previousGold) || 0, cost = PRICE_STEP * open.length, start = deps.now();
    if (!Number.isFinite(start)) return { ok: false, message: 'The farm clock is unavailable.' };
    if (gold < cost) return { ok: false, message: 'Not enough ganang.' };
    job = { id, start };
    deps.inventory.gold = gold - cost;
    if (!deps.save()) {
      job = null;
      deps.inventory.gold = previousGold;
      return { ok: false, message: 'Could not save the excavation. Your gold was returned.' };
    }
    refreshWorkers();
    tick(start);
    return { ok: true, message: 'Dzibim and Nashkha will clear the cliff over the next three days.' };
  }

  window.FarmExpansion = Object.freeze({
    init: injected => { deps = injected; },
    restore, serialize, options, buy, tick, tileIndex, indexCol, indexRow, populateSection,
    populateGrid(grid, createTile) {
      for (const section of open) if (section !== home) populateSection(grid, section, createTile);
    },
    rebaseClock(previous, now) {
      if (!job || !Number.isFinite(previous) || !Number.isFinite(now)) return;
      job.start += now - previous;
      refreshWorkers();
    },
    get active() { return !!job; },
    get bounds() { return bounds; },
    get price() { return PRICE_STEP * open.length; },
    remainingHours: () => job ? Math.max(0, Math.ceil(job.start + HOURS - deps.now())) : 0,
    debugSnapshot: () => ({ ...serialize(), bounds, targets: targets.map(target => ({ ...target })) }),
  });
})();
