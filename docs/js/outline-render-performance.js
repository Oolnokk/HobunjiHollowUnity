(() => {
  'use strict';

  // Keeps the existing inverted-shell look while avoiding repeated scene-wide
  // matrix/shadow bookkeeping on the immediately-adjacent outline passes.
  // Reuse is sequence-bound: a secondary pass may reuse only the same scene's
  // most recent base render on the same renderer, with no unrelated render in
  // between. This is intentionally stricter than the old one-second time window.
  // Secondary passes are the PNG-depth, shell, target and material-ID outline
  // passes, the cloud-forest mist redraw, and the final world-text overlay draw.
  // The held-object depth replays are renders of their own that run right after
  // the base render and would otherwise end the sequence before any of these;
  // held-object-render-order.js re-arms it through markSceneMatricesCurrent().
  //
  // Runtime outline policy: shell outlines are the only general-purpose outline
  // style. The older screen-space material-ID seam pass is forcibly suppressed
  // here so town wall bricks and other solid geometry cannot acquire a second/
  // internal border even if stale UI/runtime state enables it. (The screen-space
  // depth-edge pass this used to also suppress was removed outright from
  // game.js -- see its composite shader/render loop -- rather than left dead
  // and merely blocked here.)
  const THREE = window.THREE;
  const rendererProto = THREE?.WebGLRenderer?.prototype;
  if (!rendererProto || typeof rendererProto.render !== 'function') return;

  const existing = window.OutlineRenderPerformance;
  if (existing?.installed) return;

  const originalRender = rendererProto.render;
  // WebGPURenderer (?renderer=webgpu) runs this same WebGLRenderer.prototype chain: js/render-hooks.js routes it here and
  // picks the native draw at the bottom, so one wrapper serves both renderers.
  const baseRenderOf = () => originalRender;
  if (originalRender.__hobunjiOutlineRenderPerfWrapped) {
    window.OutlineRenderPerformance = originalRender.__hobunjiOutlineRenderPerfApi || existing || { installed: true };
    return;
  }

  const MASK_ALL = 0xFFFFFFFF;
  const MASK_SHELL = (1 << 1) >>> 0;
  const MASK_TARGET = (1 << 2) >>> 0;
  const MASK_MATERIAL_ID = (1 << 3) >>> 0;
  const MASK_PNG_OCCLUDER = (1 << 4) >>> 0;
  const MASK_MIST = (1 << 5) >>> 0; // cloud-forest-fog.js mist cylinders: game.js redraws just this layer over the outline passes.
  const TARGET_ALPHA_FILL_LAYER = globalThis.HobunjiRenderLayers?.TARGET_ALPHA_FILL ?? 30; // Temporary per-draw layer used only to render flat alpha-cutout target cards as filled billboard silhouettes.
  const WORLD_TEXT_OVERLAY_LAYER = globalThis.HobunjiRenderLayers?.WORLD_TEXT_OVERLAY ?? 6; // Reserved here to carry depth-disabled world text outside the shell/post-process passes.
  const SCORE_ACTOR_DEPTH_LAYER = globalThis.HobunjiRenderLayers?.SCORE_ACTOR_DEPTH ?? 24; // Temporary colorless character silhouette pass; unlike ordinary world text, active Scratchbone notes must NOT draw over the player or NPCs.
  const WORLD_TEXT_RENDER_ORDER_MIN = 1200; // WorldPopupText is 1200/1201; AmbientDialogue text/chatheads are 1210/1211.
  const BASE_REUSE_MAX_AGE_MS = 250; // Safety guard only; sequence adjacency is the primary gate.
  const LOG_INTERVAL_MS = 5000;

  const reuseSequenceByRenderer = new WeakMap();
  // Counts renders that will really recompute a scene's matrices (scene.autoUpdate on and not
  // reusing). The final world-text overlay draw compares it with the value at its base render: equal
  // means nothing re-walked the scene since, whatever unrelated scenes were rendered in between.
  const sceneMatrixEpochs = new WeakMap();
  const matrixEpochOf = scene => sceneMatrixEpochs.get(scene) || 0;
  const pendingWorldTextOverlayByRenderer = new WeakMap(); // Carries active-scene text from the offscreen base pass to the final composite draw.
  const lifetime = Object.create(null);
  let windowStats = Object.create(null);
  let lastLogAt = performance.now();
  let reusedSceneMatrixPasses = 0;
  let skippedShadowAutoUpdates = 0;
  let windowReusedSceneMatrixPasses = 0;
  let windowSkippedShadowAutoUpdates = 0;
  let sequenceInvalidations = 0;
  let suppressedMaterialIdPasses = 0; // Debug counter: material-seam source draws blocked by wrappedRender().
  let suppressedCompositeActivations = 0; // Debug counter: post composites whose non-shell uniforms were zeroed.
  let finalWorldTextOverlayPasses = 0; // Debug counter: final canvas draws containing only popup/dialogue text planes.
  let flatWorldTextPasses = 0; // Text passes projected from their own mesh list instead of the whole scene.
  let scoreActorDepthPasses = 0; // Number of active exterior-score frames that retained player/NPC silhouettes above cliff-visible notes.
  let scoreActorDepthMeshes = 0; // Last frame's real actor meshes drawn into the depth-only score mask, exposed to mobile Pixel Probe.
  let scoreActorRootProvider = null; // game.js supplies authoritative live player, NPC, hostile and animal roots; consulted only when a puzzle score is visible.
  let withheldWorldTextBasePasses = 0; // Debug counter: offscreen base draws where text was intentionally reserved for the final overlay.
  let abandonedWorldTextOverlays = 0; // Debug counter: stale pending overlays restored by the next base pass instead of reaching presentation.
  let auxiliaryWorldBasePassesPreserved = 0; // Offscreen auxiliary renders no longer abandon the gameplay frame's pending popup/glyph overlay.
  let scoreFramesWithMissingActorMask = 0; // Count visible-score frames suppressed because a trustworthy character mask was unavailable.
  let scoreFramesWithActorMask = 0; // Count score frames successfully presented with their character-depth silhouette.
  let lastScoreMaskStatus = 'not-checked'; // Mobile Pixel Probe differentiates a missing actor provider/mask from normal plate invisibility.
  let targetAlphaCutoutPasses = 0; // Target-outline passes where alpha-cutout parity preparation ran.
  let targetAlphaCutoutMeshesPrepared = 0; // Alpha-tested meshes given the per-draw target-mask hook.
  let targetAlphaShaderPatches = 0; // Target ShaderMaterials upgraded to sample source alpha before painting red/green.
  let targetAlphaFillPasses = 0; // Billboard-style fill draws used for flat alpha-cutout targets such as foliage leaf cards.
  let targetAlphaFillMeshesDrawn = 0; // Flat target cards included in those fill draws; exposed in mobile render diagnostics.

  function makeBucket() {
    return { renders: 0, calls: 0, triangles: 0, points: 0, lines: 0, cpuMs: 0 };
  }

  function bucket(store, name) {
    return store[name] || (store[name] = makeBucket());
  }

  function isOutlineCompositeMaterial(material) {
    const uniforms = material?.uniforms;
    return !!(
      uniforms?.tColor
      && uniforms?.tEdgeId
      && uniforms?.uTexel
      && uniforms?.uSeamOutlinesOn
    );
  }

  // game.js renders its final outline composite with a separate fixed _postCamera,
  // whose layer mask is unrelated to the gameplay camera. Identify that pass by
  // the composite material itself rather than requiring the post camera to have
  // every gameplay layer enabled.
  function findOutlineCompositeMaterial(scene) {
    const children = Array.isArray(scene?.children) ? scene.children : [];
    for (const child of children) {
      const materials = Array.isArray(child?.material) ? child.material : [child?.material];
      for (const material of materials) {
        if (isOutlineCompositeMaterial(material)) return material;
      }
    }
    return null;
  }

  // A scene that opts in with userData.hobunjiOutlineSequenceNeutral is an isolated proxy scene (the actor and
  // distant-scenery occlusion probes) that is never added to the world and never touches its matrices. It is not a
  // base frame and must not end the world scene's matrix-reuse sequence, or every later pass re-walks the whole scene.
  const isSequenceNeutralScene = scene => scene?.userData?.hobunjiOutlineSequenceNeutral === true;

  function classifyPass(renderer, scene, camera) {
    if (isSequenceNeutralScene(scene)) return 'other';
    const mask = Number(camera?.layers?.mask ?? 0) >>> 0;
    const override = scene?.overrideMaterial || null;
    const target = renderer.getRenderTarget?.() || null;

    if (
      mask === MASK_SHELL
      && (override?.isShaderMaterial || override?.isNodeMaterial)
      && override.side === THREE.BackSide
      && override.uniforms?.uThickness
    ) return 'shell';
    if (mask === MASK_SHELL && override?.userData?.hobunjiScreenOutlineMask === true) return 'screenOutlineMask';

    if (
      mask === MASK_TARGET
      && (override?.isShaderMaterial || override?.isNodeMaterial)
      && override.side === THREE.BackSide
      && override.uniforms?.uThickness
      && override.uniforms?.uColor
    ) return 'target';

    if (
      mask === MASK_MATERIAL_ID
      && (override?.isShaderMaterial || override?.isNodeMaterial)
      && override.uniforms?.uIdColor
    ) return 'materialId';

    if (mask === MASK_PNG_OCCLUDER && !override) return 'pngDepth';
    if (mask === MASK_MIST && !override) return 'mist';

    // The final outline composite is a fullscreen post scene. Its camera normally
    // uses only the default layer, so camera.layers === MASK_ALL is not a valid
    // requirement for recognizing the presentation pass.
    if (mask === MASK_ALL && !override) {
      return target ? 'base' : 'postOrDirect'; // Ordinary direct gameplay never needs a composite-material scan.
    }
    if (!target && !override && findOutlineCompositeMaterial(scene)) return 'postOrDirect';
    return 'other';
  }

  function isSecondaryOutlinePass(pass) {
    return pass === 'shell' || pass === 'screenOutlineMask' || pass === 'target' || pass === 'materialId' || pass === 'pngDepth' || pass === 'mist';
  }

  function materialForGroup(mesh, group) {
    const materials = Array.isArray(mesh?.material) ? mesh.material : [mesh?.material];
    const materialIndex = Number.isInteger(group?.materialIndex) ? group.materialIndex : 0;
    return materials[materialIndex] || materials[0] || null;
  }

  function isAlphaCutoutMaterial(material) {
    return !!(
      material?.map?.isTexture
      && Number.isFinite(Number(material.alphaTest))
      && Number(material.alphaTest) > 0
    );
  }

  const targetAlphaFillMaterial = window.OutlineNodeMaterials?.enabled(THREE) ? window.OutlineNodeMaterials.targetFill(THREE) : new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(0xff2a1f) },
      uAlpha: { value: 0.42 },
      uTargetAlphaMap: { value: null },
      uTargetAlphaCutoff: { value: 0.5 },
      uTargetUsesAlphaMap: { value: 0 },
      uTargetUvTransform: { value: new THREE.Matrix3() },
    },
    vertexShader: `
      uniform mat3 uTargetUvTransform;
      varying vec2 vTargetUv;
      void main() {
        vTargetUv = (uTargetUvTransform * vec3(uv, 1.0)).xy;
        #ifdef USE_INSTANCING
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        #else
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        #endif
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uAlpha;
      uniform sampler2D uTargetAlphaMap;
      uniform float uTargetAlphaCutoff;
      uniform float uTargetUsesAlphaMap;
      varying vec2 vTargetUv;
      void main() {
        if (uTargetUsesAlphaMap < 0.5) discard;
        float sourceAlpha = texture2D(uTargetAlphaMap, vTargetUv).a;
        if (sourceAlpha < uTargetAlphaCutoff) discard;
        gl_FragColor = vec4(uColor, uAlpha * sourceAlpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    depthFunc: THREE.LessEqualDepth,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  targetAlphaFillMaterial.userData.hobunjiTargetAlphaAware = true;
  targetAlphaFillMaterial.userData.hobunjiTargetAlphaFill = true;

  function ensureTargetAlphaAwareShader(material) {
    if (material?.isNodeMaterial) return material.userData?.hobunjiTargetAlphaAware === true; // Built alpha-aware (js/outline-node-materials.js).
    if (!material?.isShaderMaterial || !material.uniforms?.uColor || !material.uniforms?.uThickness) return false;
    material.userData ||= {};
    if (material.userData.hobunjiTargetAlphaAware === true) return true;

    const thicknessMarker = 'uniform float uThickness;';
    const mainMarker = 'void main() {';
    if (!String(material.vertexShader || '').includes(thicknessMarker) || !String(material.vertexShader || '').includes(mainMarker)) return false;

    material.uniforms.uTargetAlphaMap = { value: null };
    material.uniforms.uTargetAlphaCutoff = { value: 0.5 };
    material.uniforms.uTargetUsesAlphaMap = { value: 0 };
    material.uniforms.uTargetUvTransform = { value: new THREE.Matrix3() };

    material.vertexShader = String(material.vertexShader)
      .replace(
        thicknessMarker,
        `${thicknessMarker}\n        uniform mat3 uTargetUvTransform;\n        varying vec2 vTargetUv;`
      )
      .replace(
        mainMarker,
        `${mainMarker}\n          vTargetUv = (uTargetUvTransform * vec3(uv, 1.0)).xy;`
      );
    material.fragmentShader = `
        uniform vec3 uColor;
        uniform sampler2D uTargetAlphaMap;
        uniform float uTargetAlphaCutoff;
        uniform float uTargetUsesAlphaMap;
        varying vec2 vTargetUv;
        void main() {
          if (uTargetUsesAlphaMap > 0.5) {
            float sourceAlpha = texture2D(uTargetAlphaMap, vTargetUv).a;
            if (sourceAlpha < uTargetAlphaCutoff) discard;
          }
          gl_FragColor = vec4(uColor, 1.0);
        }
      `;
    material.userData.hobunjiTargetAlphaAware = true;
    material.needsUpdate = true;
    targetAlphaShaderPatches++;
    return true;
  }

  function installTargetAlphaCutoutHook(mesh) {
    if (!mesh?.isMesh) return false;
    mesh.userData ||= {};
    if (mesh.userData.hobunjiTargetAlphaCutoutHook === true) return false;

    const previousBeforeRender = mesh.onBeforeRender;
    const previousAfterRender = mesh.onAfterRender;

    mesh.onBeforeRender = function targetAlphaCutoutBeforeRender(...args) {
      previousBeforeRender?.apply(this, args);
      const scene = args[1];
      const overrideMaterial = args[4];
      const group = args[5];
      if (!scene?.overrideMaterial || overrideMaterial?.userData?.hobunjiTargetAlphaAware !== true) return;

      const sourceMaterial = materialForGroup(this, group);
      const alphaMap = sourceMaterial?.map;
      const alphaCutoff = Number(sourceMaterial?.alphaTest);
      const useAlphaMap = !!(alphaMap?.isTexture && Number.isFinite(alphaCutoff) && alphaCutoff > 0);
      const uniforms = overrideMaterial.uniforms;
      uniforms.uTargetUsesAlphaMap.value = useAlphaMap ? 1 : 0;
      if (!useAlphaMap) return;

      if (alphaMap.matrixAutoUpdate !== false) alphaMap.updateMatrix?.();
      uniforms.uTargetAlphaMap.value = alphaMap;
      uniforms.uTargetAlphaCutoff.value = alphaCutoff;
      if (alphaMap.matrix?.isMatrix3) uniforms.uTargetUvTransform.value.copy(alphaMap.matrix);
      else uniforms.uTargetUvTransform.value.identity();
    };

    mesh.onAfterRender = function targetAlphaCutoutAfterRender(...args) {
      try {
        previousAfterRender?.apply(this, args);
      } finally {
        const overrideMaterial = args[4];
        if (overrideMaterial?.userData?.hobunjiTargetAlphaAware === true) {
          overrideMaterial.uniforms.uTargetUsesAlphaMap.value = 0;
        }
      }
    };

    mesh.userData.hobunjiTargetAlphaCutoutHook = true;
    return true;
  }

  function prepareTargetAlphaCutouts(scene, camera) {
    const targetMaterial = scene?.overrideMaterial;
    if (!ensureTargetAlphaAwareShader(targetMaterial)) return [];

    let prepared = 0;
    const fillEntries = [];
    const traverse = scene?.traverseVisible || scene?.traverse; // Match native renderer visibility; older isolated tools fall back to ordinary traversal.
    traverse?.call(scene, object => {
      if (!object?.isMesh || !object.layers?.test?.(camera.layers)) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      if (!materials.some(isAlphaCutoutMaterial)) return;
      if (installTargetAlphaCutoutHook(object)) prepared++;
      // FoliageGenerator marks its flat leaf cards noOutline because the
      // inverted shell is not meaningful on non-volumetric planes. Those are
      // precisely the target meshes that need the weed-billboard-style fill.
      if (object.userData?.noOutline === true) {
        fillEntries.push({ object, originalLayerMask: object.layers.mask });
      }
    });
    targetAlphaCutoutPasses++;
    targetAlphaCutoutMeshesPrepared += prepared;
    return fillEntries;
  }

  function suppressTargetAlphaFillFromShell(entries) {
    for (const entry of entries || []) entry.object?.layers?.disable?.(2);
  }

  function restoreTargetAlphaFillLayers(entries) {
    for (const entry of entries || []) {
      if (entry.object?.layers) entry.object.layers.mask = entry.originalLayerMask;
    }
  }

  function configuredTargetAlphaFillOpacity() {
    try {
      const configured = Number(window.Combat?.deps?.combatConfig?.()?.cuttableTargetGlow?.alpha);
      if (Number.isFinite(configured)) return Math.max(0, Math.min(1, configured));
    } catch (_) {}
    return 0.42;
  }

  function drawTargetAlphaFill(renderer, scene, camera, entries, targetMaterial) {
    if (!entries?.length) return false;
    const previousCameraMask = camera.layers.mask; // Restored after selecting only the temporary fill layer.
    const previousOverride = scene.overrideMaterial; // Restored to the regular red/green target shell material.
    const previousBackground = scene.background; // Suppressed so an auxiliary fill draw cannot clear or repaint the scene background.
    const previousAutoClear = renderer.autoClear; // Fill overlays must accumulate over the already-rendered target pass.
    const shadowMap = renderer.shadowMap;
    const previousShadowAutoUpdate = !!shadowMap?.autoUpdate;
    const color = targetMaterial?.uniforms?.uColor?.value;

    try {
      if (color?.isColor) targetAlphaFillMaterial.uniforms.uColor.value.copy(color);
      else if (color != null) targetAlphaFillMaterial.uniforms.uColor.value.set(color);
      targetAlphaFillMaterial.uniforms.uAlpha.value = configuredTargetAlphaFillOpacity();
      targetAlphaFillMaterial.uniforms.uTargetUsesAlphaMap.value = 0;

      for (const entry of entries) entry.object.layers.set(TARGET_ALPHA_FILL_LAYER);
      scene.overrideMaterial = targetAlphaFillMaterial;
      scene.background = null;
      camera.layers.set(TARGET_ALPHA_FILL_LAYER);
      renderer.autoClear = false;
      if (shadowMap?.enabled) shadowMap.autoUpdate = false;
      baseRenderOf(renderer).call(renderer, scene, camera);
      targetAlphaFillPasses++;
      targetAlphaFillMeshesDrawn += entries.length;
      return true;
    } finally {
      targetAlphaFillMaterial.uniforms.uTargetUsesAlphaMap.value = 0;
      if (shadowMap?.enabled) shadowMap.autoUpdate = previousShadowAutoUpdate;
      renderer.autoClear = previousAutoClear;
      camera.layers.mask = previousCameraMask;
      scene.background = previousBackground;
      scene.overrideMaterial = previousOverride;
      restoreTargetAlphaFillLayers(entries);
    }
  }

  // Both WorldPopupText and AmbientDialogue use CanvasTexture planes with depth
  // testing/writes disabled and renderOrder >= 1200. renderOrder only sorts inside
  // ONE renderer.render() call; the shell is a later call, so these planes must be
  // excluded from the offscreen outlined frame and drawn once after the final
  // composite. This predicate deliberately uses render/material behavior instead
  // of a module-specific name so nested ambient chatheads are covered too.
  // Runs against every object in the scene on every outlined frame, so the
  // cheap mesh/renderOrder rejection comes first and no per-object material
  // array is allocated for the (overwhelmingly common) non-overlay case.
  function isWorldTextOverlayMaterial(material) {
    return !!(material?.map?.isCanvasTexture && material.depthTest === false && material.depthWrite === false);
  }

  function isWorldTextOverlayMesh(object) {
    if (!object?.isMesh || !(Number(object.renderOrder) >= WORLD_TEXT_RENDER_ORDER_MIN)) return false;
    const material = object.material;
    return Array.isArray(material) ? material.some(isWorldTextOverlayMaterial) : isWorldTextOverlayMaterial(material);
  }

  // This used to traverse the entire scene whenever any node was attached or removed.
  // A scene add/remove can happen dozens of times inside a frame (VFX,
  // temporary render chunks, props). Structure epochs still serve the score
  // actor cache below, but must not force a full-world text search each time.
  // On an add to an already-scanned scene, inspect only the attached subtree
  // at the next base pass; removal is handled by the live ancestor check.
  // A periodic full scan keeps late renderOrder/material edits discoverable.
  const WORLD_TEXT_RESCAN_MS = 1000;
  const worldTextCandidates = new WeakMap(); // Scene -> { at, meshes: Set }; reused between incidental structure changes.
  const pendingWorldTextRoots = new WeakMap(); // Scene -> Set of newly attached roots, consumed before the next base render.
  const sceneStructureEpochs = new WeakMap(); // Scene -> revision, still used by score-actor mesh discovery.
  let worldTextFullScans = 0; // Shown in OutlineRenderPerformance.snapshot() to audit actual whole-scene work.
  let worldTextIncrementalRoots = 0; // Counts attached subtrees examined without a full-scene scan.
  let worldTextCacheHits = 0; // Counts base-pass collections using the candidate set without rescanning.
  function owningScene(object) {
    for (let node = object; node; node = node.parent) if (node.isScene) return node;
    return null; // Detached groups do not belong to the active scene.
  }
  function sceneStructureEpoch(scene) { return sceneStructureEpochs.get(scene) || 0; }

  function installStructureEpoch() {
    for (const proto of [THREE.Object3D?.prototype, THREE.Scene?.prototype]) {
      if (!proto) continue;
      for (const method of ['add', 'remove', 'clear']) {
        const previous = proto[method];
        if (typeof previous !== 'function' || previous.__hobunjiStructureEpochWrapped) continue;
        const wrapped = function structureEpochWrapped(...args) {
          const scene = owningScene(this); // Read before remove()/clear() detach children.
          const previousRootCount = this === scene ? scene.children.length : undefined; // Detect missed direct root edits before this observed mutation.
          const result = previous.apply(this, args);
          if (scene) {
            sceneStructureEpochs.set(scene, sceneStructureEpoch(scene) + 1);
            // The static wall owner retires an enrolled root/leaf on structural edits.
            window.DenseForestWallBatches?.noteStaticTopologyChange?.(this);
            window.WildernessDistanceCull?.noteSceneTopology?.(scene,this,method,args); // Reuse this same topology observer for candidate-root invalidation.
            if (this === scene) window.TerrainRenderChunks?.noteSceneTopology?.(scene,this,method,args,previousRootCount); // Only root attachments can change terrain geometry owners.
            // Share the existing topology notification with instanced bounds; no second Object3D.add wrapper.
            if (method === 'add' && typeof window !== 'undefined') window.InstancedMeshBounds?.noteSceneAttachment?.(scene, args);
            if (method === 'add' && worldTextCandidates.has(scene)) {
              let pending = pendingWorldTextRoots.get(scene);
              if (!pending) {
                pending = new Set(); // Coalesces repeated reparentings inside one frame.
                pendingWorldTextRoots.set(scene, pending);
              }
              for (const object of args) if (object?.isObject3D) pending.add(object);
            }
          }
          return result;
        };
        Object.assign(wrapped, previous); // Preserve downstream wrappers' metadata and unwrapping.
        wrapped.__hobunjiStructureEpochWrapped = true;
        proto[method] = wrapped;
      }
    }
  }
  installStructureEpoch();

  function collectWorldTextOverlayEntries(scene, activeScoreMeshes) {
    if (!scene?.traverse) return [];
    const now = performance.now();
    let cached = worldTextCandidates.get(scene);
    if (!cached || now - cached.at >= WORLD_TEXT_RESCAN_MS) {
      const meshes = new Set(); // Rebuilt periodically; invalid candidate references are not retained forever.
      scene.traverse(object => { if (isWorldTextOverlayMesh(object)) meshes.add(object); });
      cached = { at: now, meshes };
      worldTextCandidates.set(scene, cached);
      pendingWorldTextRoots.delete(scene); // The complete scan already saw all currently attached subtrees.
      worldTextFullScans++;
    } else {
      const pending = pendingWorldTextRoots.get(scene);
      if (pending?.size) {
        for (const root of pending) {
          if (owningScene(root) !== scene) continue; // It was removed/moved again before the next render.
          // A whole subtree may be queued along with every child while it is
          // assembled in the live scene. The ancestor already visits them all;
          // rescanning each child would turn one build into quadratic work.
          let coveredByQueuedAncestor = false; // Used only to skip redundant descendant scans in this flush.
          for (let parent = root.parent; parent; parent = parent.parent) {
            if (pending.has(parent)) { coveredByQueuedAncestor = true; break; }
          }
          if (coveredByQueuedAncestor) continue;
          root.traverse?.(object => {
            if (isWorldTextOverlayMesh(object)) cached.meshes.add(object);
          });
          worldTextIncrementalRoots++;
        }
        pending.clear();
      } else worldTextCacheHits++;
    }
    // The puzzle owner knows which plates are active right now. Seed the
    // existing candidate set directly instead of depending on its periodic scan.
    if (activeScoreMeshes) for (const mesh of activeScoreMeshes) {
      if (mesh?.userData?.puzzleCaveScoreOverlay === true && isWorldTextOverlayMesh(mesh)) cached.meshes.add(mesh);
    }
    const entries = [];
    for (const object of cached.meshes) {
      // Material/renderOrder can change, or a child may have moved to a
      // different scene. Check live ancestry before touching render layers.
      if (!isWorldTextOverlayMesh(object)) continue;
      let visible = true;
      let flat = !object.children?.length; // Drawable without walking its ancestors: no children, and no ancestor Group that would order it.
      let node = object;
      while (node && node !== scene) {
        if (node.visible === false) visible = false;
        if (node.isGroup && (node.layers?.mask & (1 << WORLD_TEXT_OVERLAY_LAYER))) flat = false;
        node = node.parent;
      }
      if (node !== scene) {
        cached.meshes.delete(object); // Removal never leaves a stale scene's mesh behind.
        continue;
      }
      if (!visible || scene.visible === false) continue;
      entries.push({ object, originalLayerMask: object.layers.mask, originalVisible: true, flat });
    }
    return entries;
  }

  function reserveWorldTextOverlayLayer(entries) {
    for (const entry of entries || []) entry.object.layers.set(WORLD_TEXT_OVERLAY_LAYER);
  }

  function hideWorldTextDuringBase(entries) {
    for (const entry of entries || []) entry.object.visible = false;
  }

  function restoreWorldTextBaseVisibility(entries) {
    for (const entry of entries || []) entry.object.visible = entry.originalVisible;
  }

  function restoreWorldTextOverlayLayers(pending) {
    for (const entry of pending?.entries || []) {
      if (entry.object?.layers) entry.object.layers.mask = entry.originalLayerMask;
    }
  }

  function invalidatePendingWorldTextOverlay(renderer) {
    const pending = pendingWorldTextOverlayByRenderer.get(renderer);
    if (pending) {
      restoreWorldTextBaseVisibility(pending.entries);
      restoreWorldTextOverlayLayers(pending);
      if (pending.entries.length) abandonedWorldTextOverlays++;
    }
    pendingWorldTextOverlayByRenderer.delete(renderer);
  }

  // Restore a one-off depth-only actor pass before drawing cliff-visible score notes.
  // There is no new scene scan while the score is hidden. The authored PNG/rig
  // materials supply their true alpha-cutout silhouette (not bounding boxes or
  // an opaque substitute material), and are restored immediately afterwards.
  const scoreActorMeshCache = new WeakMap(); // Reuses each stable rig's meshes until the existing scene structure epoch changes.
  function prepareScoreActorDepth(scene) {
    const layerStates = []; // Original layer membership of only the meshes eligible to write actor depth.
    const materialStates = []; // Preserve original depth/color/alpha state for each authored rig material.
    const seenMeshes = new Set(); // A corpse or companion may appear in more than one gameplay collection.
    const seenMaterials = new Set(); // Shared material instances must be modified/restored only once.
    const maskCutoff = Number(window.HobunjiSpritePngSurface?.maskAlphaTest?.()) || 0.35; // Match the established solid-coverage PNG depth threshold.
    const restore = () => {
      for (const [node, layers] of layerStates) node.layers.mask = layers;
      for (const [material, colorWrite, depthWrite, depthTest, depthFunc, alphaTest] of materialStates) {
        material.colorWrite = colorWrite;
        material.depthWrite = depthWrite;
        material.depthTest = depthTest;
        material.depthFunc = depthFunc;
        material.alphaTest = alphaTest;
      }
    };
    let roots = [];
    try { roots = scoreActorRootProvider?.() || []; } catch (_) { return { meshes: 0, restore }; }
    try {
      for (const root of roots) {
        // Settled corpses are ordinary world art, not character x-ray silhouettes.
        if (!root?.traverse || root.userData?.corpseNoSecondaryPasses) continue;
        let attached = false; // Only visible character rigs in the active scene may write this depth mask.
        for (let node = root; node; node = node.parent) {
          if (node.visible === false) break;
          if (node === scene) { attached = true; break; }
        }
        if (!attached) continue;
        let cached = scoreActorMeshCache.get(root);
        if (!cached || cached.epoch !== sceneStructureEpoch(scene)) {
          const meshes = []; // Include hidden branches; visibility can change without a scene graph mutation.
          root.traverse(node => { if (node?.isMesh) meshes.push(node); });
          cached = { epoch: sceneStructureEpoch(scene), meshes };
          scoreActorMeshCache.set(root, cached);
        }
        for (const node of cached.meshes) {
          if (!node.layers || seenMeshes.has(node)) continue;
          let visible = true;
          for (let ancestor = node; ancestor && ancestor !== root; ancestor = ancestor.parent) {
            if (ancestor.visible === false) { visible = false; break; }
          }
          if (!visible) continue;
          const materials = Array.isArray(node.material) ? node.material : [node.material]; // Preserve the entire authored mesh material assignment.
          // Transparent overlays without an actual alpha cutout, including additive
          // creature eye/glow planes, would stamp their full rectangle into depth.
          if (!materials.length || materials.some(material => !material
              || material.visible === false || material.colorWrite === false || Number(material.opacity) <= 0 || material.depthTest === false
              || (THREE.AdditiveBlending !== undefined && material.blending === THREE.AdditiveBlending)
              || (material.transparent && material.map && !(Number(material.alphaTest) > 0)))) continue;
          seenMeshes.add(node);
          layerStates.push([node, node.layers.mask]);
          node.layers.enable(SCORE_ACTOR_DEPTH_LAYER);
          for (const material of materials) {
            if (seenMaterials.has(material)) continue;
            seenMaterials.add(material);
            materialStates.push([material, material.colorWrite, material.depthWrite, material.depthTest, material.depthFunc, material.alphaTest]);
            material.colorWrite = false;
            material.depthWrite = true;
            material.depthTest = true;
            material.depthFunc = THREE.LessEqualDepth; // Never let a farther character replace a nearer silhouette.
            if (material.map && Number(material.alphaTest) > 0) {
              material.alphaTest = Math.max(Number(material.alphaTest), maskCutoff); // Use actual solid PNG pixels, not antialiased fringe.
            }
          }
        }
      }
    } catch (_) {
      restore(); // Errors during a rig update cannot leak material or layer mutations.
      return { meshes: 0, restore() {} };
    }
    return { meshes: layerStates.length, restore };
  }

  // The text pass knows every mesh it draws, so three need not search the whole
  // scene for them. The scene lists only those meshes while it is projected:
  // from scene.onBeforeRender (after render hooks and the matrix update, which
  // must see the real children) until the returned function restores it.
  const flatTextChildren = []; // Reused each frame; never the scene's own array.
  function projectOnlyWorldText(scene, entries) {
    const children = scene.children;
    const ownHook = Object.getOwnPropertyDescriptor(scene, 'onBeforeRender');
    const previousHook = scene.onBeforeRender;
    for (const entry of entries) flatTextChildren.push(entry.object);
    scene.onBeforeRender = function worldTextOnlyBeforeRender(...args) {
      previousHook?.apply(this, args);
      scene.children = flatTextChildren;
    };
    flatWorldTextPasses++;
    return function restoreSceneChildren() {
      scene.children = children;
      if (ownHook) Object.defineProperty(scene, 'onBeforeRender', ownHook);
      else delete scene.onBeforeRender;
      flatTextChildren.length = 0;
    };
  }

  // Render only reserved layer 6 onto the already-composited canvas. Parent Groups
  // may remain on layer 0; three.js still traverses their children and applies the
  // camera layer test to each renderable child. Removing the scene background is
  // essential because a THREE.Color background can force a clear even with
  // renderer.autoClear=false, which would erase the frame under the text.
  function drawWorldTextOverlayToCanvas(renderer, pending) {
    if (!pending?.entries?.length) return false;
    const { scene, camera } = pending;
    const previousMask = camera.layers.mask; // Restored so gameplay camera layer selection remains unchanged.
    const previousOverride = scene.overrideMaterial; // Restored in case a caller temporarily owns an override material.
    const previousBackground = scene.background; // Restored after suppressing the background's forced clear.
    const previousAutoClear = renderer.autoClear; // Restored after forcing additive/no-clear overlay behavior.
    const previousTarget = renderer.getRenderTarget?.() || null; // Restored so an unexpected caller target is never leaked.
    const shadowMap = renderer.shadowMap;
    const previousShadowAutoUpdate = !!shadowMap?.autoUpdate; // Restored so normal shadow scheduling is unaffected.
    const previousSceneAutoUpdate = !!scene.autoUpdate;
    const drawAt = performance.now();
    const reuseSceneMatrices = previousSceneAutoUpdate && pending.matrixEpoch === matrixEpochOf(scene)
      && drawAt >= pending.baseAt && drawAt - pending.baseAt <= BASE_REUSE_MAX_AGE_MS; // Nothing re-walked the scene since the base render that withheld this text, so its matrices are current.
    if (reuseSceneMatrices) {
      scene.autoUpdate = false;
      reusedSceneMatrixPasses++;
      windowReusedSceneMatrixPasses++;
    }

    try {
      renderer.setRenderTarget(null);
      scene.overrideMaterial = null;
      scene.background = null;
      camera.layers.set(WORLD_TEXT_OVERLAY_LAYER);
      renderer.autoClear = false;
      if (shadowMap?.enabled) shadowMap.autoUpdate = false;
      const scoreNotes = pending.entries.filter(entry => entry.object.userData?.puzzleCaveScoreOverlay === true); // Only plate-revealed Scratchbone ink and halos need character silhouettes.
      let mask = null;
      const scoreMaterialStates = new Map(); // Shared note materials must restore their original depth test exactly once.
      const scoreOrderStates = []; // Keep ordinary text above note ink/glow without a second overlay draw.
      const temporarilyHiddenNotes = []; // Fail closed when the game cannot provide a trustworthy character mask.
      try {
        if (scoreNotes.length) {
          if (typeof renderer.clearDepth === 'function' && typeof scoreActorRootProvider === 'function') {
            mask = prepareScoreActorDepth(scene);
          }
          if (!mask?.meshes) {
            // An unavailable/missing actor mask must not silently turn active
            // score notes into a player/NPC-covering HUD effect.
            scoreFramesWithMissingActorMask++;
            scoreActorDepthMeshes = 0;
            lastScoreMaskStatus = typeof scoreActorRootProvider !== 'function' ? 'provider-unavailable'
              : typeof renderer.clearDepth !== 'function' ? 'depth-clear-unavailable' : 'no-attached-actor-mesh';
            for (const entry of scoreNotes) {
              temporarilyHiddenNotes.push(entry.object);
              entry.object.visible = false;
            }
          } else {
            renderer.clearDepth(); // The outline composite owns canvas color; only its now-stale depth buffer is cleared.
            camera.layers.set(SCORE_ACTOR_DEPTH_LAYER);
            try {
              baseRenderOf(renderer).call(renderer, scene, camera); // Colorless alpha-aware silhouettes of the player, NPCs, hostiles and animals.
              scoreActorDepthPasses++;
              scoreActorDepthMeshes = mask.meshes;
              scoreFramesWithActorMask++;
              lastScoreMaskStatus = 'presented';
            } finally {
              mask.restore(); // Do not leave rig material colorWrite/depthWrite or layer membership changed during final note draw.
              mask = null;
            }
            let minTextOrder = Infinity, maxScoreOrder = -Infinity; // Compare only the meshes actually reserved for this frame.
            for (const entry of pending.entries) {
              if (entry.object.userData?.puzzleCaveScoreOverlay === true) maxScoreOrder = Math.max(maxScoreOrder, entry.object.renderOrder);
              else minTextOrder = Math.min(minTextOrder, entry.object.renderOrder);
            }
            const orderShift = Number.isFinite(minTextOrder) ? Math.max(0, maxScoreOrder - minTextOrder + 1) : 0;
            for (const entry of scoreNotes) {
              const object = entry.object;
              const materials = Array.isArray(object.material) ? object.material : [object.material];
              for (const material of materials) {
                if (!material || scoreMaterialStates.has(material)) continue;
                scoreMaterialStates.set(material, material.depthTest);
                material.depthTest = true; // The score ignores the cliff but obeys foreground character depth.
              }
              if (orderShift) {
                scoreOrderStates.push([object, object.renderOrder]);
                object.renderOrder -= orderShift; // Preserve halo/ink relative ordering below damage text/dialogue.
              }
            }
            camera.layers.set(WORLD_TEXT_OVERLAY_LAYER);
          }
        }
        // Reused matrices only: a matrix walk needs the real hierarchy.
        const restoreChildren = reuseSceneMatrices && !scoreNotes.length && pending.entries.every(entry => entry.flat === true)
          ? projectOnlyWorldText(scene, pending.entries) : null;
        try { baseRenderOf(renderer).call(renderer, scene, camera); } // Ordinary popup/dialogue text remains depth-independent.
        finally { restoreChildren?.(); }
      } finally {
        mask?.restore();
        for (const [material, depthTest] of scoreMaterialStates) material.depthTest = depthTest;
        for (const [object, order] of scoreOrderStates) object.renderOrder = order;
        for (const note of temporarilyHiddenNotes) note.visible = true;
      }
      finalWorldTextOverlayPasses++;
      return true;
    } finally {
      if (reuseSceneMatrices) scene.autoUpdate = true;
      if (shadowMap?.enabled) shadowMap.autoUpdate = previousShadowAutoUpdate;
      renderer.autoClear = previousAutoClear;
      camera.layers.mask = previousMask;
      scene.background = previousBackground;
      scene.overrideMaterial = previousOverride;
      renderer.setRenderTarget(previousTarget);
    }
  }

  function finalizeWorldTextOverlay(renderer, pending) {
    if (!pending) return false;
    try {
      return drawWorldTextOverlayToCanvas(renderer, pending);
    } finally {
      restoreWorldTextBaseVisibility(pending.entries);
      restoreWorldTextOverlayLayers(pending);
      pendingWorldTextOverlayByRenderer.delete(renderer);
    }
  }

  // Called immediately before a canvas/direct render. The real outline composite
  // is a tiny scene whose top-level quad owns all of these uniforms; requiring
  // the sampler/texel signature avoids touching ordinary gameplay ShaderMaterials.
  function suppressNonShellComposite(scene) {
    const children = Array.isArray(scene?.children) ? scene.children : [];
    let changed = false;
    for (const child of children) {
      const materials = Array.isArray(child?.material) ? child.material : [child?.material];
      for (const material of materials) {
        if (!isOutlineCompositeMaterial(material)) continue;
        const uniforms = material.uniforms;
        if (Number(uniforms.uSeamOutlinesOn.value) !== 0) changed = true;
        uniforms.uSeamOutlinesOn.value = 0;
      }
    }
    return changed;
  }

  function record(pass, renderer, cpuMs) {
    const info = renderer.info?.render || {};
    for (const store of [windowStats, lifetime]) {
      const b = bucket(store, pass);
      b.renders++;
      b.calls += Number(info.calls) || 0;
      b.triangles += Number(info.triangles) || 0;
      b.points += Number(info.points) || 0;
      b.lines += Number(info.lines) || 0;
      b.cpuMs += cpuMs;
    }
  }

  function compactNumber(value) {
    if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}m`;
    if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k`;
    return String(Math.round(value));
  }

  function passSummary(name) {
    const b = windowStats[name];
    if (!b?.renders) return null;
    const n = b.renders;
    return `${name} ${n}x avg ${Math.round(b.calls / n)}c/${compactNumber(b.triangles / n)}tri/${(b.cpuMs / n).toFixed(2)}ms`;
  }

  function maybeLog(now) {
    if (now - lastLogAt < LOG_INTERVAL_MS) return;
    lastLogAt = now;

    if (windowStats.shell?.renders || windowStats.screenOutlineMask?.renders) {
      const order = ['base', 'pngDepth', 'shell', 'screenOutlineMask', 'target', 'mist', 'materialId', 'postOrDirect'];
      const parts = order.map(passSummary).filter(Boolean);
      parts.push(`matrix-reuse ${windowReusedSceneMatrixPasses}x`);
      if (windowSkippedShadowAutoUpdates) parts.push(`shadow-reuse ${windowSkippedShadowAutoUpdates}x`);
      if (withheldWorldTextBasePasses) parts.push(`world-text-withheld ${withheldWorldTextBasePasses}x`);
      if (finalWorldTextOverlayPasses) parts.push(`world-text-final-overlay ${finalWorldTextOverlayPasses}x`);
      if (abandonedWorldTextOverlays) parts.push(`world-text-abandoned ${abandonedWorldTextOverlays}x`);
      if (suppressedMaterialIdPasses) parts.push(`material-seam-blocked ${suppressedMaterialIdPasses}x`);
      if (suppressedCompositeActivations) parts.push(`non-shell-composite-blocked ${suppressedCompositeActivations}x`);
      if (targetAlphaCutoutPasses) parts.push(`target-alpha ${targetAlphaCutoutPasses}x/${targetAlphaCutoutMeshesPrepared} mesh-hooks/${targetAlphaShaderPatches} shader-patches`);
      if (targetAlphaFillPasses) parts.push(`target-alpha-fill ${targetAlphaFillPasses}x/${targetAlphaFillMeshesDrawn} meshes`);
      const message = `[outline-perf] ${parts.join(' | ')}`;
      if (typeof window.__farmLog === 'function') window.__farmLog(message, 'render');
      else console.debug(message);
    }

    windowStats = Object.create(null);
    windowReusedSceneMatrixPasses = 0;
    windowSkippedShadowAutoUpdates = 0;
  }

  // True while `scene`'s matrices were brought up to date by the most recent base
  // render on this renderer (or re-armed after the held-object replays) and no
  // unrelated render has happened since.
  function sequenceIsFresh(renderer, scene, now) {
    const seq = reuseSequenceByRenderer.get(renderer);
    return !!(
      seq
      && seq.scene === scene
      && now >= seq.baseAt
      && now - seq.baseAt <= BASE_REUSE_MAX_AGE_MS
    );
  }

  function canReuseSequence(renderer, scene, pass, now) {
    return isSecondaryOutlinePass(pass) && sequenceIsFresh(renderer, scene, now);
  }

  function updateSequence(renderer, scene, pass, endedAt, reused) {
    // The isolated mist pass reuses world depth without modifying world matrices.
    if (pass === 'mist' && scene?.userData?.cloudForestMistRedraw) return;
    if (isSequenceNeutralScene(scene)) return; // Isolated probe scenes leave the world scene's reuse sequence intact.
    if (pass === 'base') {
      reuseSequenceByRenderer.set(renderer, { scene, baseAt: endedAt });
      return;
    }
    if (isSecondaryOutlinePass(pass) && reused) {
      // Keep the sequence open across PNG-depth -> shell -> target -> material-ID.
      return;
    }
    if (reuseSequenceByRenderer.has(renderer)) {
      reuseSequenceByRenderer.delete(renderer);
      sequenceInvalidations++;
    }
  }

  function wrappedRender(scene, camera) {
    const renderer = this;
    if (window.HeldObjectRenderOrder?.replayingDepth) {
      // Held/shell replays can reach this hook through other render decorators.
      // They may use the world camera and target while rewriting cutout depth
      // materials. Keep the base frame's overlay pending and out of those draws.
      const pending = pendingWorldTextOverlayByRenderer.get(renderer); // Only overlays from this renderer's matching world frame can enter the replay.
      if (pending?.scene !== scene) return baseRenderOf(renderer).call(renderer, scene, camera);
      const hidden = []; // Remember only entries still visible after the replay's own scissor culling.
      for (const { object } of pending.entries) {
        if (!object.visible) continue;
        hidden.push(object);
        object.visible = false;
      }
      try {
        return baseRenderOf(renderer).call(renderer, scene, camera);
      } finally {
        for (const object of hidden) object.visible = true;
      }
    }
    let auxiliaryCameraHidden = null; // Pending popup/glyph meshes temporarily withheld from a same-scene auxiliary camera draw.
    let pass = classifyPass(renderer, scene, camera);
    if (pass === 'base') {
      const pending = pendingWorldTextOverlayByRenderer.get(renderer); // Existing frame must reach the post composite even if a separate world preview renders meanwhile.
      if (pending && (pending.scene !== scene || pending.camera !== camera)) {
        // A genuine gameplay zone change may use the same renderer and camera;
        // GridTileAccessors is the authority on which scene actually became active.
        // An auxiliary scene/camera is NOT a new base frame, however, and may not
        // invalidate the pending glyphs or floating text for the visible frame.
        let auxiliaryScene = false; // Only offscreen draws of a non-active scene may preserve an older scene's overlay.
        let auxiliaryCamera = false; // A different cinematic/gameplay camera must instead replace its own old pending frame.
        if (pending.scene !== scene) {
          let activeScene = null; // Resolve the gameplay owner only on a scene change, not every world render.
          try { activeScene = window.GridTileAccessors?.getActiveScene?.() || null; } catch (_) {}
          auxiliaryScene = activeScene !== scene;
        } else if (pending.camera !== camera) {
          let activeCamera = null; // The combat dependency uses the live gameplay camera, including cinematic transitions.
          try { activeCamera = window.Combat?.deps?.getActiveCamera?.() || null; } catch (_) {}
          auxiliaryCamera = !!activeCamera && activeCamera !== camera;
          // Without a camera authority, prefer accepting a new world camera rather than
          // indefinitely presenting glyphs from a stale camera after a scene transition.
        }
        if (pending.explicit || auxiliaryScene || auxiliaryCamera) {
          auxiliaryWorldBasePassesPreserved++;
          if (auxiliaryCamera) {
            // The auxiliary camera traverses this same scene with every layer
            // enabled. Keep pending text out of its render, but still take the
            // ordinary 'other' pass below to advance scene matrix epochs and
            // invalidate stale shadow/matrix reuse after the extra traversal.
            auxiliaryCameraHidden = [];
            for (const { object } of pending.entries) {
              if (!object.visible) continue;
              auxiliaryCameraHidden.push(object);
              object.visible = false;
            }
          }
          pass = 'other';
        }
      }
    }

    // Material-ID is solely the old screen-space internal/material seam source.
    // Returning before WebGLRenderer.render() guarantees it cannot contribute a
    // town/building seam and also avoids paying for the otherwise-useless pass.
    if (pass === 'materialId') {
      suppressedMaterialIdPasses++;
      return undefined;
    }

    let targetAlphaFillEntries = [];
    let targetMaterial = null;
    if (pass === 'target') {
      // Solid branches/trunks keep the existing inverted target shell. Flat
      // alpha-cutout cards are removed from that shell draw and repainted below
      // as a double-sided additive alpha-tested overlay, matching the farm weed
      // billboard highlight rather than trying to make a volumetric hull out of
      // a plane.
      targetMaterial = scene?.overrideMaterial || null;
      targetAlphaFillEntries = prepareTargetAlphaCutouts(scene, camera);
      suppressTargetAlphaFillFromShell(targetAlphaFillEntries);
    }

    if (pass === 'postOrDirect' && suppressNonShellComposite(scene)) {
      suppressedCompositeActivations++;
    }

    const now = performance.now();
    const canReuseBaseState = canReuseSequence(renderer, scene, pass, now);

    const hadSceneAutoUpdate = !!scene?.autoUpdate;
    const shadowMap = renderer.shadowMap;
    const hadShadowAutoUpdate = !!shadowMap?.autoUpdate;

    if (canReuseBaseState && hadSceneAutoUpdate) {
      scene.autoUpdate = false;
      reusedSceneMatrixPasses++;
      windowReusedSceneMatrixPasses++;
    } else if (hadSceneAutoUpdate && scene) {
      sceneMatrixEpochs.set(scene, matrixEpochOf(scene) + 1); // three.js is about to re-walk this scene's matrices.
    }
    if (canReuseBaseState && shadowMap?.enabled && hadShadowAutoUpdate) {
      shadowMap.autoUpdate = false;
      skippedShadowAutoUpdates++;
      windowSkippedShadowAutoUpdates++;
    }

    const startedAt = performance.now();
    let result;
    try {
      const explicit = pendingWorldTextOverlayByRenderer.get(renderer);
      if (explicit?.explicit && explicit.scene === scene && explicit.camera === camera
          && (pass === 'base' || pass === 'postOrDirect')) {
        // The world pipeline already reserved and hid these meshes. Never let
        // a nested composite, replay or direct render consume the reservation.
        result = baseRenderOf(renderer).call(renderer, scene, camera);
        if (pass === 'base' || !renderer.getRenderTarget?.()) {
          explicit.matrixEpoch = matrixEpochOf(scene);
          explicit.baseAt = performance.now();
        }
      } else if (pass === 'base') {
        // A still-pending overlay means the prior frame never reached the known
        // presentation pass. Restore those layers before collecting this frame so
        // a bad/alternate render sequence cannot strand popup meshes indefinitely.
        invalidatePendingWorldTextOverlay(renderer);
        const entries = collectWorldTextOverlayEntries(scene);
        if (entries.length) {
          reserveWorldTextOverlayLayer(entries);
          hideWorldTextDuringBase(entries);
          try {
            // Keep the gameplay camera mask unchanged here. Render wrappers loaded
            // beneath this one (notably CloudForestMistSoftDepth) use MASK_ALL to
            // identify the real base pass and must still see the authoritative mask.
            result = baseRenderOf(renderer).call(renderer, scene, camera);
          } finally {
            restoreWorldTextBaseVisibility(entries);
          }
          pendingWorldTextOverlayByRenderer.set(renderer, { scene, camera, entries, matrixEpoch: matrixEpochOf(scene), baseAt: performance.now() });
          withheldWorldTextBasePasses++;
        } else {
          result = baseRenderOf(renderer).call(renderer, scene, camera);
        }
      } else {
        result = baseRenderOf(renderer).call(renderer, scene, camera);
      }

      // The explicit (pipeline-owned) world-text overlay may reuse the world scene's matrices at its final draw only if
      // it knows when they were last computed. Stamp that after ANY render of the reserved scene that really walked its
      // matrices, whatever the pass classification: the stamp above only ran for passes classified exactly 'base' or
      // 'postOrDirect', which the pipeline's main pass never was, so every frame with a popup paid a second full scene
      // matrix walk for ~1 draw (device Pixel Probe, 30 Nov: worldText "matrix-walk", ~6 ms per call).
      if (hadSceneAutoUpdate && !canReuseBaseState && scene) {
        const reserved = pendingWorldTextOverlayByRenderer.get(renderer);
        if (reserved?.explicit && reserved.scene === scene) {
          reserved.matrixEpoch = matrixEpochOf(scene);
          reserved.baseAt = performance.now();
        }
      }

      if (pass === 'target' && targetAlphaFillEntries.length) {
        // Restore the target bit before the temporary layer-30 fill draw so the
        // mesh returns to exactly the caller-owned layer state when this pass ends.
        restoreTargetAlphaFillLayers(targetAlphaFillEntries);
        drawTargetAlphaFill(renderer, scene, camera, targetAlphaFillEntries, targetMaterial);
      }

      const pending = pendingWorldTextOverlayByRenderer.get(renderer);
      if (pass === 'postOrDirect' && pending && !pending.explicit && !renderer.getRenderTarget?.()) {
        const isOutlineComposite = !!findOutlineCompositeMaterial(scene);
        const isDirectGameplayPresentation = pending.scene === scene && pending.camera === camera;
        if (isOutlineComposite || isDirectGameplayPresentation) {
          // Text was withheld from the offscreen base regardless of whether a shell
          // happened to run, so always draw it once on the recognized presentation
          // pass. This keeps outlines-off and partial-outline paths visible too.
          finalizeWorldTextOverlay(renderer, pending);
        }
      }
      // Do not invalidate a pending overlay merely because an unrelated renderer
      // call occurred between base and presentation. Several runtime systems wrap
      // renderer.render(), and auxiliary passes must not be able to delete popup
      // text before the real _postScene/_postCamera composite arrives.
    } finally {
      if (auxiliaryCameraHidden) for (const object of auxiliaryCameraHidden) object.visible = true;
      restoreTargetAlphaFillLayers(targetAlphaFillEntries);
      if (canReuseBaseState && hadSceneAutoUpdate) scene.autoUpdate = true;
      if (canReuseBaseState && shadowMap?.enabled && hadShadowAutoUpdate) shadowMap.autoUpdate = true;
    }
    const endedAt = performance.now();

    updateSequence(renderer, scene, pass, endedAt, canReuseBaseState);
    record(pass, renderer, endedAt - startedAt);
    maybeLog(endedAt);
    return result;
  }

  const api = {
    installed: true,
    terrainOwnerTopologyNotifications: () => ['add','remove','clear'].every(method => THREE.Object3D?.prototype?.[method]?.__hobunjiStructureEpochWrapped === true && THREE.Scene?.prototype?.[method]?.__hobunjiStructureEpochWrapped === true), // Verify the existing observer is still installed before trusting incremental root notices.
    wildernessChunkTopologyNotifications: ['add','remove','clear'].every(method=>THREE.Object3D?.prototype?.[method]?.__hobunjiStructureEpochWrapped===true),
    sceneAttachmentNotifications: THREE.Object3D?.prototype?.add?.__hobunjiStructureEpochWrapped === true, // Old editor hosts fall back to global instance membership.
    staticWallTopologyNotifications: THREE.Object3D?.prototype?.add?.__hobunjiStructureEpochWrapped === true
      && THREE.Object3D?.prototype?.remove?.__hobunjiStructureEpochWrapped === true,
    nonShellOutlinesSuppressed: true,
    worldTextAboveShell: true,
    setScoreCharacterRootsProvider(provider) {
      scoreActorRootProvider = typeof provider === 'function' ? provider : null; // Injected once from the game, executed only for a plate-revealed exterior melody.
    },
    // The gameplay pipeline owns presentation timing; keep text out of every
    // world/paint/perception pass, then draw exactly once on the finished canvas.
    // The older render-wrapper detection remains only for standalone hosts.
    prepareWorldTextOverlay(renderer, scene, camera, activeScoreMeshes) {
      invalidatePendingWorldTextOverlay(renderer);
      const entries = collectWorldTextOverlayEntries(scene, activeScoreMeshes);
      const pending = { scene, camera, entries, explicit: true, matrixEpoch: -1, baseAt: NaN }; // Epoch becomes valid only after the base draw.
      reserveWorldTextOverlayLayer(entries);
      hideWorldTextDuringBase(entries);
      pendingWorldTextOverlayByRenderer.set(renderer, pending);
      if (entries.length) withheldWorldTextBasePasses++;
      return function finishWorldTextOverlay(present) {
        if (pendingWorldTextOverlayByRenderer.get(renderer) !== pending) return false;
        restoreWorldTextBaseVisibility(entries);
        if (present) return finalizeWorldTextOverlay(renderer, pending);
        invalidatePendingWorldTextOverlay(renderer);
        return false;
      };
    },
    prepareDirectScoreOverlay(renderer, scene, camera, scoreMeshes) {
      if (!scoreMeshes) return null;
      const entries = []; // Reserve only active exterior notes for the direct canvas path.
      for (const object of scoreMeshes) {
        if (object.visible && isWorldTextOverlayMesh(object)) {
          entries.push({ object, originalLayerMask: object.layers.mask, originalVisible: true });
        }
      }
      if (!entries.length) return null;
      reserveWorldTextOverlayLayer(entries);
      hideWorldTextDuringBase(entries);
      return function finishDirectScoreOverlay(present) {
        restoreWorldTextBaseVisibility(entries);
        try {
          if (present) drawWorldTextOverlayToCanvas(renderer, {
            scene, camera, entries, matrixEpoch: matrixEpochOf(scene), baseAt: performance.now(),
          });
        } finally {
          restoreWorldTextOverlayLayers({ entries });
        }
      };
    },
    targetAlphaCutoutParity: true,
    targetAlphaBillboardFill: true,
    worldTextOverlayLayer: WORLD_TEXT_OVERLAY_LAYER,
    snapshot() {
      return {
        lifetime: JSON.parse(JSON.stringify(lifetime)),
        currentWindow: JSON.parse(JSON.stringify(windowStats)),
        reusedSceneMatrixPasses,
        skippedShadowAutoUpdates,
        sequenceInvalidations,
        suppressedMaterialIdPasses,
        suppressedCompositeActivations,
        withheldWorldTextBasePasses,
        finalWorldTextOverlayPasses,
        flatWorldTextPasses,
        latestScoreChange: 'Final world text follows painterly/perception; active Scratchbone ink and halos respect actor silhouettes, with ordinary text above them.',
        scoreActorDepthPasses,
        scoreActorDepthMeshes,
        scoreActorDepthReady: typeof scoreActorRootProvider === 'function',
        abandonedWorldTextOverlays,
        auxiliaryWorldBasePassesPreserved,
        scoreFramesWithMissingActorMask,
        scoreFramesWithActorMask,
        lastScoreMaskStatus,
        targetAlphaCutoutPasses,
        targetAlphaCutoutMeshesPrepared,
        targetAlphaShaderPatches,
        targetAlphaFillPasses,
        targetAlphaFillMeshesDrawn,
        nonShellOutlinesSuppressed: true,
        worldTextAboveShell: true,
        targetAlphaCutoutParity: true,
        targetAlphaBillboardFill: true,
        targetAlphaFillLayer: TARGET_ALPHA_FILL_LAYER,
        worldTextOverlayLayer: WORLD_TEXT_OVERLAY_LAYER,
        maxReuseAgeMs: BASE_REUSE_MAX_AGE_MS,
        worldTextRescanMs: WORLD_TEXT_RESCAN_MS,
        worldTextFullScans,
        worldTextIncrementalRoots,
        worldTextCacheHits,
      };
    },
    classifyPass,
    // For renders that run between the base pass and the outline passes without
    // moving anything (the held-object depth replays): declares that `scene`'s
    // matrices are still the ones the base render just computed, so the secondary
    // passes may keep skipping their own scene-wide updateMatrixWorld().
    // `computedAt` is when those matrices were really computed (the base render's end); the reuse
    // age limit is measured from it, not from this call, so the replays cannot extend the window.
    markSceneMatricesCurrent(renderer, scene, computedAt) {
      if (!renderer || !scene?.isScene) return false;
      const now = performance.now();
      const baseAt = Number.isFinite(computedAt) ? Math.min(computedAt, now) : now;
      reuseSequenceByRenderer.set(renderer, { scene, baseAt });
      return true;
    },
  };

  wrappedRender.__hobunjiOutlineRenderPerfWrapped = true;
  wrappedRender.__hobunjiOutlineRenderPerfOriginal = originalRender;
  wrappedRender.__hobunjiOutlineRenderPerfApi = api;
  rendererProto.render = wrappedRender;
  window.OutlineRenderPerformance = api;
})();