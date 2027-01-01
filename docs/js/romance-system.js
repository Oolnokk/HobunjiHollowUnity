// Open-ended dating, proposal, wedding and spouse routines.
//
//   Dates      Ask a romanceable NPC out (hold Action 1 on them → wheel, see
//              js/npc-command-wheel.js). While the date lasts (an in-game
//              hour limit from config/romance-config.js) they Follow or Wait
//              on command until Dismissed or the time runs out.
//   Romance    A date-only relationship pool like Rapport: high cap, a -100
//              floor, settles into Favor at midnight at 5x Rapport's weight
//              (NpcRapport.getRomance/adjustRomance own storage + settlement).
//              Each NPC likes a different set of activities (announced on
//              window.HobunjiActivityEvents) and only loses Romance from a
//              short, explicit list (config `losses`).
//   Marriage   Propose to a date with enough hearts/dates, meet at the Life
//              Temple, Father Hunundi marries you, and your spouse moves into
//              the farmhouse: sleeps in your bed, sits in your chairs, potters
//              around the farm, and spends some afternoons back in town.
//
// Children/pregnancy live in js/romance-family.js, which builds on the
// spouse state here. Everything is saved per character per world via
// game.js's saveMemberWorldData (member.romanceState).
(() => {
  'use strict';
  if (window.RomanceSystem) return;

  const cfg = () => window.SCRATCHBONES_CONFIG?.game?.romance || {};
  const num = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
  const TICK_MS = 250; // Genuinely low-frequency bookkeeping (follow catch-up, area hops, timers); see runtime-frame-scheduler.md.
  const KISS_BUFF_HOURS = 24; // A kiss refreshes, never stacks, a full day of the Beloved blessing.
  const KISS_STAMINA_REGEN_MULTIPLIER = 1.10; // Small passive benefit while the 24-hour Beloved status is active.

  // Activity → like-id rules. `targeted` likes are aimed at the date
  // themselves (a drink, a dance together), so they skip the proximity check.
  const LIKE_RULES = {
    fish_caught: { match: e => e.type === 'fish_caught' },
    drink_offered: { match: (e, date) => e.type === 'drink_accepted' && e.npcId === date.npcId, targeted: true },
    dancing: { match: (e, date) => e.type === 'dance' || (e.type === 'dance_together' && e.npcId === date.npcId), targeted: e => e.type === 'dance_together' },
    kill_non_barbarian: { match: e => e.type === 'creature_killed' && !e.isBarbarian },
    bandit_or_predator_killed: { match: e => e.type === 'creature_killed' && (e.isBandit || e.isPredator) },
    bandit_killed: { match: e => e.type === 'creature_killed' && e.isBandit },
    crop_harvested: { match: e => e.type === 'crop_harvested' },
    farm_animal_petted: { match: e => e.type === 'animal_petted' && e.farm },
    animal_petted: { match: e => e.type === 'animal_petted' },
    farm_animal_harvested: { match: e => e.type === 'livestock_harvested' },
    herb_picked: { match: e => e.type === 'herb_picked' },
    meal_cooked: { match: e => e.type === 'meal_cooked' },
    tree_felled: { match: e => e.type === 'tree_felled' },
    rock_broken: { match: e => e.type === 'rock_broken' },
    chest_opened: { match: e => e.type === 'chest_opened' },
    buried_chest_opened: { match: e => e.type === 'chest_opened' && e.buried },
    ore_mined: { match: e => e.type === 'ore_mined' },
    potion_brewed: { match: e => e.type === 'potion_brewed' },
    kurraya_played: { match: e => e.type === 'kurraya_played' },
    nest_stolen: { match: e => e.type === 'nest_stolen' },
  };
  const LOSS_RULES = {
    barbarian_killed: e => e.type === 'creature_killed' && e.isBarbarian && !e.selfDefense, // Defending yourself from hostile barbarians is no loss.
    nest_stolen: e => e.type === 'nest_stolen',
  };

  let deps = null;
  let state = defaultState();
  let tickTimer = 0;
  let kissBuffHudRegistered = false; // Ensures the shared effect bar has one persistent romance provider.
  let kissBuffStatsRegistered = false; // Ensures ResourceSystem receives only one player-only multiplier.
  let activeScript = null; // Current synthetic conversation (see converse()).
  const debug = { lastLike: null, lastLoss: null, lastDateEnd: null, lastWedding: null };

  function defaultState() {
    return {
      version: 1,
      date: null, // { npcId, mode: 'follow'|'wait', startHour, endHour, waitSpot, likeCounts, likeLastHour, romanceGained, startedRawDay }
      dateCounts: {}, // npcId → completed dates
      lastDateRawDay: {}, // npcId → raw day of the most recent date
      lastDatedNpcId: null, // Last person the player actually started a date with; persists independently of the active date.
      engagement: null, // { npcId, proposedRawDay, weddingFromRawDay }
      spouse: null, // { npcId, marriedRawDay, marriedHourStamp, perfume? }; a gifted perfume remains worn until replaced.
      kissBuff: null, // { npcId, startedAtHour, expiresAtHour }; serialized with this member's romance state.
      outing: null, // Accepted, timed spouse trips live with the marriage rather than transient dating state.
      family: null, // owned by js/romance-family.js
    };
  }

  // ── Time ──────────────────────────────────────────────────────────────
  function rawDay() {
    const calendar = window.CalendarSystem; // Live scalar read for every kiss/stat/family age query; old preview stubs still work.
    const day = calendar?.getRawDay ? calendar.getRawDay() : calendar?.timeDebugSnapshot?.()?.rawDay;
    return Math.max(0, Math.floor(num(day, 0)));
  }
  function hourOfDay() { return num(window.CalendarSystem?.getHour?.(), 12); }
  function clockHour() { return ((hourOfDay() % 24) + 24) % 24; }
  // Continuous in-game hours since day 0, robust to the represented clock
  // not spanning a full 24h (a skipped night just reads as elapsed time).
  function hourStamp() { return rawDay() * 24 + hourOfDay(); }
  function outingHourStamp() {
    const absolute = Number(window.CalendarSystem?.getAbsoluteGameHour?.()); // The official monotonic clock remains stable when civil time wraps at midnight.
    if (Number.isFinite(absolute)) return absolute;
    const hour = clockHour(); // Headless tests and pre-init fallbacks still model the game's 06:00 raw-day rollover.
    return rawDay() * 24 + hour + (hour < 6 ? 24 : 0);
  }
  function inHourWindow(hour, start, end) { return start <= end ? hour >= start && hour < end : (hour >= start || hour < end); }

  // ── NPC lookups ───────────────────────────────────────────────────────
  function walkers() { return deps?.npcWalkers || []; }
  function findWalker(npcId) { return walkers().find(w => w?.rec?.id === npcId && !w._doorstepVisitor) || null; }
  function npcRecord(npcId) { return findWalker(npcId)?.rec || deps?.getNpcRecord?.(npcId) || null; }
  function npcName(npcId) {
    const name = String(npcRecord(npcId)?.name || npcId || 'They');
    return name.split(' ')[0] === 'Father' || name.split(' ')[0] === 'Eldress' ? name : name.split(' ')[0];
  }
  function appearanceOf(rec) {
    const raw = rec?.appearance?.speciesId ? rec.appearance : rec?.avatarEditor?.rawExport?.appearance || null;
    const speciesId = String(raw?.speciesId || rec?.species || '').toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '') || null;
    const gender = raw?.gender === 'female' || raw?.gender === 'male' ? raw.gender : (rec?.gender === 'female' || rec?.gender === 'male' ? rec.gender : null);
    return { speciesId, gender, bodyColors: raw?.bodyColors || null, eyeLook: raw?.eyeLook || null };
  }
  function npcAppearance(npcId) { return appearanceOf(npcRecord(npcId)); }
  function playerAppearance() {
    const profile = window.__hobunjiPlayerProfile || {};
    const ap = profile.appearance || {};
    return { speciesId: ap.speciesId || null, gender: ap.gender || null, bodyColors: ap.bodyColors || null, eyeLook: ap.eyeLook || null, name: profile.nickname || profile.name || 'you' };
  }
  function likesFor(npcId) { return Array.isArray(cfg().likes?.[npcId]) ? cfg().likes[npcId] : []; }
  // Command-wheel previews use cached reservations; actual interactions read
  // the latest save so repeated eligibility checks never parse storage.
  const canRomance = () => window.FarmAccess?.canRomance?.() !== false;
  const canStartMarriage = () => window.FarmAccess?.canStartMarriage?.() !== false;
  const reservedByOther = (npcId, fresh = false) => window.FarmAccess?.npcReservedByOther?.(npcId, fresh) === true;

  function isRomanceable(npcId) {
    if (!canRomance()) return false;
    const rec = npcRecord(npcId);
    if (!rec || rec._doorstepVisitor || rec.isChild) return false;
    return rec.relationship?.canDate === true || likesFor(npcId).length > 0;
  }
  function heartsFor(npcId) {
    const hearts = window.NpcFavorBalance?.relationshipHeartsForNpc?.(npcId);
    if (Number.isFinite(Number(hearts))) return Number(hearts);
    return num(window.DialogueContent?.getNpcDlgState?.(npcId)?.favor, 0) / 40;
  }

  // ── Presentation helpers ──────────────────────────────────────────────
  function toast(message, good = true) { deps?.showToast?.(message, good); }
  function say(walker, text, accepted = true) {
    if (!walker || !text) return;
    const response = window.AmbientDialogue?.showSocialResponse || window.AmbientDialogue?.showAlcoholOfferResponse; // Shared directed chathead speech for invitations and ongoing date commands.
    if (response) response(walker, { text, line: text, accepted, reason: 'romance' });
    else toast(`${walker.rec?.name || 'They'}: ${text}`, accepted);
  }
  function showRomancePopup(npcId, amount) {
    const walker = findWalker(npcId);
    if (walker?.root && amount) window.WorldPopupText?.showRelationshipChange?.(walker.root, 'romance', amount);
  }

  // Synthetic multi-step conversation through the ordinary NPC dialogue box.
  // steps: [{ text, choices?: [{ label, run?(), goto?: stepIndex|'end' }] }]
  // A step with no choices shows a single continue option (or closes on the
  // last step). run() may return a new steps array to branch into.
  function converse(walker, steps) {
    if (!walker || !Array.isArray(steps) || !steps.length || !deps?.openDialogueNode) return false;
    activeScript = { steps, walker };
    return deps.openDialogueNode(walker, nodeForStep(0));
  }
  function nodeForStep(index) {
    const script = activeScript;
    const step = script?.steps?.[index];
    if (!step) return null;
    const isLast = index >= script.steps.length - 1;
    if (!step.choices?.length && isLast) return { type: 'line', text: step.text, expression: step.expression || undefined };
    const choices = step.choices?.length ? step.choices : [{ label: '…', goto: index + 1 }];
    return {
      type: 'choice',
      text: step.text,
      expression: step.expression || undefined,
      choices: choices.map((choice, choiceIndex) => ({ label: choice.label, actions: [{ type: 'romance', op: 'choose', step: index, choice: choiceIndex }] })),
    };
  }
  function handleDialogueAction(action) {
    if (action?.op !== 'choose' || !activeScript) return null;
    const step = activeScript.steps[action.step];
    const choices = step?.choices?.length ? step.choices : [{ goto: action.step + 1 }];
    const choice = choices[action.choice];
    if (!choice) return null;
    let branch = null;
    try { branch = choice.run?.() || null; } catch (error) { console.warn('[RomanceSystem] dialogue choice failed', error); }
    if (Array.isArray(branch) && branch.length) {
      activeScript = { steps: branch, walker: activeScript.walker };
      return { node: nodeForStep(0) };
    }
    const next = choice.goto === 'end' ? null : (Number.isInteger(choice.goto) ? choice.goto : null);
    if (next == null) { activeScript = null; return null; } // No skipNav → the dialogue closes naturally.
    const node = nodeForStep(next);
    return node ? { node } : null;
  }

  // ── Dates ─────────────────────────────────────────────────────────────
  function activeDate() { return state.date; }
  function isOnDateWith(npcId) { return state.date?.npcId === npcId; }
  function dateHoursLeft() { return state.date ? Math.max(0, state.date.endHour - outingHourStamp()) : 0; }

  function askEligibility(npcId, fresh = false) {
    if (!canRomance()) return { ok: false, reason: 'visitor', line: 'You must become a farmhand before courting anyone.' };
    if (!isRomanceable(npcId)) return { ok: false, reason: 'not-romanceable', line: null };
    if (reservedByOther(npcId, fresh)) return { ok: false, reason: 'npc-committed', line: "I'm already committed to someone else." };
    if (state.date) return { ok: false, reason: 'busy', line: state.date.npcId === npcId ? "We're already out together, silly." : "Aren't you already out with someone today?" };
    const partner = state.spouse?.npcId || state.engagement?.npcId;
    if (partner && partner !== npcId) return { ok: false, reason: 'committed', line: `You're spoken for — ${npcName(partner)} would have something to say about this.` };
    const hour = clockHour();
    if (hour >= 21 || hour < 6) return { ok: false, reason: 'late', line: "It's far too late for that. Ask me tomorrow?" };
    if (num(state.lastDateRawDay[npcId], -99) === rawDay()) return { ok: false, reason: 'already-today', line: "We already went out today. Let's do it again another time." };
    const need = num(cfg().minHeartsToAskOut, 2);
    if (heartsFor(npcId) < need) return { ok: false, reason: 'hearts', line: "Oh… I don't really know you well enough for that yet." };
    return { ok: true, reason: null, line: null };
  }

  function askOnDate(walker) {
    const npcId = walker?.rec?.id;
    if (!npcId) return false;
    const check = askEligibility(npcId, true);
    if (!check.ok) {
      if (check.line) say(walker, check.line, false);
      return false;
    }
    const hours = num(cfg().dateDurationHours, 4);
    converse(walker, [{
      text: `A date? With me? …I'd like that. I'm yours for the next ${hours} hours — lead the way!`,
      expression: 'smile',
      choices: [{ label: 'Follow me.', run: () => { startDate(npcId); return null; }, goto: 'end' }],
    }]);
    return true;
  }

  function startDate(npcId) {
    const partner = state.spouse?.npcId || state.engagement?.npcId;
    if (partner && partner !== npcId) return false;
    if (!canRomance() || reservedByOther(npcId, true)) return false; // Recheck after a dialogue choice or direct action.
    window.NpcFollowing?.clearRetreat?.(npcId); // New dates must not inherit a previous companion's hiding place.
    const start = outingHourStamp();
    state.date = {
      clock: 'absolute', // New date deadlines span civil midnight without resetting.
      npcId,
      mode: 'follow',
      startHour: start,
      endHour: start + num(cfg().dateDurationHours, 4),
      waitSpot: null,
      likeCounts: {},
      likeLastHour: {},
      romanceGained: 0,
      startedRawDay: rawDay(),
    };
    state.lastDateRawDay[npcId] = rawDay();
    state.lastDatedNpcId = npcId; // The latest date replaces the prior partner even if it ends early.
    window.NpcFollowing?.noteFollowersChanged?.(); // Wagon seating re-runs assignment for the new follower.
    say(findWalker(npcId), "I'd love to. Let's go together!");
    toast(`💕 You're on a date with ${npcName(npcId)} for ${num(cfg().dateDurationHours, 4)} hours.`, true);
    persist();
    return true;
  }

  function setDateMode(mode) {
    const date = state.date;
    if (!date || (mode !== 'follow' && mode !== 'wait')) return false;
    const walker = findWalker(date.npcId);
    date.mode = mode;
    window.NpcFollowing?.clearRetreat?.(date.npcId); // Follow/Wait transitions cancel stale cover commitments.
    if (mode === 'wait') {
      const pos = walker?.root?.position;
      date.waitSpot = walker && pos ? { area: walker.area, c: Math.floor(pos.x), r: Math.floor(pos.z) } : null;
      say(walker, 'I\'ll wait right here.');
    } else {
      date.waitSpot = null;
      say(walker, 'Right behind you!');
    }
    if (walker && mode === 'wait') walker.catchup = 1;
    window.NpcFollowing?.noteFollowersChanged?.(); // Wait/follow flips wagon-seat eligibility.
    persist();
    return true;
  }

  function dismissDate() {
    const date = state.date;
    if (!date) return false;
    const elapsed = outingHourStamp() - date.startHour;
    const early = elapsed < (date.endHour - date.startHour) / 2;
    if (early) applyLoss(date.npcId, 'date_dismissed_early');
    endDate(early ? 'dismissed-early' : 'dismissed');
    return true;
  }

  function endDate(reason) {
    const date = state.date;
    if (!date) return;
    const walker = findWalker(date.npcId);
    if (walker) walker.catchup = 1;
    window.NpcFollowing?.clearRetreat?.(date.npcId); // Date expiry/dismissal releases the old refuge.
    if (reason === 'expired') {
      const nearby = walker && walker.area === currentNpcArea() && distanceToPlayerTiles(walker) <= num(cfg().likeAwareRadiusTiles, 14) * 1.5;
      if (date.mode === 'wait' && !nearby) applyLoss(date.npcId, 'date_abandoned');
      else if (nearby) awardRomance(date.npcId, num(cfg().dateCompletedRomance, 10), 'date_completed');
    }
    state.dateCounts[date.npcId] = num(state.dateCounts[date.npcId], 0) + 1;
    const total = Math.round(date.romanceGained);
    debug.lastDateEnd = { npcId: date.npcId, reason, romanceGained: total, at: Date.now() };
    state.date = null;
    window.NpcFollowing?.noteFollowersChanged?.(); // A seated date partner alights at the next stop.
    const name = npcName(date.npcId);
    const farewell = reason === 'expired' ? 'I had a lovely time. I should head home now.' : reason === 'dismissed-early' ? 'Oh… already? Alright then.' : 'Thanks for today. See you around!';
    say(walker, farewell, reason !== 'dismissed-early');
    toast(`💕 Date with ${name} ended (${total >= 0 ? '+' : ''}${total} Romance today).`, total >= 0);
    persist();
  }

  // ── Romance scoring ───────────────────────────────────────────────────
  function awardRomance(npcId, amount, reason) {
    if (!canRomance()) return 0;
    const applied = num(window.NpcRapport?.adjustRomance?.(npcId, amount, reason), 0);
    if (state.date?.npcId === npcId) state.date.romanceGained = num(state.date.romanceGained, 0) + applied;
    if (applied) showRomancePopup(npcId, applied);
    return applied;
  }
  function lossRule(id) { return (cfg().losses || []).find(loss => loss?.id === id) || null; }
  function lossAppliesTo(rule, npcId) { return rule && (rule.who === 'all' || (Array.isArray(rule.who) && rule.who.includes(npcId))); }
  function applyLoss(npcId, lossId) {
    const rule = lossRule(lossId);
    if (!lossAppliesTo(rule, npcId)) return 0;
    const applied = awardRomance(npcId, -Math.abs(num(rule.amount, 10)), lossId);
    debug.lastLoss = { npcId, lossId, applied, at: Date.now() };
    if (applied) toast(`💔 ${npcName(npcId)} didn't like that you ${rule.label || lossId}. (${applied} Romance)`, false);
    return applied;
  }

  function currentNpcArea() { return deps?.normalizeNpcArea?.(deps?.getCurrentArea?.()) || deps?.getCurrentArea?.() || null; }
  function playerTilePos() { return deps?.getPlayerTilePosition?.() || null; }
  function distanceToPlayerTiles(walker) {
    const player = playerTilePos();
    const pos = walker?.root?.position;
    if (!player || !pos) return Infinity;
    return Math.hypot(pos.x - player.x, pos.z - player.z);
  }
  function dateNoticesActivity(walker) {
    return !!walker && walker.area === currentNpcArea() && distanceToPlayerTiles(walker) <= num(cfg().likeAwareRadiusTiles, 14);
  }

  function onActivity(event) {
    const date = state.date;
    if (!date || !event?.type) return;
    const walker = findWalker(date.npcId);
    const aware = dateNoticesActivity(walker);
    for (const [lossId, matches] of Object.entries(LOSS_RULES)) {
      if (aware && matches(event) && lossAppliesTo(lossRule(lossId), date.npcId)) applyLoss(date.npcId, lossId);
    }
    for (const likeId of likesFor(date.npcId)) {
      const rule = LIKE_RULES[likeId];
      if (!rule?.match(event, date)) continue;
      const targeted = typeof rule.targeted === 'function' ? rule.targeted(event) : !!rule.targeted;
      if (!targeted && !aware) continue;
      scoreLike(date, likeId, walker);
      break; // One activity scores at most one like (e.g. a bandit kill isn't both "a kill" and "a bandit").
    }
  }

  function scoreLike(date, likeId, walker) {
    const now = outingHourStamp();
    const cooldownHours = num(cfg().likeCooldownGameMinutes, 6) / 60;
    if (now - num(date.likeLastHour[likeId], -Infinity) < cooldownHours) return 0;
    const count = num(date.likeCounts[likeId], 0);
    const amount = Math.max(num(cfg().minRepeatLikeRomance, 2), Math.round(num(cfg().baseLikeRomance, 14) * Math.pow(num(cfg().repeatLikeDecay, 0.6), count)));
    date.likeCounts[likeId] = count + 1;
    date.likeLastHour[likeId] = now;
    const applied = awardRomance(date.npcId, amount, `like:${likeId}`);
    const label = cfg().likeLabels?.[likeId] || likeId;
    debug.lastLike = { npcId: date.npcId, likeId, applied, at: Date.now() };
    if (applied > 0) {
      if (count === 0) say(walker, likeReaction(likeId));
      toast(`💗 ${npcName(date.npcId)} loves ${label}! (+${applied} Romance)`, true);
    }
    return applied;
  }
  function likeReaction(likeId) {
    const lines = {
      fish_caught: 'Nice catch!', drink_offered: "Don't mind if I do!", dancing: 'Look at us go!',
      kill_non_barbarian: 'Ha! Got it!', bandit_or_predator_killed: 'That one had it coming.', bandit_killed: 'One less bandit!',
      crop_harvested: 'Look how well that grew!', farm_animal_petted: "Aww, they love you.", animal_petted: 'Aww, look at them!',
      farm_animal_harvested: 'Well cared for animals give so much.', herb_picked: 'Ooh, a good herb.', meal_cooked: 'That smells wonderful.',
      tree_felled: 'Timber!', rock_broken: 'Strong arm!', chest_opened: "Treasure! What's inside?", buried_chest_opened: 'Buried treasure, ha!',
      ore_mined: 'Good ore, that.', potion_brewed: 'Clever brewing.', kurraya_played: 'Play me another!', nest_stolen: 'Sneaky… I like it.',
    };
    return lines[likeId] || 'I liked that!';
  }

  // ── Marriage ──────────────────────────────────────────────────────────
  function proposalEligibility(npcId, fresh = false) {
    if (!canRomance()) return { ok: false, line: 'You must become a farmhand before courting anyone.' };
    if (!canStartMarriage()) return { ok: false, line: 'Your household needs its own cabin before we can marry.' };
    if (reservedByOther(npcId, fresh)) return { ok: false, line: "I'm already committed to someone else." };
    const rec = npcRecord(npcId);
    if (!isRomanceable(npcId) || rec?.relationship?.canMarry === false) return { ok: false, line: null };
    if (state.spouse || state.engagement) return { ok: false, line: null };
    if (!isOnDateWith(npcId)) return { ok: false, line: null };
    if (heartsFor(npcId) < num(cfg().minHeartsToPropose, 10)) return { ok: false, line: "You're sweet… but I'm not ready for that. Not yet." };
    if (num(state.dateCounts[npcId], 0) < num(cfg().minDatesToPropose, 3)) return { ok: false, line: "We've barely courted! Take me out a few more times first." };
    return { ok: true, line: null };
  }
  function canPropose(npcId) { return proposalEligibility(npcId).ok; }

  function propose(walker) {
    const npcId = walker?.rec?.id;
    const check = proposalEligibility(npcId, true);
    if (!check.ok) {
      if (check.line) converse(walker, [{ text: check.line }]);
      return false;
    }
    converse(walker, [
      { text: 'You… you want to marry me?', expression: 'surprised', choices: [
        { label: 'Will you marry me?', goto: 1 },
        { label: 'Never mind.', goto: 'end' },
      ] },
      { text: `Yes! Yes, of course I will! Meet me at the Life Temple — Father Hunundi can marry us ${weddingDelayPhrase()}, any time during the day.`, expression: 'smile',
        choices: [{ label: "I'll be there.", run: () => { engage(npcId); return null; }, goto: 'end' }] },
    ]);
    return true;
  }

  function weddingDelayDays() { return Math.max(0, Math.floor(num(cfg().weddingDelayDays, 1))); }
  // "from tomorrow" was hard-coded while the delay is configurable.
  function weddingDelayPhrase(days = weddingDelayDays()) {
    if (days <= 0) return 'from today';
    if (days === 1) return 'from tomorrow';
    return `in ${days} days`;
  }

  function engage(npcId) {
    if (state.spouse || (state.engagement && state.engagement.npcId !== npcId)) return false;
    if (!canRomance() || !canStartMarriage() || reservedByOther(npcId, true)) return false;
    state.engagement = { npcId, proposedRawDay: rawDay(), weddingFromRawDay: rawDay() + weddingDelayDays() };
    if (state.date?.npcId === npcId) endDate('dismissed');
    toast(`💍 You're engaged to ${npcName(npcId)}! Meet at the Life Temple ${weddingDelayPhrase()}.`, true);
    persist();
    return true;
  }

  // Calling off an engagement: asks first, costs Romance (config loss
  // 'engagement_broken'), and frees the player to court or propose again.
  function breakEngagement(walker) {
    const npcId = walker?.rec?.id;
    if (!npcId || state.engagement?.npcId !== npcId || weddingInProgress) return false;
    converse(walker, [{
      text: 'You want to… call off the wedding?', expression: 'surprised',
      choices: [
        { label: 'I\'m sorry. I can\'t marry you.', run: () => { endEngagement(npcId); return null; }, goto: 'end' },
        { label: 'No, forget I said anything.', goto: 'end' },
      ],
    }]);
    return true;
  }
  function endEngagement(npcId) {
    if (state.engagement?.npcId !== npcId || weddingInProgress) return false;
    state.engagement = null;
    weddingSnoozed = false;
    applyLoss(npcId, 'engagement_broken');
    window.DialogueContent?.recordNpcMemory?.(npcId, 'engagement_broken');
    toast(`💔 You called off your engagement to ${npcName(npcId)}.`, false);
    persist();
    return true;
  }

  function weddingWindowOpen() {
    const eng = state.engagement;
    if (!eng || rawDay() < num(eng.weddingFromRawDay, Infinity)) return false;
    const hours = cfg().weddingHours || { start: 8, end: 20 };
    return inHourWindow(clockHour(), num(hours.start, 8), num(hours.end, 20));
  }

  let weddingInProgress = false;
  let weddingSnoozed = false; // Set once a ceremony was offered and not completed; cleared when the player leaves the temple.
  // The ceremony itself is an authored cutscene on the temple's Wedding
  // layout (js/romance-wedding.js); this only decides when it starts. One
  // offer per temple visit: declining ("Not today") or leaving waits for the
  // next visit.
  async function maybeStartWedding() {
    const temple = cfg().templeAreaId || 'map_i_temple';
    const inTemple = deps?.getCurrentArea?.() === temple;
    if (!inTemple) { weddingSnoozed = false; return; }
    if (weddingInProgress || weddingSnoozed || !canRomance() || !canStartMarriage() || !weddingWindowOpen()) return;
    if (deps?.isDialogueOpen?.() || window.AuthoredCutsceneRuntime?.isActive?.() || !window.RomanceWedding?.play) return;
    if (deps?.isAreaSettled && !deps.isAreaSettled()) return; // Let the door's iris and the hall's build finish before the ceremony takes over.
    if (window.CharacterActionLocks?.isLocked?.('player', 'actions')) return; // Mid-interaction (sitting down, a minigame…): wait for it to end.
    const eng = state.engagement;
    if (reservedByOther(eng.npcId, true)) { weddingSnoozed = true; toast('This NPC is already committed to another resident.', false); return; }
    weddingInProgress = true;
    weddingSnoozed = true;
    try {
      const wed = await window.RomanceWedding.play({ spouseId: eng.npcId, officiantId: cfg().officiantNpcId || 'father_hunundi_hodu' });
      if (wed) completeWedding(eng.npcId);
    } catch (error) {
      console.warn('[RomanceSystem] wedding failed', error);
    } finally {
      weddingInProgress = false;
    }
  }

  function completeWedding(npcId) {
    if (state.spouse || (state.engagement && state.engagement.npcId !== npcId)) return false;
    if (!canRomance() || !canStartMarriage() || reservedByOther(npcId, true)) return false;
    weddingInProgress = false;
    const previous = { engagement:state.engagement, spouse:state.spouse, kissBuff:state.kissBuff, outing:state.outing };
    state.engagement = null;
    state.spouse = { npcId, marriedRawDay: rawDay(), marriedHourStamp: hourStamp() };
    state.kissBuff = null;
    state.outing = null;
    // The canonical save commits the newly married player and displaced
    // household together. A failed write leaves both partners untouched.
    if (deps?.commitWeddingFamily) {
      let result;
      try { result = deps.commitWeddingFamily(npcId); } catch (_) {}
      if (!result?.ok) {
        Object.assign(state,previous);
        toast(result?.message || 'Could not save the wedding. No marriage was changed.',false);
        return false;
      }
      window.FarmAccess?.invalidateOtherHouseholds?.(true);
      if (result.changed) {
        state.family = result.family;
        window.RomanceFamily?.restore?.(result.family);
      }
    } else if (window.FarmAccess?.displacedHouseholdNpc?.(npcId)) {
      Object.assign(state,previous); // Never allow a fallback that duplicates custody.
      return false;
    }
    debug.lastWedding = { npcId, rawDay: rawDay(), at: Date.now() };
    window.DialogueContent?.recordNpcMemory?.(npcId, 'married');
    toast(`💒 You married ${npcName(npcId)}! They'll move into your ${householdHomeId() ? 'cabin' : 'farmhouse'}.`, true);
    window.HobunjiActivityEvents?.emit('married', { npcId });
    persist();
    return true;
  }

  function getLastDatedNpcId() {
    if (state.date?.npcId) return state.date.npcId;
    if (state.lastDatedNpcId) return state.lastDatedNpcId;
    // Legacy saves only have day-level history: recover the latest if it is unambiguous.
    const latest = Object.entries(state.lastDateRawDay || {}).filter(([id, day]) => id && Number.isFinite(Number(day))).sort((a, b) => Number(b[1]) - Number(a[1]));
    return latest.length && (!latest[1] || Number(latest[0][1]) > Number(latest[1][1])) ? latest[0][0] : null;
  }

  function spouseDialogueFor(npcId) {
    if (!npcId || state.spouse?.npcId !== npcId) return null;
    const dialogue = cfg().spouse?.dialogue || {}; // Configured dialogue layer, consulted only for the actual player spouse.
    const authored = dialogue.byNpc?.[npcId] || {}; // Individual NPC's affectionate language wins over the shared default.
    const nickname = window.CharacterNicknames?.forRelationship?.(playerAppearance().name, 'affectionate', playerAppearance().gender)
      || String(authored.nickname || dialogue.nickname || 'love').trim(); // New short-y form; legacy endearments remain a fallback if the nickname module is unavailable.
    const greetings = Array.isArray(authored.greetings) && authored.greetings.length
      ? authored.greetings : (Array.isArray(dialogue.greetings) ? dialogue.greetings : []); // Spouse-only greeting pool for event-time selection.
    return { nickname, greetings: window.SpouseSocialLife?.greetingsFor?.(npcId, greetings) || greetings }; // The same live reminders serve ambient and direct dialogue.
  }

  function outingEventEnded() {
    const kind = state.outing?.kind; // Only scheduled ceremonies and celebrations must finish before the generic four-hour cap.
    return (kind === 'communion' || kind === 'festival') && !window.SpouseSocialLife?.outingAvailable?.(kind);
  }
  function activeSpouseOuting() {
    return state.outing && state.spouse?.npcId === state.outing.npcId && outingHourStamp() < num(state.outing.endHour, -Infinity) && !outingEventEnded()
      ? { ...state.outing, target: { ...state.outing.target } } : null;
  }
  function startSpouseOuting(kind, target) {
    if (!state.spouse?.npcId || !target?.area || !Number.isFinite(Number(target.c)) || !Number.isFinite(Number(target.r))) return false;
    if (window.RomanceFamily?.spouseHoldingEgg?.() || window.RomanceFamily?.isAssignedToVat?.(state.spouse.npcId) || state.date?.npcId === state.spouse.npcId) return false; // Never accept a trip the spouse's higher-priority family duties prevent.
    if (!window.SpouseSocialLife?.outingAvailable?.(kind)) return false; // Invitations must still be eligible when accepted.
    state.outing = {
      npcId: state.spouse.npcId, kind, target: { ...target }, startedHour: outingHourStamp(), endHour: outingHourStamp() + 4,
    }; // Shared journey expires after four game hours; the player's position and controls are never commandeered.
    persist();
    return true;
  }
  function endSpouseOuting() {
    if (!state.outing) return false;
    state.outing = null;
    persist();
    return true;
  }

  // ── Spouse routine ────────────────────────────────────────────────────
  function hashInt(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function nearestWalkable(area, c, r, radius = 4) {
    const walkable = window.NpcPathfinding?.isNpcTileWalkable;
    if (!walkable) return { c, r };
    for (let d = 0; d <= radius; d++) {
      for (let dr = -d; dr <= d; dr++) {
        for (let dc = -d; dc <= d; dc++) {
          if (Math.max(Math.abs(dc), Math.abs(dr)) !== d) continue;
          if (walkable(area, c + dc, r + dr)) return { c: c + dc, r: r + dr };
        }
      }
    }
    return null;
  }
  const householdHomeId = () => window.FarmAccess?.householdHomeId?.() ?? null; // Selected resident's stable home namespace.
  function farmhouseDoorAnchor(homeId = householdHomeId()) {
    const groups = window.HousePieces?.debugPieceFeatures?.() || [];
    for (const group of groups) {
      if ((group.homeId || null) !== homeId) continue;
      for (const feature of (group.features || [])) {
        if (feature.type !== 'entrance' || feature.invalid || !feature.doorTile) continue;
        const [c, r] = String(feature.doorTile).split(',').map(Number);
        const [ac, ar] = String(feature.approachTile || '').split(',').map(Number);
        if (!Number.isFinite(c) || !Number.isFinite(r)) continue;
        const dc = Number.isFinite(ac) ? Math.sign(ac - c) : 0;
        const dr = Number.isFinite(ar) ? Math.sign(ar - r) : 1;
        return nearestWalkable('farm', c + dc * 3, r + dr * 3, 5);
      }
    }
    return null;
  }
  function bedSpot(homeId = householdHomeId()) {
    const beds = (deps?.getInteriorFurniture?.(homeId) || []).filter(obj => obj?.area === 'interior' && /bed/i.test(String(obj.key || '')));
    const bed = beds.find(obj => obj.key === 'doubleBed') || beds[0];
    if (!bed) return null;
    const spot = nearestWalkable('interior', bed.col, bed.row, 2);
    if (spot && deps?.homeAtInteriorCell && deps.homeAtInteriorCell(spot.c, spot.r) !== homeId) return null;
    return spot ? {
      area: 'interior', c: spot.c, r: spot.r, rotY: bed.rotYDeg || 0, bed,
      pose: 'lie', furnitureId: bed.id || '', bedCol: bed.col, bedRow: bed.row,
    } : null; // Navigate to a walkable tile, then lie in one free slot of the referenced bed.
  }
  function seatStations(homeId = householdHomeId()) {
    const find = window.NpcScheduling?.findStationsByRole;
    if (!find) return [];
    const indoor = find('sit', { area: 'interior' }).filter(seat => !deps?.homeAtInteriorCell || deps.homeAtInteriorCell(seat.c, seat.r) === homeId);
    return homeId ? indoor : [...indoor, ...find('sit', { area: 'farm' })];
  }

  // Shared ordinary-work gate for marriage and family/town farm-plot claims. Active household jobs
  // win, while free spouses keep their authored work hours (visitor Jubmir keeps his real visit days).
  function spouseTownVisitNow(npcId) {
    if (!npcId || state.spouse?.npcId !== npcId || state.date?.npcId === npcId) return false;
    if (window.RomanceFamily?.spouseHoldingEgg?.() || state.outing?.npcId === npcId || window.RomanceFamily?.isAssignedToVat?.(npcId)) return false;
    const scfg = cfg().spouse || {};
    const sleep = scfg.sleepHours || { start: 22, end: 7 };
    const hour = clockHour();
    if (inHourWindow(hour, num(sleep.start, 22), num(sleep.end, 7))) return false;
    if (window.FamilyAgenda?.busy?.(npcId)) return false; // Meals and weekly events come before any work.
    // Family harvesting/tilling wins; when free, an ordinary occupation may resume.
    if (window.NpcFarmPlots?.targetFor?.({ id: npcId }, { familyOnly: true })) return false;
    return ordinarySpouseWorkWindow(npcId, hour);
  }
  function ordinarySpouseWorkWindow(npcId, hour) {
    if (npcId === 'jubmir') {
      const weekday = window.CalendarSystem?.currentWeekdayName?.(); // His authored visitor schedule is not a daily town residence.
      return ((weekday === 'Hronu' || weekday === 'Tothu') && inHourWindow(hour, 11, 17))
        || ((weekday === 'Kruru' || weekday === 'Uung') && inHourWindow(hour, 9, 11));
    }
    return inHourWindow(hour, 8, 18);
  }

  // Spouse target: sleep in the farmhouse bed, sit in chairs, potter around
  // the farm, and spend some afternoons in town (their pre-marriage schedule).
  function spouseTarget(rec) {
    const spouse = state.spouse;
    if (!spouse || rec.id !== spouse.npcId || state.date?.npcId === rec.id) return null;
    // Household order (js/family-agenda.js): meals, weekly events, farmwork, then the pre-marriage schedule and home life.
    const egg = window.RomanceFamily?.spouseTargetOverride?.(rec, { bedSpot, farmhouseDoorAnchor, babyCare: false }); // An egg in the bed cannot wait.
    if (egg) return egg;
    const scfg = cfg().spouse || {};
    const hour = clockHour();
    const sleep = scfg.sleepHours || { start: 22, end: 7 };
    const outing = activeSpouseOuting(); // Consult the live ceremony/festival window, not just the original four-hour promise.
    if (outing?.npcId === rec.id)
      return { ...outing.target, activity: outing.target.activity || 'out with you' }; // A live midnight Communion outing takes precedence over ordinary sleep.
    const meal = window.FamilyMeals?.targetFor?.(rec);
    if (meal) return meal;
    const event = window.FamilyAgenda?.weeklyEvent?.(rec); // Events keep married residents up past ordinary bedtime.
    if (event?.festival) {
      if (rec.id === 'jubmir') return window.SpouseSocialLife?.destinationFor?.('festival') || null; // His former visitor absence must not hide a married Jubmir from festivals.
      return null; // Ordinary residents follow the town's shared festival agenda through the actual closing hour.
    }
    if (event) return event;
    const babyCare = window.RomanceFamily?.spouseTargetOverride?.(rec, { bedSpot, farmhouseDoorAnchor });
    if (babyCare) return babyCare;
    if (inHourWindow(hour, num(sleep.start, 22), num(sleep.end, 7))) {
      const bed = bedSpot();
      if (bed) return { ...bed, activity: 'sleeping', stationId: 'spouse_bed' };
    }
    const chore = window.NpcFarmPlots?.targetFor?.(rec, { familyOnly: true }); // Assigned household work comes before their old routine.
    if (chore) return chore;
    if (spouseTownVisitNow(rec.id)) return null; // The original NPC agenda owns work and its real visitor windows.
    return spouseHomeRoutine(rec, householdHomeId(), scfg);
  }
  function spouseHomeRoutine(rec, homeId, scfg) {
    const blockMinutes = Math.max(15, num(scfg.seatBlockMinutes, 90));
    const block = Math.floor(hourStamp() * 60 / blockMinutes);
    const roll = hashInt(`${rec.id}:${block}`);
    const seats = seatStations(homeId);
    if (seats.length && roll % 3 !== 2) {
      const seat = seats[roll % seats.length];
      return { ...seat, activity: 'relaxing at home' };
    }
    const anchor = farmhouseDoorAnchor(homeId);
    if (anchor) return { area: 'farm', c: anchor.c, r: anchor.r, activity: 'pottering around the farm', stationId: 'spouse_farm_wander', wanderMode: 'radius', wanderRadiusTiles: num(scfg.farmWanderRadiusTiles, 6) };
    const bed = bedSpot(homeId);
    return bed ? { area: bed.area, c: bed.c, r: bed.r, activity: 'at home' } : null;
  }

  function engagedTarget(rec) {
    const eng = state.engagement;
    if (!eng || rec.id !== eng.npcId || state.date?.npcId === rec.id || !weddingWindowOpen()) return null;
    const temple = cfg().templeAreaId || 'map_i_temple';
    const officiant = findWalker(cfg().officiantNpcId || 'father_hunundi_hodu');
    if (officiant?.area === temple && officiant.root) {
      const spot = nearestWalkable(temple, Math.floor(officiant.root.position.x) + 1, Math.floor(officiant.root.position.z) + 1, 3);
      if (spot) return { area: temple, c: spot.c, r: spot.r, activity: 'waiting to be wed' };
    }
    return null;
  }

  // ── Date movement (follow / wait) ─────────────────────────────────────
  function dateTarget(rec) {
    const date = state.date;
    if (!date || rec.id !== date.npcId) return null;
    if (date.mode === 'wait' && date.waitSpot) return { ...date.waitSpot, activity: 'waiting for you' };
    return window.NpcFollowing.target(rec,date,num(cfg().followDistanceTiles,1.7));
  }

  function offlineSpouseTarget(rec) {
    if (!rec?.id || state.spouse?.npcId === rec.id || state.engagement?.npcId === rec.id) return null;
    const resident = window.FarmAccess?.otherHouseholdNpc?.(rec.id);
    if (!resident || resident.child) return null;
    const { homeId, romance } = resident.household;
    if (homeId && window.HousePieces?.cabinForHome?.(homeId)?.stage !== 'built') return null;
    const hour = clockHour(), scfg = cfg().spouse || {};
    const sleep = scfg.sleepHours || { start: 22, end: 7 };
    const pregnancy = romance.family?.pregnancy;
    const egg = pregnancy?.announced && !pregnancy.born && /_egg$/.test(pregnancy.kind || '');
    const eggBed = egg ? bedSpot(homeId) : null;
    const meal = eggBed ? null : window.FamilyMeals?.inactiveTargetFor?.(rec, resident.household);
    const event = eggBed || meal ? null : window.FamilyAgenda?.weeklyEvent?.(rec, resident.household);
    const nursery = window.FamilyBabyCare?.offlineSpouseTarget?.(rec, resident.household, hour, !!(eggBed || meal || event)); // A carried infant must get home before a conflicting commitment.
    if (nursery) return nursery;
    if (eggBed) return { ...eggBed, activity: 'keeping the egg warm in bed', stationId: 'spouse_bed' };
    if (meal) return meal;
    if (event?.festival) return rec.id === 'jubmir' ? window.SpouseSocialLife?.destinationFor?.('festival', resident.household) || null : null;
    if (event) return event;
    if (inHourWindow(hour, num(sleep.start, 22), num(sleep.end, 7))) {
      const bed = bedSpot(homeId);
      if (bed) return { ...bed, activity: 'sleeping', stationId: 'spouse_bed' };
    }
    const chore = window.NpcFarmPlots?.inactiveTargetFor?.(rec, resident.household);
    if (chore) return chore; // Paid resident jobs precede ordinary town shifts, not meals, nursery care or sleep.
    if (ordinarySpouseWorkWindow(rec.id, hour)) return null;
    const outing = window.FamilyAgenda?.residentOuting?.(resident.household);
    return outing || spouseHomeRoutine(rec, homeId, scfg);
  }
  function scheduleOverride(rec) {
    if (window.RomanceWedding?.holds?.(rec?.id)) return null; // Seated guest / spouse at the reception: the wedding's own override places them.
    return dateTarget(rec) || engagedTarget(rec) || spouseTarget(rec) || offlineSpouseTarget(rec);
  }

  function tick() {
    if (!deps) return;
    window.FarmAccess?.expireInactiveDates?.(); // No inactive avatar or date behavior, just settlement of the saved timer.
    const date = state.date;
    if (date) {
      const walker = findWalker(date.npcId);
      if (outingHourStamp() >= num(date.endHour, Infinity)) { endDate('expired'); return; }
      if (walker && date.mode === 'follow') {
        const area = currentNpcArea();
        if (area && walker.area !== area && deps.canHostNpc?.(area)) {
          const player = playerTilePos();
          const spot = player && nearestWalkable(area, Math.floor(player.x), Math.floor(player.z), 3);
          if (spot) walker.transferToArea(area, spot); // Dates hop areas with you rather than walking the long way round.
        }
        const dist = distanceToPlayerTiles(walker);
        const catchUp = num(cfg().followCatchUpDistanceTiles, 4);
        walker.catchup = dist > catchUp ? clamp(1 + (dist - catchUp) * 0.35, 1, num(cfg().followMaxSpeedMultiplier, 3.2)) : 1.6;
      }
    }
    maybeStartWedding();
    if (state.outing && (state.spouse?.npcId !== state.outing.npcId || outingHourStamp() >= num(state.outing.endHour, -Infinity) || outingEventEnded())) endSpouseOuting(); // End time-bound events when their venue closes, not four hours into an empty venue.
    installKissBuffProviders();
    if (state.kissBuff) {
      if (remainingKissHours() <= 0) {
        state.kissBuff = null; // Clear an expired effect without carrying a stale icon into future saves.
        persist();
        window.EffectBuffBar?.refresh?.(true);
      } else window.EffectBuffBar?.refresh?.(); // Refresh the remaining in-game-hours indicator during the active buff.
    }
    window.RomanceWedding?.tick?.(deps.getCurrentArea?.());
    window.RomanceFamily?.tick?.();
  }

  // ── Spouse kiss, full-day buff, and shared HUD/stat providers ──────────
  function remainingKissHours() {
    if (!state.spouse || state.kissBuff?.npcId !== state.spouse.npcId) return 0;
    const expires = Number(state.kissBuff.expiresAtHour); // Serialized in-game hour timestamp, not wall-clock milliseconds.
    return Number.isFinite(expires) ? Math.max(0, expires - hourStamp()) : 0;
  }

  function currentKissEffect() {
    const worn = state.spouse?.perfume; // One persisted perfume per marriage, not a stack of temporary effects.
    const custom = worn && window.AlchemySystem?.getPerfumeEffect?.(worn.recipeId, worn.potencyTier); // The alchemy recipe remains the sole source of perfume stats.
    return custom || { recipeId: null, label: 'Beloved', icon: '💗', stat: 'staminaRegen', multiplier: KISS_STAMINA_REGEN_MULTIPLIER, effectLabel: '+10% Stamina recovery' };
  }

  function activeKissPerfumeEffect() {
    if (!state.spouse?.perfume || remainingKissHours() <= 0) return null; // Avoid clock snapshots for the common no-perfume case; only active kisses feed Alchemy.
    const worn = state.spouse.perfume; // Permanent gift choice remains independent of the temporary 24-hour kiss window.
    return window.AlchemySystem?.getPerfumeEffect?.(worn.recipeId, worn.potencyTier) || null;
  }

  function acceptSpousePerfumeGift(npcId, itemKey) {
    if (!npcId || state.spouse?.npcId !== npcId) return false; // Other NPCs may receive perfume as ordinary gifts but cannot change this marriage.
    const perfume = window.AlchemySystem?.perfumeFromItemKey?.(itemKey); // Reject unrelated gifts and unrecognized item keys.
    if (!perfume) return false;
    state.spouse.perfume = { recipeId: perfume.recipeId, potencyTier: perfume.potencyTier }; // Saved on the spouse, not the current kiss timer.
    persist();
    window.EffectBuffBar?.refresh?.(true); // A still-active kiss immediately adopts the new effect without refreshing its 24-hour lifetime.
    window.InventoryCharacterEffects?.refresh?.();
    toast(`${perfume.icon} ${npcName(npcId)} wears ${perfume.label}. Their kisses now grant ${perfume.effectLabel}.`, true);
    return true;
  }

  function completeSpouseKiss(npcId) {
    if (!npcId || state.spouse?.npcId !== npcId) return false;
    const startedAtHour = hourStamp();
    state.kissBuff = { npcId, startedAtHour, expiresAtHour: startedAtHour + KISS_BUFF_HOURS };
    persist();
    window.EffectBuffBar?.refresh?.(true);
    window.InventoryCharacterEffects?.refresh?.();
    const effect = currentKissEffect(); // The most recently gifted perfume determines every subsequent kiss's single blessing.
    toast(`${effect.icon} Beloved — ${effect.effectLabel} for 24 in-game hours.`, true);
    window.HobunjiActivityEvents?.emit?.('spouse_kissed', { npcId, durationHours: KISS_BUFF_HOURS });
    return true;
  }

  function kissSpouse(walker) {
    const npcId = walker?.rec?.id; // The held-Action-1 command wheel passes the real visible spouse walker.
    if (!npcId || npcId !== state.spouse?.npcId) return false;
    const runtime = window.SpouseKissMotion;
    if (!runtime?.start) { toast('The kiss animation is unavailable.', false); return false; }
    runtime.init?.();
    const started = runtime.start(walker, () => completeSpouseKiss(npcId));
    if (!started) {
      const reason = runtime.diagnostics?.().lastError || 'out-of-range';
      toast('Move close to your spouse (' + reason.replace(/-/g, ' ') + ').', false);
    }
    return !!started;
  }

  function installKissBuffProviders() {
    if (!kissBuffHudRegistered && window.EffectBuffBar?.registerProvider) {
      kissBuffHudRegistered = !!window.EffectBuffBar.registerProvider('romance-spouse-kiss', () => {
        const remaining = remainingKissHours();
        const effect = currentKissEffect(); // Live perfume changes update HUD without changing the original expiry.
        return remaining > 0 ? [{
          id: 'beloved', icon: effect.icon, label: `Beloved (${effect.effectLabel})`,
          sourceLabel: effect.recipeId ? `Spouse kiss · ${effect.label}` : 'Spouse kiss', description: `Your spouse's kiss grants ${effect.effectLabel} for 24 in-game hours.`, durationS: KISS_BUFF_HOURS * 3600,
          remainingS: remaining * 3600,
        }] : [];
      });
    }
    if (!kissBuffStatsRegistered && window.ResourceSystem?.registerStatModifierProvider) {
      window.ResourceSystem.registerStatModifierProvider((entity, key) => {
        if (entity !== window.Combat?.deps?.player || remainingKissHours() <= 0) return 1; // No spouse buffs for NPCs or after expiry.
        const effect = currentKissEffect(); // Exactly one stat channel is active, even when a new perfume replaces an old one mid-kiss.
        const resourceStat = !effect.recipeId || window.AlchemySystem?.isResourceKissStat?.(effect.stat); // Other potion buffs use Alchemy's existing gameplay getter instead.
        return resourceStat && key === effect.stat ? effect.multiplier : 1;
      });
      kissBuffStatsRegistered = true;
    }
  }

  // ── Command wheel options (consumed by js/npc-command-wheel.js) ───────
  function commandOptionsFor(walker) {
    if (!canRomance()) return [];
    const npcId = walker?.rec?.id;
    if (!npcId || walker._doorstepVisitor) return [];
    const options = [];
    if (state.spouse?.npcId === npcId) {
      options.push({ id: 'spouse_kiss', icon: '💋', label: 'Kiss', run: () => kissSpouse(walker) });
      if (activeSpouseOuting()) options.push({ id: 'spouse_end_outing', icon: '🏠', label: 'Head Home', run: endSpouseOuting });
    }
    if (isOnDateWith(npcId)) {
      const mode = state.date.mode;
      options.push({ id: 'follow', icon: '👣', label: mode === 'follow' ? 'Following' : 'Follow', active: mode === 'follow', run: () => setDateMode('follow') });
      options.push({ id: 'wait', icon: '✋', label: mode === 'wait' ? 'Waiting' : 'Wait', active: mode === 'wait', run: () => setDateMode('wait') });
      options.push({ id: 'dismiss', icon: '👋', label: 'Dismiss', run: () => dismissDate() });
      if (canPropose(npcId)) options.push({ id: 'propose', icon: '💍', label: 'Propose', run: () => propose(walker) });
      else if (!state.spouse && !state.engagement && isRomanceable(npcId) && npcRecord(npcId)?.relationship?.canMarry !== false) {
        options.push({ id: 'propose', icon: '💍', label: 'Propose', run: () => propose(walker), muted: true });
      }
    } else if (isRomanceable(npcId)) {
      const check = askEligibility(npcId);
      options.push({ id: 'date', icon: '💕', label: 'Ask on a Date', muted: !check.ok, run: () => askOnDate(walker) });
    }
    if (state.engagement?.npcId === npcId && !weddingInProgress) {
      options.push({ id: 'break_engagement', icon: '💔', label: 'Call Off Wedding', run: () => breakEngagement(walker) });
    }
    const familyOptions = window.RomanceFamily?.commandOptionsFor?.(walker) || [];
    options.push(...familyOptions);
    if (!options.length) return [];
    return [{ id: 'talk', icon: '💬', label: 'Talk', run: () => deps.openNpcDialogue?.(walker) }, ...options];
  }

  // ── Persistence ───────────────────────────────────────────────────────
  function persist() { try { deps?.saveMemberWorldData?.(); } catch (_) {} }
  function serialize() {
    return JSON.parse(JSON.stringify({ ...state, family: window.RomanceFamily?.serialize?.() ?? state.family ?? null }));
  }
  function restore(saved) {
    window.NpcFollowing?.clear?.();
    const base = defaultState();
    state = saved && typeof saved === 'object' ? { ...base, ...saved, dateCounts: { ...(saved.dateCounts || {}) }, lastDateRawDay: { ...(saved.lastDateRawDay || {}) } } : base;
    if (state.spouse?.perfume) {
      const worn = state.spouse.perfume; // Validate saves against the alchemy catalog; legacy saves simply have no perfume.
      const valid = window.AlchemySystem?.getPerfumeEffect?.(worn.recipeId, worn.potencyTier);
      if (valid) state.spouse.perfume = { recipeId: valid.recipeId, potencyTier: valid.potencyTier };
      else delete state.spouse.perfume;
    }
    if (state.outing && (!state.spouse || state.outing.npcId !== state.spouse.npcId || !state.outing.target?.area || !Number.isFinite(Number(state.outing.endHour)))) state.outing = null;
    if (state.kissBuff && (!state.spouse || state.kissBuff.npcId !== state.spouse.npcId ||
      !Number.isFinite(Number(state.kissBuff.expiresAtHour)))) state.kissBuff = null;
    if (state.date && window.FarmMembership) {
      if (!window.FarmMembership.migrateDateClock(state.date)) state.date = null;
      else window.FarmMembership.settleExpiredDate(state, outingHourStamp());
    }
    if (state.date && (!canRomance() || reservedByOther(state.date.npcId, true) || !Number.isFinite(Number(state.date.endHour)))) state.date = null;
    if (state.date) {
      state.date.likeCounts = { ...(state.date.likeCounts || {}) };
      state.date.likeLastHour = { ...(state.date.likeLastHour || {}) };
    }
    window.RomanceFamily?.restore?.(state.family || null);
  }

  // ── Wiring ────────────────────────────────────────────────────────────
  function init(injected) {
    deps = injected || {};
    window.NpcFollowing?.init({...deps,findWalker}); // Dates and ordinary companions share one follow/wait/seat resolver.
    window.DialogueContent?.registerActionHandler?.('romance', handleDialogueAction);
    window.NpcScheduling?.registerTargetOverride?.('romance', scheduleOverride);
    window.HobunjiActivityEvents?.on?.(onActivity);
    window.RomanceFamily?.init?.(api);
    window.RomanceWedding?.init?.(deps);
    window.SpouseKissMotion?.init?.();
    installKissBuffProviders();
    if (!tickTimer) tickTimer = setInterval(() => { try { tick(); } catch (error) { console.warn('[RomanceSystem] tick failed', error); } }, TICK_MS);
    return api;
  }

  function snapshot() {
    return {
      date: state.date ? { ...state.date, hoursLeft: Math.round(dateHoursLeft() * 100) / 100 } : null,
      dateCounts: { ...state.dateCounts },
      inactiveDates: window.FarmAccess?.inactiveDateDiagnostics?.() || null, // Existing mobile romance diagnostic shows saved time holds and retries.
      lastDatedNpcId: getLastDatedNpcId(), // Mobile diagnostic: last romantic form of address follows this NPC after the date.
      engagement: state.engagement ? { ...state.engagement } : null,
      spouse: state.spouse ? { ...state.spouse } : null,
      spouseOuting: activeSpouseOuting(), // Mobile-readable destination and time remaining.
      spouseKiss: {
        active: remainingKissHours() > 0,
        effect: currentKissEffect(), // Mobile-friendly live readout of the selected perfume and its exact resource channel.
        remainingHours: Math.round(remainingKissHours() * 100) / 100,
        expiry: state.kissBuff?.expiresAtHour || null,
        motion: window.SpouseKissMotion?.diagnostics?.() || null,
        statProviderRegistered: kissBuffStatsRegistered, hudProviderRegistered: kissBuffHudRegistered,
      },
      family: window.RomanceFamily?.snapshot?.({ includeSocial:true }) || null,
      debug: { ...debug },
      followerSafety: window.NpcFollowing?.snapshot?.() || null, // Mobile-friendly combat cover and follower diagnostics.
    };
  }

  const api = {
    init,
    serialize,
    restore,
    snapshot,
    // Dates
    askEligibility,
    askOnDate,
    startDate,
    setDateMode,
    dismissDate,
    endDate,
    activeDate,
    isOnDateWith,
    isSpouseOuting: () => !!activeSpouseOuting(), // Family children tag along (js/family-kid-clique.js).
    dateHoursLeft,
    commandOptionsFor,
    onActivity,
    // Marriage
    canPropose,
    propose,
    engage,
    completeWedding,
    getSpouse: () => state.spouse ? { ...state.spouse } : null,
    kissSpouse,
    remainingKissHours,
    completeSpouseKiss, // Exposed for deterministic gameplay/test contact assertions.
    acceptSpousePerfumeGift, // Called only after the shared NPC gift transaction consumes an accepted bottle.
    currentKissEffect, // UI/debug reads use the same formula as the ResourceSystem provider.
    activeKissPerfumeEffect, // Alchemy getter integration excludes default and expired kiss buffs.
    getLastDatedNpcId, // Single source of truth for former-partner forms of address, including restored saves.
    spouseDialogueFor, // Event-time read: no mutation of saved NPC nicknames or their authored dialogue.
    startSpouseOuting, endSpouseOuting, activeSpouseOuting, // Consent-based invitation routing and a manual return-home command.
    spouseTownVisitNow, // Farmwork and town scheduling agree on the same visit window.
    getEngagement: () => state.engagement ? { ...state.engagement } : null,
    // Shared helpers for js/romance-family.js
    helpers: {
      cfg, rawDay, hourStamp, clockHour, findWalker, npcRecord, npcName, npcAppearance, playerAppearance,
      appearanceOf, say, toast, converse, persist, nearestWalkable, bedSpot, farmhouseDoorAnchor, householdHomeId, hashInt,
      deps: () => deps,
    },
    _test: { LIKE_RULES, LOSS_RULES, scheduleOverride, tick, dateTarget, spouseTarget, offlineSpouseTarget, getState: () => state },
  };
  window.RomanceSystem = api;
})();
