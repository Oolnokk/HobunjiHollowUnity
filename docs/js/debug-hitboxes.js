(() => {
  'use strict';

  // Settings → Dev Tools overlay for authored actor hitboxes, the real melee
  // collider volumes, and the separately toggled centered interaction ray.
  let deps = null;
  let lastInteractionFocusRay = null; // A recorded target must belong to the current camera ray, not a stale aim position.
  let lastInteractionFocusDebug = null; // Most recent accepted branch/nest focus, used by the interaction-ray toggle.
  function init(injectedDeps) { deps = injectedDeps; }

  const DEBUG_HITBOX_COLOR_PLAYER = '#5cf2ff';
  const DEBUG_HITBOX_COLOR_HOSTILE = '#ff6a6a';
  const DEBUG_HITBOX_COLOR_COMPANION = '#7fe89a';
  const DEBUG_MELEE_COLOR_PLAYER = '#ffffff';
  const DEBUG_MELEE_COLOR_HOSTILE = '#ff9b54';
  const DEBUG_INTERACTION_RAY_COLOR = '#35ffdc';
  const DEBUG_INTERACTION_HIT_COLOR = '#fff566';
  const DEBUG_INTERACTION_HOSTILE_COLOR = '#ff5c5c';
  const DEBUG_HEAD_LOOK_COLOR = '#c98bff';
  const DEBUG_PERSPECTIVE_POINT_COLOR = '#fff566'; // Shared reticle-under point where every player/camera guide terminates.
  const DEBUG_MOVEMENT_RAY_COLOR = '#55ff7a'; // Camera-to-perspective-point guide drawn by the interaction-ray toggle.
  const DEBUG_BODY_AIM_COLOR = '#54a7ff'; // Body/movement/melee/lunge convergence guide.
  const DEBUG_MELEE_AIM_COLOR = '#ff5cf4'; // Melee/lunge label color at the shared body-origin guide.
  const DEBUG_RANGED_ATTACK_COLOR = '#ff6b35'; // Muzzle-to-perspective-point convergence guide.
  const DEBUG_SHOULDER_PERCH_COLOR = '#5cf2ff'; // Cyan = player-authored live shoulder perch.
  const DEBUG_SHOULDER_GRIP_COLOR = '#ff5cf4'; // Magenta = pet-authored live shoulder grip after root attachment.
  const DEBUG_SHOULDER_SOURCE_PIXEL_COLOR = '#fff566'; // Yellow = independently reconstructed live SkinnedMesh position of the authored shoulder source pixel.
  const DEBUG_SHOULDER_PET_ROOT_COLOR = '#ff9a3c'; // Orange = actual shoulder-pet root captured during its own visible draw.

  function playerModelWidthTiles() {
    return window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar?.worldModelWidth ?? 0.9;
  }

  function _debugGroundY(wx, wy) {
    if (deps.surfaceYAtWorld) return deps.surfaceYAtWorld(wx / deps.TILE, wy / deps.TILE) + 0.05;
    const tile = deps.getActiveTileAt(Math.floor(wx / deps.TILE), Math.floor(wy / deps.TILE));
    return (tile ? deps.tileSurfaceY(tile.type) : 0) + 0.05;
  }

  function _actorHitbox(actor) {
    if (actor?.stableRole === 'shoulderPet') return null; // Attachment geometry is not a physical collider.
    return window.RangedWeapons?.actorHitbox?.(actor) || null;
  }

  function _plainPoint(point) {
    return point ? { x: Number(point.x) || 0, y: Number(point.y) || 0, z: Number(point.z) || 0 } : null;
  }

  // AI-state fields for a hostile/companion actor, folded into the Pixel
  // Probe's "3D hitboxes" line — added because diagnosing "this creature
  // isn't reacting" from the hitbox/rendering report alone kept dead-ending
  // in a round trip asking for a separate console dump of exactly this.
  // Every field is per-system and optional (each wildlife schedule module
  // stamps its own marker on the creature, see wildlife-territorial.js's
  // _territorialBehavior, wildlife-cloud-forest-behavior.js's _cfDrenkirra/
  // _cfGarWolf, wildlife-grehlr-foraging.js's _grehlrForage), so only the
  // ones actually present on this actor are included.
  function _actorAiDebug(actor) {
    if (!actor || actor === deps?.player) return {};
    const out = {};
    if (actor.state) out.state = actor.state;
    if (actor.def && actor.def.hostile === false) out.passive = true;
    const terr = actor._territorialBehavior;
    if (terr) out.territorial = { phase: terr.phase, elapsedS: Number((terr.elapsedS || 0).toFixed(1)) };
    if (actor._cfDrenkirra) out.cfMode = actor._cfDrenkirra.mode;
    if (actor._cfGarWolf) out.garWolfOffShift = !!actor._cfGarWolf.overlayed;
    if (actor._grehlrForage) out.grehlrMode = actor._grehlrForage.mode;
    if (actor.nestTreeKey) out.nestTreeKey = actor.nestTreeKey;
    if (actor.denKey) out.denKey = actor.denKey;
    if (actor._denHidden) out.denHidden = true;
    return out;
  }

  // Called only after the shared camera ray wins nearest-target arbitration.
  function noteInteractionFocus(focus) {
    if (!focus?.point || !focus?.candidate) return;
    lastInteractionFocusRay = window.InteractionTargeting?.getRay?.() || null;
    lastInteractionFocusDebug = {
      type: focus.candidate.type || 'interaction',
      id: focus.candidate.id || null,
      point: _plainPoint(focus.point),
      distanceWorld: Number(focus.distanceWorld) || 0,
      recordedAt: Date.now(),
    };
  }

  function clearInteractionFocus(type) {
    // Only clear the owning source's previous focus; a livestock miss must not
    // erase a branch, nest, or other interaction diagnostic.
    if (lastInteractionFocusDebug?.type === type) lastInteractionFocusDebug = null;
  }

  function _drawDebugSegment3D(a, b, color, dashed = false, lineWidth = 1.5, alpha = 0.9) {
    const p1 = deps.worldToOverlay(a.x, a.y, a.z);
    const p2 = deps.worldToOverlay(b.x, b.y, b.z);
    if (!p1.visible && !p2.visible) return;
    if (![p1.x, p1.y, p2.x, p2.y].every(Number.isFinite)) return; // Never pass an unprojectable camera-plane point into Canvas2D and abort the game's frame scheduler.
    const octx = deps.octx;
    octx.save();
    octx.globalAlpha = alpha;
    octx.strokeStyle = color;
    octx.lineWidth = lineWidth;
    if (dashed) octx.setLineDash([4, 3]);
    octx.beginPath();
    octx.moveTo(p1.x, p1.y);
    octx.lineTo(p2.x, p2.y);
    octx.stroke();
    octx.restore();
  }

  function _drawLabeledTargetSegment(origin, target, color, label, labelT, dashed = false) {
    if (!origin || !target) return;
    const t = Math.max(0.05, Math.min(0.95, Number(labelT) || 0.5)); // Separates labels along otherwise-overlapping convergent guides.
    _drawDebugSegment3D(origin, target, color, dashed, 2, 0.9);
    const labelPoint = { // Anchors each label at its own fraction of the one origin-to-target segment.
      x: Number(origin.x) + (Number(target.x) - Number(origin.x)) * t,
      y: Number(origin.y) + (Number(target.y) - Number(origin.y)) * t,
      z: Number(origin.z) + (Number(target.z) - Number(origin.z)) * t,
    };
    const projected = deps.worldToOverlay(labelPoint.x, labelPoint.y, labelPoint.z); // Places the label without piling every name onto the shared endpoint.
    if (!projected.visible || ![projected.x, projected.y].every(Number.isFinite)) return;
    const octx = deps.octx; // Existing overlay canvas receives the ray label.
    octx.save();
    octx.font = '11px monospace';
    octx.textBaseline = 'middle';
    const width = octx.measureText(label).width; // Sizes the dark backing behind the mobile-readable label.
    octx.globalAlpha = 0.82;
    octx.fillStyle = '#070b12';
    octx.fillRect(projected.x + 5, projected.y - 8, width + 6, 16);
    octx.globalAlpha = 1;
    octx.fillStyle = color;
    octx.fillText(label, projected.x + 8, projected.y);
    octx.restore();
  }

  function _drawDebugPoint3D(point, color, label, radius = 6, labelOffsetY = 0) {
    if (!point) return;
    const projected = deps.worldToOverlay(point.x, point.y, point.z);
    if (!projected.visible || ![projected.x, projected.y].every(Number.isFinite)) return;
    const octx = deps.octx;
    octx.save();
    octx.strokeStyle = color;
    octx.fillStyle = color;
    octx.lineWidth = 2;
    octx.beginPath();
    octx.arc(projected.x, projected.y, radius, 0, Math.PI * 2);
    octx.moveTo(projected.x - radius - 4, projected.y);
    octx.lineTo(projected.x + radius + 4, projected.y);
    octx.moveTo(projected.x, projected.y - radius - 4);
    octx.lineTo(projected.x, projected.y + radius + 4);
    octx.stroke();
    octx.font = '11px monospace';
    octx.textBaseline = 'bottom';
    const width = octx.measureText(label).width;
    octx.globalAlpha = 0.82;
    octx.fillStyle = '#070b12';
    octx.fillRect(projected.x + 8, projected.y - 18 + labelOffsetY, width + 6, 15);
    octx.globalAlpha = 1;
    octx.fillStyle = color;
    octx.fillText(label, projected.x + 11, projected.y - 5 + labelOffsetY);
    octx.restore();
  }

  function _skinVertexWorld(skinnedPlane, vertexIndex, target = new THREE.Vector3()) {
    const geometry = skinnedPlane?.geometry;
    const skeleton = skinnedPlane?.skeleton;
    const position = geometry?.getAttribute?.('position');
    const skinIndex = geometry?.getAttribute?.('skinIndex');
    const skinWeight = geometry?.getAttribute?.('skinWeight');
    if (!position || !skinIndex || !skinWeight || !skeleton?.bones?.length) return null;

    const bindPoint = new THREE.Vector3(position.getX(vertexIndex), position.getY(vertexIndex), position.getZ(vertexIndex)).applyMatrix4(skinnedPlane.bindMatrix);
    target.set(0, 0, 0);
    const boneMatrix = new THREE.Matrix4();
    const weightedPoint = new THREE.Vector3();
    for (let slot = 0; slot < 4; slot++) {
      const weight = Number(skinWeight.getComponent
        ? skinWeight.getComponent(vertexIndex, slot)
        : slot === 0 ? skinWeight.getX(vertexIndex)
          : slot === 1 ? skinWeight.getY(vertexIndex)
            : slot === 2 ? skinWeight.getZ(vertexIndex)
              : skinWeight.getW(vertexIndex)) || 0;
      if (!weight) continue;
      const boneIndex = Number(skinIndex.getComponent
        ? skinIndex.getComponent(vertexIndex, slot)
        : slot === 0 ? skinIndex.getX(vertexIndex)
          : slot === 1 ? skinIndex.getY(vertexIndex)
            : slot === 2 ? skinIndex.getZ(vertexIndex)
              : skinIndex.getW(vertexIndex)) || 0;
      if (skeleton.boneMatrices?.length >= (boneIndex + 1) * 16) {
        boneMatrix.fromArray(skeleton.boneMatrices, boneIndex * 16);
      } else {
        const bone = skeleton.bones[boneIndex];
        const inverse = skeleton.boneInverses?.[boneIndex];
        if (!bone || !inverse) continue;
        bone.updateWorldMatrix?.(true, false);
        boneMatrix.multiplyMatrices(bone.matrixWorld, inverse);
      }
      weightedPoint.copy(bindPoint).applyMatrix4(boneMatrix);
      target.addScaledVector(weightedPoint, weight);
    }
    target.applyMatrix4(skinnedPlane.bindMatrixInverse);
    return skinnedPlane.localToWorld(target);
  }

  function _sourcePixelSampleSpec(skinnedPlane, portraitRoot, sourcePixel) {
    const geometry = skinnedPlane?.geometry;
    const sourceCanvas = portraitRoot?.userData?.sourceCanvas;
    const pixelWidth = Number(sourceCanvas?.naturalWidth || sourceCanvas?.width);
    const pixelHeight = Number(sourceCanvas?.naturalHeight || sourceCanvas?.height);
    const segmentsX = Number(geometry?.userData?.segmentsX);
    const segmentsY = Number(geometry?.userData?.segmentsY);
    if (!skinnedPlane?.isSkinnedMesh || !sourcePixel
      || ![pixelWidth, pixelHeight, segmentsX, segmentsY, sourcePixel.x, sourcePixel.y].every(Number.isFinite)
      || pixelWidth <= 0 || pixelHeight <= 0 || segmentsX <= 0 || segmentsY <= 0) return null;

    const sourceX = window.PNGPlaneAvatar?.getPortraitsFlipped?.()
      ? pixelWidth - Number(sourcePixel.x)
      : Number(sourcePixel.x); // Maps the authored source texel to the geometry position where the currently flipped/unflipped texture actually displays it.
    const sourceY = Number(sourcePixel.y);
    const safeX = Math.min(pixelWidth - 1e-6, Math.max(0, sourceX));
    const safeY = Math.min(pixelHeight - 1e-6, Math.max(0, sourceY));
    const cellX = safeX / pixelWidth * segmentsX;
    const cellY = safeY / pixelHeight * segmentsY;
    const column = Math.min(segmentsX - 1, Math.max(0, Math.floor(cellX)));
    const row = Math.min(segmentsY - 1, Math.max(0, Math.floor(cellY)));
    const fx = cellX - column;
    const fy = cellY - row;
    const base = (row * segmentsX + column) * 6; // Front-face geometry emits exactly six vertices per PNG-grid cell.
    if (fy >= fx) {
      return {
        indices: [base, base + 1, base + 2],
        weights: [fy - fx, fx, 1 - fy],
        sourcePixel: { x: Number(sourcePixel.x), y: Number(sourcePixel.y) },
        renderedPixel: { x: safeX, y: safeY },
        cell: { column, row },
        triangle: 0,
      };
    }
    return {
      indices: [base + 3, base + 4, base + 5],
      weights: [fy, fx - fy, 1 - fx],
      sourcePixel: { x: Number(sourcePixel.x), y: Number(sourcePixel.y) },
      renderedPixel: { x: safeX, y: safeY },
      cell: { column, row },
      triangle: 1,
    };
  }

  function _sampleSkinnedSourcePixelWorld(skinnedPlane, portraitRoot, sourcePixel) {
    const spec = _sourcePixelSampleSpec(skinnedPlane, portraitRoot, sourcePixel);
    if (!spec) return null;
    skinnedPlane.updateMatrixWorld?.(true);
    skinnedPlane.skeleton?.update?.(); // Refreshes the exact live bone matrices consumed by the SkinnedMesh shader.
    const vertices = spec.indices.map(index => _skinVertexWorld(skinnedPlane, index, new THREE.Vector3()));
    if (vertices.some(vertex => !vertex)) return null;
    const world = new THREE.Vector3();
    for (let i = 0; i < 3; i++) world.addScaledVector(vertices[i], spec.weights[i]); // Same triangle interpolation that maps the source UV across the rendered surface.
    return { ...spec, world };
  }

  function _ensureShoulderSourcePixelRenderCapture(skinnedPlane, portraitRoot, sourcePixel) {
    if (!skinnedPlane?.isSkinnedMesh) return null;
    skinnedPlane.userData = skinnedPlane.userData || {};
    let state = skinnedPlane.userData.hobunjiShoulderSourcePixelRenderCapture;
    if (!state) {
      state = {
        sourcePixel: null,
        portraitRoot: null,
        lastVisibleSample: null,
        previousBefore: typeof skinnedPlane.onBeforeRender === 'function' ? skinnedPlane.onBeforeRender : null,
      };
      skinnedPlane.userData.hobunjiShoulderSourcePixelRenderCapture = state;
      skinnedPlane.onBeforeRender = function shoulderSourcePixelCaptureBefore(...args) {
        state.previousBefore?.apply(this, args);
        const scene = args[1];
        const material = args[4];
        if (scene?.overrideMaterial || material?.colorWrite === false || !state.sourcePixel || !state.portraitRoot) return;
        const sample = _sampleSkinnedSourcePixelWorld(this, state.portraitRoot, state.sourcePixel);
        if (!sample?.world) return;
        state.lastVisibleSample = {
          world: { x: sample.world.x, y: sample.world.y, z: sample.world.z },
          sourcePixel: sample.sourcePixel,
          renderedPixel: sample.renderedPixel,
          cell: sample.cell,
          triangle: sample.triangle,
          capturedAt: performance.now(),
          matrixWorld: Array.from(this.matrixWorld.elements),
        };
      };
      skinnedPlane.onBeforeRender.hobunjiDrawHookWraps = state.previousBefore; // Read-only capture: held-replay bounds follow the wrapped hook.
    }
    state.sourcePixel = { x: Number(sourcePixel?.x), y: Number(sourcePixel?.y) };
    state.portraitRoot = portraitRoot;
    return state;
  }

  function _liveShoulderSourcePixelWorld() {
    const perch = deps.playerAttachmentAnchor?.('shoulderPerch');
    const sourcePixel = perch?.sourcePixel;
    const portraitRoot = window.PNGPlaneAvatar?.resolveSkinnedPortraitRoot?.(deps.playerMesh) || deps.playerMesh;
    const skinnedPlane = portraitRoot?.userData?.neckRig?.skinnedPlane;
    if (!skinnedPlane?.isSkinnedMesh || !sourcePixel) return null;
    const state = _ensureShoulderSourcePixelRenderCapture(skinnedPlane, portraitRoot, sourcePixel);
    const sample = state?.lastVisibleSample;
    if (!sample || performance.now() - Number(sample.capturedAt || 0) > 250) return null; // Never substitute a resting-state solve for the point actually used by a recent visible draw.
    return {
      world: new THREE.Vector3(sample.world.x, sample.world.y, sample.world.z),
      sourcePixel: sample.sourcePixel,
      renderedPixel: sample.renderedPixel,
      cell: sample.cell,
      triangle: sample.triangle,
      capturedAt: sample.capturedAt,
      captureMode: 'visible-skinnedmesh-onBeforeRender',
    };
  }

  function _ensureShoulderPetRootRenderCapture(pet) {
    const group = pet?.avatarRef?.group;
    const planes = [pet?.avatarRef?.frontPlane, pet?.avatarRef?.backPlane].filter(Boolean);
    if (!group || !planes.length) return null;
    group.userData = group.userData || {};
    let state = group.userData.hobunjiShoulderPetRootRenderCapture;
    if (!state) {
      state = { lastVisibleSample: null, hookedPlanes: new WeakSet() };
      group.userData.hobunjiShoulderPetRootRenderCapture = state;
    }
    for (const plane of planes) {
      if (state.hookedPlanes.has(plane)) continue;
      const previousBefore = typeof plane.onBeforeRender === 'function' ? plane.onBeforeRender : null;
      plane.onBeforeRender = function shoulderPetRootCaptureBefore(...args) {
        previousBefore?.apply(this, args);
        const scene = args[1];
        const material = args[4];
        if (scene?.overrideMaterial || material?.colorWrite === false) return;
        group.updateWorldMatrix?.(true, false);
        const world = group.getWorldPosition?.(new THREE.Vector3());
        if (!world) return;
        state.lastVisibleSample = {
          world: { x: world.x, y: world.y, z: world.z },
          capturedAt: performance.now(),
          captureMode: 'visible-shoulder-pet-plane-onBeforeRender',
        };
      };
      plane.onBeforeRender.hobunjiDrawHookWraps = previousBefore; // Read-only capture: held-replay bounds follow the wrapped hook.
      state.hookedPlanes.add(plane);
    }
    return state;
  }

  function _activeShoulderPetAttachmentSnapshot() {
    const pet = Array.from(deps?.shoulderPetObjects || deps?.companionObjects || []).find(c =>
      c?.stableRole === 'shoulderPet'
      && c.health > 0
      && c.areaId === deps.getCurrentArea()
      && c.avatarRef?.group?.userData?.hobunjiShoulderPetAttachment
    );
    const raw = pet?.avatarRef?.group?.userData?.hobunjiShoulderPetAttachment;
    if (!pet || !raw) return null;
    const perchArray = raw.authoredPerchWorldPosition;
    const gripArray = raw.alignedGripWorldPosition;
    if (!Array.isArray(perchArray) || !Array.isArray(gripArray)) return null;
    const perch = { x: Number(perchArray[0]), y: Number(perchArray[1]), z: Number(perchArray[2]) };
    const grip = { x: Number(gripArray[0]), y: Number(gripArray[1]), z: Number(gripArray[2]) };
    if (![perch.x, perch.y, perch.z, grip.x, grip.y, grip.z].every(Number.isFinite)) return null;
    const sourcePixel = _liveShoulderSourcePixelWorld();
    const sourceWorld = sourcePixel?.world
      ? { x: sourcePixel.world.x, y: sourcePixel.world.y, z: sourcePixel.world.z }
      : null;
    const petRootCapture = _ensureShoulderPetRootRenderCapture(pet);
    const petRootSample = petRootCapture?.lastVisibleSample;
    const petRootFresh = petRootSample && performance.now() - Number(petRootSample.capturedAt || 0) <= 250;
    const petRootWorld = petRootFresh ? { ...petRootSample.world } : null;
    return {
      creatureKey: pet.creatureKey || pet.id || 'shoulderPet',
      perch,
      grip,
      sourceWorld,
      sourcePixel: sourcePixel?.sourcePixel || null,
      renderedPixel: sourcePixel?.renderedPixel || null,
      sourceCell: sourcePixel?.cell || null,
      sourceTriangle: sourcePixel?.triangle ?? null,
      sourceCaptureMode: sourcePixel?.captureMode || null,
      sourceCapturedAt: Number(sourcePixel?.capturedAt) || null,
      petRootWorld,
      petRootCaptureMode: petRootFresh ? petRootSample.captureMode : null,
      petRootCapturedAt: petRootFresh ? Number(petRootSample.capturedAt) : null,
      petRootGripDistance: petRootWorld ? Math.hypot(petRootWorld.x - grip.x, petRootWorld.y - grip.y, petRootWorld.z - grip.z) : null,
      sourcePerchError: sourceWorld ? Math.hypot(sourceWorld.x - perch.x, sourceWorld.y - perch.y, sourceWorld.z - perch.z) : null,
      error: Math.hypot(perch.x - grip.x, perch.y - grip.y, perch.z - grip.z),
      rotationSource: raw.rotationSource || null,
      observationPivotApplied: raw.observationPivotApplied === true,
    };
  }

  function _drawShoulderPetAttachmentPoints() {
    if (!deps.getShowShoulderPetAttachmentPoints?.()) return;
    const state = _activeShoulderPetAttachmentSnapshot();
    if (!state) return;
    if (state.sourceWorld) _drawDebugSegment3D(state.sourceWorld, state.perch, DEBUG_SHOULDER_SOURCE_PIXEL_COLOR, true, 2.5, 0.95);
    _drawDebugSegment3D(state.perch, state.grip, '#ffffff', false, 2.5, 0.95);
    if (state.petRootWorld) _drawDebugSegment3D(state.petRootWorld, state.grip, DEBUG_SHOULDER_PET_ROOT_COLOR, true, 2, 0.9);
    if (state.sourceWorld) _drawDebugPoint3D(state.sourceWorld, DEBUG_SHOULDER_SOURCE_PIXEL_COLOR, 'SOURCE PIXEL', 7, -24);
    _drawDebugPoint3D(state.perch, DEBUG_SHOULDER_PERCH_COLOR, 'PERCH', 9, -7); // Larger cyan ring stays visible even when the grip is perfectly coincident.
    _drawDebugPoint3D(state.grip, DEBUG_SHOULDER_GRIP_COLOR, 'GRIP', 5, 10); // Smaller magenta ring nests inside the perch marker instead of hiding it.
    if (state.petRootWorld) _drawDebugPoint3D(state.petRootWorld, DEBUG_SHOULDER_PET_ROOT_COLOR, 'PET ROOT', 6, 25);
    const midpoint = {
      x: (state.perch.x + state.grip.x) * 0.5,
      y: (state.perch.y + state.grip.y) * 0.5,
      z: (state.perch.z + state.grip.z) * 0.5,
    };
    _drawDebugPoint3D(midpoint, '#ffffff', `grip ${state.error.toFixed(5)}u${Number.isFinite(state.sourcePerchError) ? ` · source ${state.sourcePerchError.toFixed(5)}u` : ''}${Number.isFinite(state.petRootGripDistance) ? ` · root→grip ${state.petRootGripDistance.toFixed(5)}u` : ''}`, 2, 42);
  }

  // Projects all twelve Box3 edges through the live camera. This is the
  // actual portrait-derived combat volume, not a flat proxy at tile height.
  function _drawDebugBox3(hitbox, color) {
    const box = hitbox?.box;
    if (!box) return;
    const points = [];
    for (const x of [box.min.x, box.max.x]) {
      for (const y of [box.min.y, box.max.y]) {
        for (const z of [box.min.z, box.max.z]) points.push({ x, y, z });
      }
    }
    const edges = [[0,1],[0,2],[0,4],[1,3],[1,5],[2,3],[2,6],[3,7],[4,5],[4,6],[5,7],[6,7]];
    for (const [a, b] of edges) _drawDebugSegment3D(points[a], points[b], color);
  }

  function _drawDebugSquare(wx, wy, halfSizePx, color, dashed, worldY = null) {
    const y = worldY ?? _debugGroundY(wx, wy);
    const halfTiles = halfSizePx / deps.TILE;
    const baseX = wx / deps.TILE, baseZ = wy / deps.TILE;
    const corners = [
      { x: baseX - halfTiles, y, z: baseZ - halfTiles },
      { x: baseX + halfTiles, y, z: baseZ - halfTiles },
      { x: baseX + halfTiles, y, z: baseZ + halfTiles },
      { x: baseX - halfTiles, y, z: baseZ + halfTiles },
    ];
    for (let i = 0; i < corners.length; i++) {
      _drawDebugSegment3D(corners[i], corners[(i + 1) % corners.length], color, dashed);
    }
  }

  function _drawCreatureDebug(c, hitboxColor) {
    const hitbox = _actorHitbox(c);
    const footY = hitbox?.box?.min?.y ?? _debugGroundY(c.x, c.y);
    const halfSize = deps.creatureHitboxHalfSizePx(c.def);
    _drawDebugSquare(c.x, c.y, halfSize, hitboxColor, true, footY + 0.01);
    _drawDebugBox3(hitbox, hitboxColor);
  }

  function _drawMeleeColliders() {
    for (const collider of window.Combat?.debugMeleeColliders?.() || []) {
      const actor = collider.actor;
      if (actor !== deps.player && actor?.areaId && actor.areaId !== deps.getCurrentArea()) continue;
      const color = actor === deps.player ? DEBUG_MELEE_COLOR_PLAYER : DEBUG_MELEE_COLOR_HOSTILE;
      for (const [a, b] of window.Combat.meleeColliderWireframe(collider, 18)) {
        _drawDebugSegment3D(a, b, color, false, 2, 0.95);
      }
    }
  }

  function _interactionRaySnapshot() {
    deps.refreshInteractionFocusDebug?.();
    const raw = deps.getPlayerInteractionRay?.() || deps.getPlayerAimRay?.();
    if (!raw?.origin || !raw?.direction) return null;
    const origin = new THREE.Vector3(Number(raw.origin.x) || 0, Number(raw.origin.y) || 0, Number(raw.origin.z) || 0);
    const direction = new THREE.Vector3(Number(raw.direction.x) || 0, Number(raw.direction.y) || 0, Number(raw.direction.z) || 0);
    if (direction.lengthSq() < 1e-8) return null;
    direction.normalize();

    const candidates = [];
    if (lastInteractionFocusDebug && Date.now() - lastInteractionFocusDebug.recordedAt <= 750
        && (!window.InteractionTargeting?.geometryReady?.() || window.InteractionTargeting.sameRay(raw,lastInteractionFocusRay))) {
      candidates.push({ ...lastInteractionFocusDebug, hostile: false });
    }
    // Hostiles participate in the same shared-input arbitration: showing a
    // nearer red hit explains why Action 1 attacks instead of interacting.
    const hostile = (window.InteractionTargeting || window.RangedWeapons)?.focusedHostile?.(24);
    if (hostile?.point) {
      candidates.push({
        type: 'hostile',
        id: hostile.candidate?.id || null,
        point: _plainPoint(hostile.point),
        distanceWorld: Number(hostile.distanceWorld) || 0,
        hostile: true,
      });
    }
    candidates.sort((a, b) => a.distanceWorld - b.distanceWorld);
    const focus = candidates[0] || null;
    const maxDistanceWorld = 12; // Matches ordinary branch interaction focus distance.
    const endpoint = focus?.point
      ? new THREE.Vector3(focus.point.x, focus.point.y, focus.point.z)
      : origin.clone().addScaledVector(direction, maxDistanceWorld);
    return {
      origin: _plainPoint(origin),
      direction: _plainPoint(direction),
      endpoint: _plainPoint(endpoint),
      hit: !!focus,
      targetType: focus?.type || null,
      targetId: focus?.id || null,
      distanceWorld: focus?.distanceWorld ?? maxDistanceWorld,
      hostile: !!focus?.hostile,
    };
  }

  function _drawInteractionRaycast() {
    if (!deps.getShowInteractionRaycast?.()) return;
    const state = _interactionRaySnapshot();
    if (!state) return;
    const playerCenter = _actorHitbox(deps.player)?.center || new THREE.Vector3(
      deps.player.x / deps.TILE,
      _debugGroundY(deps.player.x, deps.player.y) + 0.45,
      deps.player.y / deps.TILE,
    );
    const color = state.hostile ? DEBUG_INTERACTION_HOSTILE_COLOR
      : state.hit ? DEBUG_INTERACTION_HIT_COLOR
      : DEBUG_INTERACTION_RAY_COLOR;

    // The exact camera ray projects to the screen center and therefore reads
    // as a point; the player-to-endpoint guide makes its world-space result legible.
    _drawDebugSegment3D(state.origin, state.endpoint, color, true, 1.5, 0.75);
    _drawDebugSegment3D(playerCenter, state.endpoint, color, false, 2.5, 0.95);

    const projected = deps.worldToOverlay(state.endpoint.x, state.endpoint.y, state.endpoint.z);
    if (!projected.visible) return;
    const octx = deps.octx;
    const label = state.hit
      ? `${state.targetType}${state.targetId ? ':' + state.targetId : ''} ${state.distanceWorld.toFixed(2)}u`
      : `no 3D interaction hit (${state.distanceWorld.toFixed(0)}u)`;
    octx.save();
    octx.strokeStyle = color;
    octx.fillStyle = color;
    octx.lineWidth = 2;
    octx.beginPath();
    octx.arc(projected.x, projected.y, 7, 0, Math.PI * 2);
    octx.moveTo(projected.x - 11, projected.y);
    octx.lineTo(projected.x + 11, projected.y);
    octx.moveTo(projected.x, projected.y - 11);
    octx.lineTo(projected.x, projected.y + 11);
    octx.stroke();
    octx.font = '12px monospace';
    octx.textBaseline = 'bottom';
    const width = octx.measureText(label).width;
    octx.globalAlpha = 0.8;
    octx.fillStyle = '#07120f';
    octx.fillRect(projected.x + 12, projected.y - 20, width + 8, 18);
    octx.globalAlpha = 1;
    octx.fillStyle = color;
    octx.fillText(label, projected.x + 16, projected.y - 5);
    octx.restore();
  }

  function _movementAlignmentSnapshot() {
    if (!deps.getShowInteractionRaycast?.()) return null;
    try { return deps.getPlayerMovementAlignmentDebug?.() || null; }
    catch (error) {
      return { error: String(error?.message || error) };
    }
  }

  function _drawPlayerMovementAlignmentRays() {
    const state = _movementAlignmentSnapshot(); // Supplies every independently-authored player/camera ray for this frame.
    if (!state || state.error) return;
    const target = state.perspectivePoint; // One finite point on the center ray, projected directly beneath the reticle.
    const origins = state.rayOrigins || {}; // Real camera/head/body/muzzle origins whose guides all terminate at target.
    if (!target) return;

    _drawLabeledTargetSegment(origins.camera, target, DEBUG_MOVEMENT_RAY_COLOR, 'camera', 0.18);
    _drawLabeledTargetSegment(origins.head, target, DEBUG_HEAD_LOOK_COLOR, `head → point (${Number(state.headPointErrorDeg || 0).toFixed(1)}°)`, 0.34, true);
    _drawLabeledTargetSegment(origins.body, target, DEBUG_BODY_AIM_COLOR, `body/movement → point (${Number(state.bodyPointErrorDeg || 0).toFixed(1)}°, ${state.bodyPerspectiveAuthority || 'unknown'})`, 0.52);
    _drawLabeledTargetSegment(origins.melee, target, DEBUG_MELEE_AIM_COLOR, `melee/lunge → point (${Number(state.meleePointErrorDeg || 0).toFixed(1)}°)`, 0.68, true);
    _drawLabeledTargetSegment(origins.ranged, target, DEBUG_RANGED_ATTACK_COLOR, `ranged → point (${Number(state.lastRangedPointErrorDeg || 0).toFixed(1)}°)`, 0.82, true);

    const projected = deps.worldToOverlay(target.x, target.y, target.z); // Marks the sole convergence point directly under the screen reticle.
    if (!projected.visible || ![projected.x, projected.y].every(Number.isFinite)) return;
    const octx = deps.octx; // Existing overlay canvas receives the perspective-point marker and label.
    octx.save();
    octx.strokeStyle = DEBUG_PERSPECTIVE_POINT_COLOR;
    octx.fillStyle = DEBUG_PERSPECTIVE_POINT_COLOR;
    octx.lineWidth = 2.5;
    octx.beginPath();
    octx.arc(projected.x, projected.y, 9, 0, Math.PI * 2);
    octx.moveTo(projected.x - 13, projected.y);
    octx.lineTo(projected.x + 13, projected.y);
    octx.moveTo(projected.x, projected.y - 13);
    octx.lineTo(projected.x, projected.y + 13);
    octx.stroke();
    octx.font = '12px monospace';
    octx.fillText('shared perspective point', projected.x + 15, projected.y - 12);
    octx.restore();
  }

  // Draws one head→target segment for any entity carrying a
  // `_lookAtDebug` cache (see game.js's _setLookAtDebug/_aimNeckAtEyeContact
  // and combat-bandit.js's _updateBanditLookAtTarget) — every head-look
  // system records the exact world points it just aimed at there, rather
  // than this drawer trying to reverse-engineer a direction out of a
  // rotated (and, for animals, mirrored front/back) bone transform.
  function _drawEntityLookAtDebug(entity) {
    const look = entity?._lookAtDebug;
    if (!look?.head || !look?.target) return;
    _drawDebugSegment3D(look.head, look.target, DEBUG_HEAD_LOOK_COLOR, true, 1.5, 0.85);
  }

  function _drawHeadLookRaycasts() {
    if (!deps.getShowInteractionRaycast?.()) return;
    const area = deps.getCurrentArea();
    _drawEntityLookAtDebug(deps.player);
    for (const c of deps.hostileObjects) {
      if (c.health > 0 && c.areaId === area) _drawEntityLookAtDebug(c);
    }
    for (const c of deps.companionObjects) {
      if (c.health > 0 && c.areaId === area) _drawEntityLookAtDebug(c);
    }
    for (const w of deps.npcWalkers || []) {
      if (w.area === area) _drawEntityLookAtDebug(w);
    }
    // Farm livestock -- no health/areaId fields (they simply don't exist in
    // the world while unhoused/in stasis), so presence in the live Set is
    // the only membership check needed.
    for (const animal of deps.animalObjects || []) _drawEntityLookAtDebug(animal);
  }

  function _projectileColliders() {
    const actors = [...(deps.hostileObjects || []), ...(deps.companionObjects || [])].filter(actor => actor.areaId === deps.getCurrentArea()); // Named animal attacks store their live projectiles on the owning actor.
    return [
      ...(window.RangedWeapons?.debugProjectileColliders?.() || []),
      ...(window.HobunjiDrenkirraPellet?.debugProjectileColliders?.(actors, deps.TILE) || []),
      ...(window.HarlyaoLichCombat?.debugProjectileColliders?.() || []),
    ];
  }

  function _drawProjectileSphere(p) {
    if (![p.x, p.y, p.z, p.radius].every(Number.isFinite) || p.radius < 0) return;
    for (let plane = 0; plane < 3; plane++) for (let step = 0; step < 16; step++) {
      const points = [step, step + 1].map(index => { // Three great circles show the real collision sphere, independent of sprite size.
        const angle = index * Math.PI / 8; // Sixteen edges per circle keep mobile debug drawing bounded.
        const a = Math.cos(angle) * p.radius, b = Math.sin(angle) * p.radius; // Offsets in the selected world-space plane.
        return { x: p.x + (plane === 2 ? 0 : a), y: p.y + (plane === 0 ? 0 : (plane === 1 ? b : a)), z: p.z + (plane === 1 ? 0 : b) };
      });
      _drawDebugSegment3D(points[0], points[1], '#ffe45c');
    }
    if (p.previous) _drawDebugSegment3D(p.previous, p, '#ffe45c', true);
  }

  function _projectileCoverDebugIdentity(cover) {
    const key = String(cover.key || cover.kind || cover.source || 'terrain');
    const x = Number.isFinite(cover.x) ? cover.x.toFixed(2) : '?';
    const z = Number.isFinite(cover.z) ? cover.z.toFixed(2) : '?';
    return `${key}@${x},${z}`;
  }

  function _projectileCoverDebugColor(cover) {
    if (!cover.key && !cover.source) return '#b58cff'; // Tile terrain remains the familiar purple; semantic objects get distinct stable colors.
    const identity = _projectileCoverDebugIdentity(cover);
    let hash = 2166136261; // FNV-like stable hash so the same collider keeps its color between frames.
    for (let i = 0; i < identity.length; i++) {
      hash ^= identity.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return `hsl(${Math.abs(hash) % 360} 88% 70%)`;
  }

  function _projectileCoverDebugLabel(cover) {
    if (!cover.key && !cover.source) return null;
    const key = String(cover.key || cover.kind || cover.source || 'cover');
    return key.length > 26 ? `${key.slice(0, 25)}…` : key;
  }

  function _drawProjectileCover(cover) {
    const topY = Number.isFinite(cover.topY) ? cover.topY : cover.bottomY + 6; // Infinite trunks/walls get a labeled six-tile display, never a fake finite gameplay top.
    const color = _projectileCoverDebugColor(cover); // Stable per-volume color makes overlapping ruin cover readable instead of one purple wire tangle.
    if (cover.shape === 'circle') {
      for (let step = 0; step < 16; step++) {
        const a = step * Math.PI / 8, b = (step + 1) * Math.PI / 8; // Cylinder edges match the semantic footprint rather than its bounding box.
        const p = { x: cover.x + Math.cos(a) * cover.radius, z: cover.z + Math.sin(a) * cover.radius }; // First ring endpoint.
        const q = { x: cover.x + Math.cos(b) * cover.radius, z: cover.z + Math.sin(b) * cover.radius }; // Next ring endpoint.
        for (const y of [cover.bottomY, topY]) _drawDebugSegment3D({ ...p, y }, { ...q, y }, color);
        if (step % 4 === 0) _drawDebugSegment3D({ ...p, y: cover.bottomY }, { ...p, y: topY }, color);
      }
    } else {
      _drawDebugBox3({ box: { min: { x: cover.x - cover.halfX, y: cover.bottomY, z: cover.z - cover.halfZ }, max: { x: cover.x + cover.halfX, y: topY, z: cover.z + cover.halfZ } } }, color);
    }
    if (!Number.isFinite(cover.topY)) _drawDebugPoint3D({ x: cover.x, y: topY, z: cover.z }, color, 'cover ↑∞', 2);
    const label = _projectileCoverDebugLabel(cover); // Nearby semantic covers get their runtime key directly on the volume; far cover stays color-only to avoid replacing one kind of clutter with another.
    const playerX = deps.player.x / deps.TILE, playerZ = deps.player.y / deps.TILE;
    if (label && Math.hypot(cover.x - playerX, cover.z - playerZ) <= 3.5) {
      _drawDebugPoint3D({ x: cover.x, y: (cover.bottomY + topY) * 0.5, z: cover.z }, color, label, 2);
    }
  }

  function _drawProjectileColliders() {
    for (const p of _projectileColliders()) _drawProjectileSphere(p);
    const x = deps.player.x / deps.TILE, z = deps.player.y / deps.TILE; // Local debug window avoids drawing an entire wilderness worth of cover.
    for (const cover of window.NearbyVolumeCollision?.debugVolumes?.(x, z, 8) || []) _drawProjectileCover(cover);
    const grid = deps.getActiveGrid?.(); // The tile overlay reads the exact same cover top/base helpers as flight collision.
    if (!grid || !deps.projectileTileCoverTop) return;
    for (let row = Math.max(0, Math.floor(z) - 8); row <= Math.min(grid.length - 1, Math.floor(z) + 8); row++) {
      for (let col = Math.max(0, Math.floor(x) - 8); col <= Math.min(grid[row].length - 1, Math.floor(x) + 8); col++) {
        const tile = grid[row][col]; // Source terrain tile whose walking and projectile colliders may differ.
        const topY = deps.projectileTileCoverTop(tile, col, row); // Null means decorative foliage, so it must not appear as cover.
        if (topY == null) continue;
        _drawProjectileCover({ x: col + 0.5, z: row + 0.5, bottomY: deps.projectileTileCoverBase(tile), topY, shape: 'aabb', halfX: 0.5, halfZ: 0.5 });
      }
    }
  }

  function drawDebugOverlays() {
    if (deps.getShowHitboxes?.()) {
      const player = deps.player;
      const playerHitbox = _actorHitbox(player);
      const playerFootY = playerHitbox?.box?.min?.y ?? _debugGroundY(player.x, player.y);
      _drawDebugSquare(player.x, player.y, playerModelWidthTiles() * deps.TILE / 2, DEBUG_HITBOX_COLOR_PLAYER, true, playerFootY + 0.01);
      _drawDebugBox3(playerHitbox, DEBUG_HITBOX_COLOR_PLAYER);
      for (const c of deps.hostileObjects) {
        if (c.health > 0 && c.areaId === deps.getCurrentArea()) _drawCreatureDebug(c, DEBUG_HITBOX_COLOR_HOSTILE);
      }
      for (const c of deps.companionObjects) {
        if (c.health > 0 && c.areaId === deps.getCurrentArea()) _drawCreatureDebug(c, DEBUG_HITBOX_COLOR_COMPANION);
      }
      _drawMeleeColliders();
      _drawProjectileColliders();
    }
    _drawInteractionRaycast();
    _drawPlayerMovementAlignmentRays();
    _drawHeadLookRaycasts();
    _drawShoulderPetAttachmentPoints();
  }

  function debugSnapshot() {
    const actors = [{ label: 'player', actor: deps?.player }];
    for (const c of deps?.hostileObjects || []) if (c.health > 0 && c.areaId === deps.getCurrentArea()) actors.push({ label: c.id || c.name || c.def?.id || 'hostile', actor: c });
    for (const c of deps?.companionObjects || []) if (c.health > 0 && c.areaId === deps.getCurrentArea()) actors.push({ label: c.id || c.name || c.def?.id || 'companion', actor: c });
    return actors.map(({ label, actor }) => {
      const hitbox = _actorHitbox(actor);
      const ai = _actorAiDebug(actor);
      return hitbox ? {
        label,
        min: _plainPoint(hitbox.box.min),
        max: _plainPoint(hitbox.box.max),
        onBranch: !!actor?.onBranch,
        climbing: !!actor?.climbing,
        ...ai,
      } : { label, missing: true, ...ai };
    });
  }

  window.DebugHitboxes = {
    init,
    draw: drawDebugOverlays,
    hasActiveOverlay: () => !!(deps?.getShowHitboxes?.() || deps?.getShowInteractionRaycast?.() || deps?.getShowShoulderPetAttachmentPoints?.()), // Canvas owner can retain unchanged empty/rain overlays.
    noteInteractionFocus,
    clearInteractionFocus,
  };
  window.__hitboxDebug = {
    get actors() { return debugSnapshot(); },
    get interactionRay() { return _interactionRaySnapshot(); },
    get shoulderPetAttachment() { return _activeShoulderPetAttachmentSnapshot(); },
    snapshot: () => ({
      latestChange: 'Show Hitboxes draws projectile spheres in yellow; semantic projectile-cover volumes use stable per-collider colors and nearby labels, while terrain cover remains purple.',
      actors: debugSnapshot(),
      projectileColliders: _projectileColliders(),
      meleeColliders: (window.Combat?.debugMeleeColliders?.() || []).map(collider => ({
        actor: collider.actor?.id || collider.actor?.name || (collider.actor === deps?.player ? 'player' : 'actor'),
        pitchDeg: THREE.MathUtils.radToDeg(collider.pitch),
        rangeWorld: collider.rangeWorld,
        heightWorld: collider.halfHeightWorld * 2,
      })),
      interactionRay: _interactionRaySnapshot(),
      movementAlignment: _movementAlignmentSnapshot(),
      shoulderPetAttachment: _activeShoulderPetAttachmentSnapshot(),
    }),
  };
})();