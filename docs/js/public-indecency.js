// Public indecency: one equipped-article rule, witnessed reactions and a world-member sentence.
(() => {
  'use strict';
  const WATCHHOUSE = 'map_i_watchhouse', CAPTAIN = 'spearhead_unumanuk';
  const CELL = Object.freeze({ col: 7, row: 4, gateCol: 7, gateRow: 6 }); // Authored west cell, clear of its existing bedroll.
  const HOURS = 24, RADIUS = 4, REACTION_COOLDOWN = 15000;
  const LINES = Object.freeze([
    'Dear Breath, <playerName> put something on! A shirt, a hat, anything!',
    'Good Breath! Have you forgotten every piece of clothing you own?',
    'A headband would do! Please, anything at all!',
    'Have some decency! Go and find something to wear.'
  ]);
  let deps, sentence = null, pending = null, entering = false, generation = 0, last = null, nextReactionAt = 0; // Global speech spacing uses the existing ambient scan cadence.
  const reactions = new Map(); // NPC -> last utterance; bounded by the authored roster.
  let poses = new WeakMap(); // Only reacting avatars have an active free-hand pose.
  function init(injected) {
    deps = injected;
    const registry = (window.HobunjiFreeHandPose ||= { providers: new Map() });
    registry.providers.set('public-indecency', coverEyes);
  }
  function isUnclothed(gear) {
    if (!gear?.clothing || typeof gear.clothing !== 'object') return false; // Not yet hydrated is not naked.
    return !Object.values(gear.clothing).some(item => item?.cosmeticId && item.archived !== true);
  }
  function hour() { return Number(deps?.hour?.()); }
  function active() { return !!sentence && (!Number.isFinite(hour()) || hour() < sentence.releaseHour); }
  function locked(mapId, col, row) { return mapId === WATCHHOUSE && col === CELL.gateCol && row === CELL.gateRow && active(); }
  function inside(area, p) { return area === WATCHHOUSE && p && p.x >= 5 && p.x < 9 && p.z >= 3 && p.z < 6.5; }
  function serialize() { return sentence ? { releaseHour: sentence.releaseHour } : null; }
  function restore(data) {
    generation++; pending = null; entering = false; reactions.clear(); poses = new WeakMap();
    sentence = typeof data?.releaseHour === 'number' && Number.isFinite(data.releaseHour) ? { releaseHour: data.releaseHour } : null;
    last = null; nextReactionAt = 0;
  }
  function trace(event, details = {}) {
    last = { event, ...details };
    window.__farmLog?.('[public indecency] ' + event, 'npc');
  }
  function publicArea(area) { return !!area && area !== 'interior' && !/household|bedroom|map_dev_|_den_|_ruin_|_mine_/i.test(area); }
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
    const event = window.AmbientDialogue?.showSocialResponse?.(walker, { text: line, accepted: false, reason: 'public-indecency' });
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
  async function place() {
    if (entering || !active()) return false;
    entering = true;
    const token = generation; // Ignore an old asynchronous placement after character/world replacement.
    try {
      const ok = await deps?.enterCell?.(CELL, () => generation === token && active());
      if (token !== generation) return false;
      if (!ok) { trace('cell-unavailable'); return false; }
      trace('in-custody', { releaseHour: sentence.releaseHour });
      return true;
    } catch (error) {
      if (token === generation) trace('cell-error', { message: String(error?.message || error) });
      return false;
    } finally { if (token === generation) entering = false; }
  }
  async function arrest() {
    if (entering || active() || !Number.isFinite(hour()) || !isUnclothed(deps?.gear?.())) return false;
    entering = true;
    const token = generation;
    try {
      if (!await deps?.prepareCell?.() || token !== generation || !deps?.canArrest?.() ||
          !isUnclothed(deps?.gear?.()) || !pending || !witnessed(pending.walker, deps.area(), deps.position())) return false;
      const issued = deps.issueClothing?.();
      if (!issued) { trace('clothing-unavailable'); return false; }
      sentence = { releaseHour: hour() + HOURS };
      deps.save?.(); // Persist the deadline and current world clock before the placement.
      trace('arrest', { issued: issued.cosmeticId, releaseHour: sentence.releaseHour });
      deps.toast?.('Arrested for public indecency. ' + issued.label + ' issued and equipped. Sentence: 24 hours.', false);
    } catch (error) {
      trace('arrest-error', { message: String(error?.message || error) });
      return false;
    } finally {
      if (token === generation) { entering = false; pending = null; }
    }
    if (token !== generation) return false;
    const ok = await place();
    if (ok) deps.save?.();
    return ok;
  }
  function scan(now, area, walkers, p) {
    if (!deps || !deps.ready?.()) return false;
    if (sentence) {
      if (!active()) {
        sentence = null; pending = null; deps.save?.(); deps.toast?.('Your sentence is complete. You are free to leave.', true);
        trace('released'); return false;
      } else {
        if (!inside(area, p) && !entering && deps.canPlace?.()) void place(); // Restore custody after a teleport or an interrupted travel.
        return false;
      }
    }
    if (!p || inside(area, p) || !publicArea(area) || !isUnclothed(deps.gear?.())) { pending = null; return false; }
    if (entering || !deps.canArrest?.()) return false;
    if (pending) {
      if (!witnessed(pending.walker, area, p)) pending = null;
      else if (now >= pending.at) { void arrest(); return true; }
      else return true;
    }
    // Spearhead has priority over chatter; this is independent of the ordinary daily greeting ledger.
    for (const walker of walkers) {
      if (walker.rec?.id !== CAPTAIN || !witnessed(walker, area, p)) continue;
      speak(walker, 'By the Breath! Public indecency. You are coming with me.', now, false);
      pending = { walker, at: now + 1800 };
      return true;
    }
    if (now < nextReactionAt) return false;
    for (const walker of walkers) {
      const id = walker.rec?.id;
      if (now - (reactions.get(id) ?? -Infinity) < REACTION_COOLDOWN || !witnessed(walker, area, p) ||
          window.AmbientDialogue?.hasSpeechFor?.(id)) continue;
      const line = LINES[Math.floor(Math.random() * LINES.length)].replace('<playerName>', deps.playerName?.() || 'neighbor');
      if (speak(walker, line, now)) { reactions.set(id, now); nextReactionAt = now + 2500; trace('reaction', { npc: id, line }); return true; }
    }
    return false;
  }
  window.PublicIndecency = Object.freeze({ init, isUnclothed, publicArea, active, locked, inside, serialize, restore, place, scan,
    getDebug: () => ({ unclothed: isUnclothed(deps?.gear?.()), sentence: serialize(), remainingHours: active() ? Math.max(0, sentence.releaseHour - hour()) : 0, entering, pending: !!pending, last }),
    CELL, WATCHHOUSE, LINES });
})();
