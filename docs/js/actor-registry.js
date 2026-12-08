(() => {
  'use strict';

  // ActorRegistry — the one answer to "who are the players, which one is mine,
  // and what is this entity's stable id?" for a co-op session of up to
  // MAX_PLAYERS (see MULTIPLAYER.md, "Multiplayer-compatible single-player").
  //
  // Today a session has exactly one entry (the local avatar), so everything
  // here is behaviour-neutral. It exists so gameplay code asks the registry
  // instead of reaching for the `player` singleton:
  //
  //   instead of `player`            -> ActorRegistry.getLocalPlayer() / a target
  //   instead of `[player]`          -> ActorRegistry.getPlayers()
  //   instead of distance to player  -> ActorRegistry.nearestPlayer(x, y, { areaId })
  //   instead of `c.master || player`-> ActorRegistry.ownerOf(c)
  //
  // Identity is kept off the entities themselves (WeakMap), so ids never leak
  // into save data, JSON snapshots or structured clones.

  const MAX_PLAYERS = 4;

  const ids = new WeakMap();            // entity -> stable id string
  const byId = new Map();               // id -> WeakRef(entity) | entity (no WeakRef)
  const counters = Object.create(null); // kind -> next serial
  const players = [];                   // live array, shared by reference with game.js/combat deps
  const playerMeta = new WeakMap();     // player entity -> { playerId, local, getArea }
  const listeners = new Set();
  let localPlayer = null;
  let localAreaResolver = null;         // () => areaId of the local avatar (game.js `currentArea`)

  const ref = typeof WeakRef === 'function' ? e => new WeakRef(e) : e => e;
  const deref = r => (r && typeof r.deref === 'function' ? r.deref() : r);

  function remember(id, entity) { byId.set(id, ref(entity)); }

  // Stable id for any entity. `kind` only matters on first assignment
  // ('player', 'hostile', 'npc', 'companion', 'projectile', ...).
  function assignId(entity, kind = 'entity', explicitId = null) {
    if (!entity || (typeof entity !== 'object' && typeof entity !== 'function')) return null;
    const existing = ids.get(entity);
    if (existing) return existing;
    let id = explicitId ? String(explicitId) : null;
    if (!id) {
      counters[kind] = (counters[kind] || 0) + 1;
      id = `${kind}:${counters[kind]}`;
    }
    ids.set(entity, id);
    remember(id, entity);
    return id;
  }
  const idOf = entity => (entity ? ids.get(entity) || null : null);
  function getById(id) {
    const e = deref(byId.get(id));
    if (!e) byId.delete(id);
    return e || null;
  }

  function notify(type, entity) {
    for (const fn of listeners) { try { fn(type, entity, players); } catch (e) { console.warn('[ActorRegistry] listener failed', e); } }
  }
  function onPlayersChanged(fn) { if (typeof fn === 'function') { listeners.add(fn); return () => listeners.delete(fn); } return () => {}; }

  // Adds a player avatar (local or, later, a remote/dummy one). `local: true`
  // marks the avatar this client controls and renders the camera/HUD for.
  function registerPlayer(entity, opts = {}) {
    if (!entity) return null;
    if (playerMeta.has(entity)) return idOf(entity);
    if (players.length >= MAX_PLAYERS) { console.warn('[ActorRegistry] player cap reached', MAX_PLAYERS); return null; }
    const id = assignId(entity, 'player', opts.playerId || null);
    playerMeta.set(entity, { playerId: id, local: opts.local === true, getArea: typeof opts.getArea === 'function' ? opts.getArea : null });
    if (!players.includes(entity)) players.push(entity);
    if (opts.local === true || !localPlayer) localPlayer = opts.local === true ? entity : (localPlayer || null);
    notify('add', entity);
    return id;
  }

  function unregisterPlayer(entity) {
    const i = players.indexOf(entity);
    if (i < 0) return false;
    players.splice(i, 1); // splice, never reassign: callers hold this array by reference
    playerMeta.delete(entity);
    if (localPlayer === entity) localPlayer = null;
    notify('remove', entity);
    return true;
  }

  const getPlayers = () => players;
  const getLocalPlayer = () => localPlayer;
  const isPlayer = entity => !!entity && playerMeta.has(entity);
  const isLocalPlayer = entity => !!entity && entity === localPlayer;
  const playerCount = () => players.length;

  function setLocalAreaResolver(fn) { localAreaResolver = typeof fn === 'function' ? fn : null; }

  // The area an entity is in. A remote player carries its own areaId; the
  // local avatar's `areaId` is not always rewritten on a map swap, so it is
  // resolved through the game's authoritative current area instead.
  function areaOf(entity) {
    if (!entity) return null;
    const meta = playerMeta.get(entity);
    if (meta) {
      if (meta.getArea) return meta.getArea(entity) ?? null;
      if (entity === localPlayer && localAreaResolver) return localAreaResolver() ?? entity.areaId ?? null;
    }
    return entity.areaId ?? null;
  }

  const isAlive = p => Number(p?.health) > 0 && !p._downed && !p._inCutscene; // A player watching a shared cutscene is not a target.

  // Players that are in `areaId` (all of them when areaId is nullish).
  function playersInArea(areaId, opts = {}) {
    const out = [];
    for (const p of players) {
      if (opts.aliveOnly && !isAlive(p)) continue;
      if (areaId != null) { const a = areaOf(p); if (a != null && a !== areaId) continue; }
      out.push(p);
    }
    return out;
  }

  // True when `entity` is a registered player KNOWN to be somewhere other than `areaId`. A non-player, an unknown
  // area, or no `areaId` is never "elsewhere" (stay conservative). Attacks use this so a co-op guest on another map
  // is not struck just because their x/y coincide with the attacker's map; the local avatar resolves to the live
  // area, so single player never trips it.
  function isElsewhere(entity, areaId) {
    if (areaId == null || !entity || !playerMeta.has(entity)) return false;
    const a = areaOf(entity);
    return a != null && a !== areaId;
  }

  // Nearest player to (x, y). With `areaId`, players known to be elsewhere are
  // skipped; `strict: false` (default) falls back to the nearest player in
  // any area when nobody is in that area, which keeps single-player identical
  // to the old unfiltered behaviour. Flip callers to `strict: true` once a
  // second player can actually be in a different zone.
  function nearestPlayer(x, y, opts = {}) {
    const { areaId = null, strict = false, aliveOnly = false, filter = null } = opts;
    let best = null, bestD = Infinity, fallback = null, fallbackD = Infinity;
    for (const p of players) {
      if (aliveOnly && !isAlive(p)) continue;
      if (filter && !filter(p)) continue;
      const d = Math.hypot(p.x - x, p.y - y);
      const a = areaId != null ? areaOf(p) : null;
      if (areaId != null && a != null && a !== areaId) { if (d < fallbackD) { fallback = p; fallbackD = d; } continue; }
      if (d < bestD) { best = p; bestD = d; }
    }
    return best || (strict ? null : fallback);
  }

  // True when any player is in `areaId` (a player whose area is unknown counts: stay conservative).
  // Off-area optimisations (coarse NPC ticks etc.) must use this, not "the local player's area".
  function isAnyPlayerInArea(areaId) {
    for (const p of players) { const a = areaOf(p); if (a == null || a === areaId) return true; }
    return false;
  }

  // Every area that has at least one player in it (the local one included). The host must keep
  // these alive (scene cache, camps, NPC parking); only an area nobody is in may be evicted.
  function occupiedAreas() {
    const out = new Set();
    for (const p of players) { const a = areaOf(p); if (a != null) out.add(a); }
    return out;
  }

  // Distance in px from (x, y) to the nearest player (same-area players first).
  // Simulation LOD (sleep/wake, ecology radius) must use this, never the local
  // player alone: a camp next to a guest has to stay awake on the host.
  function distanceToNearestPlayer(x, y, opts) {
    const p = nearestPlayer(x, y, opts);
    return p ? Math.hypot(p.x - x, p.y - y) : Infinity;
  }

  // Which player an entity belongs to / answers to: a companion's `master`, a
  // projectile's `owner`, or the entity itself when it is a player.
  function ownerOf(entity) {
    if (!entity) return null;
    if (playerMeta.has(entity)) return entity;
    const o = entity.master || entity.owner || null;
    return o && playerMeta.has(o) ? o : (o || null);
  }
  // The owning *player* only (null for NPC-owned things).
  const ownerPlayerOf = entity => { const o = ownerOf(entity); return o && playerMeta.has(o) ? o : null; };

  // The native hostile Set owns lifetime. This optional derived index only
  // omits off-area, factory-owned ordinary wildlife from updateHostiles.
  const areaIndexableWildlife = new WeakSet(); // Factory provenance, not a second population.
  let hostileRoster = null, hostileAreaControl = null; // Single shared roster and its transient control.
  function markHostileAreaIndexable(actor) { areaIndexableWildlife.add(actor); }
  function ownsHostileArea(actor) {
    // Shared provenance/eligibility check for enrollment, transfer and audit.
    return !!actor && areaIndexableWildlife.has(actor) && !actor.isBandit && !actor.maskboundTroop &&
      !actor.isMaskboundGuardian && !actor.isTribeHunter && !actor.isPorakanekiHunter && !actor.isHarlyaoArmyMember &&
      !actor.isCompanion && !actor.banditCompanion && !actor.combatTutorialTarget && !actor.combatTutorialPreview;
  }
  // Single runtime write owner for physical/parked actor area changes. Ordinary
  // data properties stay ordinary: all hot-path reads use the native field.
  function setActorArea(actor, areaId) {
    actor.areaId = areaId;
    hostileAreaControl?.areaChanged(actor);
    return actor; // Also allows isolated producer harnesses to use their legacy assignment fallback.
  }
  function createHostileRoster() {
    if (hostileRoster) return hostileRoster;
    let enabled = false, auditBlocked = false; // Default off; a detected ownership violation locks this experiment off until reload.
    let records = null, areas = null, uncertain = null; // Only allocated while enabled.
    let nextOrder = 0, revision = 0, modeEpoch = 0; // Native order, relevant cache invalidation and lazy iterator mode identity.
    let cachedArea, cachedEntries = null; // Reused candidate list, invalidated by mutation.
    let iterators = 0, pendingMode = null; // Defer mode changes while an indexed iterator is live.
    const stats = { indexedPasses: 0, legacyPasses: 0, initialExcluded: 0, stableExcluded: 0, mutationFallbacks: 0, rebuilds: 0, areaTransfers: 0, audits: 0, auditFailures: 0 }; // Monotonic workload/integrity counters.
    function invalidate(area, all = false) {
      // An unrelated bucket cannot change the selected-area membership or its
      // order. Avoid discarding the warm cache for remote wildlife churn.
      if (!all && cachedArea !== area) return;
      revision++; cachedEntries = null;
    }
    function put(record) {
      let bucket = areas.get(record.area);
      if (!bucket) areas.set(record.area, bucket = new Set());
      bucket.add(record);
    }
    function take(record) {
      const bucket = areas.get(record.area);
      if (bucket) {
        bucket.delete(record);
        if (!bucket.size) areas.delete(record.area);
      }
    }
    function enroll(actor) {
      const record = { actor, order: ++nextOrder, area: null, active: false }; // Global order survives transfers.
      records.set(actor, record);
      const desc = ownsHostileArea(actor) ? Object.getOwnPropertyDescriptor(actor, 'areaId') : null;
      if (!desc || !desc.configurable || !desc.writable || !desc.enumerable || typeof desc.value !== 'string') {
        uncertain.add(record); // Headtakers and other uncertain actors retain cross-area cleanup.
        invalidate(null, true);
        return;
      }
      record.area = desc.value;
      record.active = true;
      put(record);
      invalidate(record.area);
    }
    function areaChanged(actor) {
      if (!enabled) return;
      const record = records.get(actor); // Only an enrolled ordinary actor can move a bucket.
      if (!record?.active) return;
      const next = actor.areaId;
      const owned = ownsHostileArea(actor) && typeof next === 'string'; // Revoke eligibility on a transfer that changes actor ownership, even if the map is unchanged.
      if (owned && Object.is(record.area, next)) return;
      const previous = record.area; // Only old/new buckets can change the candidate cache.
      take(record);
      record.area = next;
      stats.areaTransfers++;
      invalidate(previous);
      if (!owned) {
        // Uncertain ownership becomes permanently conservative until the next enable.
        record.active = false;
        uncertain.add(record);
        invalidate(null, true);
      } else {
        put(record);
        invalidate(next);
      }
    }
    function remove(actor) {
      const record = records.get(actor);
      if (!record) return;
      const tracked = record.active; // Preserve classification for cache invalidation.
      if (tracked) take(record); else uncertain.delete(record);
      records.delete(actor);
      invalidate(record.area, !tracked);
    }
    function setEnabled(on) {
      on = on === true && !auditBlocked;
      if (iterators) { pendingMode = on; return enabled; }
      if (enabled === on) return enabled;
      if (on) {
        records = new Map(); areas = new Map(); uncertain = new Set(); nextOrder = 0;
        enabled = true;
        for (const actor of hostileRoster) enroll(actor);
      } else {
        records = areas = uncertain = null;
        enabled = false;
      }
      modeEpoch++;
      invalidate(null, true);
      return enabled;
    }
    function entriesFor(area) {
      if (cachedEntries && cachedArea === area) return cachedEntries;
      const entries = Array.from(areas.get(area) || []); // Rebuild only after mutation or area entry.
      for (const record of uncertain) entries.push(record);
      entries.sort((left, right) => left.order - right.order);
      cachedArea = area; cachedEntries = entries;
      stats.rebuilds++;
      return entries;
    }
    function* iterateArea(getArea, epoch) {
      // A caller may hold a lazy iterable across a toggle before first next().
      // Revert to the authoritative Set rather than accessing cleared maps.
      if (!enabled || auditBlocked || epoch !== modeEpoch || iterators) { yield* hostileRoster; return; } // Nested consumers cannot evict the outer pass's single cached area.
      iterators++;
      try {
        const area = getArea(); // Actual scope at first consumption.
        const entries = entriesFor(area); // Stable ordered array for this pass.
        const version = revision; // Relevant membership changes invalidate only this cache.
        const excluded = hostileRoster.size - entries.length; // Work estimate for a completed stable pass.
        let lastOrder = 0; // Last global insertion ordinal actually visited.
        for (const record of entries) {
          if (version !== revision || area !== getArea()) break;
          lastOrder = record.order;
          yield record.actor;
        }
        if (version === revision && area === getArea()) {
          stats.stableExcluded += excluded;
          return;
        }
        // A synchronous callback may kill/remove/add/transfer a future actor,
        // or change the area. Resume once in native Set order. Never sort and
        // rebuild the cache for every death in a crowded mutation-heavy frame.
        stats.mutationFallbacks++;
        for (const actor of hostileRoster) {
          const record = records.get(actor); // Global insertion position survives area moves.
          if (record && record.order <= lastOrder) continue;
          // Following a failed audit the index itself is untrusted. Let the native loop decide area membership.
          if (!auditBlocked && record?.active && record.area !== getArea()) continue;
          yield actor;
        }
      } finally {
        iterators--;
        if (!iterators && pendingMode !== null) {
          const on = pendingMode; pendingMode = null; setEnabled(on);
        }
      }
    }
    class HostileRoster extends Set {
      add(actor) {
        if (!enabled) return super.add(actor);
        if (!super.has(actor)) { super.add(actor); enroll(actor); }
        return this;
      }
      delete(actor) {
        const deleted = super.delete(actor);
        if (enabled && deleted) remove(actor);
        return deleted;
      }
      clear() {
        if (enabled) {
          records.clear(); areas.clear(); uncertain.clear(); invalidate(null, true);
          // Don't reset order while a live iterator may still be advancing.
        }
        super.clear();
      }
      candidatesForArea(getArea) {
        if (!enabled || auditBlocked) return this;
        const candidateCount = (areas.get(getArea())?.size || 0) + uncertain.size;
        const excluded = this.size - candidateCount;
        // The synthetic screen regressed at 60/160 excluded; be deliberately
        // conservative. This is not a measured whole-game crossover point.
        if (excluded < 256 || excluded < candidateCount * 4) { stats.legacyPasses++; return this; }
        stats.indexedPasses++;
        stats.initialExcluded += excluded;
        return iterateArea(getArea, modeEpoch);
      }
    }
    hostileRoster = new HostileRoster();
    hostileAreaControl = {
      isEnabled: () => enabled, setEnabled, areaChanged,
      snapshot: () => ({
        enabled, auditBlocked, total: hostileRoster.size,
        tracked: enabled ? records.size - uncertain.size : 0,
        uncertain: enabled ? uncertain.size : 0,
        areas: enabled ? areas.size : 0,
        ...stats,
      }),
      // Boundary/on-demand diagnostic: catch transfer-authority and native Set
      // bypasses without paying for a per-frame census.
      audit: () => {
        if (!enabled) return { ok: !auditBlocked, enabled: false, auditBlocked };
        stats.audits++;
        // One native census is enough: equal cardinality plus membership for
        // every native actor proves there are no orphan records.
        let invalid = Math.abs(records.size - hostileRoster.size);
        for (const actor of hostileRoster) {
          const record = records.get(actor);
          if (!record || record.actor !== actor) { invalid++; continue; }
          if (record.active) {
            const desc = Object.getOwnPropertyDescriptor(actor, 'areaId');
            if (!desc || !('value' in desc) || desc.value !== record.area || !desc.writable || !desc.configurable || !desc.enumerable ||
                !areas.get(record.area)?.has(record) || !ownsHostileArea(actor)) invalid++;
          } else if (!uncertain.has(record)) invalid++;
        }
        if (invalid) {
          stats.auditFailures++;
          auditBlocked = true;
          invalidate(null, true); // A suspended indexed iterator must stop trusting its cached candidates immediately.
          setEnabled(false);
        }
        return { ok: invalid === 0 && !auditBlocked, invalid, enabled, auditBlocked };
      },
    };
    try { if (new URLSearchParams(window.location?.search || '').get('hostileAreaIndex') === '1') setEnabled(true); } catch (_) {}
    return hostileRoster;
  }
  const hostileAreaIndex = Object.freeze({
    available: () => !!hostileAreaControl,
    isEnabled: () => hostileAreaControl?.isEnabled() === true,
    setEnabled: on => hostileAreaControl?.setEnabled(on) ?? false,
    snapshot: () => hostileAreaControl?.snapshot() ?? null,
    audit: () => hostileAreaControl?.audit() ?? { ok: true, enabled: false },
  });

  function getDebug() {
    return {
      max: MAX_PLAYERS,
      players: players.map(p => ({ id: idOf(p), local: p === localPlayer, area: areaOf(p), x: Math.round(p.x), y: Math.round(p.y), health: p.health })),
    };
  }

  window.ActorRegistry = {
    MAX_PLAYERS,
    assignId, idOf, getById,
    registerPlayer, unregisterPlayer, onPlayersChanged,
    getPlayers, getLocalPlayer, isPlayer, isLocalPlayer, playerCount,
    setLocalAreaResolver, areaOf, isElsewhere, playersInArea, isAnyPlayerInArea, occupiedAreas, nearestPlayer, distanceToNearestPlayer,
    ownerOf, ownerPlayerOf, getDebug, createHostileRoster, markHostileAreaIndexable, setActorArea, hostileAreaIndex,
  };
})();
