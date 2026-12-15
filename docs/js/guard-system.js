// Shared guard pursuit: offences provide eligibility, guards, arrest dialogue and consequences.
(() => {
  'use strict';
  const offences = new Map(); // Offence ID -> reusable policy, including detection/capture distances.
  let deps, pursuit = null, captureRecord = null, catching = false, generation = 0, last = null; // Capture record excludes the guard from ambient greetings.
  function init(injected) {
    deps = injected;
    window.NpcScheduling?.registerTargetOverride?.('guard-pursuit', target, 80);
  }
  function registerOffence(id, policy) {
    const p = { detectionRadius: 8, captureRadius: 1.4, escapeRadius: 14, lostSightMs: 5000, ...policy };
    if (!id || typeof p.eligible !== 'function' || typeof p.isGuard !== 'function' || typeof p.onCapture !== 'function' ||
        ![p.captureRadius, p.detectionRadius, p.escapeRadius, p.lostSightMs].every(v => Number.isFinite(v) && v > 0) ||
        p.captureRadius > p.detectionRadius || p.detectionRadius > p.escapeRadius) return false;
    offences.set(id, Object.freeze(p));
    return true;
  }
  function isPursuing(id) { return !!id && (pursuit?.walker?.rec?.id === id || captureRecord?.walker?.rec?.id === id); }
  function clear(reason = 'cleared') {
    if (pursuit) {
      last = reason; pursuit = null;
      window.NpcScheduling?.invalidateTargetDecisions?.();
    }
  }
  function reset() { generation++; catching = false; captureRecord = null; clear(); last = null; }
  // Incapacitated guards cannot witness an offence, even if the geometry is clear.
  function canWitness(walker) {
    return !window.HobunjiDrunkGameplayBridge?.isNpcBlackedOut?.(walker?.rec?.id) && deps.canWitness(walker);
  }
  function distance(walker, p) { const pos = walker?.root?.position; return pos && p ? Math.hypot(pos.x-p.x,pos.z-p.z) : Infinity; }
  function target(rec) {
    if (!pursuit || rec?.id !== pursuit.walker.rec?.id || !pursuit.policy.eligible(deps.area(), deps.position())) return null;
    const p = pursuit.seenPosition, area = deps.area();
    if (pursuit.walker.area !== area) return null;
    const c = Math.floor(p.x), r = Math.floor(p.z);
    const spot = window.NpcPathfinding?.isNpcTileWalkable?.(area,c,r) !== false ? {c,r} : window.NpcPathfinding?.nearestWalkableTile?.(area,c,r,2);
    if (!spot) return null;
    return { area, c: spot.c, r: spot.r, run: true, activity: 'pursuing a suspect' };
  }
  async function catchSuspect(record) {
    if (catching) return;
    catching = true; captureRecord = record;
    const token = generation, owner = deps.owner?.(), area = deps.area(); // Lease asynchronous capture to its original member and area.
    const valid = () => token === generation && owner === deps.owner?.() && area === deps.area();
    let lock = null; // A captured suspect cannot slip away while the cell is loading.
    try {
      const p = deps.position();
      if (!record.policy.eligible(deps.area(), p) || distance(record.walker,p) > record.policy.captureRadius || !canWitness(record.walker)) return;
      // Capture is only committed after the normal NPC dialogue has opened at close range.
      const opened = await deps.catchDialogue(record.walker, record.policy.dialogue, valid);
      if (!opened || !valid() || !record.policy.eligible(area, deps.position())) return;
      lock = window.CharacterActionLocks?.acquire?.({ owner: 'guard-capture', participants: ['player'], timeoutMs: 20000 });
      clear('caught');
      await record.policy.onCapture(record.walker, valid);
    } catch (error) { if (token === generation) { last = String(error?.message || error); window.__farmLog?.('[guard] ' + last, 'warn'); } }
    finally { lock?.release?.(); if (token === generation) { catching = false; captureRecord = null; } }
  }
  function scan(now, area, walkers, p) {
    if (!deps || catching) return catching;
    if (window.JailSystem?.active?.() || !p) { clear('custody'); return false; }
    if (pursuit) {
      const { walker, policy } = pursuit, d = distance(walker,p);
      if (!policy.eligible(area,p) || walker.area !== area || !walker.root?.parent || d > policy.escapeRadius) { clear('escaped'); return false; }
      const visible = d <= policy.escapeRadius && canWitness(walker);
      if (visible) { pursuit.lastSeen = now; pursuit.seenPosition.x = p.x; pursuit.seenPosition.z = p.z; }
      if (now-pursuit.lastSeen > policy.lostSightMs) { clear('lost sight'); return false; }
      if (visible && d <= policy.captureRadius && deps.canArrest()) void catchSuspect(pursuit);
      return true;
    }
    if (!deps.canArrest()) return false;
    for (const [id, policy] of offences) {
      if (!policy.eligible(area,p)) continue;
      for (const walker of walkers) {
        if (!policy.isGuard(walker) || walker.area !== area || distance(walker,p) > policy.detectionRadius || !canWitness(walker)) continue;
        pursuit = { id, policy, walker, lastSeen: now, seenPosition: { x: p.x, z: p.z } };
        window.NpcScheduling?.invalidateTargetDecisions?.();
        last = 'detected'; policy.onDetect?.(walker);
        if (distance(walker,p) <= policy.captureRadius) void catchSuspect(pursuit);
        return true;
      }
    }
    return false;
  }
  window.GuardSystem = Object.freeze({ init, registerOffence, reset, scan, target, isPursuing,
    getDebug: () => ({ offence: pursuit?.id || null, guard: pursuit?.walker?.rec?.id || null, catching, last }) });
})();
