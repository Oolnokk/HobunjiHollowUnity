// Shared render-only 2D portrait deformation; no canvas redraw, texture upload,
// new animation loop, or gameplay transform. Front/back faces share one phase.
(() => {
  'use strict';
  if (window.WorldPortraitDeformation) return;

  const OWNER = 'world-portrait-deformation'; // Render hook and ActorRigCompositor transaction owner.
  const DEFAULTS = Object.freeze({ radiusTiles: 5, restHz: .25, exhaustionHz: .75, panicHz: 1.5, width: .018, height: .012 }); // Tunable additive breathing channel.
  const states = new WeakMap(); // Phase and resource sampling follow the live actor, never its saved data.
  const meshCache = new WeakMap(); // Resolve only changed portrait rigs; no full-scene walk.
  const undo = [], touched = [], seen = new Set(); // Reused render transaction and duplicate-face guard.
  const stats = { frames: 0, animated: 0, distant: 0, offscreen: 0, hidden: 0, unsupported: 0, conflicts: 0, resourceSamples: 0 }; // Last rendered frame, visible in Pixel Probe.
  let deps = null, frustum, projection, sphere, origin, displacement; // Lazily created reusable Three primitives.
  let frameId = 0, now = 0, scene = null, active = false, config = DEFAULTS, playerTile = null;
  let textureSource = null, textureFacade = null, enabled = true; // Independent A/B switch and shared expression-only canvas adapter.
  const clamp01 = n => Math.min(1, Math.max(0, n));
  const finite = (n, fallback) => Number.isFinite(n) ? n : fallback;

  function settings() {
    const c = window.SCRATCHBONES_CONFIG?.game?.portrait?.worldBreathing || {};
    return {
      radiusTiles: Math.min(5, Math.max(0, finite(c.radiusTiles, DEFAULTS.radiusTiles))),
      restHz: Math.max(0, finite(c.restHz, DEFAULTS.restHz)),
      exhaustionHz: Math.max(0, finite(c.exhaustionHz, DEFAULTS.exhaustionHz)),
      panicHz: Math.max(0, finite(c.panicHz, DEFAULTS.panicHz)),
      width: Math.min(.08, Math.max(0, finite(c.width, DEFAULTS.width))),
      height: Math.min(.08, Math.max(0, finite(c.height, DEFAULTS.height))),
    };
  }

  function rateFor(actor, tuning = DEFAULTS, resources = window.ResourceSystem) {
    const rawMax = finite(actor?.maxStamina, 0); // Non-combat animals/civilians breathe at rest instead of inventing missing resources.
    if (!(rawMax > 0) || !Number.isFinite(actor?.stamina)) return tuning.restHz;
    const winded = Math.max(0, finite(resources?.getAffliction?.(actor, 'windedStamina'), 0));
    const effective = Math.max(0, finite(resources?.getEffectiveMax?.(actor, 'stamina'), rawMax - winded));
    const full = Math.max(1, effective + winded); // Recoverable missing Stamina includes the Winded reserve; potion/perk caps remain authoritative.
    const missing = clamp01(1 - actor.stamina / full);
    const panic = clamp01(finite(resources?.getAffliction?.(actor, 'panickedStamina'), 0) / full);
    return tuning.restHz + tuning.exhaustionHz * missing + tuning.panicHz * panic;
  }

  function phaseFor(actor, id, time, tuning) {
    let s = states.get(actor);
    if (!s) {
      s = { phase: Math.random(), rate: rateFor(actor, tuning), last: time, frame: id, nextSample: time + 100 };
      states.set(actor, s);
      stats.resourceSamples++;
      return s;
    }
    if (s.frame === id) return s; // Multiple passes of the same frame must not advance or resample breathing.
    const consecutive = s.frame === id - 1;
    const dt = consecutive ? Math.min(.25, Math.max(0, (time - s.last) / 1000)) : 0;
    if (!consecutive || time >= s.nextSample) {
      s.target = rateFor(actor, tuning); // Resource queries at most 10 Hz, and only while within view and distance.
      s.nextSample = time + 100;
      stats.resourceSamples++;
      if (!consecutive) s.rate = s.target;
    }
    s.rate += ((s.target ?? s.rate) - s.rate) * (1 - Math.exp(-8 * dt));
    s.phase = (s.phase + s.rate * dt) % 1; // Integrate elapsed seconds, not frame count or absolute time multiplied by a changing rate.
    s.last = time;
    s.frame = id;
    return s;
  }

  function belongs(node, root) {
    for (; node; node = node.parent) if (node === root) return true;
    return false;
  }
  function visibleInScene(node) {
    for (; node; node = node.parent) {
      if (node.visible === false) return false;
      if (node === scene) return true;
    }
    return false;
  }
  function isPortrait(node) {
    if (!node?.isMesh || node.userData?.cloudForestAvatarDepthOccluder) return false;
    const materials = node.material;
    if (Array.isArray(materials)) return materials.some(m => /npc_avatar_/.test(m?.name || ''));
    return !!materials?.map && (node.userData?.hobunjiPlaneFace || /(?:front|back)_plane(?:_skinned)?$/.test(node.name || '') || /npc_avatar_/.test(materials.name || ''));
  }

  function resolveMeshes(root, entity, kind) {
    const group = kind === 'player' ? deps.getPlayerAvatar?.()?.group || root : entity?.avatarGroup || root; // Walkers/player may own their portrait below the full locomotion rig.
    const ref = group.userData?.animalAvatarRef || entity?.animalAvatarRef || entity?.avatarRef;
    const front = ref?.frontPlane, back = ref?.backPlane;
    const cached = meshCache.get(group);
    if (cached && cached.front === front && cached.back === back && cached.meshes.length && cached.meshes.every(m => belongs(m, group))) return cached.meshes;
    const meshes = []; // One-time rig discovery; paired hostile pivots and animal cards are both supported.
    function add(node) {
      if (isPortrait(node) && !meshes.includes(node)) meshes.push(node);
    }
    function addFace(node) {
      if (!node || !belongs(node, group)) return;
      if (node.isMesh) { if (!meshes.includes(node)) meshes.push(node); return; } // Explicit builder-owned face, not a general textured prop.
      const count = meshes.length; // Each explicit face gets its own fallback resolution.
      node.traverse?.(add);
      if (meshes.length === count) for (const child of node.children || []) if (child.isMesh && child.material?.map && !meshes.includes(child)) meshes.push(child);
    }
    if (front || back) { addFace(front); addFace(back); }
    if (!meshes.length) {
      const primary = group.userData?.neckRig?.skinnedPlane || window.CharacterVisuals?.portraitMeshOf?.(group);
      if (primary?.isMesh && belongs(primary, group)) {
        // Do not trust a generic textured-mesh fallback (weapons, hats, hands).
        add(primary);
        for (const sibling of primary.parent?.children || []) add(sibling);
      }
      if (!meshes.length) group.traverse?.(add);
    }
    meshCache.set(group, { front, back, meshes });
    return meshes;
  }

  function initThree() {
    if (frustum) return true;
    const T = window.THREE;
    if (!T?.Frustum || !T.Matrix4 || !T.Sphere || !T.Vector3) return false;
    frustum = new T.Frustum(); projection = new T.Matrix4(); sphere = new T.Sphere();
    origin = new T.Vector3(); displacement = new T.Vector3();
    return true;
  }

  function intersectsPortrait(mesh) {
    if (!visibleInScene(mesh) || !mesh.geometry) return false;
    if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere?.();
    if (!mesh.geometry.boundingSphere) return false;
    mesh.updateWorldMatrix?.(true, false);
    sphere.copy(mesh.geometry.boundingSphere).applyMatrix4(mesh.matrixWorld);
    return frustum.intersectsSphere(sphere); // Actual portrait bounds, not the rig LOD's always-animate-near exception.
  }

  function visit(kind, root, entity) {
    if (kind === 'corpse' || !entity || (Number.isFinite(entity.health) && entity.health <= 0) || entity._denHidden || entity._wildlifeVisualLodHidden) return;
    if (!visibleInScene(root)) { stats.hidden++; return; }
    const p = root.parent === scene ? root.position : root.getWorldPosition?.(origin);
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return;
    if ((p.x - playerTile.x) ** 2 + (p.z - playerTile.y) ** 2 > config.radiusTiles ** 2) { stats.distant++; return; }
    const meshes = resolveMeshes(root, entity, kind);
    if (!meshes.length || meshes.some(m => !m.geometry || !m.scale || !m.position || m.matrixAutoUpdate === false || seen.has(m))) { stats.unsupported++; return; }
    if (!meshes.some(intersectsPortrait)) { stats.offscreen++; return; }
    for (const mesh of meshes) {
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox?.();
      if (!Number.isFinite(mesh.geometry.boundingBox?.min?.y)) { stats.unsupported++; return; }
    }
    const rig = window.ActorRigCompositor;
    // A partial visual claim must not advertise an actor placement or suppress inherited pose solvers.
    if (!rig?.captureRenderTransforms?.(meshes, OWNER, undo, false, ['position', 'scale'])) { stats.conflicts++; return; }
    const state = phaseFor(entity, frameId, now, config);
    const inhale = (1 - Math.cos(state.phase * Math.PI * 2)) * .5;
    const sx = 1 + config.width * inhale, sy = 1 + config.height * inhale;
    for (const mesh of meshes) {
      seen.add(mesh); touched.push(mesh); // Track before changing anything so even a failed matrix update can be unwound.
      const lowerY = mesh.geometry.boundingBox.min.y; // Hold the bottom of the portrait still; hands/feet, collision and root pose are untouched.
      const dy = lowerY * mesh.scale.y * (1 - sy);
      displacement.set(0, dy, 0).applyQuaternion(mesh.quaternion);
      mesh.position.add(displacement);
      mesh.scale.x *= sx;
      mesh.scale.y *= sy;
      mesh.updateMatrixWorld?.(true); // Existing skinned and rigid sprite paths see the same composed transform in every render pass.
    }
    stats.animated++;
  }

  function restore() {
    if (!active) return;
    try {
      for (let i = undo.length - 1; i >= 0; --i) {
        try { undo[i](); } catch (_) { /* Release the rest of the shared rig claims even on one failed restore. */ }
      }
      for (const mesh of touched) {
        try { mesh.updateMatrixWorld?.(true); } catch (_) { /* Continue refreshing the other restored faces. */ }
      }
    } finally {
      undo.length = 0; touched.length = 0; seen.clear();
      active = false; scene = null; playerTile = null;
    }
  }

  function before(ctx) {
    if (active || !enabled || !deps || !ctx.worldScene || !ctx.frame || !initThree()) return false;
    if (window.SCRATCHBONES_CONFIG?.game?.portrait?.worldBreathing?.enabled === false || window.SCRATCHBONES_CONFIG?.game?.portrait?.breathing?.enabled === false) return false;
    const area = deps.getCurrentArea?.(), camera = ctx.frame.camera || ctx.camera;
    const tile = deps.getPlayerTile?.();
    if (!area || !camera?.projectionMatrix || !camera.matrixWorldInverse || !Number.isFinite(tile?.x) || !Number.isFinite(tile?.y)) return false;
    const registry = window.CharacterVisuals;
    if (!registry?.forEachCharacter) return false;
    active = true; scene = ctx.scene; playerTile = tile; frameId = ctx.frame.id; now = performance.now(); config = settings();
    stats.frames++;
    stats.animated = stats.distant = stats.offscreen = stats.hidden = stats.unsupported = stats.conflicts = stats.resourceSamples = 0;
    try {
      camera.updateMatrixWorld?.(true);
      projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(projection);
      registry.forEachCharacter(area, visit);
      return true;
    } catch (error) {
      restore();
      throw error;
    }
  }

  function init(injectedDeps) {
    deps = injectedDeps;
    window.RenderHooks?.register?.({
      id: OWNER, owner: 'WorldPortraitDeformation', order: 1100, scope: 'frame',
      appliesTo: ctx => !!ctx.worldScene && !!ctx.frame, // Never animate editor, inventory or standalone probe scenes.
      before, after: (_ctx, applied) => { if (applied) restore(); },
    });
    window.PixelProbeReports?.register?.(OWNER, () => [
      'World portrait breathing: ' + (enabled ? 'enabled' : 'disabled'),
      'Nearby visible animated ' + stats.animated + '; distance ' + stats.distant + '; offscreen ' + stats.offscreen + '; hidden ' + stats.hidden + '; unsupported ' + stats.unsupported + '; rig conflicts ' + stats.conflicts,
      'Resource samples this frame ' + stats.resourceSamples + '; radius ' + settings().radiusTiles + ' tiles; calm / missing / panic additions ' + settings().restHz + ' / ' + settings().exhaustionHz + ' / ' + settings().panicHz + ' Hz',
    ]);
  }

  // The old world texture path remains responsible for eyes, mouths and emotes,
  // but not the breathing cycle. Dialogue and authoring keep the original composer.
  function worldTextureComposer(composer) {
    if (!composer) return composer;
    if (textureSource !== composer) {
      textureSource = composer;
      textureFacade = {
        getExpression: (...args) => composer.getExpression?.(...args),
        getAnimData: (...args) => composer.getAnimData?.(...args),
        getOverlayOnlyPoints: (...args) => composer.getOverlayOnlyPoints?.(...args),
        getInterpolatedPoints: (_species, _gender, time, _offset, seat) => composer.getOverlayOnlyPoints?.(time, seat) || null,
      };
    }
    return textureFacade;
  }

  window.WorldPortraitDeformation = Object.freeze({
    init, rateFor, worldTextureComposer,
    setEnabled(value) { enabled = value !== false; return enabled; },
    snapshot: () => ({ ...stats, enabled, active, config: settings(), mostRecentChange: 'Shared visible-only breathing deformation driven by missing and Panicked Stamina.' }),
  });
})();
