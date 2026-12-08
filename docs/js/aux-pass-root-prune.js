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
// The independent event-driven experiment is opt-in. Only explicitly enrolled producer roots
// may avoid polling. Topology changes retire ownership; ordinary layer writes dirty the exact union.
// A/B: Settings -> Render optimizations; AuxPassRootPrune.snapshot().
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
  function layerUnion(object) {
    let mask = 0, nodes = 0;
    const stack = [object];
    while (stack.length) {
      const node = stack.pop();
      nodes++;
      mask |= (node.layers?.mask | 0);
      const children = node.children;
      for (let i = 0; i < children.length; i++) stack.push(children[i]);
    }
    return { mask: mask >>> 0, nodes };
  }

  let enabled = true;
  let unions = new WeakMap(); // Legacy root -> { mask, childCount, refs }.
  let eventDrivenEnabled = false, shadowAuditEnabled = false; // Independent default-off experiment and expensive diagnostic.
  const owners = new WeakMap(); // Explicitly enrolled root -> revision state; no global scene registry.
  const memberOwners = new WeakMap(); // Producer-owned descendants -> state; O(1) unrelated topology notifications.
  const eventStats = { enrolled: 0, retired: 0, topologyInvalidations: 0, layerInvalidations: 0,
    eventCacheHits: 0, eventRevalidations: 0, eventRevalidatedNodes: 0, legacyRevalidatedNodes: 0,
    auditChecks: 0, auditViolations: 0, auditNodes: 0, auditMs: 0, eventWatchMs: 0, eventWatchNodes: 0,
    legacyRootsVisited: 0, topologyInvalidationMs: 0, layerInvalidationMs: 0, framePollOverheadMs: 0,
    enrollmentNodes: 0, enrollmentMs: 0, legacyBudgetChargedNodes: 0 };
  let lastAuditViolation = null; // Mobile probe exports the last mismatch, without retaining a scene graph.
  const watchStack = []; // Reused only when installing instance-local layer observers.
  const watchedStates = new Set(); // Weak references: rollback must not retain evicted scenes.
  function releaseWatches(state) {
    let ok = true;
    for (const cleanup of state.cleanups) {
      try { cleanup(); } catch (_) { ok = false; }
    }
    state.cleanups.length = 0;
    if (state.watchRef) watchedStates.delete(state.watchRef);
    state.watchRef = null;
    state.watched = false;
    state.valid = false;
    return ok;
  }

  function owningState(node) {
    return node ? memberOwners.get(node) || null : null;
  }

  function failOpen(state) {
    // A mutation during an active draw must not leave a newly eligible root hidden.
    const i = hidden.indexOf(state.object);
    if (i >= 0) { hidden[i].visible = hiddenValues[i]; hidden.splice(i, 1); hiddenValues.splice(i, 1); }
  }

  function retire(state) {
    if (!state || state.retired) return;
    state.valid = false;
    state.retired = true;
    if (eventDrivenEnabled) failOpen(state);
    releaseWatches(state);
    state.object = null; // A detached leaf's observer must not retain its old root/scene.
    eventStats.retired++;
  }

  function noteTopologyChange(parent, method, objects) {
    // Called BEFORE the existing shared Object3D structure wrapper mutates anything.
    // Native add/reparent invokes remove on the old parent, but inspect both ends
    // now as well, including direct root detachment and clear().
    if (!eventStats.enrolled) return;
    const profile = eventDrivenEnabled && measuring();
    const start = profile ? performance.now() : 0;
    let state = owningState(parent);
    if (state && !state.retired) { state.topologyRevision++; eventStats.topologyInvalidations++; retire(state); }
    const affected = method === 'clear' ? parent.children : objects;
    for (let i = 0; i < affected.length; i++) {
      const object = affected[i];
      if (!object?.isObject3D || !object.parent) continue;
      state = owningState(object);
      if (state && !state.retired) { state.topologyRevision++; eventStats.topologyInvalidations++; retire(state); }
    }
    if (profile) eventStats.topologyInvalidationMs += performance.now() - start;
  }

  function hasTopologyObserver(node) {
    return node.add?.__hobunjiStructureEpochWrapped === true
      && node.remove?.__hobunjiStructureEpochWrapped === true
      && (typeof node.clear !== 'function' || node.clear.__hobunjiStructureEpochWrapped === true)
      && (typeof node.attach !== 'function' || node.attach.__hobunjiStructureEpochWrapped === true);
  }

  function enrollStaticRoot(object) {
    // Only BorderTerrain's dense wall producer calls this. Category/name alone
    // is NOT proof of ownership. Require the existing observer and an attached root.
    if (!object?.isGroup || !object.parent?.isScene || object.parent.parent
      || object.userData?.denseForestWall !== true || object.userData?.backgroundScenery !== true
      || root.OutlineRenderPerformance?.staticWallTopologyNotifications !== true
      || !root.THREE?.Layers || typeof WeakRef !== 'function'
      || !hasTopologyObserver(object) || !hasTopologyObserver(object.parent)) return false;
    if (owners.has(object)) return !owners.get(object).retired;
    const profile = measuring();
    const started = profile ? performance.now() : 0;
    const state = { object, mask: 0, nodes: 0, topologyRevision: 0, layerRevision: 0,
      valid: false, watched: false, retired: false, cleanups: [], watchRef: null }; // Weakly indexed at construction only.
    const pending = [object]; // One producer-local enrollment walk, including grandchildren.
    const members = [], seen = new Set(); // Reject malformed repeated/cyclic producer membership at cold enrollment.
    while (pending.length) {
      const node = pending.pop();
      const prior = memberOwners.get(node);
      if (!node?.isObject3D || seen.has(node) || (prior && !prior.retired)) return false;
      seen.add(node);
      members.push(node);
      for (const child of node.children) {
        if (child.parent !== node) return false;
        pending.push(child);
      }
    }
    state.enrolledNodes = members.length; // Exact node count until topology retirement; preserve the legacy polling cursor cadence.
    owners.set(object, state);
    for (const node of members) memberOwners.set(node, state);
    eventStats.enrolled++;
    eventStats.enrollmentNodes += members.length;
    if (profile) eventStats.enrollmentMs += performance.now() - started;
    return true;
  }

  function dirtyLayer(state) {
    if (state.retired) return;
    const profile = eventDrivenEnabled && measuring();
    const start = profile ? performance.now() : 0;
    state.layerRevision++;
    state.valid = false;
    eventStats.layerInvalidations++;
    if (eventDrivenEnabled) failOpen(state);
    if (profile) eventStats.layerInvalidationMs += performance.now() - start;
  }

  function watchNode(node, state) {
    // Native Layers methods and direct |=, &=, assignment all write the same
    // own mask property. Watch ONLY enrolled instances; no Layers prototype patch.
    if (!node.isObject3D || !hasTopologyObserver(node)) return false;
    const layers = Object.getOwnPropertyDescriptor(node, 'layers');
    const mask = layers?.value && Object.getOwnPropertyDescriptor(layers.value, 'mask');
    if (!layers?.configurable || !layers.writable || !mask?.configurable || !mask.writable
      || Object.getPrototypeOf(layers.value) !== root.THREE.Layers.prototype
      || !Number.isInteger(mask.value)) return false;
    let layerValue = layers.value; // Preserve identity and assignment semantics.
    let maskValue = mask.value;
    const originalLayers = layerValue;
    const getMask = () => maskValue;
    const getLayers = () => layerValue;
    // Rollback restores ordinary writable properties, not stale saved values.
    // Never overwrite a descriptor installed by an unrelated producer.
    state.cleanups.push(() => {
      if (Object.getOwnPropertyDescriptor(originalLayers, 'mask')?.get === getMask)
        Object.defineProperty(originalLayers, 'mask', { ...mask, value: maskValue });
      if (Object.getOwnPropertyDescriptor(node, 'layers')?.get === getLayers)
        Object.defineProperty(node, 'layers', { ...layers, value: layerValue });
    });
    Object.defineProperty(originalLayers, 'mask', {
      enumerable: mask.enumerable, configurable: true,
      get: getMask,
      set(value) {
        if (value === maskValue) return;
        maskValue = value;
        if (!Number.isInteger(value)) retire(state); // Dynamic coercion/foreign layer values are outside the numeric contract.
        else dirtyLayer(state);
      }
    });
    Object.defineProperty(node, 'layers', {
      enumerable: layers.enumerable, configurable: true,
      get: getLayers,
      set(value) { if (value !== layerValue) { layerValue = value; retire(state); } }
    });
    return true;
  }

  function installWatches(object, state, profile) {
    const started = profile ? performance.now() : 0;
    let ok = true, visited = 0;
    watchStack.push(object);
    try {
      while (watchStack.length) {
        const node = watchStack.pop();
        visited++;
        if (!watchNode(node, state)) { ok = false; break; }
        for (let i = 0; i < node.children.length; i++) watchStack.push(node.children[i]);
      }
    } catch (_) { ok = false; }
    finally { watchStack.length = 0; }
    eventStats.eventWatchNodes += visited;
    if (profile) eventStats.eventWatchMs += performance.now() - started;
    if (!ok) { retire(state); return false; }
    state.watched = true;
    // Compact dead weak entries on occasional enrollment, never in a pass hit.
    if ((eventStats.eventWatchNodes & 127) < visited) {
      for (const ref of watchedStates) if (!ref.deref()) watchedStates.delete(ref);
    }
    state.watchRef = new WeakRef(state);
    watchedStates.add(state.watchRef);
    return true;
  }

  function eventUnion(object, state, passMask, profile) {
    if (state.retired || !object.parent?.isScene || object.parent.parent) return null;
    if (!hasTopologyObserver(object) || !hasTopologyObserver(object.parent)) { retire(state); return null; }
    if (!state.watched && !installWatches(object, state, profile)) return null;
    if (!state.valid) {
      const start = profile ? performance.now() : 0;
      const union = layerUnion(object);
      if (profile) measured.unionMs += performance.now() - start;
      state.mask = union.mask;
      state.nodes = union.nodes;
      state.valid = true;
      eventStats.eventRevalidations++;
      eventStats.eventRevalidatedNodes += union.nodes;
      stats.revalidatedNodes += union.nodes;
    } else eventStats.eventCacheHits++;
    if (shadowAuditEnabled) {
      const start = profile ? performance.now() : 0;
      const full = layerUnion(object);
      if (profile) eventStats.auditMs += performance.now() - start;
      eventStats.auditChecks++;
      eventStats.auditNodes += full.nodes;
      if (full.mask !== state.mask || full.nodes !== state.nodes) {
        eventStats.auditViolations++;
        lastAuditViolation = { root: object.name, topologyRevision: state.topologyRevision,
          layerRevision: state.layerRevision, passMask, cachedMask: state.mask, actualMask: full.mask,
          cachedNodes: state.nodes, actualNodes: full.nodes };
        root.console?.warn?.('[AuxPassRootPrune] shadow audit mismatch; root retired', lastAuditViolation);
        retire(state);
        return null;
      }
    }
    return state;
  }
  const cursors = new WeakMap(); // scene -> next child index to revalidate
  const stats = { frames: 0, passes: 0, prunedRoots: 0, prunedPasses: 0, revalidatedNodes: 0, childCountFailOpen: 0, unknownFailOpen: 0, childIdentityFailOpen: 0 };
  const measured = { profiledFrames: 0, profiledPasses: 0, unionMs: 0, rootCheckMs: 0, rootsTested: 0, rootsHidden: 0, representedDescendants: 0 };
  function measuring() { return root.ProbePerformanceCapture?.active || root.PerfProfiler?.isEnabled?.(); }
  let lastPrunedRoots = 0; // Most recent actual begin-pass result.

  function revalidate(scene, budget = REVALIDATE_NODE_BUDGET) {
    const children = scene?.children;
    if (!children?.length) return;
    const profile = measuring();
    if (profile) measured.profiledFrames++;
    const pollStarted = profile ? performance.now() : 0;
    const unionBefore = measured.unionMs;
    let index = cursors.get(scene) || 0, spent = 0, charged = 0, visited = 0;
    while (charged < budget && visited < children.length) {
      if (index >= children.length) index = 0;
      const child = children[index++];
      visited++;
      if (!isStaticSceneryRoot(child)) continue;
      const state = eventDrivenEnabled ? owners.get(child) : null;
      if (state) {
        // Account for the same legacy budget without scanning an owned subtree.
        // After retirement its size is unknown; never delay remaining legacy
        // roots by charging more than the single guaranteed root node.
        charged += state.retired ? 1 : state.enrolledNodes;
        continue;
      }
      const start = profile ? performance.now() : 0;
      const union = layerUnion(child);
      if (profile) measured.unionMs += performance.now() - start;
      unions.set(child, { mask: union.mask, nodes: union.nodes, childCount: child.children.length, refs: child.children.slice() }); // refs: identity check before pruning on cached data.
      const nodes = union.nodes;
      spent += nodes;
      charged += nodes;
    }
    cursors.set(scene, index);
    stats.revalidatedNodes += spent;
    eventStats.legacyRevalidatedNodes += spent;
    eventStats.legacyRootsVisited += visited;
    eventStats.legacyBudgetChargedNodes += charged;
    if (profile) eventStats.framePollOverheadMs += Math.max(0, performance.now() - pollStarted - (measured.unionMs - unionBefore));
  }

  // Call once per world frame, before the passes. Cheap when disabled.
  function beginFrame(scene) {
    if (!enabled) return;
    stats.frames++;
    revalidate(scene);
  }

  // A single reusable hidden list and pooled scope records. Nested draws first
  // restore the outer mask's visibility; on return recompute the outer scope.
  // Existing held-replay callers still avoid initiating a nested prune.
  const hidden = []; // Only roots whose visible flag this module changed.
  const hiddenValues = []; // Original values, restored exactly.
  const scopes = []; // Reused by depth; no per-pass allocation in steady state.
  let depth = 0;
  function restoreHidden() {
    for (let i = 0; i < hidden.length; i++) hidden[i].visible = hiddenValues[i];
    hidden.length = 0;
    hiddenValues.length = 0;
  }
  function restore() {
    restoreHidden();
    while (depth) { const scope = scopes[--depth]; scope.scene = null; scope.closed = true; }
    scopes.length = 0; // A delayed cleanup after forced rollback cannot close a new scope.
  }
  function releaseAllWatches() {
    for (const ref of watchedStates) {
      const state = ref.deref();
      if (state && !releaseWatches(state)) retire(state);
    }
    watchedStates.clear();
  }
  function applyPass(scene, mask, countPass) {
    if (!enabled || !scene?.children) return;
    const profile = measuring();
    const start = profile ? performance.now() : 0;
    const nestedUnionBefore = measured.unionMs + eventStats.auditMs + eventStats.eventWatchMs; // Exclude separately timed work from rootCheckMs.
    if (countPass) stats.passes++;
    const children = scene.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.visible === false || !isStaticSceneryRoot(child)) continue;
      if (profile) measured.rootsTested++;
      const state = eventDrivenEnabled ? owners.get(child) : null;
      const union = state ? eventUnion(child, state, mask, profile) : unions.get(child);
      if (!union) { stats.unknownFailOpen++; continue; }
      if (!state && union.childCount !== child.children.length) { stats.childCountFailOpen++; unions.delete(child); continue; }
      if ((union.mask & mask) !== 0) continue;
      if (!state) {
        const kids = child.children;
        let same = true;
        for (let k = 0; k < kids.length; k++) if (kids[k] !== union.refs[k]) { same = false; break; }
        if (!same) { stats.childIdentityFailOpen++; unions.delete(child); continue; }
      }
      hiddenValues.push(child.visible);
      hidden.push(child);
      child.visible = false;
      if (profile) measured.representedDescendants += union.nodes - 1;
    }
    if (profile) {
      if (countPass) measured.profiledPasses++;
      measured.rootCheckMs += Math.max(0, performance.now() - start - (measured.unionMs + eventStats.auditMs + eventStats.eventWatchMs - nestedUnionBefore));
      measured.rootsHidden += hidden.length;
    }
    if (countPass) {
      lastPrunedRoots = hidden.length;
      if (hidden.length) { stats.prunedPasses++; stats.prunedRoots += hidden.length; }
    }
  }
  function beginPass(scene, passMask) {
    restoreHidden();
    let scope = scopes[depth];
    if (!scope) {
      scope = { scene: null, mask: 0, end: null, closed: true }; // Allocated only at a new nesting depth.
      scope.end = () => {
        if (scope.closed || !depth) return;
        scope.closed = true;
        if (scopes[depth - 1] !== scope) return; // Out-of-order close: unwind when the inner scope ends.
        restoreHidden();
        do { scopes[--depth].scene = null; }
        while (depth && scopes[depth - 1].closed);
        if (depth) {
          const outer = scopes[depth - 1];
          try { applyPass(outer.scene, outer.mask, false); }
          catch (error) { restore(); throw error; }
        }
      };
      scopes.push(scope);
    }
    scope.closed = false;
    scope.scene = scene;
    scope.mask = passMask >>> 0;
    depth++;
    lastPrunedRoots = 0;
    try { applyPass(scene, scope.mask, true); }
    catch (error) { scope.end(); throw error; }
    return scope.end;
  }

  root.AuxPassRootPrune = {
    measurementCounters: () => ({ ...measured, ...eventStats, revalidatedNodes: stats.revalidatedNodes,
      eventDrivenEnabled, shadowAuditEnabled, lastAuditViolation }),
    enrollStaticRoot,
    noteTopologyChange,
    retireStaticRoot(object) { const state = owningState(object); if (state) retire(state); },
    setEventDrivenEnabled(value) {
      const next = value === true;
      if (next !== eventDrivenEnabled) {
        restore();
        if (!next) releaseAllWatches();
        unions = new WeakMap(); // Never resurrect a legacy union skipped while the experiment was active.
        eventDrivenEnabled = next;
      }
      return eventDrivenEnabled;
    },
    isEventDrivenEnabled: () => eventDrivenEnabled,
    setShadowAuditEnabled(value) { shadowAuditEnabled = value === true; return shadowAuditEnabled; },
    isShadowAuditEnabled: () => shadowAuditEnabled,
    beginFrame,
    beginPass,
    restore,
    scopeDepth: () => depth, // Capture the caller's nesting depth at world-frame entry.
    finishFrame(priorDepth = 0) {
      if (!Number.isInteger(priorDepth) || priorDepth < 0) priorDepth = 0;
      if (depth <= priorDepth) return;
      restoreHidden();
      while (depth > priorDepth) {
        const scope = scopes[--depth];
        scope.scene = null; scope.closed = true;
      }
      scopes.length = depth; // Discard only abandoned records; do not close a caller's enclosing scope.
      if (depth) {
        const outer = scopes[depth - 1];
        try { applyPass(outer.scene, outer.mask, false); }
        catch (error) { restore(); throw error; }
      }
    },
    setEnabled(value) {
      const next = value !== false;
      if (next !== enabled) {
        enabled = next;
        if (!enabled) { restore(); releaseAllWatches(); }
        unions = new WeakMap(); // Do not resume a legacy cache after a disabled interval.
      }
      return enabled;
    },
    isEnabled: () => enabled,
    passActive: () => hidden.length > 0, // Existing replay callers avoid nesting when an outer mask pruned roots.
    snapshot: () => ({ enabled, eventDrivenEnabled, shadowAuditEnabled, ...stats, ...eventStats, lastAuditViolation, lastPassPrunedRoots: lastPrunedRoots, nodeBudget: REVALIDATE_NODE_BUDGET }),
    // Exposed for tests.
    _isStaticSceneryRoot: isStaticSceneryRoot,
    _layerUnion: layerUnion,
  };
})(typeof window !== 'undefined' ? window : globalThis);
