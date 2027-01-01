// CoopShoulderPets: the animal on another co-op player's shoulder.
//
// A perched pet has no gameplay of its own, so nothing about it is sent while it sits there: the profile says which animal it
// is (own(), js/coop-session.js), and here it is built like our own and seated on that player's body every frame by the same
// attachment runtime (js/shoulder-pet-attachment-runtime.js). It belongs to the body: js/remote-player-avatar.js drives it
// after the body has moved and lets go of it with the body. It is in no creature list: nothing can see, hit or feed it.
(() => {
  'use strict';
  let deps = null;               // See init() in game.js.
  const pets = new Map();        // player entity -> { json, c, area, attachment, perch }
  const seat = { mesh: null, neck: null };

  function own() {
    const pet = deps?.ownPet();
    return pet ? { kind: pet.kind, name: String(pet.name || '').slice(0, 40), genotype: pet.genotype || null, swarmColor: pet.swarmColor || null } : null;
  }

  function release(player) {
    const rec = pets.get(player);
    if (!rec) return;
    pets.delete(player);
    if (rec.c) deps.despawnCreature(rec.c);
  }

  function build(player, pet, json) {
    const rec = { json, c: null, area: deps.getCurrentArea(), attachment: null, perch: deps.perchFor(player.avatarProfile?.appearance) };
    pets.set(player, rec);
    if (!rec.perch || !deps.gripFor(pet.kind, pet.genotype)) return rec; // That pair has no authored perch: leave the shoulder empty.
    try {
      rec.c = deps.makeCreatureEntity(pet.kind, player.x, player.y, { isCompanion: true, stableRole: 'shoulderPet', master: player, coopPerch: rec.perch, state: 'idle', homeX: player.x, homeY: player.y,
        name: pet.name, genotype: pet.genotype || undefined, swarmColor: pet.swarmColor || undefined }) || null;
    } catch (error) { console.warn('[coop-shoulder-pets] could not build', pet.kind, error); }
    if (rec.c) rec.attachment = window.ShoulderPetAttachmentRuntime.create({ THREE: deps.THREE, getOwnerMesh: () => seat.mesh, getOwnerNeckJoint: () => seat.neck,
      getRotationSource: () => 'head', getInvertRotationSource: () => false, getCancelRotationalOffset: () => false });
    return rec;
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
    deps.lookAround(c, dt);
    seat.mesh = walker.avatarGroup || root; seat.neck = walker.avatarGroup?.userData?.neckRig?.neckJoint || null;
    rec.attachment.applyFinalTransform(c, rec.attachment.solveSurfaceTransform(rec.perch, deps.gripFor(c.creatureKey, c.genotype), c));
  }

  window.CoopShoulderPets = Object.freeze({
    init(injected) { deps = injected; }, own, drive, release,
    debug: () => Array.from(pets.values(), rec => ({ kind: rec.c?.creatureKey || null, built: !!rec.c, at: rec.c?.avatarRef?.group?.position?.toArray?.() || null, error: rec.c?.avatarRef?.group?.userData?.hobunjiShoulderPetAttachment?.gripPerchError ?? null })),
  });
})();
