(() => {
  'use strict';

  const MAX_LEVEL = 20; // Used as the progression cap and modifier balance denominator.
  const SKILLS = {
    foraging: { label: 'Foraging', icon: '🌿', effect: 'Bonus herbs/wood and faster axe holds.' },
    mining: { label: 'Mining', icon: '⛏️', effect: 'Bonus stone/ore and faster pick holds.' },
    farming: { label: 'Farming', icon: '🌾', effect: 'Better crop/animal goods and faster digging.' },
    fishing: { label: 'Fishing', icon: '🎣', effect: 'Rarer fish encounters and better fish quality.' },
    combat: { label: 'Combat', icon: '⚔️', effect: 'Higher attack power and better meat quality.' },
    cooking: { label: 'Cooking', icon: '🍲', effect: 'Better food and a chance to save ingredients.' },
    alchemy: { label: 'Alchemy', icon: '⚗️', effect: 'More reliable targeted reactions and stronger brewed potency tiers.' },
  }; // Used by progression, food-skill buffs, and the Skills tab.
  const LEGACY_SKILL_MAP = { crafting: 'cooking' }; // Used to preserve pre-rename Crafting saves under the same skill, now called Cooking.
  const XP_GAINS = {
    forage: 4, tree: 8, rock: 8, dig: 1, crop: 10, animalGood: 5,
    fish: 7, combatHit: 0, combatKill: 16, cook: 8,
    alchemyBrew: 8, alchemyDiscovery: 18, alchemyTarget: 5,
  }; // Used by game actions so balance remains centralized; Combat XP is kill-only and requires a player tag.
  // Pacing target (see config/economy-progression.js skillPacing): a focused
  // in-game day of one activity is worth ~150-200 XP, so level 10 takes about
  // a week and level 20 about a month of focused play (a season of mixed play).
  // Crop XP is higher per action because farming is land- and growth-capped;
  // fish XP is lower because a fishing day already yields ~25 catches.
  const XP_GAIN_MULTIPLIERS = {
    combat: 0.25,
  }; // Used by award() to keep Combat progression slow independently without changing the shared level curve or existing character XP.

  let deps = null; // Used to access saving, random rolls, popups, and food stacks.
  const experience = Object.fromEntries(Object.keys(SKILLS).map(key => [key, 0])); // Used as character-scoped cumulative skill XP, including fractional XP created by skill-specific gain multipliers.
  const awardListeners = new Set(); // Used by progression consumers such as metal-armor Temper so every real Skill XP grant, including internal combat awards, has one authoritative event source.
  const combatTaggedTargets = new WeakSet(); // Used to remember which live enemy objects the player has personally tagged for eventual kill XP.
  let pendingLegacyCombatDamage = false; // Used to connect game.js's legacy landed-hit notification to the immediately following ResourceSystem damage call without awarding hit XP.
  let combatDispatchHookInstalled = false; // Used to identify player-authored modular melee before damage/death resolves, while rejecting companion/animal attacks that share damageCreature().
  let combatResourceHookInstalled = false; // Used to identify player ranged and legacy melee hits from their existing damage metadata.
  let combatDeathHookInstalled = false; // Used to award once when a tagged enemy reaches the authoritative creature-death pipeline.

  function xpForLevel(level) {
    const safeLevel = Math.max(0, Math.min(MAX_LEVEL, Math.floor(Number(level) || 0))); // Used to keep thresholds inside the supported level range.
    return 10 * safeLevel * (safeLevel + 1);
  }

  function levelFromXp(xp) {
    const safeXp = Math.max(0, Math.floor(Number(xp) || 0)); // Used to reject malformed saved experience while allowing fractional progress below the next whole-XP threshold.
    let result = 0; // Used to walk cumulative thresholds up to the cap.
    while (result < MAX_LEVEL && safeXp >= xpForLevel(result + 1)) result++;
    return result;
  }

  function combatTargetLabel(target) {
    return target?.def?.label || target?.name || target?.id || 'enemy'; // Used only by mobile-readable skill diagnostics for tag/death events.
  }

  function tagCombatTarget(target, source = 'player hit') {
    if (!target || typeof target !== 'object' || target.isCompanion) return false;
    combatTaggedTargets.add(target);
    deps?.debugLog?.(`[skills] Combat tagged ${combatTargetLabel(target)} (${source})`);
    return true;
  }

  function installCombatTagHooks() {
    // Gameplay now owns participation at the actual resource transaction.
    // Keep the legacy adapter only for standalone contexts without that owner.
    if (window.PlayerDowned?.recordDamageContribution) return true;
    const combatDeps = window.Combat?.deps; // Used to distinguish player modular melee from companion/animal attacks by the existing attack-source position.
    if (!combatDispatchHookInstalled && combatDeps?.damageCreature) {
      const originalDamageCreature = combatDeps.damageCreature; // Used by the wrapper below after player-source detection so combat behavior itself is unchanged.
      combatDeps.damageCreature = function skillTaggedDamageCreature(target, amount, fromX, fromY, knockbackPxS, dmgOpts) {
        const player = combatDeps.player; // Used to verify this shared damageCreature call originated at the player rather than at a companion/hostile creature.
        const sourceIsPlayer = player && Number.isFinite(fromX) && Number.isFinite(fromY)
          && Math.hypot(fromX - player.x, fromY - player.y) <= 0.01;
        if (sourceIsPlayer && !dmgOpts?.friendlyFire) tagCombatTarget(target, 'player melee');
        return originalDamageCreature.call(this, target, amount, fromX, fromY, knockbackPxS, dmgOpts);
      };
      combatDispatchHookInstalled = true;
    }

    const resourceSystem = window.ResourceSystem; // Used for player ranged shots and the old direct weapon fallback, which do not pass through Combat.deps.damageCreature.
    if (!combatResourceHookInstalled && resourceSystem?.applyDamage) {
      const originalApplyDamage = resourceSystem.applyDamage; // Used by the wrapper below after consuming the legacy landed-hit marker.
      resourceSystem.applyDamage = function skillTaggedApplyDamage(target, amount, hitOptions, ...rest) {
        if (pendingLegacyCombatDamage) {
          pendingLegacyCombatDamage = false;
          const options = hitOptions && typeof hitOptions === 'object' ? hitOptions : {}; // Used to distinguish player ranged/legacy attacks from non-player calls that share damageCreature().
          const playerRanged = options.ranged === true && options.friendlyFire !== true; // Player projectiles omit friendlyFire; hostile ranged actor-on-actor impacts explicitly set it.
          const legacyPlayerMelee = options.ranged !== true && !Object.prototype.hasOwnProperty.call(options, 'afflictionBonuses'); // The old direct cut/slash fallback carries only its damage tag/heavy flag; creature attacks always provide afflictionBonuses.
          if (playerRanged) tagCombatTarget(target, 'player ranged');
          else if (legacyPlayerMelee) tagCombatTarget(target, 'legacy player melee');
        }
        return originalApplyDamage.call(this, target, amount, hitOptions, ...rest);
      };
      combatResourceHookInstalled = true;
    }

    const creatureDeath = window.CreatureDeath; // Used as the authoritative one-time death event so tagged credit does not depend on who lands the final blow.
    if (!combatDeathHookInstalled && creatureDeath?.begin) {
      const originalDeathBegin = creatureDeath.begin; // Used by the wrapper below to preserve corpse/death handling after Combat XP resolves.
      creatureDeath.begin = function skillTaggedDeathBegin(target, ...args) {
        if (!window.PlayerDowned?.recordDamageContribution && target && !target.isCompanion && combatTaggedTargets.has(target)) {
          combatTaggedTargets.delete(target);
          award('combat', XP_GAINS.combatKill, `tagged ${combatTargetLabel(target)} defeated`, true, true);
        }
        return originalDeathBegin.call(this, target, ...args);
      };
      combatDeathHookInstalled = true;
    }

    return combatDispatchHookInstalled && combatResourceHookInstalled && combatDeathHookInstalled;
  }

  function init(injectedDeps = {}) {
    deps = injectedDeps; // Used by every side-effecting operation after game boot.
    window.DevCompanion?.registerCheatPanel?.({
      id: 'skill-xp', title: 'Skill XP', order: 34,
      render: () => ({ actions: Object.entries(SKILLS).map(([key, def]) => ({ id: 'xp', label: `+10 ${def.label} XP`, args: { key } })) }),
      onAction: (action, { key }) => {
        if (action !== 'xp' || !Object.hasOwn(SKILLS, key)) return { ok: false };
        award(key, 10, 'Dev companion', false);
        return { ok: true };
      },
    });
    installCombatTagHooks();
    queueMicrotask(installCombatTagHooks); // Used to catch Combat/Ranged/CreatureDeath initialization later in the same synchronous game boot if SkillSystem initializes first.
    render();
  }

  function restore(playerData = {}) {
    const savedXp = playerData.skillExperience && typeof playerData.skillExperience === 'object'
      ? playerData.skillExperience : {}; // Used as the preferred modern save shape.
    const savedLevels = playerData.skillLevels && typeof playerData.skillLevels === 'object'
      ? playerData.skillLevels : {}; // Used for migration from the original stub fields.
    for (const key of Object.keys(SKILLS)) {
      const legacyKeys = Object.entries(LEGACY_SKILL_MAP).filter(([, modern]) => modern === key).map(([legacy]) => legacy); // Used to find this skill's pre-rename save key(s), e.g. 'crafting' -> 'cooking'.
      let value = Number(savedXp[key]); // Used when this character has already saved real XP under the current key.
      if (!Number.isFinite(value)) value = Math.max(0, ...legacyKeys.map(legacy => Number(savedXp[legacy]) || 0)); // Used to preserve real XP saved under a pre-rename key.
      if (!Number.isFinite(value) || !value) {
        const legacyLevels = legacyKeys.map(legacy => Number(savedLevels[legacy]) || 0); // Used to map old creation skills into their modern equivalent.
        const savedLevel = Math.max(Number(savedLevels[key]) || 0, ...legacyLevels, 0); // Used to preserve the highest compatible pre-system level.
        value = Math.max(Number(value) || 0, xpForLevel(savedLevel));
      }
      experience[key] = Math.max(0, value); // Used to preserve fractional XP across saves so scaled progression is never lost on reload.
    }
    persist(false);
    render();
  }

  function foodStacks(skillKey) {
    return Math.max(0, Number(deps?.getFoodEffectStacks?.(skillKey)) || 0); // Used to add the currently active food skill stacks.
  }

  function level(skillKey) {
    return SKILLS[skillKey] ? levelFromXp(experience[skillKey]) : 0;
  }

  function effectiveLevel(skillKey) {
    return SKILLS[skillKey] ? level(skillKey) + foodStacks(skillKey) : 0;
  }

  function normalizedPower(skillKey) {
    return Math.max(0, Math.min(1.5, effectiveLevel(skillKey) / MAX_LEVEL)); // Used by all percentage-based skill effects.
  }

  function persist(write = true, deferSave = false) {
    const levels = Object.fromEntries(Object.keys(SKILLS).map(key => [key, level(key)])); // Used to keep the old level-shaped save field compatible.
    const snapshot = { levels, experience: { ...experience } }; // Used by the injected world-member save adapter.
    if (write) deps?.saveSkillProgress?.(snapshot, deferSave);
    return snapshot;
  }

  function xpGainMultiplier(skillKey) {
    const configured = Number(XP_GAIN_MULTIPLIERS[skillKey] ?? 1); // Used to read a skill-specific pacing override while leaving unspecified skills at their original 1x rate.
    return Number.isFinite(configured) ? Math.max(0, configured) : 1;
  }

  function onAward(listener) {
    if (typeof listener !== 'function') return () => {};
    awardListeners.add(listener);
    return () => awardListeners.delete(listener);
  }

  function notifyAward(skillKey, amount, reason, deferSave) {
    const event = Object.freeze(deferSave ? { skillKey, amount, reason, deferSave } : { skillKey, amount, reason }); // Used to keep listener consumers from mutating the authoritative award payload seen by later listeners.
    for (const listener of [...awardListeners]) {
      try { listener(event); }
      catch (error) { deps?.debugLog?.(`[skills] XP listener failed: ${String(error?.message || error)}`); }
    }
  }

  function award(skillKey, amount, reason = '', applyRateScale = true, deferSave = false) {
    if (!SKILLS[skillKey]) return false;
    if (skillKey === 'combat' && reason === 'landed hit') {
      if (!window.PlayerDowned?.recordDamageContribution) {
        installCombatTagHooks();
        pendingLegacyCombatDamage = true;
      }
      return true;
    }
    if (skillKey === 'combat' && reason === 'defeated creature') return false; // Legacy notification; the live death owner calls awardCreatureKill instead.
    const rawGain = Math.max(0, Math.floor(Number(amount) || 0)); // Used as the original whole-XP event value before optional skill-specific pacing is applied.
    if (!rawGain) return false;
    const gainMultiplier = applyRateScale ? xpGainMultiplier(skillKey) : 1; // Used to let gameplay awards use pacing while explicit diagnostic grants remain exact.
    const gain = rawGain * gainMultiplier; // Used as the actual persisted XP increment; fractional values carry across events and saves.
    if (!(gain > 0)) return false;
    const beforeLevel = level(skillKey); // Used to detect level-ups before mutating XP.
    experience[skillKey] += gain;
    const afterLevel = level(skillKey); // Used for level-up messaging after the grant.
    if (deps?.queueSkillXp) deps.queueSkillXp(`+${gain} ${SKILLS[skillKey].label} XP`);
    else window.WorldPopupText?.queueReward?.('skillXp', `+${gain} ${SKILLS[skillKey].label} XP`);
    if (afterLevel > beforeLevel) {
      let announcedOverhead = false; // Tracks whether the shared world-text bridge accepted at least one crossed Skill level.
      for (let reachedLevel = beforeLevel + 1; reachedLevel <= afterLevel; reachedLevel++) { // Emits every crossed level when one large XP grant skips multiple thresholds.
        announcedOverhead = window.WorldPopupText?.queueLevelUp?.(`${SKILLS[skillKey].label} Level ${reachedLevel}!`) === true || announcedOverhead;
      }
      if (!announcedOverhead) deps?.showToast?.(`${SKILLS[skillKey].icon} ${SKILLS[skillKey].label} reached level ${afterLevel}!`, true);
      window.PerkSystem?.reconcileEarnedPoints?.(skillKey); // Replay remembered choices only when earned levels change.
    }
    deps?.debugLog?.(`[skills] ${SKILLS[skillKey].label} +${gain}${reason ? ` (${reason})` : ''}; level ${afterLevel}`);
    notifyAward(skillKey, gain, reason, deferSave);
    persist(true, deferSave);
    render();
    return true;
  }

  // Invoked once by transitionCreatureToDeath, including deaths that never
  // create a normal corpse. Retain the established deferred-save behavior.
  function awardCreatureKill(target) {
    if (!window.PlayerDowned?.isTeamKill?.(target)) return false;
    return award('combat', XP_GAINS.combatKill, `shared ${combatTargetLabel(target)} defeated`, true, true);
  }

  // Foraging, Combat, and Fishing no longer get an automatic bonus purely
  // from leveling up (that used to scale with normalizedPower(skillKey)) —
  // each such bonus now only exists behind its own perk in PerkSystem's
  // tree for that skill (see docs/js/perk-system.js), so leveling those
  // three only grants perk points rather than free passive power. Mining's
  // yield and pick speed are also perk-owned now. Farming and Cooking keep
  // the original automatic level-based curve below. The matching food
  // effect (Combat/Foraging/Fishing/Mining meals) still adds its own
  // temporary stack-based bonus on top of the perk rank, at the same
  // stacks*0.02-per-stack rate every other food effect uses (see
  // attackMultiplier/damageTakenMultiplier/rareFishWeightMultiplier below) —
  // otherwise those meals would show an active buff icon that does nothing.
  function bonusYieldChance(skillKey) {
    if (skillKey === 'foraging') return Math.min(0.75, Math.min(0.6, (window.PerkSystem?.rank('foraging', 'increaseYieldChance') || 0) * 0.1 + foodStacks('foraging') * 0.02) + (window.FestivalSystem?.fortuneBonus?.('foragingFortune') || 0)); // Preserve the established base cap before adding the independent fortune. // Increase Yield Chance perk.
    if (skillKey === 'mining') return Math.min(0.55, Math.min(0.35, (window.PerkSystem?.rank('mining', 'increaseMiningYield') || 0) * 0.07 + foodStacks('mining') * 0.02) + (window.FestivalSystem?.fortuneBonus?.('miningFortune') || 0)); // Keep the exact old .35 cap at perk rank five without floating-point drift. // Increase Mining Yield perk; five ranks preserve the former 35% cap.
    return Math.min(0.35, normalizedPower(skillKey) * 0.35); // Used by stone and future ore rewards.
  }

  function actionSpeedMultiplier(skillKey) {
    let skillSpeed = 1 + normalizedPower(skillKey) * 0.5; // Used as the skill-owned action baseline before temporary alchemy modifiers.
    if (skillKey === 'foraging') skillSpeed = 1 + (window.PerkSystem?.rank('foraging', 'increaseForagingSpeed') || 0) * 0.1 + foodStacks('foraging') * 0.02; // Increase Foraging Speed perk.
    else if (skillKey === 'mining') skillSpeed = 1 + (window.PerkSystem?.rank('mining', 'increaseMiningSpeed') || 0) * 0.1 + foodStacks('mining') * 0.02; // Increase Mining Speed perk; five ranks preserve the former +50% cap.
    // Farmhand adds on top of Farming's existing automatic level-based speed
    // curve (unlike Foraging/Mining, which replace theirs outright) so an
    // existing save's dig/plant/harvest pacing never regresses.
    else if (skillKey === 'farming') skillSpeed = 1 + normalizedPower('farming') * 0.5 + (window.PerkSystem?.rank('farming', 'farmhand') || 0) * 0.06 + foodStacks('farming') * 0.02;
    const strengthWorkSpeed = ['foraging', 'mining', 'farming'].includes(skillKey) ? (window.AlchemySystem?.getWorkSpeedMultiplier?.() || 1) : 1; // Used to apply Strength only to chop, mine, and dig actions.
    return skillSpeed * strengthWorkSpeed;
  }

  function attackMultiplier() {
    const strengthStacks = Math.max(0, Number(deps?.getFoodEffectStacks?.('strength')) || 0); // Used to combine Empower Raw Damage (see PerkSystem.combatDamageMultiplier, applied separately in game.js) with Strength food.
    return 1 + Math.min(0.5, strengthStacks * 0.02);
  }

  function damageTakenMultiplier() {
    const fortitudeStacks = Math.max(0, Number(deps?.getFoodEffectStacks?.('fortitude')) || 0); // Used to reduce incoming damage while Fortitude food is active.
    return Math.max(0.55, 1 - Math.min(0.45, fortitudeStacks * 0.02));
  }

  function rareFishWeightMultiplier(rarity) {
    const perceptionStacks = Math.max(0, Number(deps?.getFoodEffectStacks?.('perception')) || 0); // Used to let Perception food contribute to fish selection.
    const power = Math.min(0.5, perceptionStacks * 0.02); // Used to bias only uncommon and rare entries; the Increased Chance of Rare Fish perk applies its own separate multiplier (see fishing-minigame.js).
    const alchemyPerception = window.AlchemySystem?.getPerceptionMultiplier?.() || 1; // Reuses the existing fishing Perception check.
    if (rarity === 'rare') return (1 + power * 2.5) * alchemyPerception;
    if (rarity === 'uncommon') return (1 + power * 1.1) * alchemyPerception;
    return 1;
  }

  function craftIngredientSaveChance() {
    const perceptionStacks = Math.max(0, Number(deps?.getFoodEffectStacks?.('perception')) || 0); // Perception now inherits the former Clarity cooking benefit alongside sensing and fish checks.
    return Math.min(0.25, normalizedPower('cooking') * 0.2 + perceptionStacks * 0.003);
  }

  function weightedBaseQuality() {
    const weights = [1, 3, 5, 3, 1]; // Used to preserve the game's original middle-weighted 1–5 star roll.
    const random = deps?.random || Math.random; // Used to make tests able to inject deterministic rolls.
    let roll = random() * weights.reduce((sum, value) => sum + value, 0); // Used to select a weighted quality tier.
    for (let index = 0; index < weights.length; index++) {
      roll -= weights[index];
      if (roll <= 0) return index + 1;
    }
    return 3;
  }

  const QUALITY_PERKS = { combat: 'increaseLootQuality', foraging: 'increaseForagingQuality', fishing: 'increaseFishQuality' }; // Skills whose quality bonus is perk-gated rather than automatic.

  function qualityPower(skillKey) {
    const perkId = QUALITY_PERKS[skillKey];
    if (perkId) return Math.min(1, (window.PerkSystem?.rank(skillKey, perkId) || 0) * 0.2 + foodStacks(skillKey) * 0.02);
    if (skillKey === 'farming') {
      // Farming keeps its original automatic level-based quality curve (see
      // the comment above bonusYieldChance) so the new Selective Harvest
      // perk only ever adds on top of it rather than nerfing existing saves.
      const perkBonus = (window.PerkSystem?.rank('farming', 'selectiveHarvest') || 0) * 0.1;
      return Math.min(1.5, normalizedPower('farming') + perkBonus);
    }
    return normalizedPower(skillKey);
  }

  // ── Processing-quality resolution (Farming perk tree, docs/js/perk-system.js) ──
  // Output quality evolves from the input's own tracked quality rather than
  // being rerolled from scratch: every processing action rolls at most one
  // star of change from the input. Quick presses (mash/squeeze/grind/churn)
  // mostly preserve quality; preservation (dry/smoke) is slightly harder to
  // improve; aging (barrel/vase) has the best odds of turning good
  // ingredients into something better — see docs/js/game.js's
  // PROCESSING_METHOD_CLASSES for the method → class mapping.
  const PROCESSING_BASE_WEIGHTS = {
    quick: { down: 0.15, up: 0.15 },
    preservation: { down: 0.25, up: 0.20 },
    aging: { down: 0.20, up: 0.35 },
  };

  let lastProcessingRoll = null; // Mobile-visible diagnostics — see processingDiagnosticsText(), rendered by CookingSystem's debug panel.

  function rollProcessingQuality(inputStars, methodClass = 'quick') {
    const random = deps?.random || Math.random; // Used so tests can inject deterministic rolls.
    const safeInput = Math.max(1, Math.min(5, Math.round(Number(inputStars) || 3)));
    const base = PROCESSING_BASE_WEIGHTS[methodClass] || PROCESSING_BASE_WEIGHTS.quick;
    const artisan = window.PerkSystem?.rank('farming', 'artisan') || 0; // 0-5, applies to every processing method.
    const careful = window.PerkSystem?.rank('farming', 'carefulBatches') || 0; // 0-3, raises the floor.
    const cellarmaster = methodClass === 'aging' ? (window.PerkSystem?.rank('farming', 'cellarmaster') || 0) : 0; // 0-5, aging specialist.
    const preserver = methodClass === 'preservation' ? (window.PerkSystem?.rank('farming', 'preserver') || 0) : 0; // 0-5, preservation specialist.
    const specialist = Math.max(cellarmaster, preserver);
    let down = base.down - artisan * 0.03 - specialist * 0.03 - careful * 0.05;
    let up = base.up + artisan * 0.025 + specialist * 0.035;
    if (methodClass === 'quick' && careful >= 3) down = 0; // Careful Batches R3: ordinary quick-processing never lowers quality.
    if (safeInput >= 5 && artisan >= 5) down = 0; // Artisan R5: ★★★★★ inputs can never lose quality.
    down = Math.max(0, down);
    up = Math.max(0, up);
    const same = Math.max(0, 1 - down - up);
    const roll = random() * (down + same + up);
    const delta = roll < down ? -1 : roll < down + same ? 0 : 1;
    const outputStars = Math.max(1, Math.min(5, safeInput + delta));
    lastProcessingRoll = { methodClass, inputStars: safeInput, outputStars, delta: outputStars - safeInput, farmingLevel: level('farming'), artisan, careful, cellarmaster, preserver };
    return outputStars;
  }

  function processingDiagnosticsText() {
    if (!lastProcessingRoll) return '';
    const r = lastProcessingRoll;
    return `PROCESSING\nMethod class: ${r.methodClass}\nInput: ${r.inputStars}★\nFarming level: ${r.farmingLevel}\nArtisan: ${r.artisan}  Careful Batches: ${r.careful}  Cellarmaster: ${r.cellarmaster}  Preserver: ${r.preserver}\nQuality delta: ${r.delta > 0 ? '+' : ''}${r.delta}\nOutput: ${r.outputStars}★`;
  }

  function rollQuality(skillKey) {
    const random = deps?.random || Math.random; // Used for skill-driven quality improvement chances.
    const power = qualityPower(skillKey); // Used to scale two independent one-star improvement rolls.
    let stars = weightedBaseQuality(); // Used as the original quality result before skill improvement.
    if (random() < power * 0.55) stars++;
    if (random() < power * 0.15) stars++;
    return Math.max(1, Math.min(5, stars));
  }

  function starRatingText(stars) {
    const safeStars = Math.max(1, Math.min(5, Math.floor(Number(stars) || 1))); // Used to keep UI stars valid.
    return '★'.repeat(safeStars) + '☆'.repeat(5 - safeStars);
  }

  function render() {
    const container = document.querySelector('#mpProgress .progress-skills'); // Used as the existing Skills-tab list.
    if (!container) return;
    container.innerHTML = Object.entries(SKILLS).map(([key, definition]) => {
      const currentLevel = level(key); // Used to label the persisted base level.
      const effective = effectiveLevel(key); // Used to expose active food-stack additions.
      const currentFloor = xpForLevel(currentLevel); // Used to calculate within-level progress.
      const nextFloor = currentLevel >= MAX_LEVEL ? currentFloor : xpForLevel(currentLevel + 1); // Used as the next XP target.
      const percent = currentLevel >= MAX_LEVEL ? 100 : Math.max(0, Math.min(100, (experience[key] - currentFloor) / Math.max(1, nextFloor - currentFloor) * 100)); // Used by the progress bar.
      const buffText = effective > currentLevel ? ` +${effective - currentLevel} food` : ''; // Used to make temporary skill stacks explicit.
      return `<div class="skill-row" data-skill="${key}" title="${definition.effect}">
        <span class="skill-icon">${definition.icon}</span>
        <div class="skill-copy"><div class="skill-name">${definition.label}</div><div class="skill-effect">${definition.effect}</div></div>
        <div class="skill-bar-wrap"><div class="skill-bar-fill" style="width:${percent.toFixed(2)}%"></div></div>
        <div class="skill-level">Lv ${currentLevel}${buffText}</div>
      </div>`;
    }).join('') + `<details class="skill-diagnostics"><summary>Skill diagnostics</summary><pre>${diagnosticsText()}</pre></details>`;
  }

  function diagnosticsText() {
    const hookStatus = window.PlayerDowned?.recordDamageContribution ? 'Combat credit: shared damage participation' : `Combat tags: dispatch ${combatDispatchHookInstalled ? 'ready' : 'missing'}, resource ${combatResourceHookInstalled ? 'ready' : 'missing'}, death ${combatDeathHookInstalled ? 'ready' : 'missing'}`; // Used to verify tag+kill plumbing in-game without a desktop console.
    return Object.entries(SKILLS).map(([key, definition]) => {
      const current = level(key); // Used to report base and effective values without desktop developer tools.
      return `${definition.label}: level ${current}, effective ${effectiveLevel(key)}, XP ${experience[key]}${current < MAX_LEVEL ? `/${xpForLevel(current + 1)}` : ' (max)'}`;
    }).join('\n') + `\n${hookStatus}`;
  }

  window.SkillSystem = {
    MAX_LEVEL,
    SKILLS,
    XP_GAINS,
    XP_GAIN_MULTIPLIERS,
    xpForLevel,
    init,
    restore,
    award,
    awardCreatureKill,
    onAward,
    xpGainMultiplier,
    level,
    effectiveLevel,
    bonusYieldChance,
    actionSpeedMultiplier,
    attackMultiplier,
    damageTakenMultiplier,
    rareFishWeightMultiplier,
    craftIngredientSaveChance,
    rollQuality,
    rollProcessingQuality,
    processingDiagnosticsText,
    starRatingText,
    render,
    snapshot: persist,
    diagnosticsText,
    tagCombatTarget,
    installCombatTagHooks,
  };
})();
