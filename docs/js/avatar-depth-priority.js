// Depth-write priority between the player's own avatar and a freely-roaming
// companion (NOT a shoulder pet, which HeldObjectRenderOrder layers by a fixed
// rule). Extracted out of game.js.
//
// Both are flat alphaTest-cutout billboards tilted relative to the oblique
// camera, so their depth spans overlap and a plain depth test interleaves them
// pixel by pixel. A companion walks anywhere around the player, so this ranks
// them by camera-space distance every frame and lets only the nearer one write
// depth. depthTest stays on for both, so world occlusion is untouched.
//
// Meshes that write no depth here still need it for anything drawn later (clear
// water, mist): js/cloud-forest-avatar-depth-occluder.js stamps it with helper
// meshes parented under the portrait. Those helpers must never be ranked, or
// their depth is switched off too and water paints over the whole character.
(() => {
  'use strict';

  if (window.AvatarDepthPriority) return;

  const PORTRAIT_MATERIAL = /^(npc_avatar_|hat_overflow_)/; // png-plane-avatar.js / hat-overflow-plane.js material names.
  let deps = null; // { THREE, camera, playerMesh, getCompanions, getPlayer, getCurrentArea }
  let frontKey = null; // null = normal depth testing all around (nothing active to arbitrate).
  let playerMaterialsCache = null; // Cleared by invalidate() whenever the player avatar is rebuilt.
  let viewPoint = null; // Scratch vector.

  function init(nextDeps) {
    deps = nextDeps;
    viewPoint = new deps.THREE.Vector3();
  }

  function cameraSpaceDistance(pos) {
    viewPoint.set(pos.x, pos.y, pos.z).applyMatrix4(deps.camera.matrixWorldInverse);
    return -viewPoint.z;
  }

  function playerBodyMaterials() {
    if (playerMaterialsCache) return playerMaterialsCache;
    let group = null;
    for (const child of deps.playerMesh.children) if (child.name === 'player_avatar') { group = child; break; }
    // Not cached: mid-refreshPlayerAvatar the avatar is not attached yet, and
    // nothing would invalidate a cached empty list once it lands.
    if (!group) return [];
    const mats = [];
    // Portrait layers only: the front/back planes (nested in an assembly group,
    // hence the full traverse) and wide-hat overflow planes. Garments, hands,
    // guides and overlays under the avatar keep their own depth settings.
    group.traverse(child => {
      if (!child.isMesh || !child.material || child.name.includes('hat_xray')) return;
      if (child.userData?.cloudForestAvatarDepthOccluder) return; // Depth-only helper: always writes depth.
      // A skinned portrait carries front/back materials in an array.
      const childMaterials = Array.isArray(child.material) ? child.material : [child.material];
      mats.push(...childMaterials.filter(m => PORTRAIT_MATERIAL.test(m?.name || '')));
    });
    playerMaterialsCache = mats;
    return mats;
  }

  // The hat-xray plane stays out of the ranking (game.js setPlayerHatXray owns
  // it), and so do shoulder pets.
  function participants() {
    const list = [{ key: 'player', pos: deps.playerMesh.position, mats: playerBodyMaterials() }];
    const player = deps.getPlayer(), area = deps.getCurrentArea();
    for (const c of deps.getCompanions()) {
      if (c.health <= 0 || c.areaId !== area) continue;
      if ((c.master || player) !== player) continue;
      if (c.stableRole !== 'companion') continue;
      const mats = [c.avatarRef.frontPlane?.material, c.avatarRef.backPlane?.material].filter(Boolean);
      if (mats.length) list.push({ key: c.id, pos: c.avatarRef.group.position, mats });
    }
    return list;
  }

  function setDepthWrite(mats, value) {
    for (const m of mats) { m.depthWrite = value; m.needsUpdate = true; }
  }

  function update(active) {
    if (!active) {
      if (frontKey !== null) {
        frontKey = null;
        for (const p of participants()) setDepthWrite(p.mats, true);
      }
      return;
    }
    const list = participants();
    if (list.length < 2) return;
    let front = list[0], frontDist = cameraSpaceDistance(front.pos);
    for (let i = 1; i < list.length; i++) {
      const d = cameraSpaceDistance(list[i].pos);
      if (d < frontDist) { front = list[i]; frontDist = d; }
    }
    if (front.key === frontKey) return;
    frontKey = front.key;
    for (const p of list) setDepthWrite(p.mats, p.key === front.key);
  }

  window.AvatarDepthPriority = {
    init,
    update,
    invalidate() { playerMaterialsCache = null; },
    snapshot: () => ({ frontKey, playerMaterials: playerMaterialsCache?.length ?? null }),
  };
})();
