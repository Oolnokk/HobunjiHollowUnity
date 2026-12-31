// Shared creature presentation teardown, independent of logical despawn.
// The gameplay, streaming, corpse and workshop paths share resource ownership.
(() => {
  'use strict';
  if (window.CreaturePresentationDisposal) return;
  const releasedAvatars = new WeakSet(); // Idempotency follows the avatar generation, not the actor lifetime.

  function detach(root, fallbackScene) {
    if (root?.parent?.remove) root.parent.remove(root);
    else if (root) fallbackScene?.remove?.(root);
  }

  function release(actor, fallbackScene = actor?.scene) {
    if (!actor) return false;
    window.CombatVocalizations?.forgetEntity?.(actor);
    window.BurningAfflictionVfx?.disposeEntity?.(actor);
    const avatar = actor.avatarRef; // Streaming and retirement can replace this with a fresh generation.
    if (avatar && !releasedAvatars.has(avatar)) {
      releasedAvatars.add(avatar);
      window.TzatzulLiveVisuals?.release?.(actor, 'native avatar disposal'); // Retire the owned wing rig and its textures before the native group is torn down.
      detach(avatar.group, fallbackScene);
      avatar.dispose?.();
    }

    actor._footAvatar?.avatarRef?.dispose?.(); actor._footAvatar = null; // A rider's unused on-foot body (BanditCombat.prepareDismount).

    const retired = new Set(); // Deduplicate private resource identities within this teardown.
    const sharedGeometry = new Set(); // Geometry explicitly borrowed by a weapon never belongs to this actor.
    const dispose = resource => {
      if (!resource || retired.has(resource)) return;
      retired.add(resource);
      resource.dispose?.();
    };
    function disposeNode(node, ownMaps = false) {
      if (!node) return;
      if (!node.userData?.sharedToolGeometry && !node.userData?.counterShieldSilhouetteGlow && !sharedGeometry.has(node.geometry)) dispose(node.geometry);
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      for (const material of materials) {
        if (ownMaps) dispose(material?.map); // Flask sprites are per-instance; ordinary held weapons use a shared texture cache.
        dispose(material);
      }
    }
    function take(key) {
      const root = actor[key]; // Clear immediately so repeat disposal cannot reclaim this root.
      actor[key] = null;
      return root;
    }
    function releaseSingle(key) {
      const root = take(key);
      if (!root) return;
      detach(root, fallbackScene);
      disposeNode(root);
    }

    releaseSingle('groundShadow');
    const holders = [take('_banditToolHolder'), take('_banditRangedToolHolder')];
    // Retire visual clients before freeing their borrowed source resources.
    for (const holder of holders) {
      if (!holder) continue;
      window.Combat?.counterShieldAuthoredVisuals?.releaseHolder?.(holder);
      detach(holder, fallbackScene);
      for (const weapon of holder.children || []) window.HobunjiWeaponSpriteAssemblies?.drop?.(weapon);
      holder.traverse?.(node => { if (node.userData?.sharedToolGeometry) sharedGeometry.add(node.geometry); });
    }
    for (const holder of holders) holder?.traverse?.(node => disposeNode(node));
    const flask = take('_banditFlaskToolHolder');
    if (flask) {
      window.Combat?.counterShieldAuthoredVisuals?.releaseHolder?.(flask);
      detach(flask, fallbackScene);
      flask.traverse?.(node => disposeNode(node, true));
    }
    releaseSingle('_banditTrailMesh');
    window.ResourceRings?.disposeRingHud?.(actor);
    return true;
  }

  window.CreaturePresentationDisposal = Object.freeze({ release });
})();
