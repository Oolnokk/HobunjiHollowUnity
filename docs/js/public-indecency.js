// Public indecency: offence policy and witnessed reactions; pursuit and custody are separate shared owners.
(() => {
  'use strict';
  const CAPTAIN = 'spearhead_unumanuk';
  const PUBLIC_INTERIORS = new Set(['map_i_kunjis_potions_F1','map_i_general_store','map_i_temple','map_i_inn','map_i_inn_F2','map_i_watchhouse','map_i_watchhouse_arena','map_i_carpenters','map_i_smithy','map_i_stable','map_i_researchers_tent','map_i_ikmc_outpost']); // Public venues; unclassified interiors are private.
  const RADIUS = 4, REACTION_COOLDOWN = 15000;
  const LINES = Object.freeze([
    'Dear Breath, <playerName> put something on! A shirt, a hat, anything!',
    'Good Breath! Have you forgotten every piece of clothing you own?',
    'A headband would do! Please, anything at all!',
    'Have some decency! Go and find something to wear.'
  ]);
  let deps, last = null, nextReactionAt = 0; // Reaction cooldown is independent of pursuit and custody.
  const reactions = new Map(); // NPC -> last utterance; bounded by the authored roster.
  let poses = new WeakMap(); // Only reacting avatars have an active free-hand pose.
  function init(injected) {
    deps = injected;
    const registry = (window.HobunjiFreeHandPose ||= { providers: new Map() });
    registry.providers.set('public-indecency', coverEyes);
    window.GuardSystem.registerOffence('public-indecency', {
      eligible: (area, p) => publicArea(area) && !!p && isUnclothed(deps.gear()),
      isGuard: walker => walker?.rec?.id === CAPTAIN,
      dialogue: 'By the Breath! Public indecency. You are coming with me.',
      onDetect: walker => speak(walker, 'You there! Stop!', performance.now(), false),
      onCapture: async (_walker, valid) => {
        if (!valid()) return;
        const prepared = await window.JailSystem.prepare('watchhouse-west');
        if (!valid()) return; // No late mutations after changing world or character.
        if (!prepared) { trace('cell unavailable'); return; }
        const staged = deps.issueClothing();
        if (!staged) { trace('clothing unavailable'); return; }
        let committed = false; // One synchronous save commits both gear and custody.
        try {
          committed = window.JailSystem.sentenceFor({ facilityId: 'watchhouse-west', offenceId: 'public-indecency', hours: 24, includeGear: true });
        } finally { if (!committed) staged.rollback(); }
        if (!committed) { trace('arrest save failed'); return; }
        const issued = staged.article;
        staged.finish();
        trace('arrest', { issued: issued.cosmeticId });
        deps.toast('Arrested for public indecency. ' + issued.label + ' issued and equipped. Sentence: 24 hours.', false);
      },
    });
  }
  function isUnclothed(gear) {
    if (!gear?.clothing || typeof gear.clothing !== 'object') return false; // Not yet hydrated is not naked.
    return !Object.values(gear.clothing).some(item => item?.cosmeticId && item.archived !== true);
  }
  function reset() { reactions.clear(); poses = new WeakMap(); last = null; nextReactionAt = 0; }
  function trace(event, details = {}) {
    last = { event, ...details };
    window.__farmLog?.('[public indecency] ' + event, 'npc');
  }
  function publicArea(area) {
    if (!area) return false;
    const override = deps?.publicOverride?.(area); // Explicit authored map opt-in/out.
    return typeof override === 'boolean' ? override : PUBLIC_INTERIORS.has(area) || area === 'town' || deps?.isPublicExterior?.(area) === true;
  }
  function witnessed(walker, area, p) {
    const id = walker?.rec?.id, pos = walker?.root?.position;
    if (!id || walker.rec.isChild || walker.animalDef || walker.area !== area || !walker.root.parent ||
        walker.root.visible === false || walker._npcLodFar || walker._bedLieActive ||
        walker.currentScheduleTarget?.pose === 'lie' || window.NpcInteractionPolicy?.isPassiveGreatFey?.(id) ||
        window.HobunjiDrunkGameplayBridge?.isNpcBlackedOut?.(id) || !pos ||
        Math.hypot(pos.x - p.x, pos.z - p.z) > RADIUS) return false;
    return deps?.canWitness?.(walker) === true;
  }
  function speak(walker, line, now, pose = true) {
    const event = window.AmbientDialogue?.showSocialResponse?.(walker, { text: line, accepted: false, reason: 'public-indecency', vocabulary: false });
    if (!event) return false;
    const avatar = walker.avatarGroup;
    if (pose && avatar) {
      const duration = Math.max(1000, Number(event.durationMs) || 4000); // Raise, hold and lower during the actual speech.
      poses.set(avatar, { start: now, end: now + duration, sides: {
        left: { targetLocal: null, rotationDeg: { pitch: -75, yaw: 0, roll: -15 }, overridden: true },
        right: { targetLocal: null, rotationDeg: { pitch: -75, yaw: 0, roll: 15 }, overridden: true }
      } });
    }
    return true;
  }
  function coverEyes(parent, side, height, record) {
    const avatar = record?.avatarRoot, state = avatar && poses.get(avatar);
    if (!state) return null;
    const now = performance.now(), rig = avatar.userData?.neckRig, handRig = record.rig;
    if (now >= state.end) { poses.delete(avatar); return null; }
    if (!isUnclothed(deps?.gear?.()) || !rig?.neckJoint || !rig.headCentroidLocal || !rig.neckLocal || !handRig?.group) return null;
    const pose = state.sides[side];
    if (!pose) return null;
    const target = pose.targetLocal ||= new record.THREE.Vector3(); // One reusable local contact per reacting hand.
    const width = Number(avatar.userData?.portraitModelWidth) || height;
    target.copy(rig.headCentroidLocal).sub(rig.neckLocal);
    target.x += (side === 'left' ? -1 : 1) * width * .065;
    target.y += height * .025;
    target.z += height * .055;
    rig.neckJoint.localToWorld(target);
    handRig.group.worldToLocal(target);
    const blend = Math.min(1, (now - state.start) / 260, (state.end - now) / 300);
    pose.targetWeight = Math.max(0, blend); // Existing free-hand solver blends from its live neutral anchor.
    return pose;
  }
  function scan(now, area, walkers, p) {
    if (!deps || !deps.ready() || !p || window.JailSystem.active() || !publicArea(area) ||
        !isUnclothed(deps.gear()) || !deps.canArrest()) return false;
    if (now < nextReactionAt) return false;
    for (const walker of walkers) {
      const id = walker.rec?.id;
      if (window.GuardSystem?.isPursuing?.(id)) continue;
      if (now - (reactions.get(id) ?? -Infinity) < REACTION_COOLDOWN || !witnessed(walker, area, p) ||
          window.AmbientDialogue?.hasSpeechFor?.(id)) continue;
      const line = LINES[Math.floor(Math.random() * LINES.length)].replace('<playerName>', deps.playerName?.() || 'neighbor');
      if (speak(walker, line, now)) { reactions.set(id, now); nextReactionAt = now + 2500; trace('reaction', { npc: id, line }); return true; }
    }
    return false;
  }
  window.PublicIndecency = Object.freeze({ init, reset, isUnclothed, publicArea, scan,
    getDebug: () => ({ unclothed: isUnclothed(deps?.gear?.()), last }), LINES });
})();
