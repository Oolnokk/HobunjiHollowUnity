// Downed ("Second Wind") state for the player.
//
// Lethal combat damage no longer kills outright: the player goes DOWN with a
// bleed-out timer. While down they can still crawl (js/player-crawl.js: a
// left-side lean crawl pulled by the left arm) and use a ranged weapon, nothing
// else. If an enemy the player or their animal companion damaged dies
// before the timer runs out, the player gets back up with half Health;
// otherwise they die through the normal respawn path.
//
// A downed player is not a target: player._downed makes enemies disengage
// (the same convention as a time-consensus knockout), and nothing that hits them
// shortens the timer. The companion's order while down (fight, or revive the
// owner) belongs to js/companion-command-wheel.js.
//
// Hitting an enemy with a ranged weapon while down focuses the companion on
// that enemy (CompanionDowned / updateCompanions read getFocusTarget), and the
// Guardian Fury companion perk boosts the companion for as long as this state
// lasts (CompanionResilience reads isDowned).
//
// Only combat damage (damagePlayer) and damage-over-time ticks put the player
// down. Drowning, hazards and scripted deaths still call respawnPlayer directly.
(() => {
  'use strict';

  const CONFIG = Object.freeze({
    bleedOutSeconds: 25,        // Full bar: assisted revival threshold.
    initialBleedOutSeconds: 15, // Natural time to land a kill, receive help, or crawl to a downed companion and get it up.
    revivePulseSeconds: 0.5,    // One completed half-second of valid rescue.
    reviveSecondsPerPulse: 1,   // Added to the same countdown per rescue pulse.
    reviveHealthFraction: 0.5,  // Health restored by Second Wind.
    reviveInvulnSeconds: 1.5,
    downedHealth: 1,            // Health held while down so vitals never see a "dead" player.
    giveUpHoldSeconds: 1.5,     // Continuous held Dodge time required to voluntarily respawn.
  });
  const SOFT_DEATH_REASONS = new Set(['resource-tick']); // handlePlayerDeath reasons that go down instead of dying (bleeding/burning/poison).

  let deps = null; // { player, showToast, die, forceRangedTool }
  let state = null; // { remainingS, totalS, focus, giveUpHeld, giveUpHoldS, giveUpStartedAtMs } while down.
  let hud = null; // { root, text, fill, hint, giveUpFill }
  let hudKey = ''; // Last HUD text, binding, and percentages written, so idle frames make no DOM writes.
  let focusGuardsInstalled = false; // init() installs blur/visibility hold-cancel listeners exactly once.
  let lastEvent = null; // Diagnostics.
  let lastKillDecision = null; // Mobile diagnostics: latest death evaluated for Second Wind.
  const teamParticipants = new WeakSet(); // Lifetime participation per creature instance; no retention after despawn or inheritance by a new spawn.

  const herdCombatants = new WeakSet(); // Lifetime combat eligibility for shared-herd defenders, including after retreat.

  function init(injected) {
    deps = injected;
    if (focusGuardsInstalled || typeof window.addEventListener !== 'function') return;
    window.addEventListener('blur', () => setGiveUpHeld(false));
    if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', () => {
      if (document.hidden) setGiveUpHeld(false);
    });
    focusGuardsInstalled = true;
  }

  function isDowned() { return !!state; }

  function now() { return performance.now(); }

  // Downing wakes the player out of prone: updateMovement returns through
  // updateProneState before PlayerCrawl.step is consumed, and prone recovery
  // refuses while _downed, so a prone downing was movement-locked until
  // bleed-out. Airborne/fall owners keep the body until landing; update()
  // retries the wake once settled so gravity is never cancelled mid-fall.
  function wakeFromProne(player) {
    if (!player) return false;
    const airborne = player._freeJump?.phase === 'air' || player._freeJump?.phase === 'rope'
      || !!player._knockbackLedgeAir // Mid ledge crossing: its knockback/throw timer is what starts the descent.
      || !!player._knockbackLedgeFall || (player.climbing && player._climbFall);
    if (airborne) return false;
    const wasProne = !!player.prone;
    player.prone = false;
    player._temporaryKnockdownProne = false;
    player.somersaultRecovering = false;
    player.proneThrowT = 0; player.proneThrowVX = 0; player.proneThrowVY = 0;
    player.knockbackT = 0; player.knockbackVX = 0; player.knockbackVY = 0;
    window.ResourceSystem?.clearTimedDebuff?.(player, 'knockdown');
    window.ResourceSystem?.clearWindblownProne?.(player);
    if (wasProne) window.ImpactRagdollPlayback?.stop?.(); // Release the held break-throw rig, as respawn does.
    return true;
  }

  function tryDown(reason = 'damage') {
    if (!deps) return false;
    if (state) return true;
    if (window.CombatTutorial?.active?.()) return false; // The tutorial has its own reset path in respawnPlayer.
    state = { remainingS: CONFIG.initialBleedOutSeconds, totalS: CONFIG.bleedOutSeconds, focus: null, giveUpHeld: false, giveUpHoldS: 0, giveUpStartedAtMs: null };
    window.PlayerCrawl?.setActive(true);
    const player = deps.player;
    player._downed = true; // Enemies skip _downed actors (js/combat/enemy-pet-targeting.js and friends).
    player.health = CONFIG.downedHealth;
    player.vx = 0; player.vy = 0;
    player.invulnUntil = 0;
    wakeFromProne(player); // Crawl must be reachable from the first downed frame.
    window.Combat?.cancelAllStaged?.();
    window.BandageSystem?.cancel?.('downed');
    const ride = window.Mounts?.rideState;
    if (ride === 'mounted' || ride === 'rushingIn') window.Mounts.toggleMount(); // Starts the dismount; the player cannot ride while down.
    const hasRanged = deps.forceRangedTool?.() === true;
    lastEvent = { type: 'down', reason, hasRanged, at: Date.now() };
    const petHint = window.CompanionDowned?.liveDownedActors?.().length ? ' Or crawl to your fallen companion and hold Interact: once up, it will revive you.' : '';
    deps.showToast?.((hasRanged
      ? '⚠️ You are down! Crawl and shoot — get a kill or let an ally fill your revival bar.'
      : '⚠️ You are down with no ranged weapon! A wounded enemy dying, your companion fighting, or an ally reviving you can save you.') + petHint, false);
    return true;
  }

  // handlePlayerDeath hook (vitals ticks, scripted callers). True = handled.
  function interceptDeath(reason) {
    if (!deps) return false;
    if (state) { deps.player.health = CONFIG.downedHealth; return true; } // Bleeding while down never ends the state early.
    return SOFT_DEATH_REASONS.has(reason) ? tryDown(reason) : false;
  }

  // Leaving the downed state; a time-consensus knockout keeps its own flag.
  function clearDownedFlag() {
    if (deps?.player) deps.player._downed = !!deps.player._timeKnockedOut;
  }

  function secondWind(reason, opts) {
    if (!state) return false;
    const player = deps.player;
    const max = window.ResourceSystem?.getEffectiveMax?.(player, 'health') || player.maxHealth || 100;
    state = null;
    clearDownedFlag();
    wakeFromProne(player); // Revive never returns control while still prone-locked.
    window.PlayerCrawl?.setActive(false);
    const fraction = Number.isFinite(opts?.healthFraction) ? opts.healthFraction : CONFIG.reviveHealthFraction; // Warm Vigil raises it for a companion revive.
    player.health = Math.max(1, Math.round(max * fraction));
    player.invulnUntil = now() + CONFIG.reviveInvulnSeconds * 1000;
    window.Rootledoots?.noteDown?.(null, 0); // A rescued player must not carry old ambush overkill into a later unrelated death.
    lastEvent = { type: 'second-wind', reason, at: Date.now() };
    deps.showToast?.(reason === 'companion-revive' ? `🐾 ${opts?.rescuerName || 'Your companion'} got you back up!` : reason === 'tribal-rescue' ? 'A friendly tribal hunter helped you back up!' : reason === 'assisted-revive' ? 'An ally helped you back up!' : '💨 Second Wind! You get back up.', true);
    refreshHud();
    return true;
  }

  // Valid rescuers submit completed half-second pulses; the ordinary countdown never pauses.
  function applyRevivePulses(pulses, reason = 'assisted-revive', opts) {
    if (!state || state.remainingS <= 0 || !Number.isSafeInteger(pulses) || pulses <= 0) return false;
    state.remainingS = Math.min(state.totalS, state.remainingS + pulses * CONFIG.reviveSecondsPerPulse);
    if (state.remainingS >= state.totalS - 1e-9) return secondWind(reason, opts); // Floating-point frame sums must not cost an extra pulse.
    refreshHud();
    return false;
  }

  // The shared Dodge press/release dispatcher (and touch Dodge pointer) own
  // the hold. A release, focus loss, or input cancellation must start over.
  function setGiveUpHeld(held) {
    if (!state) return false;
    const nextHeld = held === true; // Used to avoid re-arming the hold on repeated keydown/controller poll.
    if (state.giveUpHeld === nextHeld) return true;
    state.giveUpHeld = nextHeld;
    state.giveUpStartedAtMs = nextHeld ? now() : null; // Wall-clock start avoids stretching a 1.5 s hold when mobile game-frame dt is capped.
    if (!nextHeld) state.giveUpHoldS = 0;
    refreshHud();
    return true;
  }

  function giveUp() {
    if (!state) return false;
    state = null;
    clearDownedFlag();
    window.PlayerCrawl?.setActive(false);
    lastEvent = { type: 'give-up', at: Date.now() }; // Mobile diagnostics distinguish voluntary respawn from bleed-out.
    refreshHud();
    deps.player.health = 0;
    deps.die?.('give-up'); // Preserve the existing checkpoint/farm respawn logic.
    return true;
  }

  function bleedOut() {
    if (!state) return;
    state = null;
    clearDownedFlag();
    window.PlayerCrawl?.setActive(false);
    lastEvent = { type: 'bleed-out', at: Date.now() };
    refreshHud();
    deps.die?.('bleed-out');
  }

  function dieImmediately(reason = 'scripted') {
    if (!deps?.player || typeof deps.die !== 'function') return false;
    reset(); // A fatal scripted finisher cannot leave Second Wind, crawl, or its HUD active.
    lastEvent = { type: 'instant-death', reason, at: Date.now() }; // Visible in mobile diagnostics for lethal Headtaker grabs.
    deps.player.health = 0; // The existing respawn callback sees a genuine fatal state, even through prior invulnerability.
    deps.die(reason); // Same respawn/death path as bleed-out; never enter tryDown.
    return true;
  }

  // Explicit actors always win over legacy hints; only the old creature-hit
  // entry point may infer an anonymous player attack. Ambient damage cannot.
  function teamSource(target, opts, allowLegacy) {
    const local = window.ActorRegistry?.getLocalPlayer?.() || deps?.player; // The reward/HUD authority is local-player scoped.
    if (!target || !local || target === local || window.ActorRegistry?.isPlayer?.(target) ||
        target.isCompanion || target._deathTransitionStarted || opts?.environmentalImpact === true) return null;
    const attacker = opts?.killCreditAttacker || opts?.attacker; // Hazards may pass reward-only ownership without changing their combat semantics.
    if (attacker === local) return 'player';
    const companion = attacker || (typeof opts?.fromCompanion === 'object' ? opts.fromCompanion : null);
    if (companion) {
      if (companion.banditCompanion || companion.isCompanion !== true) return null;
      const owner = window.ActorRegistry?.ownerOf?.(companion) || companion.master || companion.owner;
      return (owner ? owner === local : opts?.friendlyFire !== true && opts?.factionCombat !== true) ? 'companion' : null;
    }
    if (opts?.environmental || opts?.friendlyFire || opts?.factionCombat ||
        (opts && Object.hasOwn(opts, 'attacker'))) return null;
    if (opts?.fromCompanion === true) return 'companion'; // Legacy companion-only hit hint.
    return allowLegacy ? 'player' : null;
  }

  // Both territorial and shared-herd wildlife can fight with def.hostile=false.
  function isCombatEnemy(target) {
    return !!target && (target.def?.hostile !== false || target._territorialBehavior?.phase === 'fight' || target._territorialBehavior?.hasFought === true || herdCombatants.has(target));
  }

  function noteHerdCombatant(target) {
    if (target && !target.isCompanion) herdCombatants.add(target); // SharedHerdCombat alone marks real group fights; damage participation is still separately required.
  }

  // AI keeps its recent-hit semantics, but progression only records an
  // actual positive contribution from the resource or impact transaction.
  function noteTeamHit(target, opts, contributed = true) {
    const source = teamSource(target, opts, contributed || opts?.killCreditLegacyAttack === true); // Anonymous non-contributing notifications cannot tag ambient hits for AI.
    if (!source) return;
    target._teamHitAt = now(); // Existing AI readers retain their original clock and recency semantics.
    if (contributed) teamParticipants.add(target);
    if (state && opts?.ranged && source === 'player' && target.health > 0 && isCombatEnemy(target)) state.focus = target;
  }

  function recordDamageContribution(target, opts, amount) {
    if (!(Number.isFinite(amount) && amount > 0) || !teamSource(target, opts, opts?.killCreditLegacyAttack === true)) return false;
    target._teamHitAt = now(); // Also covers source-tagged resource hits that bypass damageCreature.
    teamParticipants.add(target);
    if (target.isTribeHunter || target.isPorakanekiHunter) window.PorakanekiFactionRules?.noteTeamDamage?.(target); // Actual owned damage classifies neutral first blood before lethal cleanup.
    return true;
  }

  function clearTeamParticipation(target) {
    if (!target) return;
    teamParticipants.delete(target); // Called only on fresh resource initialization, never on healing or another actor's hit.
    herdCombatants.delete(target); // A reused creature must not inherit the previous life's combat eligibility.
    delete target._teamHitAt;
  }

  // Shared credit lasts for the creature's life; the final damage source and
  // whether death came from a resource tick no longer matter.
  function isTeamKill(creature) {
    return !!creature && !creature.isCompanion && teamParticipants.has(creature);
  }

  // transitionCreatureToDeath calls this for every non-companion death.
  function noteKill(creature) {
    if (!creature || creature.isCompanion) return;
    const participated = isTeamKill(creature); // The same predicate is used for progression rewards.
    const hostile = isCombatEnemy(creature);
    lastKillDecision = { target: creature.id || creature.def?.key || null, participated, hostile, downed: !!state, territorialPhase: creature._territorialBehavior?.phase || null, herdCombatant: herdCombatants.has(creature), affliction: creature._deathByAffliction === true };
    if (!state || !hostile || !participated) return;
    secondWind('kill');
  }

  function getFocusTarget() {
    const focus = state?.focus;
    if (!focus) return null;
    if (!(focus.health > 0) || focus._deathTransitionStarted) { state.focus = null; return null; }
    return focus;
  }

  // Only the ranged weapon works while down.
  function allowsAction(heldMode, activeTool) {
    return !state || (heldMode === 'tool' && activeTool === 'ranged');
  }

  function hudEls() {
    if (hud || typeof document === 'undefined') return hud;
    const root = document.createElement('div');
    root.id = 'playerDownedHud';
    root.style.cssText = 'position:fixed;inset:0;z-index:55;pointer-events:none;display:none;box-shadow:inset 0 0 140px rgba(170,0,0,.6);';
    const panel = document.createElement('div');
    panel.style.cssText = 'position:absolute;top:22%;left:50%;transform:translateX(-50%);min-width:220px;text-align:center;padding:8px 16px;border-radius:12px;background:rgba(25,6,6,.8);border:1px solid rgba(255,90,70,.7);color:#ffd2c8;font:800 15px system-ui,sans-serif;';
    const text = document.createElement('div');
    const track = document.createElement('div');
    track.style.cssText = 'margin-top:6px;height:6px;border-radius:3px;background:rgba(255,255,255,.18);overflow:hidden;';
    const fill = document.createElement('div');
    fill.style.cssText = 'height:100%;width:100%;background:#ff5a46;';
    track.appendChild(fill);
    panel.appendChild(text);
    panel.appendChild(track);
    root.appendChild(panel);
    const hintWrap = document.createElement('div'); // Bottom-center prompt remains visible throughout the downed state.
    hintWrap.style.cssText = 'position:absolute;bottom:max(18px,env(safe-area-inset-bottom));left:var(--play-center,50%);transform:translateX(-50%);max-width:calc(100vw - 24px);width:max-content;text-align:center;color:#fff;font:700 clamp(16px,2.3vw,23px)/1.25 "KhymeryyanRomanLetters+Numbers","DM Mono",monospace;text-shadow:0 2px 5px #000,0 0 14px #000;letter-spacing:.03em;';
    const hint = document.createElement('div'); // Binding-aware "Hold <input> to respawn" text, updated on device/binding changes.
    const giveUpTrack = document.createElement('div'); // Visible hold progress separate from the existing bleed-out timer.
    giveUpTrack.style.cssText = 'height:4px;margin:8px auto 0;max-width:240px;border-radius:3px;background:rgba(255,255,255,.23);overflow:hidden;';
    const giveUpFill = document.createElement('div'); // Fills only while Dodge stays continuously pressed.
    giveUpFill.style.cssText = 'height:100%;width:0%;background:#ffe3bb;';
    giveUpTrack.appendChild(giveUpFill);
    hintWrap.appendChild(hint);
    hintWrap.appendChild(giveUpTrack);
    root.appendChild(hintWrap);
    document.body?.appendChild(root);
    hud = { root, text, fill, hint, giveUpFill };
    return hud;
  }

  function refreshHud() {
    const secs = state ? Math.max(0, Math.ceil(state.remainingS)) : 0;
    const pct = state ? Math.round((state.remainingS / state.totalS) * 100) : 0;
    const holdPct = state ? Math.round(100 * state.giveUpHoldS / CONFIG.giveUpHoldSeconds) : 0; // Quantized hold progress avoids redundant per-frame DOM writes.
    const dodgeLabel = state ? (window.ActionPromptUI?.actionPromptGlyph?.('dodge', '💨') || 'Dodge') : ''; // Uses live desktop/controller bindings and touch device state.
    const key = state ? `${secs}|${pct}|${holdPct}|${dodgeLabel}` : '';
    if (key === hudKey) return;
    hudKey = key;
    const els = hudEls();
    if (!els) return;
    els.root.style.display = state ? 'block' : 'none';
    if (!state) return;
    const downText = `DOWN — get a kill or receive help (${secs}/${state.totalS}s)`;
    const hintText = `Hold ${dodgeLabel} to respawn`; // The companion order has its own arch button (js/companion-command-wheel.js).
    if (els.text.textContent !== downText) els.text.textContent = downText;
    if (els.hint.textContent !== hintText) els.hint.textContent = hintText;
    const bleedWidth = pct + '%';
    const holdWidth = holdPct + '%';
    if (els.fill.style.width !== bleedWidth) els.fill.style.width = bleedWidth;
    if (els.giveUpFill.style.width !== holdWidth) els.giveUpFill.style.width = holdWidth;
  }

  // Once per un-paused frame.
  function update(dt) {
    if (!deps || !state) { if (hudKey) refreshHud(); return; }
    const player = deps.player;
    if (player.prone) wakeFromProne(player); // Landing from an airborne downing completes the deferred wake.
    player.health = CONFIG.downedHealth; // Regeneration and damage-over-time cannot move it while down.
    state.remainingS -= dt;
    state.hitWindowS = Math.max(0, state.hitWindowS - dt); // Game time, so pausing does not spend the window.
    if (state.remainingS <= 1e-9) { bleedOut(); return; }
    if (state.giveUpHeld && state.giveUpStartedAtMs !== null) {
      state.giveUpHoldS = Math.min(CONFIG.giveUpHoldSeconds, Math.max(0, (now() - state.giveUpStartedAtMs) / 1000));
      if (state.giveUpHoldS >= CONFIG.giveUpHoldSeconds) { giveUp(); return; }
    }
    refreshHud();
  }

  // Death/respawn, save load, or scripted resets clear the state silently.
  function reset() {
    if (state) clearDownedFlag();
    state = null;
    window.PlayerCrawl?.setActive(false);
    refreshHud();
  }

  window.PlayerDowned = Object.freeze({
    CONFIG,
    init,
    update,
    isDowned,
    bleedOut: () => state && { remainingS: state.remainingS, totalS: state.totalS }, // For the other windows of a co-op session.
    tryDown,
    setGiveUpHeld,
    dieImmediately,
    interceptDeath,
    secondWind,
    applyRevivePulses,
    noteTeamHit,
    noteHerdCombatant,
    recordDamageContribution,
    clearTeamParticipation,
    noteKill,
    isTeamKill, // Kill attribution shared with HobunjiActivityEvents.emitCreatureKilled (dates, likes).
    getFocusTarget,
    allowsAction,
    reset,
    debugSnapshot: () => ({ downed: !!state, remainingS: state?.remainingS ?? 0, totalS: state?.totalS ?? 0, giveUpHeld: state?.giveUpHeld || false, giveUpHoldS: state?.giveUpHoldS ?? 0, focus: state?.focus?.id || null, lastEvent, lastKillDecision }),
  });
})();
