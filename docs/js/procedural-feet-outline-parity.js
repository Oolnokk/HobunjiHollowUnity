// Keeps every procedural-feet outline pass on the exact transform used by the visible feet.
//
// The whole leg/foot rig hangs under playerMesh, so it inherits whatever world-space
// delta PlayerBodyTransformComposer applies for the current render (weapon-idle-stance
// body yaw, drunk sway, ragdoll, ...). Outline rendering runs separate shell and
// material-ID passes, often with scene.autoUpdate=false as a performance optimization
// (see outline-render-performance.js) — composer's own re-application of its delta on
// those later passes recomputes playerMesh's own (and its ancestors') matrixWorld from
// the not-yet-re-composed resting local transform, but leaves already-baked descendant
// matrices (the feet) untouched, so the base draw and the outline draws can end up using
// two different matrices for the same frame. Capture each foot mesh's matrixWorld at its
// visible draw and temporarily reuse that exact matrix for every outline override draw,
// exactly mirroring procedural-hand-outline-parity.js's fix for the same class of bug.
(function (global) {
  'use strict';

  const THREE = global.THREE;
  const legs = global.ProceduralLegAnimation;
  if (!THREE || !legs?.attach || legs.attach.__hobunjiFeetOutlineParityWrapped) return;

  const activeRigs = new Set(); // Rigs whose newly loaded/replaced foot meshes may need hooks.
  const rigStates = new WeakMap(); // Maps leg roots to their parity state for explicit async foot-replacement notifications.
  const MAX_SNAPSHOT_AGE_MS = 160;
  const FOOT_WATER_MASK_LAYER = globalThis.HobunjiRenderLayers?.FOOT_WATER_MASK ?? 26; // Mirrors HeldObjectRenderOrder's private foot-only stencil layer used during water recomposition.
  const OUTLINE_THICKNESS_MULTIPLIER = 2; // Hands/feet only; shared shell uniform is restored after each limb mesh draw. // Allows the adjacent base->held-overlay->outline sequence without accepting old frames.
  const SHELL_DEPTH_OFFSET_FACTOR = 4; // Pushes foot shell back faces away from the camera so they cannot overlay the foot surface.
  const SHELL_DEPTH_OFFSET_UNITS = 4;
  let baseMatrixCaptures = 0; // Diagnostic count of visible foot matrices captured by this adapter.
  let lockedWaterMaskDraws = 0; // Diagnostic count of foot-water stencil draws forced to the captured visible matrix.
  let lockedShellDraws = 0; // Diagnostic count of shell draws forced to the captured visible matrix.
  let lockedScreenMaskDraws = 0; // Counts screen-outline mask draws using the visible limb pose.
  let lockedMaterialIdDraws = 0; // Diagnostic count of material-ID draws forced to the captured visible matrix.
  let missedOutlineSnapshots = 0; // Outline/water-mask draws where no recent visible matrix was available.
  let waterOccludedTaggedMeshes = 0; // Diagnostic count of current-or-former foot meshes explicitly registered for water occlusion.

  function isShellMaterial(material) {
    return !!(
      (material?.isShaderMaterial || material?.isNodeMaterial)
      && material.side === THREE.BackSide
      && material.uniforms?.uThickness
    );
  }

  function isMaterialIdMaterial(material) {
    return !!(
      (material?.isShaderMaterial || material?.isNodeMaterial)
      && material.uniforms?.uIdColor
    );
  }

  function secondaryPassKind(scene, camera, material) {
    if (
      !scene?.overrideMaterial
      && material?.colorWrite === false
      && camera?.layers?.mask === ((1 << FOOT_WATER_MASK_LAYER) >>> 0)
    ) return 'water-mask';
    if (!scene?.overrideMaterial) return null;
    if (material?.userData?.hobunjiScreenOutlineMask === true) return 'screen-mask';
    if (isShellMaterial(material)) return 'shell';
    if (isMaterialIdMaterial(material)) return 'material-id';
    return null;
  }

  function isVisibleFootDraw(scene, material) {
    return !scene?.overrideMaterial
      && material?.colorWrite !== false
      && !isShellMaterial(material)
      && !isMaterialIdMaterial(material);
  }

  function markWaterOccluded(mesh, rigState, side) {
    if (!mesh?.isMesh) return false;
    mesh.userData = mesh.userData || {};
    mesh.userData.hobunjiProceduralFoot = true;
    mesh.userData.hobunjiProceduralFootSide = side || mesh.userData.hobunjiProceduralFootSide || null;
    if (mesh.userData.__hobunjiFootWaterOcclusion) return false;

    const renderOrder = global.HeldObjectRenderOrder; // Used to register this exact rendered foot mesh with the foot-only water stencil pass.
    const registered = !!renderOrder?.markWaterOccludedMesh?.(mesh);
    if (!registered && !renderOrder?.installed) {
      // HeldObjectRenderOrder normally exists before the game attaches feet.
      // Keep the semantic tag as a fallback so its scene scan can adopt us.
      mesh.userData.hobunjiWaterOccludedBySurface = true;
    }
    mesh.userData.__hobunjiFootWaterOcclusion = true;
    rigState.waterOccludedMeshes++;
    waterOccludedTaggedMeshes++;
    return true;
  }

  function installMeshHook(mesh, rigState, side) {
    if (!mesh?.isMesh) return false;
    if (mesh.userData?.noOutline !== true) mesh.layers.enable(1); // Every fallback/replaced foot must join the shell pass, just like the existing hand adapter.
    markWaterOccluded(mesh, rigState, side);
    if (mesh.userData?.__hobunjiFeetOutlineParity) return false;

    const previousBefore = typeof mesh.onBeforeRender === 'function' ? mesh.onBeforeRender : null;
    const previousAfter = typeof mesh.onAfterRender === 'function' ? mesh.onAfterRender : null;
    const pantsView = previousBefore?.__hobunjiPantsFootView; // Optional owner-local angle state; plain feet are unaffected.
    const state = {
      visibleMatrixWorld: new THREE.Matrix4(), // Last matrix used by an ordinary visible foot draw.
      visibleCapturedAt: -Infinity, // Timestamp paired with visibleMatrixWorld for adjacency validation.
      visibleViewDot: undefined, // The angle that produced this same visible foot snapshot.
      visibleViewOrthographic: false, visibleViewX:0, visibleViewY:0, visibleViewZ:0, // Camera origin/direction used by that angle.
      restoreStack: [], // Supports grouped/multiple draw callbacks without leaking a temporary outline matrix.
      thicknessRestoreStack: [], // Per-draw shell-uniform restore entries; keeps non-limb outlines at the global thickness.
      offsetRestoreStack: [], // Per-draw polygonOffset restore entries for the shared shell material.
    };

    mesh.onBeforeRender = function feetOutlineParityBefore(...args) {
      const scene = args[1];
      const camera = args[2];
      const material = args[4];
      const now = performance.now();
      const visible = isVisibleFootDraw(scene, material);
      const passKind = visible ? null : secondaryPassKind(scene, camera, material);
      const ageMs = now - state.visibleCapturedAt;
      const fresh = ageMs >= 0 && ageMs <= MAX_SNAPSHOT_AGE_MS;
      const cameraElements = pantsView && camera?.matrixWorld?.elements; // Only angle-aware feet need the view key.
      const ortho = camera?.isOrthographicCamera === true;
      const vi = ortho ? 8 : 12; // Perspective eye origin or orthographic toward-eye direction.
      // Secondary draws reuse the visible matrix below. Reuse its angle only for the
      // same eye and fresh snapshot; a genuinely different camera must evaluate anew.
      if (pantsView && passKind && fresh && cameraElements && state.visibleViewDot !== undefined
          && ortho === state.visibleViewOrthographic && cameraElements[vi] === state.visibleViewX
          && cameraElements[vi+1] === state.visibleViewY && cameraElements[vi+2] === state.visibleViewZ) {
        pantsView.replay = state.visibleViewDot;
      }
      try { previousBefore?.apply(this, args); }
      finally { if (pantsView) pantsView.replay = undefined; }

      if (visible) {
        state.visibleMatrixWorld.copy(this.matrixWorld);
        state.visibleCapturedAt = now;
        if (pantsView) {
          state.visibleViewDot = cameraElements ? pantsView.current : undefined;
          if (cameraElements) {
            state.visibleViewOrthographic = ortho;
            state.visibleViewX = cameraElements[vi]; state.visibleViewY = cameraElements[vi+1]; state.visibleViewZ = cameraElements[vi+2];
          }
        }
        state.restoreStack.push(null);
        state.thicknessRestoreStack.push(null);
        state.offsetRestoreStack.push(null);
        rigState.baseMatrixCaptures++;
        baseMatrixCaptures++;
        return;
      }

      if (!passKind) {
        state.restoreStack.push(null);
        state.thicknessRestoreStack.push(null);
        state.offsetRestoreStack.push(null);
        return;
      }

      // The doubled foot shell is a thin two-mesh model: its inflated back faces can
      // win the depth test against the foot's own front faces and draw over the toes.
      // Push this foot's shell draws deeper so they only show past the silhouette.
      if (passKind === 'shell') {
        state.offsetRestoreStack.push({
          material,
          enabled: material.polygonOffset,
          factor: material.polygonOffsetFactor,
          units: material.polygonOffsetUnits,
        });
        material.polygonOffset = true;
        material.polygonOffsetFactor = SHELL_DEPTH_OFFSET_FACTOR;
        material.polygonOffsetUnits = SHELL_DEPTH_OFFSET_UNITS;
      } else {
        state.offsetRestoreStack.push(null);
      }

      const thicknessUniform = passKind === 'shell' ? material?.uniforms?.uThickness : null;
      const previousThickness = Number(thicknessUniform?.value);
      if (thicknessUniform && Number.isFinite(previousThickness)) {
        state.thicknessRestoreStack.push({ uniform: thicknessUniform, value: previousThickness });
        thicknessUniform.value = previousThickness * OUTLINE_THICKNESS_MULTIPLIER;
        material.uniformsNeedUpdate = true; // Shared ShaderMaterial is reused across meshes; force this per-limb value onto the GPU for this draw.
      } else {
        state.thicknessRestoreStack.push(null);
      }

      if (!fresh) {
        state.restoreStack.push(null);
        rigState.missedOutlineSnapshots++;
        missedOutlineSnapshots++;
        return;
      }

      // Object3D.onBeforeRender runs before WebGLRenderer derives modelViewMatrix
      // and normalMatrix. Replacing matrixWorld here therefore freezes shell and
      // material-ID rendering to the exact transform that produced the visible foot.
      state.restoreStack.push(this.matrixWorld.clone());
      this.matrixWorld.copy(state.visibleMatrixWorld);
      if (passKind === 'water-mask') {
        rigState.lockedWaterMaskDraws++;
        lockedWaterMaskDraws++;
      } else if (passKind === 'shell') {
        rigState.lockedShellDraws++;
        lockedShellDraws++;
      } else if (passKind === 'screen-mask') {
        rigState.lockedScreenMaskDraws++;
        lockedScreenMaskDraws++;
      } else {
        rigState.lockedMaterialIdDraws++;
        lockedMaterialIdDraws++;
      }
    };

    // This adapter has a known, bounded pose change: it may replace the
    // current world matrix with the last visible matrix in its secondary draw.
    // Advertise both matrices to shared held/shell scissor grouping ONLY when
    // the original draw hook was the built-in no-op. Unknown hook chains stay
    // unbounded and retain their conservative independent depth replays.
    if (!previousBefore || previousBefore === THREE.Object3D?.prototype?.onBeforeRender
        || previousBefore.__hobunjiScreenSpaceInvariantDepthPush === true) {
      // The foot-depth push compatibility marker now certifies a stencil-only
      // hook. The current and captured matrices enclose both parity poses.
      Object.defineProperty(mesh, '__hobunjiXrayBoundParity', {
        configurable: true, // Mesh replacement/disposal must never retain a stale pose adapter.
        value: {
          hook: mesh.onBeforeRender,
          visibleMatrixWorld: state.visibleMatrixWorld, // The alternative matrix used during a fresh outline/depth draw.
          isFresh: () => {
            const age = performance.now() - state.visibleCapturedAt;
            return age >= 0 && age <= MAX_SNAPSHOT_AGE_MS;
          },
        },
      });
    }

    mesh.onAfterRender = function feetOutlineParityAfter(...args) {
      // Undo the parity pose first; the earlier foot hook then releases its owner stencil.
      const restoreMatrix = state.restoreStack.pop();
      if (restoreMatrix) this.matrixWorld.copy(restoreMatrix);
      previousAfter?.apply(this, args);
      const offsetRestore = state.offsetRestoreStack.pop();
      if (offsetRestore) {
        offsetRestore.material.polygonOffset = offsetRestore.enabled;
        offsetRestore.material.polygonOffsetFactor = offsetRestore.factor;
        offsetRestore.material.polygonOffsetUnits = offsetRestore.units;
      }
      const thicknessRestore = state.thicknessRestoreStack.pop();
      if (thicknessRestore) {
        thicknessRestore.uniform.value = thicknessRestore.value;
        const scene = args[1];
        const material = args[4];
        if (material?.isShaderMaterial) material.uniformsNeedUpdate = true; // Ensure the restored global thickness is uploaded before the next non-limb shell draw.
      }
    };

    mesh.userData.__hobunjiFeetOutlineParity = true;
    mesh.userData.hobunjiOutlineMatrixSource = 'visible-foot-draw';
    rigState.hookedMeshes++;
    return true;
  }

  function scanRig(handle, rigState) {
    const left = handle?.group?.getObjectByName?.('left_foot') || null;
    const right = handle?.group?.getObjectByName?.('right_foot') || null;
    if (left) left.traverse(child => installMeshHook(child, rigState, 'left'));
    if (right) right.traverse(child => installMeshHook(child, rigState, 'right'));
  }

  function refreshRig(group) {
    const rigState = rigStates.get(group); // Only live registered rigs may install hooks on replacement meshes.
    if (!rigState) return false;
    scanRig({ group }, rigState);
    return true;
  }

  const originalAttach = legs.attach;
  const wrappedAttach = function feetOutlineParityAttach(...args) {
    const handle = originalAttach.apply(this, args);
    if (!handle?.group) return handle;

    const rigState = {
      hookedMeshes: 0, // Number of current-or-former foot meshes that received matrix-lock hooks.
      waterOccludedMeshes: 0, // Foot meshes explicitly registered with HeldObjectRenderOrder's water-only occlusion path.
      baseMatrixCaptures: 0, // Visible foot draws captured for this leg rig.
      lockedWaterMaskDraws: 0, // Foot-water stencil draws that reused the exact visible foot matrix.
      lockedShellDraws: 0, // Shell draws that reused the exact visible foot matrix.
      lockedScreenMaskDraws: 0, // Screen mask draws that reused the visible limb matrix.
      lockedMaterialIdDraws: 0, // Material-ID draws that reused the exact visible foot matrix.
      missedOutlineSnapshots: 0, // Outline/water-mask draws without a recent visible matrix to reuse.
    };
    activeRigs.add(handle);
    rigStates.set(handle.group, rigState);
    // The owner notifies refreshRig after every GLB replacement, even if the
    // model/texture request takes longer than the old three-second polling window.
    refreshRig(handle.group);

    const originalDispose = typeof handle.dispose === 'function' ? handle.dispose.bind(handle) : null;
    if (originalDispose) {
      handle.dispose = function feetOutlineParityDispose(...disposeArgs) {
        activeRigs.delete(handle);
        rigStates.delete(handle.group);
        return originalDispose(...disposeArgs);
      };
    }
    handle.getOutlineParityDebug = () => ({ ...rigState });
    return handle;
  };

  wrappedAttach.__hobunjiFeetOutlineParityWrapped = true;
  wrappedAttach.__hobunjiFeetOutlineParityOriginal = originalAttach;
  legs.attach = wrappedAttach;

  global.HobunjiFeetOutlineParity = Object.freeze({
    refreshRig, // Called by the leg owner immediately after async foot installation.
    getDebug() {
      return {
        activeRigs: activeRigs.size,
        waterOccludedTaggedMeshes,
        baseMatrixCaptures,
        lockedWaterMaskDraws,
        lockedShellDraws,
        lockedScreenMaskDraws,
        lockedMaterialIdDraws,
        missedOutlineSnapshots,
        maxSnapshotAgeMs: MAX_SNAPSHOT_AGE_MS,
        latestChange: 'Screen depth masks reuse the visible foot pose without applying the shell-only depth push-back.',
        outlineThicknessMultiplier: OUTLINE_THICKNESS_MULTIPLIER,
      };
    },
  });
})(window);
