// PlayerPoseStream: one player's rendered pose, as data another window can put on that player's body.
//
// It does NOT describe what the player is doing ("swinging a hatchet, combo step 2"). It copies what this window
// just drew: body height/yaw/lean, both hands, and the planes of whatever is in them, all relative to the body.
// So every weapon, stance, combo, jump, dodge, aim, drink and crawl is carried without a second copy of any pose math
// (js/combat/shared-attack-pose.js stays the only place swings are solved), and anything new works by itself.
//
//   sender:    PlayerPoseStream.request(done)   -> done(pose | null) from inside the next drawn frame
//   transport: plain JSON-able data, see capture()
//   receiver:  PlayerPoseStream.blend(a, b, k, out) -> in-between pose
//              PlayerPoseStream.apply(walker, pose, gear) / release(walker)   (called by js/remote-player-avatar.js)
//
// Frame of reference: the body's floor origin, turned by the body's yaw. Each window turns the flat portrait away from
// its own camera, so a body can face a few degrees differently in two windows; hands and weapon stay on the body.
(() => {
  'use strict';
  if (window.PlayerPoseStream) return;

  const THREE = window.THREE;
  const FLAG = Object.freeze({ AIRBORNE: 1, MOUNTED: 2 });
  const TOOL = Object.freeze({ END_FLIP: 1, LOADED: 2, LIT: 4 });
  const BUSY_TILES = 0.02;        // A hand or weapon moving this far between two captures counts as "in motion".
  const TILT_EPSILON = 0.9999;    // |w| of the lean quaternion above this is upright (about 1.6 degrees).
  const SIDES = ['left', 'right'];

  let deps = null;                // See init().
  let pending = null;
  let scheduled = false;          // The composer holds our callback until the next draw, even if the request was cancelled.
  let busy = false, lastHand = null;
  const shown = new Map();        // walker -> { tool, off, item, tilted, legYaw, hands }

  // deps: { TILE, getPlayer, getPlayerMesh, getHandRig, getToolMesh, getHeldItemPlane, getHeldItemKey, getToolLook(key), getToolKeys,
  //         getSeat, makeHeldItemPlane(key), disposeHeldItemPlane(plane) }
  function init(injected) { deps = injected; }

  // ── Reading the local player ──────────────────────────────────────────
  const v = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(), forward = new THREE.Vector3(), m = new THREE.Matrix4();
  const up = new THREE.Vector3(0, 1, 0);
  const bodyP = new THREE.Vector3(), bodyQ = new THREE.Quaternion(), yawQ = new THREE.Quaternion(), yawInv = new THREE.Quaternion();
  const r3 = value => Math.round(value * 1000) / 1000;
  const r4 = value => Math.round(value * 10000) / 10000;

  // Reads matrixWorld exactly as the draw left it. Never refresh it here: weapon stances are put in by the tool holder's own
  // updateMatrixWorld (js/weapon-tool-stances.js), and updateWorldMatrix would go around them.
  // [x, y, z, qx, qy, qz, qw] and, with scale, [.., sx, sy, sz], relative to the body frame.
  function relative(node, withScale) {
    m.copy(node.matrixWorld).decompose(v, q, s);
    v.sub(bodyP).applyQuaternion(yawInv);
    q.premultiply(yawInv);
    const out = [r3(v.x), r3(v.y), r3(v.z), r4(q.x), r4(q.y), r4(q.z), r4(q.w)];
    if (withScale) out.push(r3(s.x), r3(s.y), r3(s.z));
    return out.every(Number.isFinite) ? out : null;
  }

  function isAirborne(player) {
    return !!((player._freeJump && player._freeJump.phase !== 'supported') || Number.isFinite(player.lungeFlightWorldY)
      || player._knockbackLedgeAir || player._knockbackLedgeFall);
  }

  // Short keys: this is sent 20 to 40 times a second.
  //   o [dx, y, dz]  body origin: offset from the player's map position, and real world height
  //   w yaw   t lean quaternion (absent when upright)   f flags   c [phase, activity, blend] downed crawl
  //   e [seatY, normalDeg, footprintHalfDepth, anchorZ] the chair they sit on, for the bent legs
  //   l / r   left and right hand
  //   k, kf, m, n   tool key, tool flags, its plane, and the second one when dual wielding
  //   i, im   held bag item and its plane
  //   p [inward, yaw, head yaw, head pitch] the animal on their shoulder (js/coop-shoulder-pets.js)
  function capture() {
    const player = deps.getPlayer(), mesh = deps.getPlayerMesh();
    if (!player || !mesh?.parent || mesh.visible === false) return null;
    mesh.matrixWorld.decompose(bodyP, bodyQ, s);
    forward.set(0, 0, 1).applyQuaternion(bodyQ);
    const yaw = Math.hypot(forward.x, forward.z) > 0.05 ? Math.atan2(forward.x, forward.z) : mesh.rotation.y;
    yawQ.setFromAxisAngle(up, yaw); yawInv.copy(yawQ).invert();
    const pose = { o: [r3(bodyP.x - player.x / deps.TILE), r3(bodyP.y), r3(bodyP.z - player.y / deps.TILE)], w: r4(yaw) };
    if (![pose.w, ...pose.o].every(Number.isFinite)) return null;
    q.copy(yawInv).multiply(bodyQ);
    if (Math.abs(q.w) < TILT_EPSILON) pose.t = [r4(q.x), r4(q.y), r4(q.z), r4(q.w)];
    const mounted = window.Mounts?.isMountedActor?.(player) === true; // Their mount is its own copy (js/coop-creatures.js); the legs hang still on it.
    if (mounted || isAirborne(player)) pose.f = (isAirborne(player) ? FLAG.AIRBORNE : 0) | (mounted ? FLAG.MOUNTED : 0);
    const seat = deps.getSeat?.();
    if (seat) pose.e = [seat.seatY, seat.normalDeg, seat.footprintHalfDepth, seat.anchorZ].map(value => r3(Number(value) || 0));
    const crawl = window.PlayerCrawl?.isActive?.() ? window.PlayerCrawl.debugSnapshot() : null;
    if (crawl) pose.c = [r3(crawl.phase), r3(crawl.activity), r3(crawl.blend)];

    const tool = deps.getToolMesh(), plane = tool?.userData?.toolPlane, key = tool?.userData?.itemKey;
    if (plane && key) {
      const copies = window.HobunjiDualWieldWeaponVisuals?.drawnCopiesOf?.(plane);
      pose.k = key;
      pose.kf = (tool.userData.toolEndFlipBase ? TOOL.END_FLIP : 0) | (window.RangedWeapons?.isLoaded?.(key) !== false ? TOOL.LOADED : 0)
        | (window.AdventuringTools?.isLit?.() ? TOOL.LIT : 0);
      pose.m = relative(copies?.main || plane, true);
      if (copies?.off) pose.n = relative(copies.off, true);
      if (!pose.m) { delete pose.k; delete pose.m; }
    }
    const item = deps.getHeldItemPlane(), itemKey = deps.getHeldItemKey();
    if (item && itemKey && item.visible !== false) { pose.im = relative(item, true); if (pose.im) pose.i = itemKey; else delete pose.im; }

    // Free hands swing with the walk by themselves on the other side; they are only sent when they hold or do something.
    if (pose.k || pose.i || pose.c || player.lunging || window.MusicMinigame?.state?.active) {
      const rig = deps.getHandRig();
      for (const side of SIDES) {
        const node = rig?.getHandPoseNode?.(side);
        if (node) pose[side === 'left' ? 'l' : 'r'] = relative(node, false);
      }
    }
    const pet = window.CoopShoulderPets?.drawnPose?.(yaw);
    if (pet) pose.p = pet;
    noteMotion(pose);
    return pose;
  }

  function noteMotion(pose) {
    const hand = pose.m || pose.im || pose.r || null;
    busy = !!hand && !!lastHand && (Math.hypot(hand[0] - lastHand[0], hand[1] - lastHand[1], hand[2] - lastHand[2]) > BUSY_TILES
      || Math.abs(hand[3] * lastHand[3] + hand[4] * lastHand[4] + hand[5] * lastHand[5] + hand[6] * lastHand[6]) < 0.998);
    lastHand = hand;
  }

  // done() runs inside the next drawn world frame, the only moment the body, hands and weapon are all in the pose shown
  // on screen. Returns false (and never calls done) when a capture is already waiting or cannot be made.
  function request(done) {
    if (!deps || pending) return false;
    // After a cancel the composer still holds our callback, so the new request is answered by that one.
    if (!scheduled && !window.PlayerBodyTransformComposer?.captureNextRenderTransforms?.(onDrawn)) return false;
    scheduled = true;
    pending = done;
    return true;
  }
  function onDrawn() {
    scheduled = false;
    const done = pending;
    if (!done) return;
    pending = null;
    let pose = null;
    try { pose = capture(); } catch (error) { console.warn('[pose-stream] capture failed', error); }
    done(pose);
  }
  // True when a request was still waiting: nothing was drawn since.
  function cancel() { const waiting = !!pending; pending = null; return waiting; }

  // How the tools in this player's slots look (mastery fire, plating), for the other windows' copies.
  function gearLooks() {
    const looks = {};
    for (const key of deps?.getToolKeys?.() || []) if (key) looks[key] = deps.getToolLook(key);
    return looks;
  }

  // ── In between two received poses ─────────────────────────────────────
  const isPlacement = (value, length) => Array.isArray(value) && value.length === length && value.every(Number.isFinite);
  const PLACEMENTS = Object.freeze({ l: 7, r: 7, m: 10, n: 10, im: 10 });

  // A pose from another window is used only if it has the expected shape.
  function valid(pose) {
    if (!pose || typeof pose !== 'object' || !isPlacement(pose.o, 3) || !Number.isFinite(pose.w)) return false;
    if (pose.t && !isPlacement(pose.t, 4)) return false;
    if ((pose.c && !isPlacement(pose.c, 3)) || (pose.e && !isPlacement(pose.e, 4)) || (pose.p && !isPlacement(pose.p, 4))) return false;
    for (const key in PLACEMENTS) if (pose[key] && !isPlacement(pose[key], PLACEMENTS[key])) return false;
    return (pose.k == null || typeof pose.k === 'string') && (pose.i == null || typeof pose.i === 'string');
  }

  function mix(a, b, k, out, quaternionAt) {
    out.length = a.length;
    for (let i = 0; i < a.length; i++) out[i] = a[i] + (b[i] - a[i]) * k;
    if (quaternionAt < 0) return out;
    const j = quaternionAt;
    const sign = a[j] * b[j] + a[j + 1] * b[j + 1] + a[j + 2] * b[j + 2] + a[j + 3] * b[j + 3] < 0 ? -1 : 1; // The short way round.
    let length = 0;
    for (let i = j; i < j + 4; i++) { out[i] = a[i] + (b[i] * sign - a[i]) * k; length += out[i] * out[i]; }
    length = Math.sqrt(length) || 1;
    for (let i = j; i < j + 4; i++) out[i] /= length;
    return out;
  }
  const UPRIGHT = Object.freeze([0, 0, 0, 1]);

  // Writes into `out` (kept by the caller, so nothing is allocated per frame after the first).
  function blend(a, b, k, out) {
    const near = k < 0.5 ? a : b; // Keys and flags come from the nearer sample.
    const keep = out.buffers ||= {};
    const between = (name, same, at) => (same && a[name] && b[name] ? mix(a[name], b[name], k, keep[name] ||= [], at) : near[name] || null);
    out.o = between('o', true, -1);
    out.w = a.w + Math.atan2(Math.sin(b.w - a.w), Math.cos(b.w - a.w)) * k;
    out.t = a.t || b.t ? mix(a.t || UPRIGHT, b.t || UPRIGHT, k, keep.t ||= [], 0) : null;
    out.f = near.f || 0;
    out.c = near.c || null; out.e = near.e || null;
    out.p = near.p || null;
    if (a.p && b.p && a.p[0] === b.p[0]) { // On the same perch: turn smoothly. Changing perch is a snap, as in their own window.
      out.p = mix(a.p, b.p, k, keep.p ||= [], -1);
      out.p[1] = a.p[1] + Math.atan2(Math.sin(b.p[1] - a.p[1]), Math.cos(b.p[1] - a.p[1])) * k;
    }
    out.l = between('l', true, 3); out.r = between('r', true, 3);
    out.k = near.k || null; out.kf = near.kf || 0;
    // A mirrored plane has a negative scale; never squash it through zero.
    const sameSide = name => a[name] && b[name] && Math.sign(a[name][7]) === Math.sign(b[name][7]);
    out.m = between('m', a.k === b.k && sameSide('m'), 3); out.n = between('n', a.k === b.k && sameSide('n'), 3);
    out.i = near.i || null; out.im = between('im', a.i === b.i && sameSide('im'), 3);
    return out;
  }

  // ── Drawing it on another player's body ───────────────────────────────
  const handP = { left: new THREE.Vector3(), right: new THREE.Vector3() }, handQ = { left: new THREE.Quaternion(), right: new THREE.Quaternion() }; // Per side: the hand rig may keep what it is given.
  const rootP = new THREE.Vector3(), rootYaw = new THREE.Quaternion(), worldP = new THREE.Vector3(), worldQ = new THREE.Quaternion(), restInv = new THREE.Quaternion();
  function toWorld(placement) {
    worldP.set(placement[0], placement[1], placement[2]).applyQuaternion(rootYaw).add(rootP);
    worldQ.set(placement[3], placement[4], placement[5], placement[6]).premultiply(rootYaw);
  }

  function disposeTool(held) {
    if (!held) return;
    held.holder.parent?.remove(held.holder);
    if (held.visual) window.HobunjiWeaponSpriteAssemblies?.drop?.(held.visual);
    held.holder.traverse(node => {
      if (node.geometry && !node.userData?.sharedToolGeometry) node.geometry.dispose();
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) material?.dispose?.(); // Maps are shared by every holder.
    });
  }
  function disposeItem(held) {
    if (!held) return;
    held.holder.parent?.remove(held.holder);
    deps.disposeHeldItemPlane(held.plane);
  }

  function makeHolder(walker) {
    const holder = new THREE.Group();
    holder.name = 'remote_player_held';
    holder.userData.hobunjiHeldPortraitOwner = walker.root; // A scene sibling, like every other character's weapon.
    return holder;
  }

  function syncTool(walker, held, key, flags, placement, gear) {
    if (!key || !placement) { disposeTool(held); return null; }
    const look = gear?.[key] || null, flip = !!(flags & TOOL.END_FLIP);
    if (held && (held.key !== key || held.flip !== flip || held.look !== look)) { disposeTool(held); held = null; }
    if (!held) {
      held = { key, flip, look, lit: false, loaded: null, holder: makeHolder(walker), plane: null, rest: null };
      const owner = { weaponMasteryLevel: () => Number(look?.mastery) || 0, weaponMetalOptions: () => look?.metal || null, isTorchLit: () => held.lit };
      const visual = window.CharacterHeldTools?.makeToolPlaneMesh(key, { flip, holder: owner });
      if (visual) { held.holder.add(visual); held.visual = visual; held.plane = visual.userData.toolPlane; held.rest = held.plane.quaternion.clone(); }
    }
    if (!held.plane) return held; // An item this window does not know: hands only.
    held.lit = !!(flags & TOOL.LIT);
    const loaded = !!(flags & TOOL.LOADED);
    if (held.loaded !== loaded && window.CharacterHeldTools.loadedToolTextures?.[key]) { held.loaded = loaded; window.CharacterHeldTools.setToolMeshLoadedState(held.visual, key, loaded); }
    place(walker, held, placement);
    return held;
  }

  function syncItem(walker, held, key, placement) {
    if (!key || !placement) { disposeItem(held); return null; }
    if (held && held.key !== key) { disposeItem(held); held = null; }
    if (!held) {
      held = { key, holder: makeHolder(walker), plane: deps.makeHeldItemPlane(key), rest: null };
      if (held.plane) { held.holder.add(held.plane); held.plane.position.set(0, 0, 0); held.plane.quaternion.identity(); held.rest = held.plane.quaternion.clone(); }
    }
    if (held.plane) place(walker, held, placement);
    return held;
  }

  function place(walker, held, placement) {
    const scene = walker.root.parent;
    if (held.holder.parent !== scene) scene?.add(held.holder);
    held.holder.visible = walker.root.visible !== false;
    toWorld(placement);
    held.holder.position.copy(worldP);
    held.holder.quaternion.copy(worldQ).multiply(restInv.copy(held.rest).invert()); // The plane keeps its own rest turn inside the holder.
    held.plane.scale.set(placement[7], placement[8], placement[9]);
  }

  // The caller has already put walker.root at the body origin and turned it to the (camera-corrected) yaw.
  function apply(walker, pose, gear) {
    let state = shown.get(walker);
    if (!state) shown.set(walker, state = { tool: null, off: null, item: null, rig: null, rest: null, hands: false });
    const rig = walker._npcCharacterRigRoot;
    if (rig && pose.t) {
      if (!state.rest) { state.rig = rig; state.rest = rig.quaternion.clone(); }
      rig.quaternion.set(pose.t[0], pose.t[1], pose.t[2], pose.t[3]).multiply(state.rest);
    } else standUp(state);
    walker.root.updateMatrixWorld(true);
    rootP.copy(walker.root.position);
    rootYaw.setFromAxisAngle(up, walker.root.rotation.y);
    state.tool = syncTool(walker, state.tool, pose.k, pose.kf, pose.m, gear);
    state.off = syncTool(walker, state.off, pose.n ? pose.k : null, pose.kf, pose.n, gear);
    state.item = syncItem(walker, state.item, pose.i, pose.im);
    const equipment = window.NpcHeldEquipment;
    if (pose.l || pose.r) {
      state.hands = true;
      for (const side of SIDES) {
        const hand = side === 'left' ? pose.l : pose.r;
        if (hand) { toWorld(hand); equipment?.poseHand(walker, side, handP[side].copy(worldP), handQ[side].copy(worldQ)); }
      }
    } else if (state.hands) { state.hands = false; equipment?.releaseScriptedHands(walker); }
  }

  function standUp(state) { if (state.rest) { state.rig.quaternion.copy(state.rest); state.rest = null; } }

  function release(walker) {
    const state = shown.get(walker);
    if (!state) return;
    shown.delete(walker);
    disposeTool(state.tool); disposeTool(state.off); disposeItem(state.item);
    standUp(state);
    if (state.hands) window.NpcHeldEquipment?.releaseScriptedHands(walker);
  }

  window.PlayerPoseStream = Object.freeze({
    FLAG, TOOL, init, request, cancel, capture, gearLooks, isBusy: () => busy, valid, blend, apply, release,
    debug: () => Array.from(shown, ([walker, state]) => ({ id: walker.rec?.id || null, tool: state.tool?.key || null, toolDrawn: !!state.tool?.plane, second: !!state.off, item: state.item?.key || null, leaning: !!state.rest, hands: state.hands })),
  });
})();
