(() => {
  'use strict';

  const PORAKANEKI_CHIEF_ID = 'porakaneki_chief'; // Used for Porakaneki-side kill penalties.
  const LEGACY_OMGURKU_CHIEF_ID = 'baruhi_chief'; // Used only to migrate old saves after the faction rename.
  const OMGURKU_CHIEF_ID = 'omgurku_chief'; // Used for the rival-faction reward on every player-attributed Porakaneki kill.
  const priorEntityState = new Map(); // Used to identify Porakaneki-side hostility transitions and one-time deaths.
  const campAggressionOrigin = new Map(); // Used to keep one fight's initiator classification across the camp retaliation window.
  const pendingPlayerAggression = new Map(); // First blood survives the asynchronous camp planner until hostility is observed or the retaliation window expires.
  const PROVOCATION_MS = 45000; // Matches the existing tribal camp provocation window.
  const countedDeaths = new WeakSet(); // Used to prevent duplicate reputation changes for one dead hunter.
  const recentEvents = []; // Used by the mobile-friendly copyable debug snapshot.

  // Both camp tribes follow the same rules: killing one of a tribe's hunters
  // costs that tribe's chief Favor (less in self-defense) and earns the rival
  // chief's Favor. Tuning is replaced from each tribe's camp config.
  const TRIBES = [
    { id: 'porakaneki', label: 'Porakaneki', chiefId: PORAKANEKI_CHIEF_ID, configUrl: 'config/porakaneki-camp.json', camps: () => window.PorakanekiCamps,
      tuning: { selfDefenseKillPenalty: -1, murderKillPenalty: -3, rivalNpcId: OMGURKU_CHIEF_ID, rivalKillFavor: 1 } },
    { id: 'omgurku', label: 'Omgurku', chiefId: OMGURKU_CHIEF_ID, configUrl: 'config/omgurku-camp.json', camps: () => window.OmgurkuCamps,
      tuning: { selfDefenseKillPenalty: -1, murderKillPenalty: -3, rivalNpcId: PORAKANEKI_CHIEF_ID, rivalKillFavor: 1 } },
  ];
  const labelForChief = npcId => TRIBES.find(tribe => tribe.chiefId === npcId)?.label || npcId;
  let banditRulesInstalled = false; // Used by the dependency retry loop below.
  let combatGuardInstalled = false; // Used by the dependency retry loop below.
  let animalAttackGuardInstalled = false; // Used to reject neutral Porakaneki before a companion named attack begins and to identify synchronous companion attack effects.
  let damageAttributionInstalled = false; // Used to tag neutral Porakaneki fights only when Combat damage actually originates at the player.
  let resourceGuardInstalled = false; // Used to block direct companion named-attack damage/afflictions and identify player ranged/legacy hits.
  let skillHitMarkerInstalled = false; // Used to bridge the legacy "landed hit" signal to the immediately following ResourceSystem damage call.
  let dialogueMigrationInstalled = false; // Used by the dependency retry loop below.
  let activeCompanionAnimalAttack = null; // Used only while Combat.animalAttacks.update is synchronously resolving a companion's named attack.
  let pendingLegacyPlayerHit = false; // Used to attribute the old direct-melee ResourceSystem call after SkillSystem announces a landed player hit.

  const record = message => {
    recentEvents.push(String(message));
    if (recentEvents.length > 20) recentEvents.shift();
    window.__farmLog?.(`[porakaneki-faction] ${message}`, 'wildlife');
  };

  function caseAwareReplace(match, lower, title, upper) {
    if (match === match.toUpperCase()) return upper;
    if (match[0] === match[0].toUpperCase()) return title;
    return lower;
  }

  function canonicalizeString(value) {
    return String(value)
      .replace(/bushdog people/gi, match => caseAwareReplace(match, 'sheep people', 'Sheep people', 'SHEEP PEOPLE'))
      .replace(/baruhi/gi, match => caseAwareReplace(match, 'omgurku', 'Omgurku', 'OMGURKU'));
  }

  function canonicalizeNpcDatabaseInPlace(value, seen = new WeakSet()) {
    if (typeof value === 'string') return canonicalizeString(value);
    if (!value || typeof value !== 'object' || seen.has(value)) return value;
    seen.add(value);
    if (value.id === PORAKANEKI_CHIEF_ID) value.name = 'Chief Nakaraka of the Pakapohi Porakaneki'; // Keeps locally saved NPC database overrides aligned with the authored chief name.
    if (value.id === OMGURKU_CHIEF_ID || value.id === LEGACY_OMGURKU_CHIEF_ID) value.name = 'Chief Unek-tai of the Hrekemgi Omgurku'; // Same for the rival chief, including saves still keyed by the legacy id.
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) value[i] = canonicalizeNpcDatabaseInPlace(value[i], seen);
      return value;
    }
    for (const key of Object.keys(value)) {
      const nextKey = canonicalizeString(key);
      const nextValue = canonicalizeNpcDatabaseInPlace(value[key], seen);
      if (nextKey !== key) delete value[key];
      value[nextKey] = nextValue;
    }
    return value;
  }

  function isNpcDatabaseRequest(input) {
    const raw = typeof input === 'string' ? input : input?.url;
    if (!raw) return false;
    try { return new URL(raw, document.baseURI).pathname.endsWith('/config/npcs/hobunji-starter-npc-database.json'); }
    catch { return String(raw).replace(/\\/g, '/').endsWith('config/npcs/hobunji-starter-npc-database.json'); }
  }

  function installNpcDatabaseCanon() {
    const localDb = window.LocalDBOverrides;
    if (localDb && !localDb.__omgurkuCanonWrapped) {
      const getOverride = localDb.getOverride?.bind(localDb); // Used to canonicalize locally-authored NPC database overrides too.
      const loadDatabase = localDb.loadDatabase?.bind(localDb); // Used to canonicalize normal repo/local database loads.
      if (getOverride) localDb.getOverride = (id, ...args) => id === 'npcDatabase' ? canonicalizeNpcDatabaseInPlace(getOverride(id, ...args)) : getOverride(id, ...args);
      if (loadDatabase) localDb.loadDatabase = async (id, ...args) => {
        const data = await loadDatabase(id, ...args);
        return id === 'npcDatabase' ? canonicalizeNpcDatabaseInPlace(data) : data;
      };
      localDb.__omgurkuCanonWrapped = true;
    }

    const priorFetch = window.fetch; // Used to canonicalize direct NPC-database fetches that bypass LocalDBOverrides.loadDatabase.
    if (typeof priorFetch !== 'function' || priorFetch.__omgurkuNpcCanonWrapped) return;
    const wrappedFetch = async function omgurkuCanonicalFetch(input, init) {
      const response = await priorFetch.call(this, input, init);
      if (!isNpcDatabaseRequest(input) || !response?.ok || typeof Response === 'undefined') return response;
      try {
        const data = canonicalizeNpcDatabaseInPlace(await response.clone().json());
        const headers = typeof Headers !== 'undefined' ? new Headers(response.headers) : undefined;
        headers?.delete?.('content-length');
        headers?.set?.('content-type', 'application/json');
        return new Response(JSON.stringify(data), { status: response.status, statusText: response.statusText, headers });
      } catch (error) {
        console.warn('[PorakanekiFactionRules] NPC canon failed:', error);
        return response;
      }
    };
    wrappedFetch.__omgurkuNpcCanonWrapped = true;
    wrappedFetch.__omgurkuNpcCanonOriginal = priorFetch;
    window.fetch = wrappedFetch;
  }

  function mergeLegacyRelationshipState(dialogue = window.DialogueContent) {
    const states = dialogue?.npcDlgState;
    const legacy = states?.get?.(LEGACY_OMGURKU_CHIEF_ID);
    if (!legacy) return false;
    const current = states.get(OMGURKU_CHIEF_ID);
    if (!current) states.set(OMGURKU_CHIEF_ID, legacy);
    else {
      if ((Number(current.favor) || 0) === 0 && Number.isFinite(Number(legacy.favor))) current.favor = Number(legacy.favor);
      current.memory = [...(legacy.memory || []), ...(current.memory || [])];
      current.heardTrees = [...new Set([...(legacy.heardTrees || []), ...(current.heardTrees || [])])];
      current.heardPoolEntries = [...new Set([...(legacy.heardPoolEntries || []), ...(current.heardPoolEntries || [])])];
      current.visitedSeqSlots = { ...(legacy.visitedSeqSlots || {}), ...(current.visitedSeqSlots || {}) };
      current.localNickname ||= legacy.localNickname || null;
    }
    states.delete?.(LEGACY_OMGURKU_CHIEF_ID);
    record('migrated legacy baruhi_chief relationship state to omgurku_chief');
    return true;
  }

  function installDialogueMigration(dialogue = window.DialogueContent) {
    if (!dialogue) return false;
    if (dialogue.__omgurkuRelationshipMigrationWrapped) { dialogueMigrationInstalled = true; return true; }
    const loadNpcRelationships = dialogue.loadNpcRelationships?.bind(dialogue); // Used to migrate the old id after every save relationship load.
    if (loadNpcRelationships) dialogue.loadNpcRelationships = function omgurkuRelationshipLoad(...args) {
      const result = loadNpcRelationships(...args);
      mergeLegacyRelationshipState(dialogue);
      return result;
    };
    mergeLegacyRelationshipState(dialogue);
    dialogue.__omgurkuRelationshipMigrationWrapped = true;
    dialogueMigrationInstalled = true;
    return true;
  }

  function factionState(npcId) {
    return window.DialogueContent?.getNpcDlgState?.(npcId) || window.DialogueContent?.npcDlgState?.get?.(npcId) || null;
  }

  function adjustFactionFavorExact(npcId, amount, reason, label) {
    const state = factionState(npcId);
    if (!state || !Number.isFinite(Number(amount)) || Number(amount) === 0) return 0;
    if (typeof window.DialogueContent?.adjustNpcFavor === 'function') {
      // Favor is stored in points now, not the former bounded heart-like scale.
      // Exact configured combat payments also bypass positive-Favor bonuses.
      return window.DialogueContent.adjustNpcFavor(npcId, Number(amount), reason, false, true);
    }
    const current = Number(state.favor) || 0;
    const applied = Number(amount); // Isolated contexts use the same point-unit delta as the canonical API.
    state.favor = current + applied;
    window.DialogueContent?.recordNpcMemory?.(npcId, reason);
    window.WorldPopupText?.queueReward?.('favor', `${applied > 0 ? '+' : '-'}${Math.abs(applied)} ${label} Favor`);
    return applied;
  }

  function tribeOf(entity) {
    if (entity?.isTribeHunter === true) return String(entity.tribeId || '');
    return entity?.isPorakanekiHunter === true ? 'porakaneki' : '';
  } // Older Porakaneki-only spawns carry just isPorakanekiHunter.
  function tribeEntities(tribeId) {
    const hostiles = window.Combat?.deps?.hostileObjects;
    return hostiles ? [...hostiles].filter(entity => tribeOf(entity) === tribeId) : [];
  }
  function allTribeEntities() {
    const hostiles = window.Combat?.deps?.hostileObjects;
    return hostiles ? [...hostiles].filter(entity => !!tribeOf(entity)) : [];
  }

  const campIdFor = entity => String(entity?.porakanekiCampId || entity?.id || 'unknown');

  function isNeutralPorakaneki(entity) {
    return !!tribeOf(entity) && entity?._porakanekiPlannerControlled === true;
  } // Any neutral tribe-camp hunter (the planner flag keeps its Porakaneki-era name for both tribes).

  function sharedEnemyNearby(entity) {
    return (window.TribeCamps || window.PorakanekiCamps)?.hasSharedEnemyNearby?.(entity) === true;
  } // Same exact active-stream-chunk scope as the faction ecology runtime.
  function markPlayerAggression(entity, source = 'player hit') {
    if (!isNeutralPorakaneki(entity)) return false;
    const campId = campIdFor(entity);
    if (campAggressionOrigin.has(campId)) return true; // Avoid repeating ecology scans after first blood is established.
    if (sharedEnemyNearby(entity)) {
      record(`${campId}: ignored player contact during shared-enemy crossfire (${source})`);
      return false;
    }
    if (!campAggressionOrigin.has(campId)) {
      campAggressionOrigin.set(campId, 'player');
      pendingPlayerAggression.set(campId, performance.now() + PROVOCATION_MS);
      record(`${campId}: player initiated combat (${source})`);
    }
    return true;
  }

  // A tribe hunter that was already hostile to the player when it died, in a
  // fight the player did not start (attack-on-sight or the tribe's own
  // aggression), was killed in self-defense. Read at the moment of death by
  // HobunjiActivityEvents.emitCreatureKilled so dates don't hold it against you.
  function killedInSelfDefense(entity) {
    if (!tribeOf(entity) || entity._porakanekiPlannerControlled === true) return false; // Still neutral: the player picked this fight.
    return campAggressionOrigin.get(campIdFor(entity)) !== 'player';
  }

  function syncCompanionTargetability(entity) {
    if (!entity?.def) return;
    if (!entity._porakanekiFactionDefOverlay) {
      const baseDef = entity.def; // Used as a prototype so one hunter's neutral/hostile flag cannot leak into a shared definition.
      entity.def = Object.create(baseDef);
      entity._porakanekiFactionDefOverlay = true;
    }
    entity.def.hostile = entity._porakanekiPlannerControlled !== true;
  }

  function installCompanionMeleeGuard(combat = window.Combat) {
    if (!combat || typeof combat.meleeHit !== 'function') return false;
    if (combat.meleeHit.__porakanekiNeutralGuard) { combatGuardInstalled = true; return true; }
    const meleeHit = combat.meleeHit; // Used to preserve the shared collider after the neutral-companion guard.
    const guarded = function porakanekiNeutralMeleeGuard(attacker, target, ...args) {
      if (attacker?.isCompanion && isNeutralPorakaneki(target)) return false;
      return meleeHit.call(this, attacker, target, ...args);
    };
    guarded.__porakanekiNeutralGuard = true;
    guarded.__porakanekiNeutralGuardOriginal = meleeHit;
    combat.meleeHit = guarded;
    combatGuardInstalled = true;
    return true;
  }

  function installAnimalAttackGuard(attacks = window.Combat?.animalAttacks) {
    if (!attacks || typeof attacks.start !== 'function' || typeof attacks.update !== 'function') return false;
    if (attacks.start.__porakanekiNeutralGuard && attacks.update.__porakanekiNeutralGuard) {
      animalAttackGuardInstalled = true;
      return true;
    }
    const start = attacks.start; // Used to stop a companion from deliberately launching a named attack at a neutral Porakaneki.
    const update = attacks.update; // Used to identify direct damage/affliction calls made synchronously by a companion named attack.
    const guardedStart = function porakanekiNeutralAnimalAttackStart(creature, id, context, ...args) {
      if (creature?.isCompanion && isNeutralPorakaneki(context?.target)) return false;
      return start.call(this, creature, id, context, ...args);
    };
    const guardedUpdate = function porakanekiNeutralAnimalAttackUpdate(creature, dt, ...args) {
      const previous = activeCompanionAnimalAttack; // Used to preserve nested/ad-hoc attack updates without leaking attribution into later frames.
      if (creature?.isCompanion) activeCompanionAnimalAttack = creature;
      try { return update.call(this, creature, dt, ...args); }
      finally { activeCompanionAnimalAttack = previous; }
    };
    guardedStart.__porakanekiNeutralGuard = true;
    guardedStart.__porakanekiNeutralGuardOriginal = start;
    guardedUpdate.__porakanekiNeutralGuard = true;
    guardedUpdate.__porakanekiNeutralGuardOriginal = update;
    attacks.start = guardedStart;
    attacks.update = guardedUpdate;
    animalAttackGuardInstalled = true;
    return true;
  }

  function installCombatDamageAttribution(combat = window.Combat) {
    const combatDeps = combat?.deps;
    if (!combatDeps || typeof combatDeps.damageCreature !== 'function') return false;
    if (combatDeps.damageCreature.__porakanekiFactionWrapped) { damageAttributionInstalled = true; return true; }
    const damageCreature = combatDeps.damageCreature; // Used after neutral-companion suppression and player-source attribution.
    const wrapped = function porakanekiFactionDamageCreature(target, amount, fromX, fromY, knockbackPxS, dmgOpts, ...rest) {
      if (isNeutralPorakaneki(target)) {
        if (activeCompanionAnimalAttack?.isCompanion) {
          record(`${campIdFor(target)}: blocked neutral companion named-attack damage`);
          return 0;
        }
        const player = combatDeps.player; // Used to mirror SkillSystem's established player-source position test.
        const sourceIsPlayer = player && Number.isFinite(fromX) && Number.isFinite(fromY)
          && Math.hypot(fromX - player.x, fromY - player.y) <= 0.01;
        if (!window.PlayerDowned?.recordDamageContribution && sourceIsPlayer && dmgOpts?.friendlyFire !== true) markPlayerAggression(target, 'legacy player Combat damage');
      }
      return damageCreature.call(this, target, amount, fromX, fromY, knockbackPxS, dmgOpts, ...rest);
    };
    wrapped.__porakanekiFactionWrapped = true;
    wrapped.__porakanekiFactionOriginal = damageCreature;
    combatDeps.damageCreature = wrapped;
    damageAttributionInstalled = true;
    return true;
  }

  function installSkillHitMarker(skillSystem = window.SkillSystem) {
    if (!skillSystem || typeof skillSystem.award !== 'function') return false;
    if (skillSystem.award.__porakanekiLegacyHitMarker) { skillHitMarkerInstalled = true; return true; }
    const award = skillSystem.award; // Used to mirror SkillSystem's own legacy landed-hit bridge without changing skill behavior.
    const wrapped = function porakanekiLegacyHitAward(skillKey, amount, reason, ...rest) {
      if (skillKey === 'combat' && reason === 'landed hit') pendingLegacyPlayerHit = true;
      return award.call(this, skillKey, amount, reason, ...rest);
    };
    wrapped.__porakanekiLegacyHitMarker = true;
    wrapped.__porakanekiLegacyHitOriginal = award;
    skillSystem.award = wrapped;
    skillHitMarkerInstalled = true;
    return true;
  }

  function installResourceGuard(resourceSystem = window.ResourceSystem) {
    if (!resourceSystem || typeof resourceSystem.applyDamage !== 'function' || typeof resourceSystem.addAffliction !== 'function') return false;
    if (resourceSystem.applyDamage.__porakanekiFactionWrapped && resourceSystem.addAffliction.__porakanekiFactionWrapped) {
      resourceGuardInstalled = true;
      return true;
    }
    const applyDamage = resourceSystem.applyDamage; // Used for player ranged/legacy hits and named animal attacks that bypass Combat.deps.damageCreature.
    const addAffliction = resourceSystem.addAffliction; // Used by attacks such as Grehlr stink that can affect a target without raw Health damage.
    const wrappedApplyDamage = function porakanekiFactionApplyDamage(target, amount, opts = {}, ...rest) {
      const legacyPlayerHit = pendingLegacyPlayerHit; // Used exactly once, matching SkillSystem's legacy landed-hit bridge.
      pendingLegacyPlayerHit = false;
      if (isNeutralPorakaneki(target)) {
        if (activeCompanionAnimalAttack?.isCompanion) {
          record(`${campIdFor(target)}: blocked neutral companion named-attack ResourceSystem damage`);
          return 0;
        }
        const playerRanged = opts?.ranged === true && opts?.friendlyFire !== true; // Hostile actor-on-actor ranged impacts explicitly carry friendlyFire=true.
        if (!window.PlayerDowned?.recordDamageContribution && (legacyPlayerHit || playerRanged)) markPlayerAggression(target, legacyPlayerHit ? 'legacy player melee' : 'player ranged');
      }
      // Named companion attacks may bypass the standard dispatcher; preserve
      // their explicit owner without claiming unrelated ambient damage.
      const sourceOpts = activeCompanionAnimalAttack && !opts?.attacker && !opts?.environmental && !opts?.source
        ? { ...opts, attacker: activeCompanionAnimalAttack }
        : opts;
      return applyDamage.call(this, target, amount, sourceOpts, ...rest);
    };
    const wrappedAddAffliction = function porakanekiFactionAddAffliction(target, id, amount, ...rest) {
      if (activeCompanionAnimalAttack?.isCompanion && isNeutralPorakaneki(target)) {
        record(`${campIdFor(target)}: blocked neutral companion named-attack affliction ${id}`);
        return 0;
      }
      return addAffliction.call(this, target, id, amount, ...rest);
    };
    wrappedApplyDamage.__porakanekiFactionWrapped = true;
    wrappedApplyDamage.__porakanekiFactionOriginal = applyDamage;
    wrappedAddAffliction.__porakanekiFactionWrapped = true;
    wrappedAddAffliction.__porakanekiFactionOriginal = addAffliction;
    resourceSystem.applyDamage = wrappedApplyDamage;
    resourceSystem.addAffliction = wrappedAddAffliction;
    resourceGuardInstalled = true;
    return true;
  }

  // Origin 'porakaneki' means "the hunters' own tribe started it" for either tribe.
  function classifyCampOrigins(entities, attackOnSight, tribe = TRIBES[0]) {
    const liveByCamp = new Map(); // Used to clear stale origin state after the whole camp returns to neutral.

    for (const entity of entities) {
      if (!(entity?.health > 0)) continue;
      const campId = campIdFor(entity);
      if (!liveByCamp.has(campId)) liveByCamp.set(campId, []);
      liveByCamp.get(campId).push(entity);
      const previous = priorEntityState.get(entity);
      if (previous && previous.plannerControlled === true && entity._porakanekiPlannerControlled !== true && !campAggressionOrigin.has(campId)) {
        campAggressionOrigin.set(campId, 'porakaneki');
        record(`${campId}: ${tribe.label} initiated combat`);
      } else if (!previous && entity._porakanekiPlannerControlled !== true && attackOnSight && !campAggressionOrigin.has(campId)) {
        campAggressionOrigin.set(campId, 'porakaneki');
        record(`${campId}: ${tribe.label} attack-on-sight combat`);
      }
    }
    for (const [campId, members] of liveByCamp) {
      if (members.some(entity => entity._porakanekiPlannerControlled !== true)) {
        pendingPlayerAggression.delete(campId); // The real retaliation phase is now visible.
      } else if ((pendingPlayerAggression.get(campId) || 0) <= performance.now()) {
        pendingPlayerAggression.delete(campId);
        campAggressionOrigin.delete(campId);
      }
    }
  }

  // The authoritative death transition calls this before removing the actor
  // from hostileObjects. No roster-polling race and no reputation from NPC-only kills.
  function noteCreatureDeath(entity) {
    const tribeId = tribeOf(entity);
    const tribe = TRIBES.find(entry => entry.id === tribeId);
    if (!tribe || !entity || Number(entity.health) > 0 || countedDeaths.has(entity)) return false;
    countedDeaths.add(entity);
    const campId = campIdFor(entity);
    if (window.PlayerDowned?.isTeamKill?.(entity) !== true) {
      record(`${campId}: ignored ${tribe.label} death without player-team damage`);
      return false;
    }
    if (sharedEnemyNearby(entity)) {
      record(`${campId}: ignored ${tribe.label} death during shared-enemy crossfire`);
      return false;
    }
    const selfDefense = killedInSelfDefense(entity);
    const tuning = tribe.tuning;
    tribe.camps()?.initializeReputation?.(); // First encounter must not skip or later overwrite the initial reputation.
    TRIBES.find(entry => entry.chiefId === tuning.rivalNpcId)?.camps()?.initializeReputation?.();
    const reason = `${tribe.id}_kill_${selfDefense ? 'self_defense' : 'murder'}`;
    const loss = adjustFactionFavorExact(tribe.chiefId, selfDefense ? tuning.selfDefenseKillPenalty : tuning.murderKillPenalty, reason, tribe.label);
    const rivalLabel = labelForChief(tuning.rivalNpcId);
    const gain = adjustFactionFavorExact(tuning.rivalNpcId, tuning.rivalKillFavor, reason, rivalLabel);
    record(`${campId}: kill=${selfDefense ? 'self-defense' : 'murder'} ${tribe.label}=${loss} ${rivalLabel}=${gain >= 0 ? '+' : ''}${gain}`);
    return true;
  }

  function refreshEntityState(entities) {
    const present = new Set(entities); // Used to prune hunters that the Porakaneki LOD runtime tore down.
    for (const entity of entities) {
      syncCompanionTargetability(entity);
      priorEntityState.set(entity, { health: Number(entity.health) || 0, plannerControlled: entity._porakanekiPlannerControlled === true });
    }
    const liveCamps = new Set(entities.filter(entity => entity.health > 0).map(campIdFor)); // Forget old fight origins after the final hunter leaves/dies.
    for (const entity of [...priorEntityState.keys()]) if (!present.has(entity)) priorEntityState.delete(entity);
    for (const campId of campAggressionOrigin.keys()) if (!liveCamps.has(campId)) {
      campAggressionOrigin.delete(campId);
      pendingPlayerAggression.delete(campId);
    }
  }

  function installBanditRules(api = window.BanditCamps) {
    if (!api || typeof api.updateCampBanners !== 'function') return false;
    if (api.updateCampBanners.__porakanekiFactionRulesWrapped) { banditRulesInstalled = true; return true; }
    const updateCampBanners = api.updateCampBanners.bind(api); // Used as the existing Porakaneki/Bandit tick inside the reputation classifier wrapper.
    const wrapped = function porakanekiFactionRulesTick(dt, ...args) {
      const result = updateCampBanners(dt, ...args);
      TRIBES.forEach(tribe => {
        const entities = tribeEntities(tribe.id);
        const camps = tribe.camps(); // Per-frame tick: use the cheap accessor, not the full debug snapshot.
        const attackOnSight = !!(camps?.attackOnSight ? camps.attackOnSight() : camps?.debugSnapshot?.().attackOnSight);
        classifyCampOrigins(entities, attackOnSight, tribe);
      });
      refreshEntityState(allTribeEntities());
      return result;
    };
    wrapped.__porakanekiFactionRulesWrapped = true;
    wrapped.__porakanekiFactionRulesOriginal = updateCampBanners;
    api.updateCampBanners = wrapped;
    banditRulesInstalled = true;
    return true;
  }

  async function loadTribeTuning(tribe) {
    try {
      const response = await fetch(tribe.configUrl);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const reputation = (await response.json())?.reputation || {};
      const tuning = tribe.tuning;
      tribe.tuning = {
        selfDefenseKillPenalty: Number.isFinite(Number(reputation.selfDefenseKillPenalty))
          ? Number(reputation.selfDefenseKillPenalty)
          : (Number.isFinite(Number(reputation.killPenalty)) && Number(reputation.killPenalty) !== 0 ? Number(reputation.killPenalty) : tuning.selfDefenseKillPenalty),
        murderKillPenalty: Number.isFinite(Number(reputation.murderKillPenalty)) ? Number(reputation.murderKillPenalty) : tuning.murderKillPenalty,
        rivalNpcId: String(reputation.rivalNpcId || tuning.rivalNpcId),
        rivalKillFavor: Number.isFinite(Number(reputation.rivalKillFavor)) ? Number(reputation.rivalKillFavor) : tuning.rivalKillFavor,
      };
    } catch (error) { console.warn(`[PorakanekiFactionRules] ${tribe.label} reputation config failed; using defaults:`, error); }
  }
  const loadTuning = () => Promise.all(TRIBES.map(loadTribeTuning));

  function installAvailableHooks() {
    installNpcDatabaseCanon();
    installDialogueMigration();
    installCompanionMeleeGuard();
    installAnimalAttackGuard();
    installCombatDamageAttribution();
    installSkillHitMarker();
    installResourceGuard();
    installBanditRules();
    return banditRulesInstalled
      && combatGuardInstalled
      && animalAttackGuardInstalled
      && damageAttributionInstalled
      && resourceGuardInstalled
      && skillHitMarkerInstalled
      && dialogueMigrationInstalled;
  }

  // Retries parser-time/game-init dependencies until every combat and
  // relationship hook is attached, via the shared SceneReadyPoller (see its
  // own header comment) rather than another one-off setInterval; also
  // performs the immediate first attempt itself.
  window.SceneReadyPoller.pollUntilReady(installAvailableHooks, Infinity, 50);
  loadTuning();

  window.PorakanekiFactionRules = Object.freeze({
    version: 3,
    canonicalizeNpcDatabaseInPlace,
    migrateLegacyRelationshipState: mergeLegacyRelationshipState,
    syncNow: () => refreshEntityState(allTribeEntities()),
    killedInSelfDefense,
    noteCreatureDeath,
    noteTeamDamage: entity => { if (tribeOf(entity)) markPlayerAggression(entity, 'actual team damage'); },
    debugSnapshot: () => ({
      tuning: { ...TRIBES[0].tuning },
      tribeTuning: Object.fromEntries(TRIBES.map(tribe => [tribe.id, { ...tribe.tuning }])),
      hooks: {
        banditRulesInstalled,
        combatGuardInstalled,
        animalAttackGuardInstalled,
        damageAttributionInstalled,
        resourceGuardInstalled,
        skillHitMarkerInstalled,
        dialogueMigrationInstalled,
      },
      materializedHunters: allTribeEntities().length,
      neutralHunters: allTribeEntities().filter(entity => entity._porakanekiPlannerControlled === true).length,
      activeCompanionAnimalAttack: activeCompanionAnimalAttack?.id || null,
      pendingLegacyPlayerHit,
      campAggressionOrigin: Object.fromEntries(campAggressionOrigin),
      recentEvents: [...recentEvents],
    }),
    formatDebug: () => {
      const d = window.PorakanekiFactionRules.debugSnapshot();
      return `Porakaneki faction rules: hooks=${JSON.stringify(d.hooks)} hunters=${d.materializedHunters} neutral=${d.neutralHunters} activeCompanionAttack=${d.activeCompanionAnimalAttack || '-'} legacyPending=${d.pendingLegacyPlayerHit} origins=${JSON.stringify(d.campAggressionOrigin)} tuning=${JSON.stringify(d.tuning)} recent=${d.recentEvents.join(' | ')}`;
    },
    __test: Object.freeze({ canonicalizeString, isNeutralPorakaneki }),
  });
})();
