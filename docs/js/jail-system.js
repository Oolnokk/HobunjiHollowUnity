// Shared world-member jail service. Offences supply a duration and facility; only this module owns custody.
(() => {
  'use strict';
  const facilities = new Map(); // Facility ID -> authored placement, gate and cell bounds.
  let deps, sentence = null, entering = false, generation = 0, retryAt = 0, last = null;
  let dirty = false, saveRetryAt = 0; // Retry failed arrival/release saves at bounded intervals.
  function init(injected) { deps = injected; }
  function registerFacility(id, facility) {
    const b = facility?.bounds;
    if (!id || !facility?.mapId || !b ||
        ![facility.col, facility.row, facility.gateCol, facility.gateRow, b.minX, b.maxX, b.minZ, b.maxZ].every(Number.isFinite) ||
        b.minX >= b.maxX || b.minZ >= b.maxZ) return false;
    const site = facility.workSite;
    facilities.set(id, Object.freeze({ ...facility, workSite: site ? Object.freeze({ ...site, bounds: Object.freeze({ ...site.bounds }) }) : null, bounds: Object.freeze({ ...b }), bedIds: Object.freeze([...(facility.bedIds || [])]) }));
    return true;
  }
  function isBed(mapId, id) {
    for (const f of facilities.values()) if (f.mapId === mapId && f.bedIds.includes(id)) return true;
    return false;
  }
  function hour() { return Number(deps?.hour?.()); }
  function active() { return !!sentence && (sentence.releaseHour == null || !Number.isFinite(hour()) || hour() < sentence.releaseHour); }
  function facility() { return facilities.get(sentence?.facilityId); }
  function locked(mapId, col, row) {
    const f = facility();
    return !!f && active() && mapId === f.mapId && col === f.gateCol && row === f.gateRow;
  }
  function inside(area, p) {
    const f = facility(), at = sentence?.detail && f?.workSite; // A work detail moves the fence to the rock yard.
    const b = at ? at.bounds : f?.bounds;
    return !!b && area === (at ? at.area : f.mapId) && !!p && p.x >= b.minX && p.x < b.maxX && p.z >= b.minZ && p.z < b.maxZ;
  }
  function serialize() { return sentence ? { ...sentence } : null; }
  function restore(data) {
    generation++; entering = false; retryAt = 0; dirty = false; saveRetryAt = 0; last = null;
    sentence = facilities.has(data?.facilityId) && (Number.isFinite(data.releaseHour) || (data.releaseHour == null && Number.isFinite(data.durationHours) && data.durationHours > 0)) ? { ...data } : null;
  }
  async function prepare(id) {
    const f = facilities.get(id);
    return !!f && await deps?.prepareCell?.(f) === true;
  }
  function sentenceFor({ facilityId, offenceId, hours, includeGear = false }) {
    const now = hour();
    if (active() || !facilities.has(facilityId) || !Number.isFinite(now) || !Number.isFinite(hours) || hours <= 0) return false;
    const previous = sentence; // Failed persistence restores the previous custody state.
    sentence = { facilityId, offenceId, durationHours: hours, releaseHour: null }; // Clock starts at arrival.
    try {
      if (deps.save?.(includeGear) !== true) { sentence = previous; last = 'sentence save failed'; return false; }
    } catch (error) { sentence = previous; last = String(error?.message || error); return false; }
    dirty = false;
    last = 'sentenced';
    return true;
  }
  function persist() {
    try { dirty = deps?.save?.(false) !== true; }
    catch { dirty = true; }
    if (dirty) saveRetryAt = performance.now() + 2000;
    return !dirty;
  }
  async function place({ boot = false } = {}) {
    if (entering || !active()) return false;
    const f = facility(), token = generation, owner = deps.owner?.(); // Do not complete another member's pending transfer.
    const valid = () => generation === token && owner === deps.owner?.() && active();
    if (!f) return false;
    entering = true;
    try {
      const ok = sentence.detail && f.workSite ? await deps?.enterSite?.(f.workSite, valid, boot) : await deps?.enterCell?.(f, valid, boot);
      if (!valid()) return false;
      last = ok ? 'in custody' : 'cell unavailable';
      if (ok && sentence.releaseHour == null && Number.isFinite(hour())) { sentence.releaseHour = hour() + sentence.durationHours; persist(); }
      else if (ok && !boot) persist();
      return !!ok;
    } catch (error) {
      if (token === generation) { last = String(error?.message || error); window.__farmLog?.('[jail] ' + last, 'warn'); }
      return false;
    } finally { if (token === generation) { entering = false; retryAt = performance.now() + 2000; } }
  }
  function remainingHours() { return active() ? (sentence.releaseHour == null ? sentence.durationHours : Math.max(0, sentence.releaseHour - hour())) : 0; }
  const onDetail = () => active() && sentence.detail === true;
  // Out to the work site, or back to the cell (js/jail-work-detail.js decides who may ask).
  function setDetail(out) {
    if (!active() || !facility()?.workSite || onDetail() === !!out) return false;
    sentence.detail = !!out;
    persist(); retryAt = 0;
    void place();
    return true;
  }
  function shorten(hours) {
    if (!active() || !(hours > 0)) return false;
    if (sentence.releaseHour == null) sentence.durationHours = Math.max(0.01, sentence.durationHours - hours);
    else sentence.releaseHour -= hours;
    persist();
    return true;
  }
  // Hours every player in the world can skip together: the shortest remaining term, or 0 while anyone is free.
  function servableHours() {
    if (!active() || sentence.detail) return 0;
    const terms = deps?.custodies?.() || [remainingHours()];
    return terms.length && terms.every(term => term > 0) ? Math.ceil(Math.min(remainingHours(), ...terms)) : 0;
  }
  async function serveTime() {
    const hours = servableHours();
    if (!hours) { deps?.toast?.('Time can only be served out when every player is in custody.', false); return false; }
    return await deps?.skipHours?.(hours) === true;
  }
  function scan(now, area, p) {
    window.JailWorkDetail?.sync?.();
    if (dirty && now >= saveRetryAt) persist();
    if (!sentence) return;
    if (!active()) {
      sentence = null; persist(); deps?.toast?.('Your sentence is complete. You are free to leave.', true); last = 'released';
    } else if (inside(area, p) && sentence.releaseHour == null && Number.isFinite(hour())) {
      sentence.releaseHour = hour() + sentence.durationHours; persist();
    } else if (!inside(area, p) && !entering && now >= retryAt && deps?.canPlace?.()) void place();
  }
  window.JailSystem = Object.freeze({ init, registerFacility, isBed, prepare, sentenceFor, active, inside, locked, serialize, restore, place, scan,
    remainingHours, onDetail, setDetail, shorten, servableHours, serveTime,
    getDebug: () => ({ sentence: serialize(), remainingHours: remainingHours(), entering, dirty, last }) });
})();
