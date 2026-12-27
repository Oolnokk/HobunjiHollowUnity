// Skip matrix work for hidden static scenery during the render-time scene walk.
//
// three.js recomputes every node's local and world matrix on each render()
// while scene.autoUpdate is on, including nodes inside hidden subtrees, which
// can never be drawn. In a busy wilderness zone most of the scene is exactly
// that: wilderness chunk vegetation hidden by the distance cull, dense wall
// chunks and path-brick chunks hidden by their own culls, plateau mesa tiers
// replaced by their render batches. A headless Cloud Forest census found
// about 3,300 of 6,200 scene nodes in hidden subtrees, and none of the chunk
// content moved in 25 s; a large-save device trace spent ~9 ms of each world
// frame in updateMatrix / updateMatrixWorld.
//
// For the active world scene only, this hook installs an instance
// updateMatrixWorld on the scene for the duration of a render() call (the
// pattern dense-forest-wall-batches.js uses). Inside STATIC roots (flagged
// by their producers below) a hidden node whose matrices were already
// computed once is skipped with its whole subtree. Everything else, including
// every actor, light, effect and visible node, takes the native path, and
// a node with its own updateMatrixWorld override is always called natively.
//
// Why this is safe for drawing: projection never draws a hidden node, and the
// walk runs at the start of each render(), so a node shown since the last
// render is walked before it is projected. Static content does not move, so
// a skipped node's last matrices stay its true matrices for gameplay readers
// (distance-cull bounds, raycasts). As a backstop against a producer that
// moves or adds content inside a hidden static subtree, every
// FULL_WALK_INTERVAL-th walk of a scene is a full native-equivalent walk.
//
// A/B: HiddenStaticMatrixSkip.setEnabled(false); counters in snapshot().
(() => {
  'use strict';
  if (window.HiddenStaticMatrixSkip) return;
  const T = window.THREE;
  const nativeWorld = T?.Object3D?.prototype?.updateMatrixWorld;
  if (typeof nativeWorld !== 'function' || typeof window.RenderHooks?.register !== 'function') return;

  const FULL_WALK_INTERVAL = 30; // Walks of one scene between backstop full walks (about 1-3 s at device frame rates).
  let enabled = true;
  const seen = new WeakSet(); // Hidden static nodes whose matrices were computed while hidden.
  const walkCounts = new WeakMap(); // scene -> walks since the last full walk.
  const stats = { walks: 0, fullWalks: 0, skippedSubtrees: 0, lastSkippedSubtrees: 0 };

  // Producer flags for content placed once and never moved afterwards.
  function isStaticRoot(node) {
    const d = node.userData;
    if (!d) return false;
    return d.wildernessChunk === true || d.denseForestWall === true || d.hobunjiPathSurface === true
      || d.plateauMesaRenderBatched === true || d.backgroundScenery === true
      || d.wildernessLandmarkScenery === true || d.isWildernessGrassChunkGroup === true
      // Town/farm houses and NPC farm plots: farm-tile-render-batches.js hides their batched members during each world render
      // and draws merged copies, so those members are hidden at walk time (about 1,900 of the town's 3,300 nodes). The batcher's
      // own full scans call group.updateMatrixWorld() natively, so batch geometry never depended on this walk.
      || d.hobunjiStaticBatchGroup === true;
  }

  let fullWalk = false; // Set for the duration of one backstop walk.
  let skippedThisWalk = 0;

  // Object3D.updateMatrixWorld, except that a hidden, already-computed
  // descendant is not revisited.
  function walkStatic(node, force) {
    if (node.visible === false) {
      if (!fullWalk && seen.has(node)) { skippedThisWalk++; return; }
      seen.add(node);
    }
    if (node.updateMatrixWorld !== nativeWorld) { node.updateMatrixWorld(force); return; } // SkinnedMesh, cameras, custom hooks.
    if (node.matrixAutoUpdate) node.updateMatrix();
    if (node.matrixWorldNeedsUpdate || force) {
      if (node.matrixWorldAutoUpdate === true) {
        if (node.parent === null) node.matrixWorld.copy(node.matrix);
        else node.matrixWorld.multiplyMatrices(node.parent.matrixWorld, node.matrix);
      }
      node.matrixWorldNeedsUpdate = false;
      force = true;
    }
    const children = node.children;
    for (let i = 0, n = children.length; i < n; i++) walkStatic(children[i], force);
  }

  // Installed on the scene instance only while one render() call runs.
  function walkScene(force) {
    const count = (walkCounts.get(this) || 0) + 1;
    fullWalk = count >= FULL_WALK_INTERVAL;
    walkCounts.set(this, fullWalk ? 0 : count);
    stats.walks++;
    if (fullWalk) stats.fullWalks++;
    skippedThisWalk = 0;
    if (this.matrixAutoUpdate) this.updateMatrix();
    if (this.matrixWorldNeedsUpdate || force) {
      if (this.matrixWorldAutoUpdate === true) {
        if (this.parent === null) this.matrixWorld.copy(this.matrix);
        else this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
      }
      this.matrixWorldNeedsUpdate = false;
      force = true;
    }
    const children = this.children;
    for (let i = 0, n = children.length; i < n; i++) {
      const child = children[i];
      // A dormant bandit (js/wilderness-simulation-lod.js) is hidden and does not move until it wakes, which clears the record.
      const nap = child.visible === false ? child.userData?.dormantActor : null;
      if (nap && !fullWalk) {
        if (nap.walked) { skippedThisWalk++; continue; }
        nap.walked = true; // Its matrices are computed once after it falls asleep.
      }
      if (isStaticRoot(child)) walkStatic(child, force);
      else child.updateMatrixWorld(force);
    }
    stats.skippedSubtrees += skippedThisWalk;
    stats.lastSkippedSubtrees = skippedThisWalk;
    fullWalk = false;
  }

  window.RenderHooks.register({
    id: 'hidden-static-matrix-skip', owner: 'hidden-static-matrix-skip.js', order: 899999000,
    // Only the world frame's own scene, only when three would walk it, and only
    // while nothing else has replaced the scene or prototype matrix methods.
    appliesTo: ctx => enabled && ctx.worldScene && ctx.scene?.isScene === true
      && ctx.scene.matrixWorldAutoUpdate !== false && ctx.scene.updateMatrixWorld === nativeWorld
      && T.Object3D.prototype.updateMatrixWorld === nativeWorld,
    before(ctx) {
      const hadOwn = Object.prototype.hasOwnProperty.call(ctx.scene, 'updateMatrixWorld'); // Restore the exact property shape.
      ctx.scene.updateMatrixWorld = walkScene;
      return hadOwn ? 2 : 1;
    },
    after(ctx, state) {
      if (!state || ctx.scene.updateMatrixWorld !== walkScene) return;
      if (state === 2) ctx.scene.updateMatrixWorld = nativeWorld;
      else delete ctx.scene.updateMatrixWorld;
    },
  });

  window.HiddenStaticMatrixSkip = {
    setEnabled(value) { enabled = value !== false; return enabled; },
    isStaticRoot,
    snapshot: () => ({ enabled, fullWalkInterval: FULL_WALK_INTERVAL, ...stats }),
  };
})();
