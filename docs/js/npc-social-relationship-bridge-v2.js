(() => {
  'use strict';
  if (window.NpcRapport?.eventDriven) return;

  const DEFAULTS = Object.freeze({ // Used as modular defaults for social rules; authored config can override every value.
    representedMinutesPerDay: 1440,
    drinkAcceptedCooldownMinutes: 30,
    rapportToFavorRate: 0.10,
    rapportMin: 0,
    rapportMax: 100,
    playerOfferRelationshipProbeRadiusTiles: 2,
    danceRapport: Object.freeze({
      basePerSecond: 1,
      perPositiveHeartPerSecond: 1,
      neutralFavor: 0,
      maxPositiveHearts: 10,
    }),
    rapportDeltas: Object.freeze({ drinkAccepted: 4, playerMusicDance: 2, giftLoved: 10, giftLiked: 4, giftNeutral: 1, giftDisliked: -4, giftHated: -10 }),
  });
  const root = window.SCRATCHBONES_CONFIG = window.SCRATCHBONES_CONFIG || {}; // Existing config root used by the rest of the game.
  root.game = root.game || {};
  const authored = root.game.socialRelationships || {}; // User-authored overrides retained across this bridge.
  const config = root.game.socialRelationships = {
    ...DEFAULTS,
    ...authored,
    danceRapport: { ...DEFAULTS.danceRapport, ...(authored.danceRapport || {}) },
    rapportDeltas: { ...DEFAULTS.rapportDeltas, ...(authored.rapportDeltas || {}) },
  };
  const touchedNpcIds = new Set(); // NPCs whose existing relationship records gained social metadata.
  const drinkState = new Map(); // Accepted-sip timestamps and last hidden roll, keyed by NPC id.
  const activeDanceByNpc = new Map(); // Current dance session per NPC; used to accrue player-dance Rapport from elapsed real gameplay seconds without a polling loop.
  let dialoguePatched = false; // One-shot guard for relationship save/load wrappers.
  let giftingPatched = false; // One-shot guard for daily gift wrappers.
  let alcoholPatched = false; // One-shot guard for drink wrappers.
  let plannerPatched = false; // Debug/guard flag for the event-driven planner wrapper.

  const num = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));

  function rawDay() {
    const calendar = window.CalendarSystem; // Scalar raw clock read avoids allocating a diagnostic report per relationship.
    const day = calendar?.getRawDay ? calendar.getRawDay() : calendar?.timeDebugSnapshot?.()?.rawDay;
    return Math.max(0, Math.floor(num(day, window.calendar?.day || 0)));
  }
  function time01() {
    const calendar = window.CalendarSystem; // Read the current fraction without formatting or UI work.
    const fraction = calendar?.getRawTime01 ? calendar.getRawTime01() : calendar?.timeDebugSnapshot?.()?.time01;
    return clamp(num(fraction, window.time01 || 0), 0, 0.999999);
  }
  function clockHour() { return num(window.CalendarSystem?.getHour?.(), NaN); }
  function socialDay() {
    const calendar = window.CalendarSystem; // Use the same civil-midnight authority as the full diagnostic snapshot.
    const civilDay = Number(calendar?.getRawDay && calendar?.civilDayForRawDay
      ? (calendar.isInitialized?.() === false ? null : calendar.civilDayForRawDay())
      : calendar?.timeDebugSnapshot?.()?.civilDay); // Player-facing day already corrected for the 00:00→05:59 interval by MapLayoutSystem's calendar bridge.
    if (Number.isFinite(civilDay)) return Math.max(0, Math.floor(civilDay));
    const day = rawDay();
    const hour = clockHour();
    const rolloverHour = num(window.CalendarSystem?.constants?.DAY_ROLLOVER_HOUR, 6); // Fallback wrapped-clock boundary used when the civil snapshot bridge is unavailable.
    const fullDay = !!window.CalendarSystem?.constants?.FULL_DAY_CYCLE; // Distinguishes the 24-hour wrapped clock from the older daytime-only clock.
    return fullDay && Number.isFinite(hour) && hour >= 0 && hour < rolloverHour ? day + 1 : day;
  }
  function absoluteGameMinute() {
    const minutes = Math.max(1, num(config.representedMinutesPerDay, DEFAULTS.representedMinutesPerDay));
    return rawDay() * minutes + time01() * minutes;
  }
  // Romance (js/romance-system.js) is a date-only sibling of Rapport: same
  // midnight settlement into Favor, but its own range (-100..high cap) and a
  // heavier conversion weight, all authored in config/romance-config.js.
  function romanceConfig() { return window.SCRATCHBONES_CONFIG?.game?.romance || {}; }
  function romanceMin() { return num(romanceConfig().romanceMin, -100); }
  function romanceMax() { return num(romanceConfig().romanceMax, 400); }
  function romanceFavorRate() { return Math.max(0, num(config.rapportToFavorRate, DEFAULTS.rapportToFavorRate)) * Math.max(0, num(romanceConfig().romanceConversionMultiplier, 5)); }
  function rawRelationship(npcId) {
    const id = String(npcId || '');
    return id ? (window.DialogueContent?.getNpcDlgState?.(id) || window.DialogueContent?.npcDlgState?.get?.(id) || null) : null;
  }
  function settle(npcId, state = rawRelationship(npcId)) {
    if (!state) return 0;
    const today = socialDay();
    const stateDay = Number.isFinite(Number(state.rapportDay)) ? Math.floor(Number(state.rapportDay)) : today;
    if (stateDay >= today) { state.rapportDay = today; return 0; }
    const oldRapport = clamp(num(state.rapport, 0), num(config.rapportMin, 0), num(config.rapportMax, 100));
    const rapportFavor = Math.round(oldRapport * Math.max(0, num(config.rapportToFavorRate, DEFAULTS.rapportToFavorRate)));
    const oldRomance = window.FarmAccess?.canRomance?.() === false ? 0 : clamp(num(state.romance, 0), romanceMin(), romanceMax());
    const romanceFavor = Math.round(oldRomance * romanceFavorRate()); // Negative Romance settles into lost Favor.
    const favorGain = rapportFavor + romanceFavor;
    state.rapport = 0;
    state.romance = 0;
    state.rapportDay = today;
    if (rapportFavor) {
      appendMemory(state, { type: 'rapport_rollover', day: today, amount: rapportFavor, sourceRapport: oldRapport });
      window.__farmLog?.(`Bonding with ${npcId} became ${rapportFavor} permanent favor at midnight.`);
    }
    if (romanceFavor) {
      appendMemory(state, { type: 'romance_rollover', day: today, amount: romanceFavor, sourceRomance: oldRomance });
      window.__farmLog?.(`Romance with ${npcId} became ${romanceFavor} permanent favor at midnight.`);
    }
    if (favorGain) {
      if (typeof window.DialogueContent?.adjustNpcFavor === 'function') {
        window.DialogueContent.adjustNpcFavor(npcId, favorGain, 'rapport_romance_rollover'); // Real runtime: faction standing and personal Favor update together.
      } else {
        state.favor = num(state.favor, 0) + favorGain; // Older isolated contexts without DialogueContent's mutation entry point still settle Rapport.
        if (favorGain > 0) window.WorldPopupText?.queueSocialGain?.('favor', favorGain, npcId);
      }
    }
    return favorGain;
  }
  function relationship(npcId) {
    const id = String(npcId || '');
    const state = rawRelationship(id);
    if (!state) return null;
    touchedNpcIds.add(id);
    if (!Number.isFinite(Number(state.rapport))) state.rapport = 0;
    if (!Number.isFinite(Number(state.romance))) state.romance = 0;
    if (!Number.isFinite(Number(state.rapportDay))) state.rapportDay = socialDay();
    if (!Number.isFinite(Number(state.lastGiftDay))) state.lastGiftDay = -1;
    settle(id, state);
    return state;
  }
  function get(npcId) {
    const state = relationship(npcId);
    return state ? clamp(num(state.rapport, 0), num(config.rapportMin, 0), num(config.rapportMax, 100)) : 0;
  }
  function appendMemory(state, entry) {
    if (!Array.isArray(state.memory)) return;
    state.memory.push(entry);
    if (state.memory.length > 50) state.memory.splice(0,state.memory.length-50);
  }
  function adjust(npcId, amount, reason = 'social') {
    const state = relationship(npcId);
    if (!state) return 0;
    const before = get(npcId);
    const after = clamp(before + num(amount, 0), num(config.rapportMin, 0), num(config.rapportMax, 100));
    state.rapport = after;
    state.rapportDay = socialDay();
    if (after !== before) appendMemory(state, { type: 'rapport', day: socialDay(), amount: after - before, reason: String(reason || 'social') });
    if (after > before) window.WorldPopupText?.queueSocialGain?.('rapport', after - before, npcId);
    return after - before;
  }
  function getRomance(npcId) {
    if (window.FarmAccess?.canRomance?.() === false) return 0;
    const state = relationship(npcId);
    return state ? clamp(num(state.romance, 0), romanceMin(), romanceMax()) : 0;
  }
  function adjustRomance(npcId, amount, reason = 'date') {
    if (window.FarmAccess?.canRomance?.() === false) return 0; // Visitors retain normal Rapport, never Romance.
    const state = relationship(npcId);
    if (!state) return 0;
    const before = getRomance(npcId);
    const after = clamp(before + num(amount, 0), romanceMin(), romanceMax());
    state.romance = after;
    state.rapportDay = socialDay();
    if (after !== before) appendMemory(state, { type: 'romance', day: socialDay(), amount: after - before, reason: String(reason || 'date') });
    if (after > before) window.WorldPopupText?.queueSocialGain?.('romance', after - before, npcId);
    return after - before;
  }
  function canGiftToday(npcId) {
    const state = relationship(npcId);
    return !!state && Math.floor(num(state.lastGiftDay, -1)) !== socialDay();
  }
  function markGiftedToday(npcId) {
    const state = relationship(npcId);
    if (!state) return false;
    state.lastGiftDay = socialDay();
    return true;
  }
  function flushRollover() { for (const id of touchedNpcIds) settle(id); }

  function patchDialogue() {
    const dialogue = window.DialogueContent;
    if (dialoguePatched || !dialogue?.npcRelationshipsSnapshot || !dialogue?.loadNpcRelationships) return false;
    dialoguePatched = true;
    const originalGetState = typeof dialogue.getNpcDlgState === 'function' ? dialogue.getNpcDlgState.bind(dialogue) : null; // Existing relationship getter becomes the event boundary for midnight settlement.
    if (originalGetState) {
      dialogue.getNpcDlgState = function getNpcDlgStateWithRapportRollover(npcId, ...args) {
        const state = originalGetState(npcId, ...args);
        const id = String(npcId || '');
        if (id && state) {
          touchedNpcIds.add(id);
          if (!Number.isFinite(Number(state.rapport))) state.rapport = 0;
          if (!Number.isFinite(Number(state.romance))) state.romance = 0;
          if (!Number.isFinite(Number(state.rapportDay))) state.rapportDay = socialDay();
          if (!Number.isFinite(Number(state.lastGiftDay))) state.lastGiftDay = -1;
          settle(id, state);
        }
        return state;
      };
    }
    const originalSnapshot = dialogue.npcRelationshipsSnapshot.bind(dialogue); // Legacy relationship serializer remains authoritative.
    dialogue.npcRelationshipsSnapshot = function (...args) {
      flushRollover();
      const snapshot = originalSnapshot(...args) || {};
      for (const id of new Set([...Object.keys(snapshot), ...touchedNpcIds])) {
        if (id === '__factions') continue; // Saved group standings never become Rapport-bearing NPCs.
        const state = relationship(id);
        if (!state) continue;
        snapshot[id] = snapshot[id] || {};
        snapshot[id].rapport = get(id);
        snapshot[id].romance = getRomance(id);
        snapshot[id].rapportDay = Math.floor(num(state.rapportDay, socialDay()));
        snapshot[id].lastGiftDay = Math.floor(num(state.lastGiftDay, -1));
      }
      return snapshot;
    };
    const originalLoad = dialogue.loadNpcRelationships.bind(dialogue); // Legacy loader runs first so all existing fields stay intact.
    dialogue.loadNpcRelationships = function (playerData, ...args) {
      const result = originalLoad(playerData, ...args);
      for (const [id, saved] of Object.entries(playerData?.npcRelationships || {})) {
        if (id === '__factions') continue; // Only real NPC records roll over overnight.
        const state = rawRelationship(id);
        if (!state) continue;
        touchedNpcIds.add(id);
        state.rapport = clamp(num(saved?.rapport, 0), num(config.rapportMin, 0), num(config.rapportMax, 100));
        state.romance = window.FarmAccess?.canRomance?.() === false ? 0 : clamp(num(saved?.romance, 0), romanceMin(), romanceMax());
        state.rapportDay = Number.isFinite(Number(saved?.rapportDay)) ? Math.floor(Number(saved.rapportDay)) : socialDay();
        state.lastGiftDay = Number.isFinite(Number(saved?.lastGiftDay)) ? Math.floor(Number(saved.lastGiftDay)) : -1;
        settle(id, state);
      }
      return result;
    };
    return true;
  }

  function patchGifting() {
    const gifting = window.NpcGifting;
    if (giftingPatched || !gifting?.getNpcGiftOfferAction || !gifting?.offerGift) return false;
    giftingPatched = true;
    const getAction = gifting.getNpcGiftOfferAction.bind(gifting); // Existing gift eligibility remains authoritative before the daily gate.
    gifting.getNpcGiftOfferAction = (walker, ...args) => {
      const id = String(gifting.relationshipId?.(walker) || walker?.rec?.id || '');
      const trophyExchange = gifting.isTribalTrophyExchange?.(walker) === true; // Currency exchanges are separate from one regular gift per day.
      return id && id !== 'boney_shinjimi' && !trophyExchange && !canGiftToday(id) ? null : getAction(walker, ...args);
    };
    const offerGift = gifting.offerGift.bind(gifting); // Existing gift code remains authoritative for its authored permanent Favor delta and reaction.
    gifting.offerGift = function (walker, ...args) {
      const id = String(gifting.relationshipId?.(walker) || walker?.rec?.id || '');
      const trophyExchange = gifting.isTribalTrophyExchange?.(walker) === true; // Validate again at execution, independently of the action button.
      if (!id || (id !== 'boney_shinjimi' && !trophyExchange && !canGiftToday(id))) { window.__farmLog?.(`${walker?.rec?.name || 'They'} already received a gift today.`); return false; }
      const result = offerGift(walker, ...args);
      if (result && id !== 'boney_shinjimi' && !trophyExchange) {
        markGiftedToday(id);
        touchedNpcIds.add(id);
      }
      return result;
    };
    return true;
  }

  function contextualStimulus(walker) {
    const x = num(walker?.root?.position?.x, num(walker?.x, 0));
    const z = num(walker?.root?.position?.z, num(walker?.z, 0));
    const candidates = [];
    for (const stimulus of window.NpcSocialStimuli?.getActive?.(walker?.area) || []) {
      if (!['music', 'dance'].includes(stimulus?.type) || (stimulus.sourceNpcId && stimulus.sourceNpcId === walker?.rec?.id)) continue;
      const radius = Math.max(0.01, num(stimulus.radius, 8));
      const distance = Math.hypot(x - num(stimulus.x, x), z - num(stimulus.z, z));
      if (distance > radius) continue;
      const proximity = clamp(1 - distance / radius, 0, 1);
      candidates.push({ stimulus, distance, proximity, score: num(stimulus.strength, 0.6) * proximity });
    }
    candidates.sort((a, b) => b.score - a.score);
    if (candidates.length) return candidates[0];
    return { stimulus: { id: `rapport-liquor-context:${walker?.rec?.id || 'npc'}`, type: 'neutral', sourceIsPlayer: false, strength: 0, radius: 1, x, z }, distance: 0, proximity: 1, score: 0 };
  }
  function gameplayRandom() {
    const value = Number(window.GameRandom?.random?.());
    return Number.isFinite(value) ? clamp(value, 0, 0.999999999) : Math.random();
  }
  function sharedInhibitionRoll(walker) {
    const evaluator = window.NpcSocialInhibition;
    const rec = walker?.rec;
    if (!evaluator?.evaluate || !rec) return { accepted: true, draw: 100, effective: 1, modifiers: [], blockedReason: null };
    const context = contextualStimulus(walker);
    const attemptId = `rapport-liquor:${rec.id || 'npc'}:${Math.floor(absoluteGameMinute())}`;
    const result = evaluator.evaluate(rec, walker, { ...context, stimulus: { ...context.stimulus, id: attemptId } }, walker?.currentScheduleTarget || null);
    const probeStimulus = { ...context.stimulus, id: `${attemptId}:relationship`, type: 'dance', sourceIsPlayer: true, strength: 0, radius: Math.max(1, num(config.playerOfferRelationshipProbeRadiusTiles, DEFAULTS.playerOfferRelationshipProbeRadiusTiles)) };
    const probe = evaluator.evaluate(rec, walker, { stimulus: probeStimulus, distance: 0, proximity: 1 }, walker?.currentScheduleTarget || null);
    const relationshipModifier = (probe?.modifiers || []).find(mod => mod?.key === 'player-dance-invitation');
    const baseHasRelationship = (result?.modifiers || []).some(mod => mod?.key === 'player-dance-invitation');
    const effective = clamp(num(result?.effectiveInhibition, 99) + (baseHasRelationship ? 0 : num(relationshipModifier?.amount, 0)), 1, 99);
    const draw = Math.floor(gameplayRandom() * 100) + 1;
    return { accepted: !result?.blocked && draw >= effective, draw, effective, modifiers: result?.modifiers || [], blockedReason: result?.blocked ? 'blocked' : null };
  }
  function drinkRecord(id) {
    if (!drinkState.has(id)) drinkState.set(id, { lastAcceptedSwigMinute: null, lastCheck: null });
    return drinkState.get(id);
  }
  function drinkCooldownRemaining(npcId) {
    const record = drinkState.get(String(npcId || '')); // Used to distinguish a never-accepted/refused offer from a real accepted-sip timestamp.
    if (!record || record.lastAcceptedSwigMinute == null) return 0;
    const last = Number(record.lastAcceptedSwigMinute);
    if (!Number.isFinite(last)) return 0;
    return Math.max(0, Math.max(0, num(config.drinkAcceptedCooldownMinutes, DEFAULTS.drinkAcceptedCooldownMinutes)) - Math.max(0, absoluteGameMinute() - last));
  }
  function bottleSignature(bridge) {
    try { return JSON.stringify([bridge?.serializeBottleSwigs?.() || null, bridge?.virtualSwigSerial?.() || 0]); } catch (_) { return ''; }
  }
  function refuseDrink(walker, reason) {
    const text = reason === 'cooldown' ? `${walker?.rec?.name || 'They'} has had enough for the moment.` : `${walker?.rec?.name || 'They'} declines the drink.`;
    if (window.AmbientDialogue?.showAlcoholOfferResponse) window.AmbientDialogue.showAlcoholOfferResponse(walker, { text, line: text, accepted: false, reason });
    else window.__farmLog?.(text);
  }
  function patchAlcohol() {
    const bridge = window.HobunjiDrunkGameplayBridge;
    if (alcoholPatched || !bridge?.getNpcSwigOfferAction || !bridge?.offerNpcSwig) return false;
    alcoholPatched = true;
    // Keep the legacy offer action visible. The 30-minute rule governs whether
    // an NPC can accept another sip, not whether the player is allowed to offer.
    const offer = bridge.offerNpcSwig.bind(bridge); // Existing alcohol flow still consumes the sip and applies drunkenness.
    bridge.offerNpcSwig = function (walker, ...args) {
      if (window.NpcInteractionPolicy?.isSleeping?.(walker)) return false; // Reject stale actions before dialogue or rapport rolls.
      const id = String(walker?.rec?.id || '');
      if (!id) return false;
      if (drinkCooldownRemaining(id) > 0) { refuseDrink(walker, 'cooldown'); return false; }
      const roll = sharedInhibitionRoll(walker);
      drinkRecord(id).lastCheck = { ...roll, gameMinute: absoluteGameMinute() };
      if (!roll.accepted) { refuseDrink(walker, 'inhibition'); return false; }
      const before = bottleSignature(bridge);
      const result = offer(walker, ...args);
      if (before !== bottleSignature(bridge)) {
        drinkRecord(id).lastAcceptedSwigMinute = absoluteGameMinute();
        adjust(id, num(config.rapportDeltas?.drinkAccepted, DEFAULTS.rapportDeltas.drinkAccepted), 'drink_accepted');
        window.HobunjiActivityEvents?.emit('drink_accepted', { npcId: id });
      }
      return result;
    };
    if (bridge.serializeNpcAlcoholState && bridge.restoreNpcAlcoholState) {
      const serialize = bridge.serializeNpcAlcoholState.bind(bridge);
      bridge.serializeNpcAlcoholState = function (...args) {
        const snapshot = serialize(...args) || {};
        snapshot.__socialSipCooldowns = Object.fromEntries([...drinkState].map(([id, record]) => [id, { lastAcceptedSwigMinute: Number.isFinite(Number(record.lastAcceptedSwigMinute)) ? Number(record.lastAcceptedSwigMinute) : null }]));
        return snapshot;
      };
      const restore = bridge.restoreNpcAlcoholState.bind(bridge);
      bridge.restoreNpcAlcoholState = function (snapshot, ...args) {
        const cooldowns = snapshot?.__socialSipCooldowns || {};
        const base = snapshot && typeof snapshot === 'object' ? { ...snapshot } : snapshot; // Extension is stripped so the legacy restorer never mistakes it for an NPC id.
        if (base && typeof base === 'object') delete base.__socialSipCooldowns;
        const result = restore(base, ...args);
        drinkState.clear();
        for (const [id, saved] of Object.entries(cooldowns)) drinkState.set(id, { lastAcceptedSwigMinute: Number.isFinite(Number(saved?.lastAcceptedSwigMinute)) ? Number(saved.lastAcceptedSwigMinute) : null, lastCheck: null });
        return result;
      };
    }
    return true;
  }

  function realNowMs() {
    const monotonicMs = Number(window.performance?.now?.()); // Used to measure continuous dance duration independently of frame rate and in-game clock speed.
    return Number.isFinite(monotonicMs) ? monotonicMs : Date.now();
  }
  function completedPositiveHearts(npcId) {
    const danceConfig = config.danceRapport || DEFAULTS.danceRapport; // Used to convert the NPC's permanent Favor heart level into the dance Rapport rate bonus.
    const neutralFavor = num(danceConfig.neutralFavor, DEFAULTS.danceRapport.neutralFavor);
    const maxPositiveHearts = Math.max(0, Math.floor(num(danceConfig.maxPositiveHearts, DEFAULTS.danceRapport.maxPositiveHearts)));
    const favor = num(relationship(npcId)?.favor, neutralFavor);
    return Math.floor(clamp(favor - neutralFavor, 0, maxPositiveHearts));
  }
  function danceRapportPerSecond(npcId) {
    const danceConfig = config.danceRapport || DEFAULTS.danceRapport; // Used to calculate the live Rapport-per-second value for an accepted player dance.
    const basePerSecond = Math.max(0, num(danceConfig.basePerSecond, DEFAULTS.danceRapport.basePerSecond));
    const perHeart = Math.max(0, num(danceConfig.perPositiveHeartPerSecond, DEFAULTS.danceRapport.perPositiveHeartPerSecond));
    return basePerSecond + completedPositiveHearts(npcId) * perHeart;
  }
  function accruePlayerDanceRapport(npcId, session, nowMs = realNowMs()) {
    if (!session?.playerDance) return 0;
    const deltaMs = nowMs - num(session.lastMs, nowMs);
    // Planner ticks normally arrive at 160 ms. A long gap is not evidence
    // of dancing (suspended tab, paused game, unloaded area, etc.).
    const elapsedMs = deltaMs >= 0 && deltaMs <= 1250 ? deltaMs + Math.max(0, num(session.remainderMs, 0)) : 0;
    const wholeSeconds = Math.floor(elapsedMs / 1000);
    session.lastMs = nowMs;
    session.remainderMs = elapsedMs - wholeSeconds * 1000;
    if (!wholeSeconds) {
      session.rapportPerSecond = danceRapportPerSecond(npcId);
      return 0;
    }
    const rate = Math.max(0, num(session.rapportPerSecond, danceRapportPerSecond(npcId)));
    const gained = adjust(npcId, wholeSeconds * rate, 'dance_with_player');
    session.totalAwarded = num(session.totalAwarded, 0) + gained;
    session.rapportPerSecond = danceRapportPerSecond(npcId);
    return gained;
  }

  function activeStimulus(stimulusId) {
    return (window.NpcSocialStimuli?.getActive?.() || []).find(stimulus => String(stimulus?.id || '') === String(stimulusId || '')) || null;
  }
  const musicAwards = new Map(); // At most one music award per NPC and live stimulus, even if interrupted.
  function handleDanceTarget(rec, target, extra) {
    const id = String(rec?.id || '');
    if (!id) return;
    const nowMs = realNowMs();
    const previous = activeDanceByNpc.get(id) || null;
    const dance = target?.socialDance;
    const stimulusId = String(dance?.stimulusId || '');
    const stimulus = stimulusId && activeStimulus(stimulusId);
    const walker = extra?.hasExistingWalker && (window.NpcActivityPlanner?.walkerFor?.(id) || (window._npcWalkers || []).find(w => w.rec?.id === id));
    const area = window.NpcActivityPlanner?.currentArea?.() ?? stimulus?.area ?? walker?.area;
    const arrived = !!walker && !!stimulus && walker.area === area && (!stimulus.area || stimulus.area === area)
      && walker.currentScheduleTarget?.socialDance?.stimulusId === stimulusId
      && Number.isFinite(target.c) && Number.isFinite(target.r)
      && Math.hypot(walker.root.position.x-target.c-.5, walker.root.position.z-target.r-.5) <= .35
      && !walker._bedLieActive && walker.root.visible !== false && walker.pause !== Infinity
      && !window.CharacterActionLocks?.isLocked?.('npc:'+id,'pose')
      && !window.NpcConversations?.isBusy?.(walker)
      && !window.HobunjiDrunkGameplayBridge?.isNpcBlackedOut?.(id)
      && !window.AuthoredCutsceneRuntime?.isActive?.()
      && !window.document?.hidden;
    if (!arrived) { activeDanceByNpc.delete(id); return; }
    const occurrence = stimulusId+':'+(stimulus.generation??0);
    if (previous?.occurrence === occurrence) {
      accruePlayerDanceRapport(id, previous, nowMs);
      return;
    }
    if (dance.sourceIsPlayer && stimulus.type === 'dance') {
      activeDanceByNpc.set(id, {
        stimulusId, occurrence, sourceIsPlayer:true, type:'dance', playerDance:true, lastMs:nowMs,
        remainderMs:0, rapportPerSecond:danceRapportPerSecond(id), totalAwarded:0,
      });
      window.HobunjiActivityEvents?.emit('dance_together', { npcId:id });
      return;
    }
    activeDanceByNpc.set(id, {stimulusId, occurrence, sourceIsPlayer:!!dance.sourceIsPlayer, type:stimulus.type});
    if (dance.sourceIsPlayer && stimulus.type === 'music' && musicAwards.get(id) !== occurrence) {
      musicAwards.set(id,occurrence);
      adjust(id, num(config.rapportDeltas?.playerMusicDance, DEFAULTS.rapportDeltas.playerMusicDance), 'player_music_dance');
    }
  }
  function patchPlanner(api) {
    if (!api?.resolveNpcTarget || api.__npcRapportEventDrivenWrapped) return false;
    const resolve = api.resolveNpcTarget.bind(api); // Captures the inhibition-aware resolver; Rapport observes its accepted target instead of re-evaluating willingness.
    api.resolveNpcTarget = function (rec, extra = {}) {
      const target = resolve(rec, extra);
      handleDanceTarget(rec, target, extra);
      return target;
    };
    api.__npcRapportEventDrivenWrapped = true;
    plannerPatched = true;
    return true;
  }
  function chainPlanner() {
    if (patchPlanner(window.NpcActivityPlanner)) return;
    const descriptor = Object.getOwnPropertyDescriptor(window, 'NpcActivityPlanner'); // Chained after the inhibition runtime's lazy setter without any polling.
    if (descriptor && !descriptor.configurable) return;
    if (descriptor?.set || descriptor?.get) {
      Object.defineProperty(window, 'NpcActivityPlanner', {
        configurable: true,
        enumerable: descriptor.enumerable !== false,
        get() { return descriptor.get ? descriptor.get.call(window) : undefined; },
        set(value) {
          descriptor.set?.call(window, value);
          patchPlanner(descriptor.get ? descriptor.get.call(window) : value);
        },
      });
      return;
    }
    let value = descriptor?.value;
    Object.defineProperty(window, 'NpcActivityPlanner', { configurable: true, enumerable: descriptor?.enumerable !== false, get() { return value; }, set(next) { value = next; patchPlanner(next); } });
  }

  function getDebug() {
    flushRollover();
    return {
      installed: true, eventDriven: true, polling: false, plannerHookInstalled: plannerPatched,
      config: JSON.parse(JSON.stringify(config)), rawGameDay: rawDay(), gameDay: socialDay(), clockHour: clockHour(), absoluteGameMinute: absoluteGameMinute(),
      rapport: Object.fromEntries([...touchedNpcIds].map(id => [id, get(id)])),
      romance: Object.fromEntries([...touchedNpcIds].map(id => [id, getRomance(id)]).filter(([, value]) => value)),
      giftDays: Object.fromEntries([...touchedNpcIds].map(id => [id, relationship(id)?.lastGiftDay ?? -1])),
      drink: Object.fromEntries([...drinkState].map(([id, record]) => [id, { ...record, cooldownRemaining: drinkCooldownRemaining(id) }])),
      activeDanceStimulusByNpc: Object.fromEntries([...activeDanceByNpc].map(([id, session]) => [id, session?.stimulusId || null])),
      danceRapportByNpc: Object.fromEntries([...activeDanceByNpc]
        .filter(([, session]) => session?.playerDance)
        .map(([id, session]) => [id, {
          stimulusId: session.stimulusId,
          completedPositiveHearts: completedPositiveHearts(id),
          rapportPerSecond: session.rapportPerSecond,
          pendingMilliseconds: session.remainderMs,
          totalAwarded: session.totalAwarded,
        }])),
    };
  }

  window.NpcRapport = Object.freeze({ installed: true, eventDriven: true, config, rawGameDay: rawDay, currentGameDay: socialDay, absoluteGameMinute, get, adjust, getRomance, adjustRomance, romanceFavorRate, danceRapportPerSecond, canGiftToday, markGiftedToday, drinkCooldownRemaining, flushRollover, getDebug });
  window.__npcRapportDebug = getDebug;
  patchDialogue();
  patchGifting();
  patchAlcohol();
  chainPlanner();
})();
