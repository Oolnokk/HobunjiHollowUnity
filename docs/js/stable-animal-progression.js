(() => {
  'use strict';

  const MAX_LEVEL = 30; // Companion progression cap; other Stable roles retain level 10.
  const TARGET_TRAINING_FRACTION = 0.5; // Match skill perks: max-level entitlement is half of purchasable ranks, rounded up.
  const OTHER_ROLE_MAX_LEVEL = 10; // Used by maxLevelForEntry for mounts and shoulder pets.
  const SERVICE_TICK_MS = 10000;
  const SERVICE_XP = 2;
  const ALERT_RANGE_TILES = 5.5;
  const AMBIENT_SCAN_MS = 700;
  const AMBIENT_MIN_GAP_MS = 5500;
  const DIRECT_PET_GREETING_RANK = 3;
  const FRIEND_FAVOR_MIN = 2;
  const DEBUG_ID = 'stableAnimalProgressionDebug';

  const ROLE_LABELS = {
    companion: 'Animal Companion',
    mount: 'Mount',
    shoulderPet: 'Shoulder Pet',
  };

  const TREES = {
    companion: [
      { id: 'ruinTracking', name: 'Ruin Tracker', maxRank: 1, desc: 'Finds nearby uncleared ruin entrances within 18 tiles and marks them on your wilderness map.' },
      { id: 'rapportBond', name: 'Trusted Company', maxRank: 5, desc: '+6% positive NPC bonding per rank while this companion is out with you.' },
      { id: 'keenSenses', name: 'Keen Senses', maxRank: 5, desc: '+10% camp/den discovery range per rank. Companion-only.' },
      { id: 'fieldLessons', name: 'Field Lessons', maxRank: 5, desc: '+10% service XP per rank while this companion is active.' },
    ],
    mount: [
      { id: 'rapportBond', name: 'Gentle Rider', maxRank: 5, desc: '+5% positive NPC bonding per rank while this mount is present.' },
      { id: 'roadLessons', name: 'Road Lessons', maxRank: 5, desc: '+10% service XP per rank while this mount is active.' },
    ],
    shoulderPet: [
      { id: 'rapportBond', name: 'Social Perch', maxRank: 5, desc: '+4% positive NPC bonding per rank while this pet is perched.' },
      { id: 'heavyWindupAlert', name: 'Heavy Warning', maxRank: 1, desc: 'Warns when a nearby enemy is winding up a heavy attack. Red aura.' },
      { id: 'quickOpportunityAlert', name: 'Opening Call', maxRank: 1, desc: 'Warns when a nearby melee enemy fulfills your equipped Quick Attack bonus. Green aura.' },
      { id: 'rangedFocusAlert', name: 'Marksman Warning', maxRank: 1, desc: 'Warns when a nearby enemy is focusing you with a ranged weapon. Blue aura.' },
      { id: 'perchLessons', name: 'Perch Lessons', maxRank: 5, desc: '+10% service XP per rank while this pet is perched.' },
    ],
  };

  const ALERTS = {
    heavyWindup: { perk: 'heavyWindupAlert', color: '#ff493d', clipIndex: 0, reason: 'shoulder-heavy-windup', label: 'heavy windup', auraScale: 1.75 },
    quickOpportunity: { perk: 'quickOpportunityAlert', color: '#62ff72', clipIndex: 1, reason: 'shoulder-quick-opening', label: 'quick opening', auraScale: 1.55 },
    rangedFocus: { perk: 'rangedFocusAlert', color: '#46a6ff', clipIndex: 2, reason: 'shoulder-ranged-focus', label: 'ranged focus', auraScale: 1.95 },
  };

  let farmDeps = null;
  let panelDeps = null;
  let ambientDeps = null;
  let dialogueDeps = null;
  let banditDeps = null;
  let installed = false;
  let alertFrameStarted = false;
  let lastServiceXpAt = 0;
  let lastAmbientScanAt = 0;
  let lastAmbientSpokeAt = 0;
  let ambientDay = null;
  const ambientSeen = new Set();
  const alertAuras = new Map();
  const alertTextures = new Map();
  let debugExpanded = false;

  function clampInt(value, min, max) {
    return Math.max(min, Math.min(max, Math.floor(Number(value) || 0)));
  }

  function currentDeps() {
    return farmDeps || panelDeps || null;
  }

  function stableEntries() {
    return currentDeps()?.getStable?.() || [];
  }

  // Game sessions stage passive XP into the shared character queue, so a combat XP
  // save or a portable snapshot also captures the stable. Older fixtures retain their
  // existing trailing save fallback, rather than writing on the award frame.
  const DEFERRED_XP_SAVE_MS = 30000; // Legacy hosts coalesce for 30 s and flush on page hide.
  let deferredXpSave = null;
  let sharedXpQueued = false; // Explicit flushes can also drain the canonical character queue.
  function cancelDeferredXpSave() {
    if (deferredXpSave === null) return;
    clearTimeout(deferredXpSave);
    deferredXpSave = null;
  }
  function saveStable() {
    cancelDeferredXpSave();
    const written = currentDeps()?.saveStable?.(); // Production returns false if persistence failed.
    if (written !== false) sharedXpQueued = false;
  }
  function deferXpSave() {
    if (currentDeps()?.deferStableSave?.() === true) {
      cancelDeferredXpSave();
      sharedXpQueued = true;
      return;
    }
    if (deferredXpSave !== null) return;
    deferredXpSave = setTimeout(() => { deferredXpSave = null; saveStable(); }, DEFERRED_XP_SAVE_MS);
  }
  function flushDeferredXpSave() {
    if (deferredXpSave !== null) saveStable();
    if (sharedXpQueued && currentDeps()?.flushDeferredStableSave?.() === true) sharedXpQueued = false;
  }

  function roleForEntry(entry) {
    return window.CreatureGenetics?.stableEntryRole?.(entry)
      || entry?.stableRole
      || entry?.role
      || 'companion';
  }

  function maxLevelForEntry(entry) {
    return roleForEntry(entry) === 'companion' ? MAX_LEVEL : OTHER_ROLE_MAX_LEVEL;
  }

  function normalizeEntry(entry) {
    if (!entry) return entry;
    const role = roleForEntry(entry); // Resolve once; later modules can extend the live perk tree.
    const cap = role === 'companion' ? MAX_LEVEL : OTHER_ROLE_MAX_LEVEL;
    entry.level = clampInt(entry.level, 0, cap);
    entry.stableXp = entry.level >= cap ? 0 : clampInt(entry.stableXp, 0, Number.MAX_SAFE_INTEGER);
    if (!entry.animalPerks || typeof entry.animalPerks !== 'object' || Array.isArray(entry.animalPerks)) entry.animalPerks = {};
    const allowed = TREES[role] || []; // Inspect the current definitions, not a stale map of mutable trees.
    for (const [perkId, rawRank] of Object.entries(entry.animalPerks)) {
      const def = allowed.find(item => item.id === perkId);
      if (!def) { delete entry.animalPerks[perkId]; continue; }
      entry.animalPerks[perkId] = clampInt(rawRank, 0, def.maxRank);
    }
    return entry;
  }

  function normalizeStable() {
    let changed = false;
    for (const entry of stableEntries()) {
      const before = JSON.stringify({ level: entry.level, stableXp: entry.stableXp, animalPerks: entry.animalPerks });
      normalizeEntry(entry);
      const after = JSON.stringify({ level: entry.level, stableXp: entry.stableXp, animalPerks: entry.animalPerks });
      if (before !== after) changed = true;
    }
    if (changed) saveStable();
    return changed;
  }

  function perkRank(entry, perkId) {
    normalizeEntry(entry);
    return clampInt(entry?.animalPerks?.[perkId], 0, 99);
  }

  function eligiblePerkDefs(entry) {
    return api.perkDefsForEntry?.(entry) || (TREES[roleForEntry(entry)] || []); // Reuse the live species-specific purchase tree, not every registered species.
  }

  function summarizeTrainingTree(entry, includeSpent = false) {
    const totals = { rankCapacity: 0, spent: 0 }; // Used by both entitlement and the Stable ledger.
    if (!entry) return totals;
    const seen = new Set(); // A perk ID is one purchasable slot even if a future extension registers it twice.
    for (const def of eligiblePerkDefs(entry)) {
      if (!def?.id || seen.has(def.id)) continue;
      seen.add(def.id);
      const maxRank = Number(def.maxRank); // Ignore malformed/unpurchasable definitions rather than inflating entitlement.
      if (!Number.isFinite(maxRank) || maxRank <= 0) continue;
      totals.rankCapacity += Math.floor(maxRank);
      if (includeSpent) totals.spent += clampInt(entry.animalPerks?.[def.id], 0, Math.floor(maxRank));
    }
    return totals; // Ineligible old species ranks remain saved but do not consume this animal's legal budget.
  }

  function totalRankCapacity(entry) {
    return summarizeTrainingTree(entry).rankCapacity;
  }

  function maxPointsForCapacity(rankCapacity) {
    return Math.ceil(rankCapacity * TARGET_TRAINING_FRACTION);
  }

  function maxPointsForEntry(entry) {
    return maxPointsForCapacity(totalRankCapacity(entry));
  }

  function pointEntitlementAtLevel(entry, level, maxPoints = maxPointsForEntry(entry)) {
    if (!entry) return 0;
    const cap = maxLevelForEntry(entry); // Preserve the distinct companion and mount/shoulder level caps.
    return Math.round(clampInt(level, 0, cap) / cap * maxPoints);
  }

  function trainingBudget(entry) {
    normalizeEntry(entry);
    const { rankCapacity, spent } = summarizeTrainingTree(entry, true); // One eligible-tree traversal per budget query, never per movement frame.
    const maxPoints = maxPointsForCapacity(rankCapacity);
    const earned = pointEntitlementAtLevel(entry, entry?.level, maxPoints);
    return { rankCapacity, maxPoints, earned, spent, available: Math.max(0, earned - spent), overBudget: Math.max(0, spent - earned) };
  }

  function spentPoints(entry) { return trainingBudget(entry).spent; }

  function availablePoints(entry) {
    // Valid legacy overspent ranks are retained; no further purchases until entitlement exceeds spending.
    return trainingBudget(entry).available;
  }

  function xpToNext(level, entry) {
    const cap = entry ? maxLevelForEntry(entry) : MAX_LEVEL; // Optional entry preserves the one-argument companion API.
    const safe = clampInt(level, 0, cap);
    return safe >= cap ? 0 : 40 + safe * 20;
  }

  function xpGainMultiplier(entry) {
    const role = roleForEntry(entry);
    const perk = role === 'companion' ? 'fieldLessons' : role === 'mount' ? 'roadLessons' : 'perchLessons';
    return 1 + perkRank(entry, perk) * 0.10;
  }

  function findStableEntry(id) {
    return stableEntries().find(entry => entry?.id === id) || null;
  }

  function activeIdForRole(role) {
    const deps = currentDeps();
    if (role === 'mount') return deps?.getActiveMountId?.() || null;
    if (role === 'shoulderPet') return deps?.getActiveShoulderPetId?.() || null;
    return deps?.getActiveCompanionId?.() || null;
  }

  function activeEntryForRole(role) {
    const id = activeIdForRole(role);
    const entry = id ? findStableEntry(id) : null;
    return entry && roleForEntry(entry) === role ? entry : null;
  }

  function liveRoleActor(role) {
    if (role === 'mount' && window.Mounts?.rideEntity?.health > 0) return window.Mounts.rideEntity;
    const deps = window.Combat?.deps;
    const player = deps?.player;
    if (!player) return null;
    const area = deps.getCurrentArea?.();
    for (const actor of (role === 'shoulderPet' ? deps.shoulderPetObjects || deps.companionObjects : deps.companionObjects) || []) {
      if (!actor || actor.health <= 0 || actor.stableRole !== role) continue;
      if ((actor.master || player) !== player) continue;
      if (area && actor.areaId && actor.areaId !== area) continue;
      if (actor.avatarRef?.group?.visible === false) continue;
      return actor;
    }
    return null;
  }

  function roleIsPresent(role) {
    if (!activeEntryForRole(role)) return false;
    return !!liveRoleActor(role);
  }

  function rapportMultiplierDetails() {
    const details = [];
    let bonus = 0;
    for (const role of ['companion', 'mount', 'shoulderPet']) {
      const entry = activeEntryForRole(role);
      if (!entry || !roleIsPresent(role)) continue;
      const rank = perkRank(entry, 'rapportBond');
      if (!rank) continue;
      const perRank = role === 'companion' ? 0.06 : role === 'mount' ? 0.05 : 0.04;
      const add = rank * perRank;
      bonus += add;
      details.push({ role, id: entry.id, name: entry.name || entry.kind, rank, add });
    }
    return { multiplier: 1 + bonus, bonus, details };
  }

  function awardXp(entryOrId, rawAmount, source = 'service') {
    return applyXp(entryOrId, rawAmount, source, saveStable);
  }

  // Only the scheduler's synchronous XP batch uses a different persistence callback.
  // Public awards still persist immediately, including combat and training events.
  function applyXp(entryOrId, rawAmount, source, persist) {
    const entry = typeof entryOrId === 'string' ? findStableEntry(entryOrId) : entryOrId;
    if (!entry) return { ok: false, levels: 0, amount: 0 };
    normalizeEntry(entry);
    if (entry.level >= maxLevelForEntry(entry)) return { ok: true, levels: 0, amount: 0 };
    const amount = Math.max(0, Math.round((Number.isFinite(Number(rawAmount)) ? Number(rawAmount) : 0) * xpGainMultiplier(entry)));
    if (!amount) return { ok: false, levels: 0, amount: 0 };
    const previousLevel = entry.level; // Compare entitlement only when this XP award actually gains a level.
    entry.stableXp += amount;
    let levels = 0;
    while (entry.level < maxLevelForEntry(entry)) {
      const needed = xpToNext(entry.level, entry);
      if (entry.stableXp < needed) break;
      entry.stableXp -= needed;
      entry.level++;
      levels++;
    }
    if (entry.level >= maxLevelForEntry(entry)) entry.stableXp = 0;
    persist();
    if (levels) {
      const granted = pointEntitlementAtLevel(entry, entry.level) - pointEntitlementAtLevel(entry, previousLevel); // Exact newly earned points across all levels gained, including zero-point levels.
      currentDeps()?.showToast?.(`🐾 ${entry.name || entry.kind || 'Animal'} reached level ${entry.level}!${granted ? ` +${granted} training point${granted === 1 ? '' : 's'}.` : ''}`, true);
      window.__farmLog?.(`[stable-level] ${entry.id} +${levels} level(s) from ${source}; now ${entry.level}.`, 'farm');
    }
    return { ok: true, levels, amount };
  }

  function spendPoint(entryId, perkId) {
    const entry = findStableEntry(entryId);
    if (!entry) return { ok: false, message: 'Animal not found.' };
    normalizeEntry(entry);
    if (entry.lifeStage === 'baby') return { ok: false, message: 'Baby animals cannot train yet.' };
    const def = eligiblePerkDefs(entry).find(item => item.id === perkId);
    if (!def) return { ok: false, message: 'That perk does not belong to this animal role.' };
    const rank = perkRank(entry, perkId);
    if (rank >= def.maxRank) return { ok: false, message: `${def.name} is already maxed.` };
    if (availablePoints(entry) <= 0) return { ok: false, message: 'No training points available.' };
    entry.animalPerks[perkId] = rank + 1;
    saveStable();
    renderProgressionPanel();
    return { ok: true, message: `${entry.name || entry.kind}: ${def.name} ${rank + 1}/${def.maxRank}.` };
  }

  function companionPerceptionMultiplier(actor) {
    if (!actor || actor.stableRole === 'shoulderPet' || actor.stableRole === 'mount') return 1;
    const entry = activeEntryForRole('companion');
    if (!entry || !roleIsPresent('companion')) return 1;
    return 1 + perkRank(entry, 'keenSenses') * 0.10;
  }

  function serviceXpTick(now, award) {
    if (now - lastServiceXpAt < SERVICE_TICK_MS) return;
    lastServiceXpAt = now;
    for (const role of ['companion', 'mount', 'shoulderPet']) {
      const entry = activeEntryForRole(role);
      if (!entry || !liveRoleActor(role)) continue; // The entry was already resolved above.
      award(entry, SERVICE_XP, `${role}-active`);
    }
  }

  function targetRoot(target) {
    return target?.avatarRef?.group || target?.root || target?.group || target?.mesh || null;
  }

  function targetScene(root) {
    let node = root;
    while (node && !node.isScene) node = node.parent;
    return node?.isScene ? node : null;
  }

  function heavyWindupActive(enemy) {
    if (!enemy || enemy.telegraphState !== 'windup') return false;
    const visuals = window.Combat?.heavyTelegraphVisuals?.activeVisuals?.();
    if (visuals) {
      for (const visual of visuals) if (visual?.actor === enemy && visual.offensive) return true;
    }
    const charged = window.Combat?.chargedBreakerData;
    const expectedPower = Number(charged?.POWER) || 1.7;
    return !!enemy.isBandit
      && enemy._banditSwingAnim === 'sweep'
      && Math.abs((Number(enemy._banditSwingPower) || 0) - expectedPower) < 0.001;
  }

  function quickOpportunityActive(enemy) {
    if (!enemy?.def?.weaponKey || enemy._rangedMode) return false;
    const combat = window.Combat;
    const attackId = combat?.loadout?.getSlot?.('tap2');
    const def = attackId ? combat?.quickAttackData?.TECHNIQUES?.[attackId] : null;
    if (!def?.condKey) return false;
    const evaluator = combat.getQuickAttackConditions || combat.quickAttackData?.getConditions;
    const conditions = evaluator?.(combat.deps, enemy);
    return !!conditions?.[def.condKey];
  }

  function rangedFocusActive(enemy) {
    return !!(enemy?._rangedMode && enemy?.def?.rangedWeaponKey);
  }

  function alertPerks(entry) {
    normalizeEntry(entry);
    const perks = entry?.animalPerks;
    return {
      heavyWindup: !!perks?.[ALERTS.heavyWindup.perk],
      quickOpportunity: !!perks?.[ALERTS.quickOpportunity.perk],
      rangedFocus: !!perks?.[ALERTS.rangedFocus.perk],
    };
  }

  function alertKindsForTarget(enemy, shoulderEntry = activeEntryForRole('shoulderPet')) {
    if (!enemy || !shoulderEntry) return [];
    const perks = alertPerks(shoulderEntry);
    const out = [];
    if (perks.heavyWindup && heavyWindupActive(enemy)) out.push('heavyWindup');
    if (perks.quickOpportunity && quickOpportunityActive(enemy)) out.push('quickOpportunity');
    if (perks.rangedFocus && rangedFocusActive(enemy)) out.push('rangedFocus');
    return out;
  }

  function auraTexture(kind) {
    if (alertTextures.has(kind)) return alertTextures.get(kind);
    if (typeof THREE === 'undefined') return null;
    const cfg = ALERTS[kind];
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 192;
    const ctx = canvas.getContext('2d');
    const center = 96;
    ctx.clearRect(0, 0, 192, 192);
    ctx.strokeStyle = cfg.color;
    ctx.shadowColor = cfg.color;
    ctx.shadowBlur = 22;
    ctx.lineWidth = 10;
    ctx.globalAlpha = 0.95;
    ctx.beginPath();
    ctx.arc(center, center, 66, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 4;
    ctx.globalAlpha = 0.8;
    for (let i = 0; i < 12; i++) {
      const a = i / 12 * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(center + Math.cos(a) * 74, center + Math.sin(a) * 74);
      ctx.lineTo(center + Math.cos(a) * 90, center + Math.sin(a) * 90);
      ctx.stroke();
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    alertTextures.set(kind, texture);
    return texture;
  }

  function makeAura(enemy, kind) {
    if (typeof THREE === 'undefined') return null;
    const texture = auraTexture(kind);
    if (!texture) return null;
    const material = new THREE.SpriteMaterial({
      map: texture,
      color: 0xffffff,
      transparent: true,
      opacity: 0.94,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });
    const sprite = new THREE.Sprite(material);
    sprite.name = `shoulder_pet_alert_${kind}`;
    sprite.renderOrder = 1500;
    sprite.frustumCulled = false;
    sprite.visible = true;
    return { enemy, kind, sprite, material, createdAt: performance.now() };
  }

  function auraMapFor(enemy) {
    let map = alertAuras.get(enemy);
    if (!map) { map = new Map(); alertAuras.set(enemy, map); }
    return map;
  }

  function disposeAura(bundle) {
    bundle?.sprite?.parent?.remove?.(bundle.sprite);
    bundle?.material?.dispose?.();
  }

  function clearAllAuras() {
    for (const map of alertAuras.values()) for (const bundle of map.values()) disposeAura(bundle);
    alertAuras.clear();
  }

  function alertVocalization(pet, kind) {
    const cfg = ALERTS[kind];
    const vocals = window.AnimalVocalizations;
    if (!pet || !vocals?.warning) return;
    const profile = vocals.profileForDebug?.(pet);
    const clips = profile?.warning?.allowedClips || profile?.warning?.clips || [];
    const selectedClip = clips.length ? clips[cfg.clipIndex % clips.length] : null;
    const opts = selectedClip ? { allowedClips: [selectedClip] } : {};
    vocals.warning(pet, cfg.reason, opts);
  }

  function syncAlertAura(enemy, kind, active, now, scene, anchor, pet, petEntry, award) {
    const existing = alertAuras.get(enemy); // Do not allocate a map for an inactive warning.
    let bundle = existing?.get(kind) || null;
    if (!active) {
      if (bundle) { disposeAura(bundle); existing.delete(kind); }
      if (existing && !existing.size) alertAuras.delete(enemy);
      return false;
    }
    if (!scene || !anchor) return false;
    if (!bundle) {
      bundle = makeAura(enemy, kind);
      if (!bundle) return false;
      auraMapFor(enemy).set(kind, bundle);
      scene.add(bundle.sprite);
      alertVocalization(pet, kind);
      award(petEntry, 3, `alert:${kind}`);
    } else if (bundle.sprite.parent !== scene) {
      bundle.sprite.parent?.remove?.(bundle.sprite);
      scene.add(bundle.sprite);
    }
    const cfg = ALERTS[kind];
    const pulse = 1 + Math.sin(now * 0.012 + cfg.clipIndex * 1.7) * 0.10;
    bundle.sprite.position.copy(anchor);
    bundle.sprite.position.y += 0.04 * cfg.clipIndex;
    bundle.sprite.scale.set(cfg.auraScale * pulse, cfg.auraScale * pulse, 1);
    bundle.material.opacity = 0.82 + 0.16 * (0.5 + 0.5 * Math.sin(now * 0.018));
    return true;
  }

  function updateShoulderAlerts(now, award) {
    const combat = window.Combat;
    const deps = combat?.deps;
    const petEntry = activeEntryForRole('shoulderPet');
    const pet = liveRoleActor('shoulderPet');
    if (!deps?.player || !petEntry || !pet) { clearAllAuras(); return; }
    const perks = alertPerks(petEntry); // One live normalization per callback, not three per enemy.
    if (!perks.heavyWindup && !perks.quickOpportunity && !perks.rangedFocus) { clearAllAuras(); return; }
    const tile = Math.max(1, Number(deps.TILE) || 64);
    const maxRange = tile * ALERT_RANGE_TILES;
    const area = deps.getCurrentArea?.();
    const liveEnemies = new Set();
    for (const enemy of deps.hostileObjects || []) {
      if (!enemy || enemy.health <= 0 || enemy._denHidden) continue;
      if (area && enemy.areaId && enemy.areaId !== area) continue;
      if (Math.hypot(enemy.x - deps.player.x, enemy.y - deps.player.y) > maxRange) continue;
      liveEnemies.add(enemy);
      const heavy = perks.heavyWindup && heavyWindupActive(enemy);
      const quick = perks.quickOpportunity && quickOpportunityActive(enemy);
      const ranged = perks.rangedFocus && rangedFocusActive(enemy);
      if (!heavy && !quick && !ranged && !alertAuras.has(enemy)) continue;
      const root = heavy || quick || ranged ? targetRoot(enemy) : null;
      const scene = root && targetScene(root);
      // All three warnings use the same actor centroid; resolve it once, only when needed.
      const anchorPerf = window.PerfProfiler?.begin('stable animals: warning anchor');
      let anchor;
      try { anchor = scene && window.WorldPopupText?.avatarCentroidWorld?.(root); }
      finally { window.PerfProfiler?.end(anchorPerf); }
      syncAlertAura(enemy, 'heavyWindup', heavy, now, scene, anchor, pet, petEntry, award);
      syncAlertAura(enemy, 'quickOpportunity', quick, now, scene, anchor, pet, petEntry, award);
      syncAlertAura(enemy, 'rangedFocus', ranged, now, scene, anchor, pet, petEntry, award);
    }
    for (const enemy of [...alertAuras.keys()]) {
      if (liveEnemies.has(enemy)) continue;
      const map = alertAuras.get(enemy);
      for (const bundle of map?.values?.() || []) disposeAura(bundle);
      alertAuras.delete(enemy);
    }
  }

  function alertFrame(now) {
    let dirty = false; // All service/alert XP from this synchronous callback shares one save.
    const award = (entry, amount, source) => applyXp(entry, amount, source, () => { dirty = true; });
    const profiler = window.PerfProfiler;
    try {
      const service = profiler?.begin('stable animals: service XP');
      try { serviceXpTick(now, award); }
      finally { profiler?.end(service); }
      const alerts = profiler?.begin('stable animals: shoulder alerts');
      try { updateShoulderAlerts(now, award); }
      finally { profiler?.end(alerts); }
    } finally {
      if (dirty) {
        deferXpSave(); // Trailing coalesced save; flushed on page hide (see ensureAlertFrame).
      }
    }
  }

  function ensureAlertFrame() {
    if (alertFrameStarted || !window.RuntimeFrameScheduler?.register) return;
    alertFrameStarted = true;
    window.addEventListener?.('pagehide', flushDeferredXpSave);
    window.addEventListener?.('visibilitychange', () => { if (document.visibilityState === 'hidden') flushDeferredXpSave(); });
    window.RuntimeFrameScheduler.register('stable-animal-progression-alert', frameContext => {
      alertFrame(Number(frameContext?.timestamp) || performance.now());
    }, {
      owner: 'StableAnimalProgression',
      description: 'Services stable-XP ticks and animates pulsing shoulder-pet threat-alert auras.',
    });
  }

  function recognitionMemoryKey(entry) {
    return `stableAnimalRecognized:${entry?.id || 'unknown'}`;
  }

  function npcRecognizesAnimal(npcId, entry) {
    const memory = window.DialogueContent?.getNpcDlgState?.(npcId)?.memory || [];
    const key = recognitionMemoryKey(entry);
    return memory.some(item => (typeof item === 'string' ? item : item?.event) === key);
  }

  function animalSpeciesLabel(entry) {
    return window.CREATURE_DB?.[entry?.kind]?.label || entry?.kind || 'animal';
  }

  function presentAnimals() {
    const out = [];
    for (const role of ['companion', 'mount', 'shoulderPet']) {
      const entry = activeEntryForRole(role);
      const actor = liveRoleActor(role);
      if (entry && actor) out.push({ role, entry, actor, bondRank: perkRank(entry, 'rapportBond') });
    }
    return out;
  }

  function ambientLineFor(walker, animal) {
    const npcId = String(walker?.rec?.id || ''); // Speaker ID selects the authored personality; never use the old hardcoded animal lines.
    return window.NpcReactionProfiles?.animalLineFor?.(npcId, animal) || null;
  }

  function hashCode(text) {
    let hash = 0;
    for (const ch of String(text)) hash = ((hash << 5) - hash + ch.charCodeAt(0)) | 0;
    return hash;
  }

  function updateAnimalAmbient(now) {
    if (!ambientDeps || now - lastAmbientScanAt < AMBIENT_SCAN_MS || now - lastAmbientSpokeAt < AMBIENT_MIN_GAP_MS) return;
    lastAmbientScanAt = now;
    if (ambientDeps.isDialogueOpen?.() || ambientDeps.isPaused?.()) return;
    if (window.AuthoredCutsceneRuntime?.isActive?.()) return; // Same as ambient greetings: story scenes stay quiet.
    const day = Number(ambientDeps.getDay?.()) || 1;
    if (ambientDay !== day) { ambientDay = day; ambientSeen.clear(); }
    const animals = presentAnimals();
    if (!animals.length) return;
    const area = ambientDeps.getCurrentArea?.();
    const player = ambientDeps.getPlayerPosition?.();
    if (!player) return;
    const walkers = (ambientDeps.getNpcWalkers?.() || []).filter(walker => walker?.area === area && walker?.root);
    for (const walker of walkers) {
      const npcId = walker.rec?.id;
      if (!npcId || window.NpcInteractionPolicy?.isPassiveGreatFey?.(npcId)) continue; // Great Fey never acknowledge nearby companions, mounts, or shoulder pets.
      const distance = Math.hypot(walker.root.position.x - player.x, walker.root.position.z - player.z);
      if (distance > 3.3) continue;
      const animal = animals[Math.abs(hashCode(`${npcId}:${day}`)) % animals.length];
      const key = `${day}:${npcId}:${animal.entry.id}`;
      if (ambientSeen.has(key)) continue;
      ambientSeen.add(key);
      const line = ambientLineFor(walker, animal); // An empty authored pool must not produce an ambient bubble or consume the spoken-line cooldown.
      if (!line) continue;
      const shown = window.AmbientDialogue?.show?.(walker.root, line, {
        speakerId: npcId,
        profile: walker.profile,
        mode: 'chathead',
        durationMs: 4300,
        tone: animal.bondRank >= DIRECT_PET_GREETING_RANK ? 'cheer' : undefined,
        directedAtPlayer: true,
        faceWalker: walker,
        faceTarget: animal.actor?.avatarRef?.group ? { root: animal.actor.avatarRef.group } : player,
      });
      if (!shown) continue;
      lastAmbientSpokeAt = now;
      break;
    }
  }

  function recognitionCandidate(rec) {
    if (!rec?.id || window.NpcInteractionPolicy?.isPassiveGreatFey?.(rec)) return null; // Great Fey do not participate in automatic animal recognition.
    const state = window.DialogueContent?.getNpcDlgState?.(rec.id);
    if ((Number(state?.favor) || 0) < FRIEND_FAVOR_MIN) return null;
    for (const animal of presentAnimals()) {
      if (animal.bondRank < DIRECT_PET_GREETING_RANK) continue;
      if (npcRecognizesAnimal(rec.id, animal.entry)) continue;
      return animal;
    }
    return null;
  }

  function patchDialogueContent(api) {
    if (!api || api.__stableAnimalProgressionWrapped) return api;
    if (typeof api.init === 'function') {
      const originalInit = api.init.bind(api);
      api.init = function stableAnimalDialogueInit(injectedDeps) {
        dialogueDeps = injectedDeps;
        return originalInit(injectedDeps);
      };
    }
    if (typeof api.beginNpcConversation === 'function') {
      const originalBegin = api.beginNpcConversation.bind(api);
      api.beginNpcConversation = function stableAnimalRecognitionConversation(rec, ...rest) {
        const animal = recognitionCandidate(rec); // A friendly NPC silently remembers a bonded animal without replacing normal conversations.
        const result = originalBegin(rec, ...rest); // Original dialogue trees keep their priority and are never interrupted by recognition copy.
        if (animal) {
          api.recordNpcMemory?.(rec.id, recognitionMemoryKey(animal.entry));
          currentDeps()?.saveMemberWorldData?.();
        }
        return result;
      };
    }
    api.__stableAnimalProgressionWrapped = true;
    return api;
  }

  function patchAmbientDialogue(api) {
    if (!api || api.__stableAnimalProgressionWrapped) return api;
    if (typeof api.init === 'function') {
      const originalInit = api.init.bind(api);
      api.init = function stableAnimalAmbientInit(injectedDeps) {
        ambientDeps = injectedDeps;
        return originalInit(injectedDeps);
      };
    }
    if (typeof api.update === 'function') {
      const originalUpdate = api.update.bind(api);
      api.update = function stableAnimalAmbientUpdate(now = performance.now()) {
        const result = originalUpdate(now);
        updateAnimalAmbient(now);
        return result;
      };
    }
    api.__stableAnimalProgressionWrapped = true;
    return api;
  }

  function withDiscoveryCompanionsOnly(callback) {
    const set = banditDeps?.companionObjects;
    const player = banditDeps?.player;
    if (!set?.delete || !set?.add || !player) return callback();
    const removed = [];
    const defSwaps = [];
    for (const actor of [...set]) {
      if (!actor || (actor.master || player) !== player) continue;
      if (actor.stableRole === 'shoulderPet' || actor.stableRole === 'mount') {
        set.delete(actor);
        removed.push(actor);
        continue;
      }
      const mult = companionPerceptionMultiplier(actor);
      if (mult <= 1 || !actor.def) continue;
      const oldDef = actor.def;
      const base = Number(oldDef.perceptionTiles);
      actor.def = { ...oldDef, perceptionTiles: (Number.isFinite(base) ? base : 6) * mult };
      defSwaps.push([actor, oldDef]);
    }
    try { return callback(); }
    finally {
      for (const [actor, oldDef] of defSwaps) actor.def = oldDef;
      for (const actor of removed) set.add(actor);
    }
  }

  function patchBanditCamps(api) {
    if (!api || api.__stableAnimalProgressionWrapped) return api;
    if (typeof api.init === 'function') {
      const originalInit = api.init.bind(api);
      api.init = function stableAnimalBanditInit(injectedDeps) {
        banditDeps = injectedDeps;
        return originalInit(injectedDeps);
      };
    }
    for (const methodName of ['updateCompanionPerception', 'updateRandomEncounters']) {
      if (typeof api[methodName] !== 'function') continue;
      const original = api[methodName].bind(api);
      api[methodName] = function stableAnimalDiscoveryRoleFilter(...args) {
        return withDiscoveryCompanionsOnly(() => original(...args));
      };
    }
    api.__stableAnimalProgressionWrapped = true;
    return api;
  }

  function patchNpcRapport(api) {
    if (!api || api.__stableAnimalProgressionWrapped || typeof api.adjust !== 'function') return api;
    const originalAdjust = api.adjust.bind(api);
    const wrapper = Object.create(Object.getPrototypeOf(api) || Object.prototype);
    const descriptors = Object.getOwnPropertyDescriptors(api);
    delete descriptors.adjust;
    Object.defineProperties(wrapper, descriptors);
    Object.defineProperty(wrapper, 'adjust', {
      configurable: true,
      enumerable: true,
      writable: false,
      value(npcId, amount, source) {
        const numeric = Number(amount);
        const details = numeric > 0 ? rapportMultiplierDetails() : { multiplier: 1 };
        const adjusted = Number.isFinite(numeric) && numeric > 0 ? numeric * details.multiplier : amount;
        return originalAdjust(npcId, adjusted, source);
      },
    });
    Object.defineProperty(wrapper, '__stableAnimalProgressionWrapped', { value: true, enumerable: false });
    try { return Object.freeze(wrapper); } catch (_) { return wrapper; }
  }

  function hookFutureGlobal(name, patcher) {
    const current = window[name];
    if (current) {
      const replacement = patcher(current) || current;
      if (replacement !== current) window[name] = replacement;
      return;
    }
    const desc = Object.getOwnPropertyDescriptor(window, name);
    const previousSet = desc?.set;
    const previousGet = desc?.get;
    if (previousSet) {
      Object.defineProperty(window, name, {
        configurable: true,
        enumerable: desc.enumerable !== false,
        get: previousGet,
        set(value) {
          previousSet.call(window, value);
          const resolved = previousGet ? previousGet.call(window) : window[name];
          const replacement = patcher(resolved) || resolved;
          if (replacement && replacement !== resolved) {
            Object.defineProperty(window, name, { configurable: true, enumerable: true, writable: true, value: replacement });
          }
        },
      });
      return;
    }
    let pending = null;
    Object.defineProperty(window, name, {
      configurable: true,
      enumerable: true,
      get() { return pending; },
      set(value) {
        pending = patcher(value) || value;
        Object.defineProperty(window, name, { configurable: true, enumerable: true, writable: true, value: pending });
      },
    });
  }

  function patchFarmAnimals(api) {
    if (!api || api.__stableAnimalProgressionWrapped) return;
    if (typeof api.init === 'function') {
      const originalInit = api.init.bind(api);
      api.init = function stableAnimalProgressionFarmInit(injectedDeps) {
        farmDeps = injectedDeps;
        const result = originalInit(injectedDeps);
        normalizeStable();
        return result;
      };
    }
    if (typeof api.addToStable === 'function') {
      const originalAdd = api.addToStable.bind(api);
      api.addToStable = function stableAnimalProgressionAdd(...args) {
        const result = originalAdd(...args);
        normalizeStable();
        return result;
      };
    }
    api.__stableAnimalProgressionWrapped = true;
  }

  function patchFarmPanel(api) {
    if (!api || api.__stableAnimalProgressionWrapped) return;
    if (typeof api.init === 'function') {
      const originalInit = api.init.bind(api);
      api.init = function stableAnimalProgressionPanelInit(injectedDeps) {
        panelDeps = injectedDeps;
        const result = originalInit(injectedDeps);
        normalizeStable();
        return result;
      };
    }
    if (typeof api.renderStablePanel === 'function') {
      const originalRender = api.renderStablePanel.bind(api);
      api.renderStablePanel = function stableAnimalProgressionRender(...args) {
        const result = originalRender(...args);
        renderProgressionPanel();
        return result;
      };
    }
    api.__stableAnimalProgressionWrapped = true;
  }

  function makeText(tag, text, css = '') {
    const el = document.createElement(tag);
    el.textContent = text;
    if (css) el.style.cssText = css;
    return el;
  }

  function renderProgressionPanel() {
    const list = document.getElementById('stableList');
    if (!list) return;
    list.querySelector('#stableAnimalProgression')?.remove();
    normalizeStable();
    const stable = stableEntries();
    if (!stable.length) return;

    const section = document.createElement('div');
    section.id = 'stableAnimalProgression';
    section.style.cssText = 'margin-top:14px;padding-top:12px;border-top:1px solid rgba(255,255,255,.14);display:flex;flex-direction:column;gap:10px;';
    section.appendChild(makeText('div', 'Animal Training', 'font-weight:800;font-size:14px;'));
    section.appendChild(makeText('div', 'Active stabled animals gain XP while traveling with you. Maximum training points equal half of the animal’s purchasable perk ranks, rounded up.', 'font-size:11px;opacity:.78;line-height:1.35;'));

    for (const entry of stable) {
      normalizeEntry(entry);
      const role = roleForEntry(entry);
      const points = availablePoints(entry);
      const card = document.createElement('div');
      card.className = 'farm-row';
      card.style.cssText = 'display:flex;flex-direction:column;align-items:stretch;gap:7px;padding:9px;';
      const next = xpToNext(entry.level, entry);
      card.appendChild(makeText('div', `${entry.name || entry.kind || 'Animal'} · ${ROLE_LABELS[role] || role} · Lv ${entry.level}${entry.level >= maxLevelForEntry(entry) ? ' MAX' : ` · ${entry.stableXp}/${next} XP`} · ${points} point${points === 1 ? '' : 's'}`, 'font-weight:700;'));
      const tree = document.createElement('div');
      tree.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:6px;';
      for (const def of eligiblePerkDefs(entry)) {
        const rank = perkRank(entry, def.id);
        const button = document.createElement('button');
        button.className = 'settings-small-btn';
        button.disabled = entry.lifeStage === 'baby' || points <= 0 || rank >= def.maxRank;
        button.style.cssText = 'white-space:normal;text-align:left;min-height:54px;line-height:1.25;';
        button.textContent = `${def.name} ${rank}/${def.maxRank}\n${def.desc}`;
        button.addEventListener('click', () => {
          const result = api.spendPoint(entry.id, def.id);
          currentDeps()?.showToast?.(result.message, result.ok);
          window.FarmPanel?.renderStablePanel?.();
        });
        tree.appendChild(button);
      }
      card.appendChild(tree);
      section.appendChild(card);
    }

    const debugButton = document.createElement('button');
    debugButton.className = 'settings-small-btn';
    debugButton.textContent = debugExpanded ? 'Hide Animal Training Debug' : 'Debug Animal Training';
    debugButton.addEventListener('click', () => { debugExpanded = !debugExpanded; renderProgressionPanel(); });
    section.appendChild(debugButton);
    if (debugExpanded) {
      const pre = document.createElement('pre');
      pre.id = DEBUG_ID;
      pre.style.cssText = 'margin:0;max-height:270px;overflow:auto;white-space:pre-wrap;font-size:10px;background:rgba(0,0,0,.35);padding:8px;border-radius:6px;';
      pre.textContent = JSON.stringify(debugSnapshot(), null, 2);
      section.appendChild(pre);
    }
    list.appendChild(section);
  }

  function debugSnapshot() {
    return {
      maxLevel: MAX_LEVEL,
      serviceTickMs: SERVICE_TICK_MS,
      alertRangeTiles: ALERT_RANGE_TILES,
      rapport: rapportMultiplierDetails(),
      active: Object.fromEntries(['companion', 'mount', 'shoulderPet'].map(role => [role, {
        stableId: activeIdForRole(role),
        present: roleIsPresent(role),
        liveActor: liveRoleActor(role)?.id || liveRoleActor(role)?.name || null,
      }])),
      animals: stableEntries().map(entry => ({
        id: entry.id,
        name: entry.name,
        kind: entry.kind,
        role: roleForEntry(entry),
        level: normalizeEntry(entry).level,
        xp: entry.stableXp,
        nextXp: xpToNext(entry.level, entry),
        ...trainingBudget(entry),
        perks: { ...entry.animalPerks },
      })),
      shoulderAlerts: [...alertAuras.entries()].map(([enemy, map]) => ({
        enemy: enemy?.id || enemy?.name || enemy?.def?.label || 'hostile',
        alerts: [...map.keys()],
      })),
      banditBridgeReady: !!banditDeps,
      ambientBridgeReady: !!ambientDeps,
      dialogueBridgeReady: !!dialogueDeps,
    };
  }

  function install() {
    if (installed) {
      patchFarmAnimals(window.FarmAnimals);
      patchFarmPanel(window.FarmPanel);
      ensureAlertFrame();
      return api;
    }
    installed = true;
    patchFarmAnimals(window.FarmAnimals);
    patchFarmPanel(window.FarmPanel);
    hookFutureGlobal('BanditCamps', patchBanditCamps);
    hookFutureGlobal('AmbientDialogue', patchAmbientDialogue);
    hookFutureGlobal('DialogueContent', patchDialogueContent);
    hookFutureGlobal('NpcRapport', patchNpcRapport);
    ensureAlertFrame();
    return api;
  }

  const api = {
    install,
    maxLevel: MAX_LEVEL,
    maxLevelForEntry,
    trees: TREES,
    stableEntries, // Shared live Stable collection; Color Pools edits the existing genotype objects rather than introducing a parallel save.
    findStableEntry,
    saveStable,
    flushDeferredXpSave, // Writes any pending coalesced XP save now (page hide, tests).
    roleForEntry,
    normalizeEntry,
    xpToNext,
    awardXp,
    spendPoint,
    perkRank,
    spentPoints,
    totalRankCapacity, maxPointsForEntry, pointEntitlementAtLevel, trainingBudget,
    availablePoints,
    activeEntryForRole,
    rapportMultiplierDetails,
    companionPerceptionMultiplier,
    alertKindsForTarget,
    debugSnapshot,
    renderProgressionPanel,
  };

  window.StableAnimalProgression = api;
  window.__stableAnimalProgressionDebug = debugSnapshot;
})();
