// CoopShoulderPets: the animal on another co-op player's shoulder.
//
// A perched pet has no gameplay of its own. The profile says which animal it is (own(), js/coop-session.js); the pose stream
// says how it was drawn (drawnPose(), js/player-pose-stream.js): which of its two perches it is on, its heading and its head.
// Here it is built like our own, gets the same perch artwork (js/player-body-attachment-bridge.js) and is seated on that
// player's body every frame by the same attachment runtime (js/shoulder-pet-attachment-runtime.js). It belongs to the body: js/remote-player-avatar.js drives it
// after the body has moved and lets go of it with the body. It is in no creature list: nothing can see, hit or feed it.
(() => {
  'use strict';
  let deps = null;               // See init() in game.js.
  const pets = new Map();        // player entity -> { json, c, area, attachment, perch, seat }
  const round = value => Math.round((Number(value) || 0) * 1000) / 1000;

  function own() {
    const pet = deps?.ownPet();
    return pet ? { kind: pet.kind, name: String(pet.name || '').slice(0, 40), genotype: pet.genotype || null, swarmColor: pet.swarmColor || null } : null;
  }

  // How our own pet was just drawn: [1 when on the inward perch, heading relative to the body, head yaw, head pitch (degrees)].
  // matrixWorld as drawn, like everything in the pose stream. `bodyYaw` is the yaw the whole pose is relative to.
  function drawnPose(bodyYaw) {
    const c = deps?.ownPetCreature?.(), e = c?.avatarRef?.group?.matrixWorld?.elements, look = c?.shoulderCuriosity;
    if (!e || c.avatarRef.group.visible === false || !look) return null;
    const turn = Math.atan2(e[8], e[10]) - bodyYaw; // Column Z: where the animal's nose points.
    return [look.facingInward ? 1 : 0, round(Math.atan2(Math.sin(turn), Math.cos(turn))), round(look.currentYawDeg), round(look.currentPitchDeg)];
  }

  function release(player) {
    const rec = pets.get(player);
    if (!rec) return;
    pets.delete(player);
    if (!rec.c) return;
    window.PlayerBodyAttachmentBridge?.releasePerched?.(rec.c);
    deps.despawnCreature(rec.c);
  }

  function build(player, pet, json) {
    const rec = { json, c: null, area: deps.getCurrentArea(), attachment: null, seat: { mesh: null, neck: null }, perch: deps.perchFor(player.avatarProfile?.appearance) };
    pets.set(player, rec);
    if (!rec.perch || !deps.gripFor(pet.kind, pet.genotype)) return rec; // That pair has no authored perch: leave the shoulder empty.
    try {
      rec.c = deps.makeCreatureEntity(pet.kind, player.x, player.y, { isCompanion: true, stableRole: 'shoulderPet', master: player, coopPerch: rec.perch, state: 'idle', homeX: player.x, homeY: player.y,
        name: pet.name, genotype: pet.genotype || undefined, swarmColor: pet.swarmColor || undefined }) || null;
    } catch (error) { console.warn('[coop-shoulder-pets] could not build', pet.kind, error); }
    if (rec.c) rec.attachment = window.ShoulderPetAttachmentRuntime.create({ THREE: deps.THREE, getOwnerMesh: () => rec.seat.mesh, getOwnerNeckJoint: () => rec.seat.neck,
      getRotationSource: () => 'head', getInvertRotationSource: () => false, getCancelRotationalOffset: () => false });
    return rec;
  }

  let up = null;
  const UP = () => (up ||= new deps.THREE.Vector3(0, 1, 0));

  function copyLook(c, drawn) {
    const look = c.shoulderCuriosity ||= { phase: 'copied', currentPitchDeg: 0, currentYawDeg: 0 };
    look.timer = Infinity; // Never roll a pose of our own.
    look.facingInward = drawn[0] === 1; look.targetYawDeg = drawn[2]; look.targetPitchDeg = drawn[3];
  }

  function drive(player, walker, dt) {
    if (!deps) return;
    const pet = player.coopPet, root = walker.root;
    let rec = pets.get(player);
    if (!pet || typeof pet.kind !== 'string' || !root?.parent) { if (rec) release(player); return; }
    if (!rec || rec.pet !== pet || rec.area !== deps.getCurrentArea()) {
      const json = JSON.stringify(pet);
      if (!rec || rec.json !== json || rec.area !== deps.getCurrentArea()) { release(player); rec = build(player, pet, json); }
      rec.pet = pet; // The profile was read again and says the same.
    }
    const c = rec.c, group = c?.avatarRef?.group;
    if (!group) return;
    group.visible = root.visible !== false;
    if (!group.visible) return;
    c.vx = c.vy = 0; c.x = root.position.x * deps.TILE; c.y = root.position.z * deps.TILE; c.facing = player.angle || 0;
    deps.updateCreatureMesh(c, dt, c.facing);
    deps.updateCreatureAnimFrame(c, dt, false);
    window.PlayerBodyAttachmentBridge?.presentPerched?.(c); // Curl over the shoulder, split frame, Small head.
    const drawn = player.netPose?.p || null;
    if (drawn) copyLook(c, drawn);
    else if (c.shoulderCuriosity?.timer === Infinity) c.shoulderCuriosity.timer = 0; // Nothing to copy any more: it looks around by itself.
    deps.lookAround(c, dt);
    // Perches are authored from the floor, like the local playerMesh: the floor-anchored rig root, never the portrait group (its origin is mid-body).
    rec.seat.mesh = walker._npcCharacterRigRoot || root; rec.seat.neck = walker.avatarGroup?.userData?.neckRig?.neckJoint || null;
    const seated = rec.attachment.solveSurfaceTransform(rec.perch, deps.gripFor(c.creatureKey, c.genotype), c);
    if (drawn) seated.worldQuaternion.setFromAxisAngle(UP(), root.rotation.y + drawn[1]); // It follows their head, which is not sent; its feet stay on the perch.
    rec.attachment.applyFinalTransform(c, seated);
  }

  window.CoopShoulderPets = Object.freeze({
    init(injected) { deps = injected; }, own, drawnPose, drive, release,
    debug: () => Array.from(pets.values(), rec => ({ kind: rec.c?.creatureKey || null, built: !!rec.c, at: rec.c?.avatarRef?.group?.position?.toArray?.() || null, error: rec.c?.avatarRef?.group?.userData?.hobunjiShoulderPetAttachment?.gripPerchError ?? null,
      curled: rec.c?.avatarRef?.shoulderRest?.enabled === true, inward: rec.c?.__hobunjiShoulderFacingInward === true, frame: rec.c?.__hobunjiShoulderFrame || null })),
  });
})();
