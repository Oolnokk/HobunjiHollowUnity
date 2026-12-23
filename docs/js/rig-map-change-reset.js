// Drops retained additive pose state whenever an actor changes map (building, room, cave, zone), so a player or NPC
// that bugged out with a stuck lean/tilt/offset returns to neutral and every live effect recalculates from there.
// Frame-driven pose owners simply publish again on their next tick; only caches that would skip that are dropped here.
(function (global) {
  'use strict';

  let deps = null; // { getCurrentArea, npcWalkers }
  let playerArea = null;
  const walkerAreas = new WeakMap(); // Disposed walkers are never kept alive.
  const stats = { playerResets: 0, walkerResets: 0, lastArea: null };

  function clearLayers(root) {
    const ledger = global.ActorRigCompositor;
    if (ledger?.clearAll) root?.traverse?.(node => ledger.clearAll(node));
  }

  // These pivots are built as identity groups and only ever hold pose effects, so anything left on them is stale
  // even if it was never registered as a layer. Scripted (absolute) owners are still respected by the ledger.
  function neutralize(node, position = true) {
    const ledger = global.ActorRigCompositor;
    if (!ledger || !node?.quaternion) return;
    ledger.setSolvedQuaternion(node, { x: 0, y: 0, z: 0, w: 1 });
    if (position) ledger.setSolvedVector(node, 'position', 0, 0, 0);
  }

  function resetPlayer() {
    const composer = global.PlayerBodyTransformComposer;
    composer?.clearTransientChannels?.();
    clearLayers(composer?.getPlayerMesh?.());
    global.SpouseKissMotion?.restoreRest?.(); // Kiss-moved necks and torso are direct joint writes, not ledger layers.
    stats.playerResets++;
  }

  function resetWalker(walker) {
    global.NpcCharacterState?.clearRunLean?.(walker);
    walker._npcBlackoutContribution = null; // Cached: it would otherwise never be applied again.
    clearLayers(walker.root);
    neutralize(walker._npcRunLeanPivot);
    neutralize(walker.alcoholPoseGroup);
    if (walker._npcCharacterRigRoot !== walker.root) neutralize(walker._npcCharacterRigRoot);
    const neck = walker.neckJoint;
    if (!neck?.userData?.maskboundHeadtakerNeckControlled) neutralize(neck, false); // The bone's position is authored anatomy.
    stats.walkerResets++;
  }

  // Run once per frame BEFORE pose writers, so the same frame recalculates.
  function tick() {
    if (!deps) return;
    const area = deps.getCurrentArea();
    const playerMoved = playerArea !== null && area !== playerArea;
    playerArea = stats.lastArea = area;
    if (playerMoved) resetPlayer();
    for (const walker of deps.npcWalkers) {
      const known = walkerAreas.has(walker);
      const walkerMoved = known && walkerAreas.get(walker) !== walker.area;
      walkerAreas.set(walker, walker.area);
      if (playerMoved || walkerMoved) resetWalker(walker);
    }
  }

  global.RigMapChangeReset = Object.freeze({
    init(nextDeps) { deps = nextDeps; },
    tick,
    getDebug: () => ({ ...stats }),
  });
})(window);
