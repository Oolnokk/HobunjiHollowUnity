// Banubu's authored two-stage quest controller.
// Quest 1 requests a demonstrably craftable Three-Fish Pie; Quest 2 requests
// a demonstrably craftable Nine Leaf Tea. Stages 3–5 are deliberately blocked.
(() => {
  'use strict';

  const global = window; // Used as the shared runtime namespace.
  const QUEST_ID = 'banubu_fish_pies'; // Preserved from the prototype so prior test/dev saves migrate into the authored sequence.
  const NPC_DISPLAY_NAME = 'Lord Banubu'; // Used by player-facing quest/task labels that are serialized independently of the NPC database record.
  const INSTALL_INTERVAL_MS = 250; // Used by the bounded dependency installer while game modules initialize.
  const INSTALL_TIMEOUT_MS = 20000; // Used to stop active polling once late global assignment hooks are sufficient.

  let installed = false; // Used to make runtime integration idempotent.
  let runtimeDeps = null; // Injected by game.js so Banubu mutates the exact live questProgress object rendered by TasksPanel instead of a detached profile copy.
  let readiness = null; // Shared startup lease; game init can recheck it or retry after timeout.
  const debugState = { lastAction: null, lastTarget: null, lastTurnIn: null, lastPresentation: null, lastError: null }; // Used by mobile diagnostics/tests.
  const presentationState = { walker: null, sparkleVisual: null, sparkleAnchor: null, schedulerRegistered: false, actorOrigin: null, actorMove: null, pendingTurnIn: null, pendingQuestAction: null, pendingIntroAttempt: null, previewTarget: null }; // Used to own Banubu's temporary presentation state plus every uncommitted dialogue-driven quest mutation.
  const PRESENTATION_SCHEDULER_ID = 'banubu-dialogue-presentation'; // Stable shared-frame subscriber used only while Banubu's sparkle emitter is active.
  const SPARKLE_EMITTER_TEMPLATE = Object.freeze({
    id: 'banubu_key_sparkles',
    name: 'Banubu Key Sparkles',
    type: 'sparkle',
    enabled: true,
    position: Object.freeze({ x: 0, y: 0, z: 0 }),
    rotation: Object.freeze({ x: 0, y: 0, z: 0 }),
    radius: 0.62,
    size: 0.075,
    rate: 30,
    lifetime: 0.8,
    speed: 0.42,
    spread: 0.78,
    gravity: 0.08,
    colorA: '#fff7c2',
    colorB: '#bfe9ff',
  }); // Used by the shared authored-furniture particle renderer, anchored at Banubu's root/world Y.

  function CONTENT() { return global.BanubuQuestContent || null; } // Used so the static content module may load before or after this controller.
  function playerData() { return global.__hobunjiPlayerProfile || null; } // Used as the live world-member quest/cooking mirror.

  function readMeta() {
    try { return JSON.parse(global.localStorage?.getItem('hobunjiSaveMeta') || 'null'); } catch (_) { return null; } // Fallback persistence for tests/partial pages where game.js has not injected its live quest store.
  }

  function questStore() {
    const injected = runtimeDeps?.getQuestProgress?.();
    if (injected && typeof injected === 'object') {
      const profile = playerData();
      if (profile && profile.questProgress !== injected) profile.questProgress = injected; // Keeps public profile diagnostics and Banubu's controller on the exact same object as game.js/TasksPanel.
      return injected;
    }
    const profile = playerData();
    if (!profile) return null;
    if (!profile.questProgress || typeof profile.questProgress !== 'object') profile.questProgress = {};
    return profile.questProgress;
  }

  function persistMemberState() {
    const liveStore = questStore();
    const profile = playerData();
    if (profile && liveStore) profile.questProgress = liveStore;
    if (typeof runtimeDeps?.saveMemberWorldData === 'function') {
      runtimeDeps.saveMemberWorldData(); // Canonical game save path; prevents a direct localStorage write being overwritten later by game.js's detached questProgress copy.
      return true;
    }
    const meta = readMeta(); // Used only by tests/editor/partial runtime without game dependency injection.
    if (!profile?.characterId || !profile?.worldId || !meta) return false;
    const world = meta.worlds?.find(entry => entry?.id === profile.worldId);
    const member = world?.members?.[profile.characterId];
    if (!member) return false;
    member.questProgress = JSON.parse(JSON.stringify(liveStore || {}));
    if (global.CookingSystem?.serialize) {
      profile.cookingState = global.CookingSystem.serialize();
      member.cookingState = JSON.parse(JSON.stringify(profile.cookingState));
    }
    try { global.localStorage?.setItem('hobunjiSaveMeta', JSON.stringify(meta)); return true; } catch (_) { return false; }
  }

  function peekQuestState() {
    const injected = runtimeDeps?.getQuestProgress?.(); // Uses the game's live member quest store without creating, migrating or saving quests.
    const store = injected && typeof injected === 'object' ? injected : playerData()?.questProgress; // Fallback is the current profile, never persisted world metadata.
    const state = store?.[QUEST_ID]; // Read-only progress for the World Town Progress pane.
    return state && typeof state === 'object' ? state : null;
  }

  function ensureQuestState() {
    const store = questStore();
    if (!store) return null;
    let state = store[QUEST_ID];
    if (!state || typeof state !== 'object') {
      state = { status: 'intro', stage: 0, introTalkAttempts: 0, target: null, nextTarget: null, progress: { kind: 'story', provider: 'banubu', hidden: true } };
      store[QUEST_ID] = state;
      persistMemberState();
      return state;
    }
    let migrated = false; // Used to persist only when an old five-fish-pie prototype state actually needs correction.
    if (Number(state.stage) >= 3 || state.status === 'finished') {
      if (state.status !== 'blocked' || Number(state.stage) !== 3 || state.target != null || state.nextTarget != null) {
        state.status = 'blocked';
        state.stage = 3;
        state.target = null;
        state.nextTarget = null;
        migrated = true; // A completed Quest 2 save is normalized once, not re-written whenever Color Pools checks its reward.
      }
    } else if (Number(state.stage) === 2 && state.target && state.target.questType !== 'nineLeafTea') {
      state.target = null; // Old prototype stage-two fish targets are invalid now that stage two is Nine Leaf Tea.
      migrated = true;
    } else if (Number(state.stage) === 1 && state.target && !state.target.questType) {
      state.target.questType = 'threeFishPie'; // Legacy stage-one targets already contain a valid fish proof; tag rather than reroll them.
      migrated = true;
    }
    if (!Object.prototype.hasOwnProperty.call(state, 'nextTarget')) {
      state.nextTarget = null;
      migrated = true;
    }
    if (!Object.prototype.hasOwnProperty.call(state, 'introTalkAttempts')) {
      state.introTalkAttempts = state.status === 'intro' ? 0 : 3; // Existing progressed saves have already completed the wake-up sequence; untouched intro saves start from the first snore.
      migrated = true;
    } else {
      const attempts = Math.max(0, Math.min(3, Math.trunc(Number(state.introTalkAttempts) || 0)));
      if (attempts !== state.introTalkAttempts) { state.introTalkAttempts = attempts; migrated = true; }
    }
    syncTaskDescriptor(state);
    if (migrated) persistMemberState();
    return state;
  }

  function treesForBanubu(record) {
    const authored = (record?.dialogueTrees || []).filter(tree => tree?.banubuQuest); // Used as the Dialogue Editor-authoritative tree set.
    return authored.length ? authored : (CONTENT()?.dialogueTrees || []);
  }

  function stageDefinition(record, stage) {
    const offer = treesForBanubu(record).find(tree => Number(tree?.banubuQuest?.stage) === Number(stage) && tree?.banubuQuest?.phase === 'offer'); // Used as canonical editable stage metadata.
    const fallback = CONTENT()?.stageDefaults?.find(entry => Number(entry.stage) === Number(stage));
    const meta = offer?.banubuQuest || {};
    const reward = meta.reward === null ? null : (meta.reward || fallback?.reward ? { ...(fallback?.reward || {}), ...(meta.reward || {}) } : null);
    return {
      stage: Number(stage),
      questType: String(meta.questType || fallback?.questType || (Number(stage) === 2 ? 'nineLeafTea' : 'threeFishPie')),
      buffCount: Math.max(1, Math.min(3, Number(meta.buffCount ?? fallback?.buffCount) || 1)),
      minStacks: Math.max(1, Math.min(9, Number(meta.minStacks ?? fallback?.minStacks) || 1)),
      reward,
    };
  }

  function ingredientEffectKeys(definition) {
    const explicit = definition?.foodEffects && typeof definition.foodEffects === 'object'
      ? Object.keys(definition.foodEffects).filter(key => Number(definition.foodEffects[key]) > 0)
      : []; // Used when an ingredient has authored multi-effect cooking data.
    if (explicit.length) return explicit.sort();
    return definition?.cookingPrimaryEffect ? [String(definition.cookingPrimaryEffect)] : [];
  }

  function effectSetForFishKeys(fishKeys) {
    const ingredients = global.CookingSystem?.listIngredientDefinitions?.('fish') || []; // Used as the current live fish/effect catalog.
    const byKey = new Map(ingredients.map(entry => [entry.key, entry.definition]));
    const effects = new Set();
    for (const key of fishKeys || []) {
      const definition = byKey.get(key);
      for (const effect of ingredientEffectKeys(definition)) effects.add(effect);
    }
    return [...effects].sort();
  }

  function allFeasibleFishTargets(desiredCount) {
    const fishes = global.CookingSystem?.listIngredientDefinitions?.('fish') || [];
    const candidates = fishes.filter(entry => ingredientEffectKeys(entry.definition).length);
    const bySignature = new Map(); // Used to retain one concrete three-fish witness per exact effect set.
    for (let a = 0; a < candidates.length; a++) {
      for (let b = a; b < candidates.length; b++) {
        for (let c = b; c < candidates.length; c++) {
          const keys = [candidates[a].key, candidates[b].key, candidates[c].key];
          const effects = effectSetForFishKeys(keys);
          if (effects.length !== desiredCount) continue; // Quest text promises this exact number; never silently lower the difficulty.
          const signature = effects.join('|');
          if (!bySignature.has(signature)) {
            bySignature.set(signature, {
              questType: 'threeFishPie',
              requiredEffects: effects,
              minStacks: 1,
              solutionFishKeys: keys,
            });
          }
        }
      }
    }
    return [...bySignature.values()];
  }

  function allFeasibleTeaTargets(desiredCount = 2, minStacks = 3) {
    const witnesses = global.TeaGrinder?.allBlendEffects?.() || []; // Used as one concrete reagent-trio proof for every buff the Tea Grinder can actually create.
    if (desiredCount !== 2 || witnesses.length < 2) return [];
    const targets = [];
    for (let a = 0; a < witnesses.length - 1; a++) {
      for (let b = a + 1; b < witnesses.length; b++) {
        const left = witnesses[a], right = witnesses[b];
        const effects = [left.effect, right.effect].sort();
        targets.push({
          questType: 'nineLeafTea',
          requiredEffects: effects,
          minStacks,
          solutionBlendEffects: [left.effect, right.effect, left.effect], // Two/one split yields +6/+3 with Concentrated (+3) Tea Blends.
          solutionReagentTrios: [
            [...left.reagentKeys],
            [...right.reagentKeys],
            [...left.reagentKeys],
          ],
        });
      }
    }
    return targets;
  }

  function rollTarget(record, stage) {
    const definition = stageDefinition(record, stage);
    const feasible = definition.questType === 'nineLeafTea'
      ? allFeasibleTeaTargets(definition.buffCount, definition.minStacks)
      : allFeasibleFishTargets(definition.buffCount);
    if (!feasible.length) return null;
    const index = Math.floor((global.GameRandom?.random?.() ?? Math.random()) * feasible.length); // Used to keep gameplay randomness seedable when GameRandom is available.
    const target = JSON.parse(JSON.stringify(feasible[index]));
    debugState.lastTarget = { stage: Number(stage), desiredBuffCount: definition.buffCount, ...target };
    return target;
  }

  function validTargetForStage(state, stage) {
    const target = state?.target;
    if (!target?.requiredEffects?.length) return null;
    const expectedType = Number(stage) === 2 ? 'nineLeafTea' : 'threeFishPie';
    return target.questType === expectedType ? target : null;
  }

  function sameEffectSet(left, right) {
    const a = [...new Set(left || [])].sort(); // Used by Nine Leaf Tea to preserve its authored exact-effect requirement.
    const b = [...new Set(right || [])].sort();
    return a.length === b.length && a.every((entry, index) => entry === b[index]);
  }

  function mealMatchesTarget(entry, state) {
    const target = state?.target;
    if (!target?.requiredEffects?.length) return false;
    const recipeId = target.questType === 'nineLeafTea' ? CONTENT()?.NINE_LEAF_TEA_RECIPE_ID : CONTENT()?.THREE_FISH_PIE_RECIPE_ID;
    if (entry.definition?.recipeId !== recipeId) return false;
    const foodEffects = entry.definition?.foodEffects || {};
    const present = Object.keys(foodEffects).filter(key => Number(foodEffects[key]) > 0); // Used to preserve Quest 2's exact two-effect requirement while letting pie crust add incidental buffs.
    if (target.questType === 'nineLeafTea' && !sameEffectSet(present, target.requiredEffects)) return false;
    const minimum = Math.max(1, Number(target.minStacks) || 1);
    return target.requiredEffects.every(effect => Number(foodEffects[effect]) >= minimum); // Three-Fish Pie may carry extra crust buffs; both quests still require every requested effect at the authored minimum.
  }

  function matchingMeal(state) {
    const meals = global.CookingSystem?.listCookedInventory?.() || [];
    return meals.find(entry => mealMatchesTarget(entry, state)) || null;
  }

  function matchingPie(state) { return matchingMeal(state); } // Compatibility alias retained for old diagnostics/tests.

  function effectLabel(effectKey) {
    return global.CookingSystem?.effectLabel?.(effectKey)
      || String(effectKey).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, character => character.toUpperCase());
  }

  function strengthLabel(stacks) {
    return global.CookingSystem?.effectStrengthLabel?.(stacks) || (Number(stacks) >= 3 ? 'Concentrated' : 'Mild');
  }

  function joinedEffectLabels(target) {
    const labels = (target?.requiredEffects || []).map(effectLabel);
    if (!labels.length) return 'a feasible set of buffs';
    if (labels.length === 1) return labels[0];
    if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
    return `${labels.slice(0, -1).join(', ')}, and ${labels[labels.length - 1]}`;
  }

  function taskDescriptor(state) {
    const stage = Number(state?.stage) || 0;
    const target = state?.target || null;
    const activeStage = stage === 1 || stage === 2;
    const questType = target?.questType || (stage === 2 ? 'nineLeafTea' : 'threeFishPie');
    const recipeName = questType === 'nineLeafTea' ? 'Nine Leaf Tea' : 'Three-Fish Pie';
    const strength = Math.max(1, Number(target?.minStacks) || (stage === 2 ? 3 : 1));
    const requested = joinedEffectLabels(target);
    const objective = questType === 'nineLeafTea'
      ? `Cook Nine Leaf Tea with ${requested}, both at ${strengthLabel(strength)} (+${strength}) or stronger.`
      : `Cook a Three-Fish Pie that provides ${requested}.`;
    const detail = questType === 'nineLeafTea'
      ? 'Use three Tea Blends plus White Milk; each Tea Blend is made from exactly three herbs in Banubu’s Tea Grinder.'
      : 'Use exactly three fish plus flour and cooking fat. Every ingredient can contribute cooking buffs. Bring the finished pie back to Banubu.';
    return {
      kind: 'story',
      provider: 'banubu',
      npcId: CONTENT()?.NPC_ID || 'banubu',
      npcName: NPC_DISPLAY_NAME,
      title: activeStage ? `${NPC_DISPLAY_NAME} — ${recipeName}` : NPC_DISPLAY_NAME,
      icon: questType === 'nineLeafTea' ? '🍵' : '🥧',
      stage,
      questType,
      objective,
      detail,
      requiredEffects: [...(target?.requiredEffects || [])],
      minStacks: strength,
      hidden: state?.status !== 'active',
    };
  }

  function syncTaskDescriptor(state) {
    if (!state || typeof state !== 'object') return null;
    state.progress = { ...(state.progress || {}), ...taskDescriptor(state) }; // Keeps authored stage-machine fields and the shared TasksPanel descriptor in the same saved quest record.
    return state.progress;
  }

  function menuStatus() {
    const state = ensureQuestState();
    if (!state || state.status !== 'active') return { active: false, ready: false };
    const meal = matchingMeal(state);
    return {
      active: true,
      ready: !!meal,
      mealKey: meal?.key || null,
      stage: Number(state.stage) || 0,
      objective: state.progress?.objective || taskDescriptor(state).objective,
    };
  }

  function tokenValues(record, state) {
    const currentStage = state?.status === 'intro' ? 1 : Number(state?.stage || 0);
    const currentTarget = currentStage ? (validTargetForStage(state, currentStage) || presentationState.previewTarget || null) : null; // Dialogue tokens read the transient target selected for this conversation without persisting it.
    const nextTarget = Number(state?.stage) === 1
      ? (presentationState.pendingTurnIn?.previewNextTarget || state?.nextTarget || null)
      : null; // Ready-dialogue preview stays transient until its final end node commits the turn-in.
    const definition = state?.stage ? stageDefinition(record, state.stage) : stageDefinition(record, 1);
    return {
      '{{banubuRequestedBuffs}}': joinedEffectLabels(currentTarget),
      '{{banubuNextRequestedBuffs}}': joinedEffectLabels(nextTarget),
      '{{banubuRequiredStrength}}': strengthLabel(currentTarget?.minStacks || definition?.minStacks || 1),
      '{{banubuNextRequiredStrength}}': strengthLabel(nextTarget?.minStacks || 3),
      '{{banubuRewardName}}': definition?.reward?.label || 'no item reward',
      '{{banubuQuestNumber}}': String(state?.stage || 0),
    };
  }

  function resolveQuestTokens(tree, record, state) {
    const clone = CONTENT()?.deepClone ? CONTENT().deepClone(tree) : JSON.parse(JSON.stringify(tree));
    const replacements = tokenValues(record, state);
    const replace = value => {
      let output = String(value ?? '');
      for (const [token, replacement] of Object.entries(replacements)) output = output.split(token).join(replacement);
      return output;
    };
    for (const node of clone.nodes || []) {
      if (typeof node.text === 'string') node.text = replace(node.text);
      for (const choice of node.choices || []) if (typeof choice.label === 'string') choice.label = replace(choice.label);
    }
    clone.trigger = 'interact';
    return clone;
  }

  function selectTree(record) {
    const state = ensureQuestState();
    if (!state) return null;
    const trees = treesForBanubu(record);
    presentationState.pendingTurnIn = null;
    presentationState.pendingQuestAction = null;
    presentationState.pendingIntroAttempt = null;
    presentationState.previewTarget = null; // Fresh conversation routing always starts from committed quest state only.
    let phase = state.status || 'intro';
    let introAttempt = 3;
    if (phase === 'intro') {
      introAttempt = Math.min(3, Math.max(1, (Number(state.introTalkAttempts) || 0) + 1));
      presentationState.pendingIntroAttempt = introAttempt; // Becomes persistent only on the authored final end node.
      presentationState.previewTarget = validTargetForStage(state, 1) || rollTarget(record, 1);
    } else if (phase === 'active' && matchingMeal(state)) {
      phase = 'ready';
    } else if (phase === 'offer' || phase === 'active') {
      presentationState.previewTarget = validTargetForStage(state, state.stage) || rollTarget(record, state.stage);
    }
    if (phase === 'blocked') state.stage = 3;
    if (record) record._animalDialogueEyesOpen = phase !== 'intro' || introAttempt >= 3; // Third wake-up preview may open Banubu's eyes without committing that attempt.
    const selected = trees.find(tree => tree?.banubuQuest?.phase === phase
      && (phase === 'intro'
        ? Number(tree?.banubuQuest?.introAttempt || 3) === introAttempt
        : Number(tree?.banubuQuest?.stage) === Number(state.stage)));
    if (selected && phase === 'ready') {
      const meal = matchingMeal(state);
      const previewNextTarget = Number(state.stage) === 1
        ? (state.nextTarget?.questType === 'nineLeafTea' ? JSON.parse(JSON.stringify(state.nextTarget)) : rollTarget(record, 2))
        : null; // Kept only in memory so cancelling the conversation cannot advance or rewrite quest state.
      presentationState.pendingTurnIn = {
        recordId: String(record?.id || ''),
        stage: Number(state.stage),
        mealKey: meal?.key || null,
        prepared: false,
        previewNextTarget,
      };
    }
    return selected ? resolveQuestTokens(selected, record, state) : null;
  }

  function dialogueEyesOpen() {
    const state = ensureQuestState();
    return !!state && (state.status !== 'intro' || Math.max(Number(state.introTalkAttempts) || 0, Number(presentationState.pendingIntroAttempt) || 0) >= 3);
  }

  function unlockRecipe(record = null, options = {}) {
    const state = ensureQuestState();
    if (!state) return { ok: false, message: 'No active save.' };
    const introTarget = validTargetForStage(state, 1)
      || (options.preparedTarget ? JSON.parse(JSON.stringify(options.preparedTarget)) : null)
      || rollTarget(record, 1);
    if (state.status === 'intro' && !introTarget) return { ok: false, message: 'The current fish catalog cannot produce a Three-Fish Pie with three distinct buffs.' };
    CONTENT()?.ensureCookingRecipes?.();
    const unlock = global.CookingSystem?.unlockRecipe?.(CONTENT()?.THREE_FISH_PIE_RECIPE_ID); // Recipe ownership changes only when the final dialogue end node commits this prepared action.
    if (!unlock?.ok) return unlock || { ok: false, message: 'Three-Fish Pie could not be learned.' };
    if (state.status === 'intro') {
      state.status = 'offer';
      state.stage = 1;
      state.target = JSON.parse(JSON.stringify(introTarget));
      state.nextTarget = null;
    }
    syncTaskDescriptor(state);
    persistMemberState();
    debugState.lastAction = 'unlockRecipe';
    return { ok: true, message: 'Three-Fish Pie learned.' };
  }

  function acceptQuest(record, stage, options = {}) {
    const state = ensureQuestState();
    if (!state || state.status !== 'offer' || Number(state.stage) !== Number(stage) || Number(stage) > 2) return { ok: false, message: 'That Banubu request is not currently available.' };
    const target = validTargetForStage(state, stage)
      || (options.preparedTarget ? JSON.parse(JSON.stringify(options.preparedTarget)) : null)
      || rollTarget(record, stage);
    if (!target) return { ok: false, message: Number(stage) === 2 ? 'No feasible Nine Leaf Tea buff pair exists in the current Tea Grinder reaction set.' : 'No feasible three-buff Three-Fish Pie exists in the current fish catalog.' };
    state.target = JSON.parse(JSON.stringify(target)); // Missing legacy targets become persistent only at the same final-node commit that accepts the stage.
    state.status = 'active';
    syncTaskDescriptor(state);
    persistMemberState();
    debugState.lastAction = `accept:${stage}`;
    return { ok: true };
  }

  function grantStageReward(definition) {
    if (!definition?.reward?.id) return { ok: true, reward: null };
    const reward = { ...definition.reward };
    const grant = global.KeyItemSystem?.grant?.(reward, reward);
    return grant?.ok ? { ok: true, reward } : (grant || { ok: false, message: 'Could not grant the quest reward.' });
  }

  function unlockTeaSetup() {
    CONTENT()?.ensureCookingRecipes?.();
    const unlock = global.CookingSystem?.unlockRecipe?.(CONTENT()?.NINE_LEAF_TEA_RECIPE_ID); // Used to prevent a Tea Grinder reward from advancing the quest without its required tea recipe.
    if (!unlock?.ok) return unlock || { ok: false, message: 'Nine Leaf Tea could not be learned.' };
    const station = global.TeaGrinder?.grantStation?.();
    return station?.ok ? { ok: true, station } : (station || { ok: false, message: 'Could not give you Banubu’s Tea Grinder.' });
  }

  function turnInQuest(record, stage, options = {}) {
    const state = ensureQuestState();
    if (!state || state.status !== 'active' || Number(state.stage) !== Number(stage) || Number(stage) > 2) return { ok: false, message: 'That Banubu request is not active.' };
    const meal = matchingMeal(state);
    if (!meal) return { ok: false, message: Number(stage) === 2 ? 'You no longer have the requested Nine Leaf Tea.' : 'You no longer have the requested Three-Fish Pie.' };

    const definition = stageDefinition(record, stage);
    const completedTarget = state.target ? JSON.parse(JSON.stringify(state.target)) : null;
    const preparedNextTarget = Number(stage) === 1
      ? (options.preparedNextTarget
        ? JSON.parse(JSON.stringify(options.preparedNextTarget))
        : (state.nextTarget?.questType === 'nineLeafTea' ? JSON.parse(JSON.stringify(state.nextTarget)) : rollTarget(record, 2)))
      : null; // A completed dialogue may supply the exact transient Quest 2 target whose wording the player just heard.
    if (Number(stage) === 1 && !preparedNextTarget) return { ok: false, message: 'Quest 2 could not find a craftable Tea Blend buff pair.' };

    const rewardResult = grantStageReward(definition);
    if (!rewardResult.ok) return rewardResult;

    let teaSetup = null;
    if (Number(stage) === 1) {
      teaSetup = unlockTeaSetup();
      if (!teaSetup.ok) return teaSetup;
    }

    const consumed = global.CookingSystem?.consumeCookedInventoryItem?.(meal.key, 1);
    if (!consumed?.ok) return consumed || { ok: false, message: 'Could not consume the requested food.' };

    if (Number(stage) === 1) {
      state.status = 'offer';
      state.stage = 2;
      state.target = preparedNextTarget;
      state.nextTarget = null;
    } else {
      state.status = 'blocked'; // Quests 3–5 intentionally stop here until their authored dialogue/design exists.
      state.stage = 3;
      state.target = null;
      state.nextTarget = null;
    }

    syncTaskDescriptor(state);
    persistMemberState();
    debugState.lastAction = `turnIn:${stage}`;
    debugState.lastTurnIn = {
      stage: Number(stage),
      mealKey: meal.key,
      target: completedTarget,
      reward: rewardResult.reward,
      teaGrinder: teaSetup?.station?.itemKey || null,
      nextStatus: state.status,
    };
    const messages = [];
    if (rewardResult.reward) messages.push(`${rewardResult.reward.label || rewardResult.reward.id} obtained.`);
    if (teaSetup?.station) messages.push('Tea Grinder obtained and Nine Leaf Tea learned.');
    if (Number(stage) === 2) messages.push('Color Pools overpass painting unlocked.'); // Quest 2's saved stage-three completion is the reward; no duplicate key item.
    return { ok: true, message: messages.join(' ') || 'Banubu accepted it.' };
  }

  function prepareQuestAction(record, operation, stage = 0) {
    const state = ensureQuestState();
    const op = String(operation || '');
    const numericStage = Number(stage) || 0;
    if (op === 'unlockRecipe') {
      if (!state || state.status !== 'intro') return { ok: false, message: 'Banubu is not ready to begin that request.' };
      const preparedTarget = validTargetForStage(state, 1) || presentationState.previewTarget || rollTarget(record, 1);
      if (!preparedTarget) return { ok: false, message: 'The current fish catalog cannot produce a Three-Fish Pie with three distinct buffs.' };
      presentationState.pendingQuestAction = { recordId: String(record?.id || ''), operation: op, stage: 0, preparedTarget: JSON.parse(JSON.stringify(preparedTarget)) };
    } else if (op === 'accept') {
      if (!state || state.status !== 'offer' || Number(state.stage) !== numericStage || numericStage < 1 || numericStage > 2) return { ok: false, message: 'That Banubu request is not currently available.' };
      const preparedTarget = validTargetForStage(state, numericStage) || presentationState.previewTarget || rollTarget(record, numericStage);
      if (!preparedTarget) return { ok: false, message: numericStage === 2 ? 'No feasible Nine Leaf Tea buff pair exists in the current Tea Grinder reaction set.' : 'No feasible three-buff Three-Fish Pie exists in the current fish catalog.' };
      presentationState.pendingQuestAction = { recordId: String(record?.id || ''), operation: op, stage: numericStage, preparedTarget: JSON.parse(JSON.stringify(preparedTarget)) };
    } else {
      return { ok: false, message: `Unknown Banubu prepared operation: ${op || '(blank)'}` };
    }
    debugState.lastAction = `prepare:${op}:${numericStage}`;
    return { ok: true };
  }

  function commitPreparedQuestAction(record, authoredAction = {}) {
    const pending = presentationState.pendingQuestAction;
    const operation = String(authoredAction?.operation || '');
    const stage = Number(authoredAction?.stage) || 0;
    if (!pending || pending.operation !== operation || Number(pending.stage) !== stage || String(pending.recordId || '') !== String(record?.id || '')) {
      return { ok: false, message: 'Banubu quest action was not prepared.' };
    }
    const result = operation === 'unlockRecipe'
      ? unlockRecipe(record, { preparedTarget: pending.preparedTarget })
      : operation === 'accept'
        ? acceptQuest(record, stage, { preparedTarget: pending.preparedTarget })
        : { ok: false, message: `Unknown Banubu commit operation: ${operation || '(blank)'}` };
    presentationState.pendingQuestAction = null;
    if (!result?.ok) debugState.lastError = result?.message || 'Banubu quest action commit failed.';
    return result;
  }

  function commitIntroAttempt(attempt) {
    const state = ensureQuestState();
    const committed = Math.max(0, Math.min(3, Math.trunc(Number(attempt) || 0)));
    if (!state || committed <= 0) return { ok: false, message: 'Invalid Banubu wake-up attempt.' };
    state.introTalkAttempts = Math.max(Number(state.introTalkAttempts) || 0, committed); // Even attempt 3 may commit after unlockRecipe has atomically moved status from intro to offer.
    persistMemberState();
    debugState.lastAction = `introAttempt:${committed}`;
    return { ok: true };
  }

  function prepareTurnIn(record, stage) {
    const state = ensureQuestState();
    const pending = presentationState.pendingTurnIn;
    if (!state || state.status !== 'active' || Number(state.stage) !== Number(stage) || Number(stage) > 2) {
      return { ok: false, message: 'That Banubu request is not active.' };
    }
    const meal = matchingMeal(state);
    if (!meal) return { ok: false, message: Number(stage) === 2 ? 'You no longer have the requested Nine Leaf Tea.' : 'You no longer have the requested Three-Fish Pie.' };
    if (!pending || Number(pending.stage) !== Number(stage) || String(pending.recordId || '') !== String(record?.id || '')) {
      const previewNextTarget = Number(stage) === 1
        ? (state.nextTarget?.questType === 'nineLeafTea' ? JSON.parse(JSON.stringify(state.nextTarget)) : rollTarget(record, 2))
        : null;
      presentationState.pendingTurnIn = {
        recordId: String(record?.id || ''),
        stage: Number(stage),
        mealKey: meal.key,
        prepared: true,
        previewNextTarget,
      };
    } else {
      pending.mealKey = meal.key;
      pending.prepared = true;
    }
    debugState.lastAction = `prepareTurnIn:${stage}`;
    return { ok: true };
  }

  function commitPreparedTurnIn(record, stage) {
    const pending = presentationState.pendingTurnIn;
    if (!pending?.prepared || Number(pending.stage) !== Number(stage) || String(pending.recordId || '') !== String(record?.id || '')) {
      return { ok: false, message: 'Banubu turn-in was not prepared.' };
    }
    const result = turnInQuest(record, stage, { preparedNextTarget: pending.previewNextTarget || null });
    presentationState.pendingTurnIn = null;
    if (!result?.ok) debugState.lastError = result?.message || 'Banubu turn-in commit failed.';
    return result;
  }

  function actionHandler(action, context = {}) {
    const operation = String(action?.operation || '');
    const stage = Number(action?.stage ?? context?.tree?.banubuQuest?.stage ?? 0);
    const record = context.npc;
    let result = null;
    if (operation === 'unlockRecipe') result = prepareQuestAction(record, operation, stage);
    else if (operation === 'accept') result = prepareQuestAction(record, operation, stage);
    else if (operation === 'prepareTurnIn') result = prepareTurnIn(record, stage);
    else if (operation === 'turnIn') result = prepareTurnIn(record, stage); // Fail-safe migration path: stale authored/local data may prepare, but it can never bypass the final commit node.
    else result = { ok: false, message: `Unknown Banubu quest operation: ${operation || '(blank)'}` };
    if (!result?.ok) debugState.lastError = result?.message || 'Banubu quest action failed.';
    return { ...result, skipNav: !result?.ok };
  }

  function presentationDeltaSeconds(frameContext = {}) {
    const deltaMs = Number(frameContext.deltaMs); // Shared frame delta keeps movement and VFX on the same scheduler cadence.
    return Math.max(1 / 240, Math.min(0.05, Number.isFinite(deltaMs) && deltaMs > 0 ? deltaMs / 1000 : 1 / 60));
  }

  function syncPresentationScheduler() {
    global.RuntimeFrameScheduler?.setEnabled?.(PRESENTATION_SCHEDULER_ID, !!presentationState.sparkleVisual || !!presentationState.actorMove);
  }

  function updatePresentationFrame(frameContext = {}) {
    const dt = presentationDeltaSeconds(frameContext);
    presentationState.sparkleVisual?.update?.(dt, true);
    const move = presentationState.actorMove;
    const root = presentationState.walker?.root;
    if (move && root?.position) {
      move.elapsed += dt;
      const rawT = Math.max(0, Math.min(1, move.elapsed / move.duration));
      const t = rawT * rawT * (3 - 2 * rawT); // Smoothstep makes Banubu ease away from and back toward the key rather than sliding linearly.
      root.position.x = move.fromX + (move.toX - move.fromX) * t;
      root.position.z = move.fromZ + (move.toZ - move.fromZ) * t;
      if (rawT >= 1) presentationState.actorMove = null;
    }
    syncPresentationScheduler();
  }

  function ensurePresentationScheduler() {
    if (presentationState.schedulerRegistered) return true;
    const scheduler = global.RuntimeFrameScheduler; // Used to share the game's single frame cadence with Banubu's transient dialogue VFX and movement.
    if (!scheduler?.register || !scheduler?.setEnabled) return false;
    scheduler.register(PRESENTATION_SCHEDULER_ID, updatePresentationFrame, {
      phase: 'post-game',
      owner: 'BanubuQuestline',
      description: 'Updates Lord Banubu’s temporary Color Pools Key dialogue sparkles and authored movement.',
      enabled: false,
    });
    presentationState.schedulerRegistered = true;
    return true;
  }

  function beginActorMove(walker, cue) {
    if (!walker?.root?.position || !cue || !ensurePresentationScheduler()) return false;
    presentationState.walker = walker;
    if (!presentationState.actorOrigin) {
      presentationState.actorOrigin = {
        x: Number(walker.root.position.x) || 0,
        z: Number(walker.root.position.z) || 0,
      }; // Original station position is restored on cancellation and is the origin for all authored relative movement.
    }
    const origin = presentationState.actorOrigin;
    const fromX = Number(walker.root.position.x) || origin.x;
    const fromZ = Number(walker.root.position.z) || origin.z;
    presentationState.actorMove = {
      fromX,
      fromZ,
      toX: origin.x + (Number(cue.x) || 0),
      toZ: origin.z + (Number(cue.z) || 0),
      duration: Math.max(0.05, Number(cue.duration) || 0.7),
      elapsed: 0,
    };
    syncPresentationScheduler();
    return true;
  }

  function restoreActorPosition(walker = presentationState.walker) {
    if (walker?.root?.position && presentationState.actorOrigin) {
      walker.root.position.x = presentationState.actorOrigin.x;
      walker.root.position.z = presentationState.actorOrigin.z;
    }
    presentationState.actorMove = null;
    presentationState.actorOrigin = null;
  }

  function stopSparkles() {
    try { presentationState.sparkleVisual?.dispose?.(); } catch (_) {}
    presentationState.sparkleVisual = null;
    const anchor = presentationState.sparkleAnchor;
    if (anchor?.parent?.remove) anchor.parent.remove(anchor);
    presentationState.sparkleAnchor = null;
    syncPresentationScheduler();
  }

  function sparkleAnchorFor(walker) {
    const root = walker?.root;
    const Group = global.THREE?.Group;
    if (!root?.parent || !root.position || typeof Group !== 'function') return root || null;
    const anchor = new Group(); // Detached scene sibling keeps the key sparkles at the reveal spot while Banubu eases backward.
    anchor.name = 'banubu_key_sparkle_anchor';
    anchor.userData ||= {};
    if (anchor.position?.set) anchor.position.set(Number(root.position.x) || 0, Number(root.position.y) || 0, Number(root.position.z) || 0);
    else anchor.position = { x: Number(root.position.x) || 0, y: Number(root.position.y) || 0, z: Number(root.position.z) || 0 };
    root.parent.add(anchor);
    presentationState.sparkleAnchor = anchor;
    return anchor;
  }

  function startSparkles(walker, authoredEmitter = null, maxParticles = 48, anchorMode = 'world') {
    if (!walker?.root || !global.AuthoredFurniture?.createEmitterVisual || !ensurePresentationScheduler()) return false;
    if (presentationState.sparkleVisual && presentationState.walker === walker) return true;
    stopSparkles();
    const anchor = anchorMode === 'root' ? walker.root : sparkleAnchorFor(walker); // Legacy string cues default to the fixed reveal spot; editor-authored cues may explicitly attach back to Banubu.
    if (!anchor) return false;
    anchor.userData ||= {};
    const source = authoredEmitter && typeof authoredEmitter === 'object' ? authoredEmitter : SPARKLE_EMITTER_TEMPLATE; // Dialogue Editor may own the complete emitter recipe; the template remains backwards-compatible fallback data.
    const emitter = {
      ...SPARKLE_EMITTER_TEMPLATE,
      ...source,
      position: { ...SPARKLE_EMITTER_TEMPLATE.position, ...(source.position || {}) },
      rotation: { ...SPARKLE_EMITTER_TEMPLATE.rotation, ...(source.rotation || {}) },
    }; // Fresh mutable record protects authored dialogue data from renderer mutation.
    const particleBudget = Math.max(1, Math.min(512, Math.round(Number(maxParticles) || 48))); // Editor-authored budget remains bounded against accidental extreme values.
    const visual = global.AuthoredFurniture.createEmitterVisual(anchor, emitter, particleBudget);
    if (!visual) {
      if (presentationState.sparkleAnchor?.parent?.remove) presentationState.sparkleAnchor.parent.remove(presentationState.sparkleAnchor);
      presentationState.sparkleAnchor = null;
      return false;
    }
    presentationState.walker = walker;
    presentationState.sparkleVisual = visual;
    syncPresentationScheduler();
    return true;
  }

  function clearDialoguePresentation(walker = presentationState.walker) {
    if (walker) {
      delete walker._animalSleepPresentationOverride;
      delete walker._animalHeadPoseOverride;
    }
    restoreActorPosition(walker); // Cancelling at any point puts Banubu exactly back where this conversation found him.
    stopSparkles();
    presentationState.pendingTurnIn = null;
    presentationState.pendingQuestAction = null;
    presentationState.pendingIntroAttempt = null;
    presentationState.previewTarget = null; // Every uncommitted quest preview is discarded when dialogue closes early or normally.
    presentationState.walker = null;
    syncPresentationScheduler();
  }

  function onDialogueNode(node, context = {}) {
    if (String(context?.npc?.id || '') !== String(CONTENT()?.NPC_ID || 'banubu')) return false;
    const walker = context.walker || presentationState.walker; // Used to keep cleanup working even if the final close occurs after the live walker reference is cleared elsewhere.
    if (context.ended) {
      clearDialoguePresentation(walker);
      debugState.lastPresentation = { nodeId: null, ended: true, sparkles: false };
      return true;
    }
    const cue = node?.banubuPresentation;
    if (!cue || !walker) return false;
    presentationState.walker = walker;
    if (cue.body === 'awake') walker._animalSleepPresentationOverride = 'awake';
    else if (cue.body === 'sleep') walker._animalSleepPresentationOverride = 'sleep';
    if (cue.neck === 'max_down') walker._animalHeadPoseOverride = 'max_down';
    else if (cue.neck === 'release') delete walker._animalHeadPoseOverride;
    const sparkleAction = typeof cue.sparkles === 'string' ? cue.sparkles : cue.sparkles?.action; // Accepts legacy string cues and complete Dialogue Editor-authored VFX records.
    const sparkleEmitter = typeof cue.sparkles === 'object' ? cue.sparkles?.emitter : null; // Full particle recipe from the Dialogue Editor when present.
    const sparkleMaxParticles = typeof cue.sparkles === 'object' ? cue.sparkles?.maxParticles : 48; // Authored particle budget is consumed rather than hidden in runtime.
    const sparkleAnchorMode = typeof cue.sparkles === 'object' ? cue.sparkles?.anchor || 'world' : 'world'; // Fixed reveal spot is the current cutscene default; root remains explicitly authorable.
    if (sparkleAction === 'start' && !startSparkles(walker, sparkleEmitter, sparkleMaxParticles, sparkleAnchorMode)) debugState.lastError = 'Banubu sparkle emitter could not be created.';
    else if (sparkleAction === 'stop') stopSparkles();
    if (cue.move) beginActorMove(walker, cue.move);
    let questCommit = null;
    if (cue.commitQuestAction) {
      questCommit = commitPreparedQuestAction(context.npc, cue.commitQuestAction);
      if (!questCommit?.ok) debugState.lastError = questCommit?.message || 'Banubu quest action commit failed.';
    }
    if (Number(cue.commitIntroAttempt) > 0 && (!cue.commitQuestAction || questCommit?.ok)) {
      const introCommit = commitIntroAttempt(Number(cue.commitIntroAttempt));
      if (!introCommit?.ok) debugState.lastError = introCommit?.message || 'Banubu wake-up attempt commit failed.';
    }
    if (Number(cue.commitTurnIn) > 0) {
      const committed = commitPreparedTurnIn(context.npc, Number(cue.commitTurnIn));
      if (!committed?.ok) debugState.lastError = committed?.message || 'Banubu turn-in commit failed.';
    }
    debugState.lastPresentation = {
      nodeId: node.id || null,
      body: cue.body || null,
      neck: cue.neck || null,
      sparkles: !!presentationState.sparkleVisual,
      moving: !!presentationState.actorMove,
      pendingTurnInStage: presentationState.pendingTurnIn?.stage || null,
    };
    return true;
  }

  function diagnosticsText() {
    const state = ensureQuestState();
    const matching = state?.status === 'active' ? matchingMeal(state) : null;
    const target = state?.target;
    return [
      'Banubu quest:',
      `  installed=${installed}`,
      `  status=${state?.status || 'unavailable'} stage=${state?.stage ?? '-'}`,
      `  introTalkAttempts=${state?.introTalkAttempts ?? '-'} dialogueEyesOpen=${dialogueEyesOpen()}`,
      `  questType=${target?.questType || 'none'}`,
      `  requested=${joinedEffectLabels(target)}`,
      `  minimumStrength=${target ? strengthLabel(target.minStacks || 1) + ' (+' + (target.minStacks || 1) + ')' : 'none'}`,
      `  proofFish=${(target?.solutionFishKeys || []).join(', ') || 'none'}`,
      `  proofTeaBlends=${(target?.solutionBlendEffects || []).join(', ') || 'none'}`,
      `  proofTeaTrios=${(target?.solutionReagentTrios || []).map(trio => '[' + trio.join(',') + ']').join(' ') || 'none'}`,
      `  matchingMeal=${matching?.key || 'none'}`,
      `  nextTarget=${state?.nextTarget ? joinedEffectLabels(state.nextTarget) : 'none'}`,
      `  lastAction=${debugState.lastAction || 'none'}`,
      `  presentation=${debugState.lastPresentation?.nodeId || 'none'} sparkles=${!!presentationState.sparkleVisual} moving=${!!presentationState.actorMove} pendingIntro=${presentationState.pendingIntroAttempt || 'none'} pendingAction=${presentationState.pendingQuestAction?.operation || 'none'} pendingTurnIn=${presentationState.pendingTurnIn?.stage || 'none'} bodyOverride=${presentationState.walker?._animalSleepPresentationOverride || 'none'} headOverride=${presentationState.walker?._animalHeadPoseOverride || 'none'}`,
      `  lastError=${debugState.lastError || 'none'}`,
    ].join('\n');
  }

  function init(injectedDeps) {
    runtimeDeps = injectedDeps || runtimeDeps; // Getter closures remain valid when game.js later replaces questProgress during save-load.
    return beginInstallPolling();
  }

  function install() {
    if (installed) return true;
    if (!global.DialogueContent?.registerTreeProvider || !global.DialogueContent?.registerActionHandler || !global.DialogueContent?.registerNodeEnterHandler
      || !global.CookingSystem?.unlockRecipe || !global.KeyItemSystem || !global.TeaGrinder?.allBlendEffects || !CONTENT()) return false;
    CONTENT().ensureCookingRecipes?.();
    global.TeaGrinder.registerItemDefs?.();
    ensurePresentationScheduler(); // Production owns a scheduler; isolated test/editor contexts may omit it until a sparkle is actually requested.
    global.DialogueContent.registerTreeProvider(CONTENT().NPC_ID, selectTree);
    global.DialogueContent.registerActionHandler('banubuQuest', actionHandler);
    global.DialogueContent.registerNodeEnterHandler(CONTENT().NPC_ID, onDialogueNode);
    global.KeyItemSystem.defineMany?.(CONTENT().keyItems || []); // Keeps reserved Banubu key items registered even when a particular quest no longer grants them.
    for (const fallback of CONTENT().stageDefaults || []) if (fallback?.reward?.id) global.KeyItemSystem.define(fallback.reward);
    installed = true;
    return true;
  }

  function beginInstallPolling() {
    if (readiness?.snapshot().status === 'pending') return readiness.checkNow();
    if (!global.SceneReadyPoller?.installWhenReady) return install(); // Headless contexts can inject ready dependencies directly.
    readiness = global.SceneReadyPoller.installWhenReady('banubu-questline', install, {timeoutMs:INSTALL_TIMEOUT_MS,intervalMs:INSTALL_INTERVAL_MS});
    return readiness.snapshot().status === 'ready';
  }

  global.BanubuQuestline = {
    init,
    install,
    selectTree,
    dialogueEyesOpen,
    ensureQuestState,
    peekQuestState,
    stageDefinition,
    allFeasibleTargets: allFeasibleFishTargets,
    allFeasibleFishTargets,
    allFeasibleTeaTargets,
    effectSetForFishKeys,
    matchingPie,
    matchingMeal,
    unlockRecipe,
    acceptQuest,
    turnInQuest,
    menuStatus,
    taskDescriptor,
    onDialogueNode,
    diagnosticsText,
    debugSnapshot: () => ({
      installed,
      startup: readiness?.snapshot() || null,
      ...JSON.parse(JSON.stringify(debugState)),
      presentation: {
        sparklesActive: !!presentationState.sparkleVisual,
        moving: !!presentationState.actorMove,
        pendingIntroAttempt: presentationState.pendingIntroAttempt || null,
        pendingQuestAction: presentationState.pendingQuestAction ? { operation: presentationState.pendingQuestAction.operation, stage: presentationState.pendingQuestAction.stage } : null,
        pendingTurnInStage: presentationState.pendingTurnIn?.stage || null,
        bodyOverride: presentationState.walker?._animalSleepPresentationOverride || null,
        headOverride: presentationState.walker?._animalHeadPoseOverride || null,
      },
      state: JSON.parse(JSON.stringify(ensureQuestState() || null)),
    }),
  };

  if (typeof document !== 'undefined') beginInstallPolling();
})();
