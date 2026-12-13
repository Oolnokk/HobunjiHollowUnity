// Shared world-member jail service. Offences supply a duration and facility; only this module owns custody.
(() => {
  'use strict';
  const facilities = new Map(); // Facility ID -> authored placement, gate and cell bounds.
  let deps, sentence = null, entering = false, generation = 0, retryAt = 0, last = null;
  function init(injected) { deps = injected; }
  function registerFacility(id, facility) { facilities.set(id, Object.freeze({ ...facility })); }
  function hour() { return Number(deps?.hour?.()); }
  function active() { return !!sentence && (!Number.isFinite(hour()) || hour() < sentence.releaseHour); }
  function facility() { return facilities.get(sentence?.facilityId); }
  function locked(mapId, col, row) {
    const f = facility();
    return !!f && active() && mapId === f.mapId && col === f.gateCol && row === f.gateRow;
  }
  function inside(area, p) {
    const f = facility(), b = f?.bounds;
    return !!b && area === f.mapId && !!p && p.x >= b.minX && p.x < b.maxX && p.z >= b.minZ && p.z < b.maxZ;
  }
  function serialize() { return sentence ? { ...sentence } : null; }
  function restore(data) {
    generation++; entering = false; retryAt = 0; last = null;
    sentence = facilities.has(data?.facilityId) && Number.isFinite(data.releaseHour) ? { ...data } : null;
  }
  async function prepare(id) {
    const f = facilities.get(id);
    return !!f && await deps?.prepareCell?.(f) === true;
  }
  function sentenceFor({ facilityId, offenceId, hours }) {
    const now = hour();
    if (active() || !facilities.has(facilityId) || !Number.isFinite(now) || !Number.isFinite(hours) || hours <= 0) return false;
    sentence = { facilityId, offenceId, releaseHour: now + hours };
    deps.save?.();
    last = 'sentenced';
    return true;
  }
  async function place({ boot = false } = {}) {
    if (entering || !active()) return false;
    const f = facility(), token = generation; // Do not complete an old world's pending transfer.
    if (!f) return false;
    entering = true;
    try {
      const ok = await deps?.enterCell?.(f, () => generation === token && active(), boot);
      if (token !== generation) return false;
      last = ok ? 'in custody' : 'cell unavailable';
      if (ok && !boot) deps.save?.();
      return !!ok;
    } catch (error) {
      if (token === generation) { last = String(error?.message || error); window.__farmLog?.('[jail] ' + last, 'warn'); }
      return false;
    } finally { if (token === generation) { entering = false; retryAt = performance.now() + 2000; } }
  }
  function scan(now, area, p) {
    if (!sentence) return;
    if (!active()) {
      sentence = null; deps?.save?.(); deps?.toast?.('Your sentence is complete. You are free to leave.', true); last = 'released';
    } else if (!inside(area, p) && !entering && now >= retryAt && deps?.canPlace?.()) void place();
  }
  window.JailSystem = Object.freeze({ init, registerFacility, prepare, sentenceFor, active, inside, locked, serialize, restore, place, scan,
    getDebug: () => ({ sentence: serialize(), remainingHours: active() ? Math.max(0, sentence.releaseHour - hour()) : 0, entering, last }) });
})();
