// Auxiliary-pass root prune (window.AuxPassRootPrune).
//
// The PNG-depth pass (PNG_OCCLUDER layer) and the outline pass (SHELL_OUTLINE layer, shell or screen-mask mode) each call
// renderer.render(activeScene) and r128 walks the whole graph to find the few dozen objects on that layer: a pass that draws
// nothing measured ~0.4 ms on a 3-6k node scene headless, and the player's CPU is several times slower
// (docs/architecture/aaa-architecture-comparison.md). Static scenery roots (terrain/wilderness chunks, the dense wall, batch
// groups, brick chunks) make up most of those nodes and usually hold nothing on the pass's layer, so this module hides such a
// root for exactly that pass and restores it right after. three's projectObject stops at a hidden root, so the subtree is
// skipped in one check.
//
// Safety: a root is pruned only if (1) it is a known static-scenery category, (2) its cached layer union - the OR of every
// descendant's layer mask - has no bit of the pass's mask, and (3) its direct child count is unchanged since that union was
// taken. Unions are revalidated round-robin under a node budget per frame, so a layer added deep inside a static root is picked
// up within a few frames; a root never seen before, or one whose child count changed, fails open and is drawn. Only the two
// passes above use it, plus the held-gear-only and water-only replay draws in js/held-object-render-order.js (their camera
// masks cannot match scenery); the main pass, the held depth rebuilds (which need scenery depth) and mist are untouched.
// A/B: Settings -> Render optimizations -> "Skip static scenery in depth and outline passes"; AuxPassRootPrune.snapshot().
(function (root) {
  'use strict';
  if (!root || root.AuxPassRootPrune) return;

  const REVALIDATE_NODE_BUDGET = 1500; // Descendants re-scanned per frame; ~3 frames for a whole Cloud Forest.
  const NAME_PATTERN = /^(?:WildernessChunk_|PathBrickSurfaceChunk$|SceneryPathBrickSurfaceChunk$|AuthoredCloudForestDenseChunk_|rootTotemWorldVisuals$|puzzle-cave-cliff-door-)/;

  function isStaticSceneryRoot(object) {
    const data = object?.userData;
    if (!data) return false;
    return data.hobunjiStaticBatchGroup === true || data.wildernessChunk === true || data.denseForestWall === true
      || data.terrainRenderChunkSource === true || data.backgroundScenery === true || data.hobunjiZonePropBatchHolder === true
      // World props that never parent a character (Cloud Forest census, 29 Nov: ~600 of the 1,583 nodes the PNG pass still walked).
      || data.wildernessLandmarkScenery === true || data.miniCliffHerb === true || !!data.projectileCoverKind
      || typeof data.authoredFurnitureKey === 'string'
      || NAME_PATTERN.test(object.name || '');
  }

  // The OR of every descendant's (and the root's) layer mask, plus the node count scanned.
  const unionStack=[]; // Shared synchronous traversal scratch; clear even if a malformed node throws.
  function layerUnion(object, result = {}) {
    let mask = 0, nodes = 0;
    const stack = unionStack;
    stack.push(object);
    try {
      while (stack.length) {
        const node = stack.pop();
        nodes++;
        mask |= (node.layers?.mask | 0);
        const children = node.children;
        for (let i = 0; i < children.length; i++) stack.push(children[i]);
      }
      result.mask=mask>>>0;
      result.nodes=nodes;
      return result;
    } finally { stack.length=0; }
  }

  let enabled = true;
  const unions = new WeakMap(); // root -> { mask, childCount }
  const cursors = new WeakMap(); // scene -> next child index to revalidate
  const stats = { frames: 0, passes: 0, prunedRoots: 0, prunedPasses: 0, revalidatedNodes: 0, childCountFailOpen: 0, unknownFailOpen: 0, childIdentityFailOpen: 0, unionRecordsCreated:0, unionRecordsReused:0 }; // Mobile counters quantify eliminated per-root allocations.
  const measured = { profiledFrames: 0, profiledPasses: 0, unionMs: 0, rootCheckMs: 0, rootsTested: 0, rootsHidden: 0, representedDescendants: 0 };
  function measuring() { return root.ProbePerformanceCapture?.active || root.PerfProfiler?.isEnabled?.(); }
  let lastPrunedRoots=0; // Primitive avoids an object allocation per auxiliary submission.

  function revalidate(scene, budget = REVALIDATE_NODE_BUDGET) {
    const children = scene?.children;
    if (!children?.length) return;
    const profile = measuring();
    if (profile) measured.profiledFrames++;
    let index = cursors.get(scene) || 0, spent = 0, visited = 0;
    while (spent < budget && visited < children.length) {
      if (index >= children.length) index = 0;
      const child = children[index++];
      visited++;
      if (!isStaticSceneryRoot(child)) continue;
      const start = profile ? performance.now() : 0;
      let union=unions.get(child); // Reuse the record and identity buffer; every descendant is still revalidated on the original cadence.
      if(union){stats.unionRecordsReused++;unions.delete(child);} // Fail open if traversal cannot finish.
      else{union={mask:0,nodes:0,childCount:0,refs:[]};stats.unionRecordsCreated++;}
      layerUnion(child,union);
      const kids=child.children;
      union.childCount=kids.length;union.refs.length=kids.length;
      for(let i=0;i<kids.length;i++)union.refs[i]=kids[i];
      unions.set(child,union);
      if (profile) measured.unionMs += performance.now() - start;
      const nodes = union.nodes;
      spent += nodes;
    }
    cursors.set(scene, index);
    stats.revalidatedNodes += spent;
  }

  // Call once per world frame, before the passes. Cheap when disabled.
  function beginFrame(scene) {
    if (!enabled) return;
    stats.frames++;
    revalidate(scene);
  }

  // Hide static roots with nothing on `passMask` for one pass. Returns the restore function (always safe to call).
  const hidden = [];
  function restore() {
    for (let i = 0; i < hidden.length; i++) hidden[i].visible = true;
    hidden.length = 0;
  }
  function beginPass(scene, passMask, protectedRoots = null) {
    restore(); // Never nest: a missed restore must not leave scenery hidden.
    if (!enabled || !scene?.children) return restore;
    const profile = measuring();
    const start = profile ? performance.now() : 0;
    stats.passes++;
    const mask = passMask >>> 0;
    const children = scene.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.visible === false || protectedRoots?.has(child) || !isStaticSceneryRoot(child)) continue;
      if (profile) measured.rootsTested++;
      const union = unions.get(child);
      if (!union) { stats.unknownFailOpen++; continue; }
      if (union.childCount !== child.children.length) { stats.childCountFailOpen++; unions.delete(child); continue; }
      if ((union.mask & mask) !== 0) continue; // Kept anyway: no need to check its children.
      const kids = child.children;
      let same = true; // Direct children matched by identity, not only by count, before pruning on cached data.
      for (let k = 0; k < kids.length; k++) if (kids[k] !== union.refs[k]) { same = false; break; }
      if (!same) { stats.childIdentityFailOpen++; unions.delete(child); continue; }
      child.visible = false;
      hidden.push(child);
      if (profile) measured.representedDescendants += union.nodes - 1;
    }
    if (profile) {
      measured.profiledPasses++;
      measured.rootCheckMs += performance.now() - start;
      measured.rootsHidden += hidden.length;
    }
    lastPrunedRoots=hidden.length;
    if (hidden.length) { stats.prunedPasses++; stats.prunedRoots += hidden.length; }
    return restore;
  }

  root.AuxPassRootPrune = {
    measurementCounters: () => ({ ...measured, revalidatedNodes: stats.revalidatedNodes }),
    beginFrame,
    beginPass,
    restore,
    setEnabled(value) { enabled = value !== false; if (!enabled) restore(); return enabled; },
    isEnabled: () => enabled,
    passActive: () => hidden.length > 0, // Callers that may run inside another pruned pass must not nest (beginPass restores first).
    snapshot: () => ({ enabled, ...stats, lastPassPrunedRoots: lastPrunedRoots, nodeBudget: REVALIDATE_NODE_BUDGET }),
    // Exposed for tests.
    _isStaticSceneryRoot: isStaticSceneryRoot,
    _layerUnion: layerUnion,
  };
})(typeof window !== 'undefined' ? window : globalThis);
