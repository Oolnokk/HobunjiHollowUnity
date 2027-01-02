(() => {
  'use strict';

  // Pixel Probe (Debug tab) — a dev-only diagnostic tool. Arms a one-shot
  // click/tap on the game canvas; the next click reads the raw framebuffer
  // color there AND raycasts EVERY mesh along that screen ray (not just
  // whichever one currently wins the pixel), so overlay/hat-xray planes
  // show up in the list even on a frame where something else happens to be
  // drawn on top of them — the "what's actually stacked here" question a
  // plain screenshot can't answer on its own.
  //
  // Extracted out of game.js following the same window.<Namespace> +
  // init(deps) pattern as js/combat/*.js, js/mount-system.js, and
  // js/audio-system.js. Purely read-only/diagnostic — never mutates
  // authoritative game state (visibility toggles used mid-probe are always
  // restored before the probe finishes) — so it's off the critical path for
  // normal gameplay even if a dependency is missing.
  let deps = null;
  function init(injectedDeps) { deps = injectedDeps; }

  let _pixelProbeArmed = false;
  let _pixelProbeRecording = false; // Free-control mode: gameplay owns all canvas pointers.
  let _pixelProbeReading = false; // Prevent overlapping asynchronous pixel reports.
  let _pixelProbePreviousRenderCapture = null; // Reject old captures on a tap before the next frame.
  const _pixelProbeRaycaster = new THREE.Raycaster();

  function _pixelProbeAngleDeg(radians) {
    if (radians == null || !Number.isFinite(Number(radians))) return null;
    let degrees = Number(radians) * 180 / Math.PI; // Normalized below for compact copied reports.
    while (degrees > 180) degrees -= 360;
    while (degrees <= -180) degrees += 360;
    return degrees;
  }

  function _pixelProbeAngleStepDeg(nextRadians, previousRadians) {
    if (nextRadians == null || previousRadians == null || !Number.isFinite(Number(nextRadians)) || !Number.isFinite(Number(previousRadians))) return 0;
    let delta = (Number(nextRadians) - Number(previousRadians)) * 180 / Math.PI; // Wrapped to the shortest per-frame step.
    while (delta > 180) delta -= 360;
    while (delta < -180) delta += 360;
    return delta;
  }

  function _pixelProbeFmtAngle(radians) {
    const degrees = _pixelProbeAngleDeg(radians); // Printed by both click and temporal facing diagnostics.
    return degrees == null ? '-' : `${degrees.toFixed(2)}°`;
  }

  function _pixelProbeAngleDeltaRad(nextRadians, previousRadians) {
    if (nextRadians == null || previousRadians == null) return null;
    let delta = Number(nextRadians) - Number(previousRadians); // Shortest-arc delta used to compare render yaw with its clamp target.
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    return delta;
  }

  function _pixelProbeLocalShoulderPet() {
    const player = deps?.player; // Shared selection for the tap details and the temporal facing trace.
    if (!player) return null;
    const area = deps.getCurrentArea(); // Only sample a pet in the local player's current scene.
    for (const pet of deps.companionObjects || []) {
      if (pet?.health > 0 && pet.areaId === area && (pet.master || player) === player
        && pet.stableRole === 'shoulderPet' && pet.avatarRef?.group) return pet;
    }
    return null;
  }

  // Probe-only snapshot: compare the live leg frame against logical facing and
  // travel, without a per-frame gameplay hook or mirrored-scale decomposition.
  function _pixelProbeLegFacingDebug() {
    const root = window.PlayerBodyTransformComposer?.getPlayerLegHandle?.()?.group;
    if (!root?.quaternion) return null;
    function worldYaw(node) {
      if (!node?.quaternion) return null;
      const orientation = node.quaternion.clone(); // Parent-first rotational chain, independent of reflected scale.
      for (let parent = node.parent; parent; parent = parent.parent) orientation.premultiply(parent.quaternion);
      const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(orientation);
      return Math.hypot(forward.x, forward.z) > 1e-6 ? Math.atan2(forward.x, forward.z) : null;
    }
    const vx = Number(deps.player?.vx) || 0, vy = Number(deps.player?.vy) || 0; // Actual movement heading, not camera aim.
    const left = root.getObjectByName('left_foot'), right = root.getObjectByName('right_foot'); // Existing procedural feet.
    return {
      localYaw: root.rotation.y,
      rootYaw: worldYaw(root),
      bodyYaw: worldYaw(deps.playerMesh),
      leftYaw: worldYaw(left),
      rightYaw: worldYaw(right),
      travelYaw: Math.hypot(vx, vy) > 5 ? Math.atan2(vx, vy) : null,
      parent: root.parent?.name || root.parent?.type || '-',
      poseLocked: !!window.CharacterActionLocks?.isLocked?.('player', 'pose'),
      impactActive: !!window.ImpactRagdollPlayback?.isActive?.(),
      externalContact: !!window.PlayerBodyTransformComposer?.getPlayerLegHandle?.()?.hasExternalFootTargets?.(),
    };
  }

  function _pixelProbeLegFacingLine(legs) {
    if (!legs) return 'legs=unavailable';
    return `legsLocal=${_pixelProbeFmtAngle(legs.localYaw)} legsWorld=${_pixelProbeFmtAngle(legs.rootYaw)} bodyWorld=${_pixelProbeFmtAngle(legs.bodyYaw)} feetWorld=${_pixelProbeFmtAngle(legs.leftYaw)}/${_pixelProbeFmtAngle(legs.rightYaw)} travel=${_pixelProbeFmtAngle(legs.travelYaw)} parent=${legs.parent} poseLock=${+legs.poseLocked} impact=${+legs.impactActive} contact=${+legs.externalContact}`;
  }

  function _pixelProbeCurrentFacingDebug() {
    const clamp = deps.player?.perpState?.pixelProbeDebug || {}; // Last clamp decision made specifically for the player state object.
    const renderYawRad = deps.playerMesh?.rotation?.y; // Final persistent body yaw after clamp and any tool/sweep override.
    return {
      ...clamp,
      mode: clamp.timestampMs == null ? 'no-clamp-state' : 'perp-clamp',
      logicalFacingRad: deps.player?.angle,
      legFacing: _pixelProbeLegFacingDebug(), // Only evaluated while a Pixel Probe is collecting its diagnostic trace.
      renderYawRad,
      renderVsEffectiveDeltaRad: _pixelProbeAngleDeltaRad(renderYawRad, clamp.effectiveTargetRotY),
    };
  }

  function _pixelProbeFacingTraceLine(sample, index, previous = null) {
    const facing = sample.facing || {}; // Authoritative/logical and dead-zone state captured after this frame.
    const drunk = sample.drunk || {}; // Current alcohol-driven pitch/roll contribution for this frame.
    const composer = sample.composer?.lastRender || {}; // Temporary render transform captured before restoration.
    const portrait = composer.portraitSelections?.[0] || null; // Front/back material selected before additive tilt.
    const clampSides = Array.isArray(facing.perpSides) ? facing.perpSides.map(value => value == null ? '-' : value > 0 ? '+' : '-').join('') : '-'; // Compact per-perp side state.
    const clampLocks = Array.isArray(facing.perpLocked) ? facing.perpLocked.map(Boolean).map(value => value ? '1' : '0').join('') : '-'; // Compact per-perp lock state.
    const renderStep = previous ? _pixelProbeAngleStepDeg(facing.renderYawRad, previous.facing?.renderYawRad) : 0; // Highlights final-yaw discontinuities.
    const colorDistance = previous ? Math.hypot(
      sample.color[0] - previous.color[0],
      sample.color[1] - previous.color[1],
      sample.color[2] - previous.color[2]
    ) : 0; // Correlates a visible pixel change with the transform state that accompanied it.
    const previousPortrait = previous?.composer?.lastRender?.portraitSelections?.[0]?.side || null; // Used only to mark portrait-side transitions.
    const stateChanged = !previous
      || colorDistance >= 10
      || Math.abs(renderStep) >= 5
      || facing.snapToRotY != null
      || portrait?.side !== previousPortrait
      || JSON.stringify(facing.perpSides || []) !== JSON.stringify(previous?.facing?.perpSides || [])
      || JSON.stringify(facing.perpLocked || []) !== JSON.stringify(previous?.facing?.perpLocked || []);
    const marker = stateChanged ? '!' : ' '; // Makes consequential frames easy to spot in a mobile text copy.
    const pixel = `rgba(${sample.color.join(',')})`; // Exact framebuffer result associated with this state.
    const portraitLabel = portrait
      ? `${portrait.side}@matrixDot=${Number(portrait.facingDot).toFixed(4)}/quatDot=${Number(portrait.quaternionFacingDot).toFixed(4)}/det=${Number(portrait.worldMatrixDeterminant).toFixed(4)}/disagree=${portrait.basisDisagrees ? 'YES' : 'no'}`
      : 'none'; // Directly exposes a negative-scale basis disagreeing with quaternion-only facing.
    const baseEuler = composer.baseWorldEulerDeg; // Quaternion-only base orientation immediately before the composer delta.
    const composedEuler = composer.composedWorldEulerDeg; // Final orientation while drunk tilt is temporarily applied.
    const eulerLabel = value => value
      ? `${Number(value.pitch).toFixed(2)}°/${Number(value.yaw).toFixed(2)}°/${Number(value.roll).toFixed(2)}°`
      : '-'; // Compact pitch/yaw/roll tuple for mobile report copying.
    const nearestClamp = facing.nearestPerpIndex == null
      ? '-'
      : `${facing.nearestPerpIndex}@${_pixelProbeFmtAngle(facing.nearestDeltaRad)} side=${facing.previousSide ?? '-'}→${facing.selectedSide ?? '-'} lock=${facing.wasLocked ? 1 : 0}→${facing.isLocked ? 1 : 0}`; // Full decision for the nearest edge-on dead zone.
    return `${marker}f${String(index).padStart(2, '0')} px=${pixel} mode=${facing.mode || '-'} `
      + `logical=${_pixelProbeFmtAngle(facing.logicalFacingRad)} `
      + `raw=${_pixelProbeFmtAngle(facing.rawTargetRotY)} effective=${_pixelProbeFmtAngle(facing.effectiveTargetRotY)} snap=${_pixelProbeFmtAngle(facing.snapToRotY)} `
      + `render=${_pixelProbeFmtAngle(facing.renderYawRad)} step=${renderStep.toFixed(2)}° renderΔeff=${_pixelProbeFmtAngle(facing.renderVsEffectiveDeltaRad)} `
      + `nearest=${nearestClamp} perpSides=${clampSides} locks=${clampLocks} drunkPR=${Number(drunk.pitchDeg || 0).toFixed(2)}°/${Number(drunk.rollDeg || 0).toFixed(2)}° `
      + `composerPYR=${eulerLabel(baseEuler)}→${eulerLabel(composedEuler)} portrait=${portraitLabel} render#=${composer.sequence ?? '-'} `
       + _pixelProbeLegFacingLine(facing.legFacing);
  }

  function _pixelProbeMatSummary(mat) {
    if (!mat) return '(no material)';
    const colorHex = mat.color?.isColor ? `#${mat.color.getHexString()}` : '-';
    return `name="${mat.name || '(unnamed)'}" type=${mat.type} color=${colorHex} map=${mat.map ? (mat.map.name || '(unnamed texture)') : 'none'} transparent=${mat.transparent} opacity=${mat.opacity} `
      + `depthWrite=${mat.depthWrite} depthTest=${mat.depthTest} depthFunc=${mat.depthFunc} alphaTest=${mat.alphaTest ?? 0} `
      + `stencilWrite=${!!mat.stencilWrite} stencilFunc=${mat.stencilFunc ?? '-'} stencilRef=${mat.stencilRef ?? '-'}`;
  }

  // Reads a material's own map texture at the raycast hit's exact UV —
  // the "Raw color under cursor" framebuffer readback above only ever
  // reports whatever's actually FRONTMOST at that screen pixel, which
  // for anything not nearest-hit (a foot mesh behind foliage, say) is
  // some other object entirely, not the one being inspected. Sampling
  // the material's own texture data sidesteps occlusion completely:
  // it's the color this exact mesh would draw here if nothing else
  // were in front of it. Respects the texture's own wrap/repeat/offset
  // and flipY so the sampled texel matches what the GPU would actually
  // read.
  function _pixelProbeTextureSampleAtUv(mat, uv) {
    const tex = mat?.map;
    if (!tex?.image || !uv) return null;
    try {
      const img = tex.image;
      const w = img.width || img.naturalWidth || 0, h = img.height || img.naturalHeight || 0;
      if (!w || !h) return null;
      let u = uv.x * (tex.repeat?.x ?? 1) + (tex.offset?.x ?? 0);
      let v = uv.y * (tex.repeat?.y ?? 1) + (tex.offset?.y ?? 0);
      u = ((u % 1) + 1) % 1;
      v = ((v % 1) + 1) % 1;
      const flipY = tex.flipY !== false; // THREE default: row 0 of the image is v=1
      const px = Math.min(w - 1, Math.max(0, Math.floor(u * w)));
      const py = Math.min(h - 1, Math.max(0, Math.floor((flipY ? 1 - v : v) * h)));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(px, py, 1, 1).data;
      return { rgba: [d[0], d[1], d[2], d[3]], uv: [uv.x, uv.y] };
    } catch (e) { return null; }
  }

  function _pixelProbeTextureMeta(mat) {
    const tex = mat?.map;
    if (!tex?.image) return null;
    const img = tex.image;
    const w = img.width || img.naturalWidth || 0, h = img.height || img.naturalHeight || 0;
    const ud = tex.userData || {};
    return {
      size: `${w || '?'}x${h || '?'}`,
      repeat: `${Number(tex.repeat?.x ?? 1).toFixed(2)}x${Number(tex.repeat?.y ?? 1).toFixed(2)}`,
      flipY: tex.flipY !== false,
      state: ud.hobunjiAuthoredSurfaceState || '-',
      path: ud.hobunjiAuthoredSurfacePath || '-',
      sourceSize: ud.hobunjiAuthoredSurfaceImageSize || '-',
      error: ud.hobunjiAuthoredSurfaceError || null,
    };
  }

  function _pixelProbeTextureNeighborhood(mat, uv) {
    if (!mat?.map?.image || !uv) return null;
    const offsets = [[0, 0], [-0.035, 0], [0.035, 0], [0, -0.035], [0, 0.035], [-0.025, -0.025], [0.025, 0.025]];
    const samples = offsets.map(([du, dv]) => _pixelProbeTextureSampleAtUv(mat, { x: uv.x + du, y: uv.y + dv })).filter(Boolean);
    if (samples.length < 2) return null;
    const colors = samples.map(sample => sample.rgba);
    const mins = [0, 1, 2].map(channel => Math.min(...colors.map(color => color[channel])));
    const maxs = [0, 1, 2].map(channel => Math.max(...colors.map(color => color[channel])));
    const unique = new Set(colors.map(color => color.join(','))).size;
    return { unique, mins, maxs, samples: colors.length };
  }

  function _pixelProbeOwnerInfo(object) {
    return window.HobunjiCharacterRigPixelProbe?.ownerInfo(object, deps);
  }

  function _runtimeVirtualRigTransform(label, transform, parent, source) {
    const position = transform?.position || transform || {};
    const rotation = transform?.rotationDeg || {};
    const scale = transform?.scale || { x: 1, y: 1, z: 1 };
    const localPosition = new THREE.Vector3(Number(position.x) || 0, Number(position.y) || 0, Number(position.z) || 0);
    const localQuaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(
      THREE.MathUtils.degToRad(Number(rotation.x) || 0),
      THREE.MathUtils.degToRad(Number(rotation.y) || 0),
      THREE.MathUtils.degToRad(Number(rotation.z) || 0),
      'YXZ',
    ));
    parent?.updateWorldMatrix?.(true, false);
    const worldPosition = parent?.localToWorld ? parent.localToWorld(localPosition.clone()) : localPosition.clone();
    const parentQuaternion = parent?.getWorldQuaternion
      ? parent.getWorldQuaternion(new THREE.Quaternion())
      : new THREE.Quaternion();
    const worldQuaternion = parentQuaternion.multiply(localQuaternion);
    const parentScale = parent?.getWorldScale
      ? parent.getWorldScale(new THREE.Vector3())
      : new THREE.Vector3(1, 1, 1);
    return {
      label,
      source,
      localPosition: { x: localPosition.x, y: localPosition.y, z: localPosition.z },
      localRotationDeg: { pitch: Number(rotation.x) || 0, yaw: Number(rotation.y) || 0, roll: Number(rotation.z) || 0 },
      localScale: { x: Number(scale.x) || 1, y: Number(scale.y) || 1, z: Number(scale.z) || 1 },
      worldPosition: { x: worldPosition.x, y: worldPosition.y, z: worldPosition.z },
      worldRotationDeg: window.HobunjiTransformDump.eulerYXZFromQuat(worldQuaternion),
      worldScale: { x: parentScale.x * (Number(scale.x) || 1), y: parentScale.y * (Number(scale.y) || 1), z: parentScale.z * (Number(scale.z) || 1) },
    };
  }

  // Direct runtime counterpart to MultiAvatarAnimationAuthor's rigger dump.
  // The game resolves attachment anchors as data rather than scene objects,
  // so their virtual transforms are composed through the live player root
  // here using the same values playerAttachmentAnchor() supplies to gameplay.
  function dumpRuntimeRigTransforms() {
    const dumpApi = window.HobunjiTransformDump;
    if (!dumpApi?.formatNamedTransformReport || !deps?.playerMesh) return null;
    let portrait = null;
    deps.playerMesh.traverse?.(object => {
      if (!portrait && object.name === 'player_avatar') portrait = object;
    });
    const playerData = deps.getPlayerData?.() || {};
    const appearance = playerData.appearance || {};
    const groundY = Number(deps.getPlayerGroundY?.());
    const playerWorld = deps.playerMesh.getWorldPosition(new THREE.Vector3());
    const ground = {
      label: 'ground',
      source: 'activeSurfaceYAtWorld(player)',
      localPosition: { x: 0, y: 0, z: 0 },
      localRotationDeg: { pitch: 0, yaw: 0, roll: 0 },
      localScale: { x: 1, y: 1, z: 1 },
      worldPosition: { x: playerWorld.x, y: Number.isFinite(groundY) ? groundY : playerWorld.y, z: playerWorld.z },
      worldRotationDeg: { pitch: 0, yaw: 0, roll: 0 },
      worldScale: { x: 1, y: 1, z: 1 },
    };
    const anchor = (label, name) => {
      const resolved = deps.playerAttachmentAnchor?.(name);
      return resolved ? _runtimeVirtualRigTransform(label, {
        position: resolved,
        rotationDeg: resolved.rotationDeg,
        scale: { x: 1, y: 1, z: 1 },
      }, deps.playerMesh, `playerAttachmentAnchor('${name}')`) : null;
    };
    const entries = [
      dumpApi.snapshotObject('portrait', portrait, { source: 'player_avatar Object3D' }),
      ground,
      anchor('posterior', 'posterior'),
      anchor('left hand shoulder', 'leftHandShoulder'),
      anchor('right hand shoulder', 'rightHandShoulder'),
      anchor('shoulder perch', 'shoulderPerch'),
    ];
    const report = dumpApi.formatNamedTransformReport(entries, {
      title: 'Runtime rig transforms',
      actor: playerData.name || playerData.displayName || 'player',
      species: appearance.speciesId || appearance.species || '-',
      gender: appearance.gender || '-',
      coordinateSpace: 'player-root local + live world',
    });
    const shoulderLines = _pixelProbeLocalShoulderPet() ? _pixelProbeShoulderPetLines() : [];
    const resultEl = document.getElementById('debugProbeResult');
    const fullReport = [report, ...shoulderLines].join('\n'); // Detailed pet diagnostics belong to the explicit rig dump.
    if (resultEl) resultEl.textContent = fullReport;
    const screenshotEl = document.getElementById('debugProbeScreenshot');
    if (screenshotEl) screenshotEl.style.display = 'none';
    _setDebugView('probe');
    deps.showToast?.('Runtime rig transforms dumped — Copy exports this report.', true);
    return fullReport;
  }

  // bodyColors slots are almost never stored as absolute color — they're
  // a {h,s,v} CSS-filter delta (hue-rotate deg / saturate & brightness
  // multiplier offsets) applied on top of a per-species reference
  // swatch (see _resolveTargetRgbColor/_dyeReferenceHexForSlot in
  // portrait-utils.js — the same resolver the body-color tint pipeline
  // itself uses). Printing the raw delta alone reads as nonsensical
  // (negative "hue"/"saturation") and isn't directly comparable to a
  // texture sample's rgba — resolve it to the actual hex here too.
  function _pixelProbeBodyColorSummary(bodyColors, speciesId) {
    if (!bodyColors) return '(none)';
    const referenceHex = (typeof window._dyeReferenceHexForSlot === 'function') ? window._dyeReferenceHexForSlot('A', speciesId) : '#7dc89a';
    return ['A', 'B', 'C'].filter(slot => bodyColors[slot]).map(slot => {
      const c = bodyColors[slot];
      const raw = c.hex ? c.hex : `hsv-delta(${c.h ?? '?'},${c.s ?? '?'},${c.v ?? '?'})`;
      let resolvedHex = c.hex || null;
      if (!resolvedHex && typeof window._resolveTargetRgbColor === 'function') {
        const rgb = window._resolveTargetRgbColor(c, referenceHex);
        if (Array.isArray(rgb)) resolvedHex = '#' + rgb.slice(0, 3).map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
      }
      return `${slot}=${raw}${resolvedHex ? ` (resolved ${resolvedHex})` : ''}`;
    }).join(' ') || '(none)';
  }

  // Mirrors the furniture-avatar-author tool's own Avatar-mode diagnostics
  // panel (seatDiagnosticSnapshot/updateAvatarModeDiagnostics — "Bones"/
  // "Runtime" readouts), using the exact numbers this run's leg chain
  // actually solved (see procedural-leg-animation.js's applySeatedPose,
  // which stashes them precisely for this). Only meaningful while the
  // probed avatar is actually sitting — the tool's readout is for a
  // seated avatar too — so callers gate this on sitInteraction being
  // active AND the probe having actually hit the player's own avatar,
  // and skip it entirely otherwise rather than printing stale/blank
  // seated data for a standing character.
  function _pixelProbeSeatedLegReadoutLines() {
    const debug = deps.getPlayerLegs()?.getSeatedPoseDebug?.();
    if (!debug) return null;
    const appearance = deps.getPlayerData()?.appearance || {};
    const sitInteraction = deps.getSitInteraction();
    const lines = [];
    const localSeatY = Number(sitInteraction?.seatWorldY) || 0; // Used to distinguish authored floor-relative height in mobile diagnostics.
    const surfaceSeatY = Number(sitInteraction?.seatSurfaceY) || 0; // Used to show the plateau/ramp contribution under the seat.
    const absoluteSeatY = Number(sitInteraction?.seatAbsoluteWorldY) || localSeatY + surfaceSeatY; // Used to verify the camera's world-space target height.
    lines.push('=== Seated Leg Pose Readout (compare field-for-field against the furniture-avatar-author tool: load this furniture key in Avatar mode, add a seated avatar with this species/gender, read its Bones/Runtime diagnostics) ===');
    lines.push(`Species/gender: ${appearance.speciesId || '?'} / ${appearance.gender || '?'}   Furniture: "${sitInteraction?.furnitureKey || '?'}"`);
    lines.push(`Seat anchor: localHeight=${localSeatY.toFixed(5)} surfaceY=${surfaceSeatY.toFixed(5)} absoluteY=${absoluteSeatY.toFixed(5)} tiltDeg{x,z}=(${(sitInteraction?.seatNormalDeg?.x ?? 0)},${(sitInteraction?.seatNormalDeg?.z ?? 0)}) footprintHalfDepth=${(Number(sitInteraction?.seatFootprintHalfDepth) || 0).toFixed(4)}`);
    for (const side of ['left', 'right']) {
      const leg = debug[side];
      if (!leg) { lines.push(`${side}: (not yet solved this frame)`); continue; }
      lines.push(`${side} hip X ${leg.hipX.toFixed(5)} · posterior height ${leg.posteriorHeight.toFixed(5)} · foot contact Y ${leg.footContactY.toFixed(5)} · full leg length ${leg.fullLegLength.toFixed(5)}`);
      lines.push(`  fixed thigh/calf ${leg.thighLength.toFixed(5)} / ${leg.calfLength.toFixed(5)} · thigh surface gap ${leg.thighSurfaceGap.toFixed(5)} · ${leg.calfStraight ? 'calf straight (collinear with thigh)' : 'calf 90° past edge (dropped to floor)'} · knee ${leg.kneeOverSeat ? 'over seat' : 'past edge'} · knee forward offset ${leg.kneeForwardOffset.toFixed(5)} (footprint half-depth ${leg.footprintHalfDepth.toFixed(4)})`);
    }
    return lines;
  }

  function _pixelProbeWaterFootContactLines(activeScene, currentArea, playerMesh) {
    if (!activeScene || !playerMesh) return null;
    const floodState = window.WaterSystem?.debugFloodSnapshot?.()?.[currentArea] || null; // Used to compare simulation baseline with the actually rendered flood plane.
    let floodMesh = null; // Used to measure the visible water sheet in world space instead of assuming its render offset.
    activeScene.traverseVisible?.(object => {
      if (floodMesh || !object?.isMesh) return;
      if (object.userData?.waterSurfaceRole === 'flood') floodMesh = object;
    });
    if (!floodMesh && !floodState?.active) return null;

    const floodBounds = floodMesh ? new THREE.Box3().setFromObject(floodMesh) : null; // Used to read final rendered water Y after parent/world transforms.
    const renderedWaterY = floodBounds && !floodBounds.isEmpty()
      ? (floodBounds.min.y + floodBounds.max.y) * 0.5
      : null;
    const baselineWaterY = Number.isFinite(Number(floodState?.surfaceY)) ? Number(floodState.surfaceY) : null; // Used to expose pre-render flood height beside the visible plane.
    const feetRoot = playerMesh.getObjectByName?.('player_procedural_feet') || null; // Used to limit foot lookup to the player's procedural leg rig.
    const fmt = value => Number.isFinite(value) ? value.toFixed(5) : '-';
    const clamp01 = value => Math.max(0, Math.min(1, value));
    const footSummary = side => {
      const foot = feetRoot?.getObjectByName?.(`${side}_foot`) || null; // Used to measure this side's actual rendered GLB/primitive geometry.
      if (!foot) return `${side}=missing`;
      const bounds = new THREE.Box3().setFromObject(foot); // Used to compare visible sole/top against water in one world coordinate system.
      if (bounds.isEmpty()) return `${side}=empty`;
      const bottomY = bounds.min.y; // Used to report whether the sole is physically below or above the visible water surface.
      const topY = bounds.max.y; // Used with bottomY to report how much rendered foot height intersects water.
      if (!Number.isFinite(renderedWaterY)) return `${side}Y=${fmt(bottomY)}..${fmt(topY)} water=-`;
      const height = Math.max(0, topY - bottomY); // Used to normalize the waterline as a percentage of rendered foot height.
      const waterIntoFoot = renderedWaterY - bottomY; // Positive means the visible water plane is above the sole.
      if (waterIntoFoot <= 0) return `${side}Y=${fmt(bottomY)}..${fmt(topY)} soleAbove=${fmt(-waterIntoFoot)}`;
      if (renderedWaterY >= topY) return `${side}Y=${fmt(bottomY)}..${fmt(topY)} fullyUnderBy=${fmt(renderedWaterY - topY)}`;
      const submergedFraction = height > 1e-6 ? clamp01(waterIntoFoot / height) : 1; // Used to distinguish tiny sole intersection from water reaching high up the foot.
      return `${side}Y=${fmt(bottomY)}..${fmt(topY)} waterInto=${fmt(waterIntoFoot)} (${Math.round(submergedFraction * 100)}% foot height)`;
    };

    return [
      `Water/feet contact: area=${currentArea} flood=${floodState?.active ? 'active' : 'mesh-only'} baselineY=${fmt(baselineWaterY)} renderedY=${fmt(renderedWaterY)} mesh=${floodMesh?.name || '-'}`,
      `  ${footSummary('left')} | ${footSummary('right')}`,
    ];
  }

  // The same compositor now owns shoulder-pet pose ordering, temporary portrait
  // depth writes and owner front-art weapon stencil. The probe checks its
  // selected preset and actual material state alongside the physical attachment.
  // Shared raycast ownership check for both shoulder pets and ground companions.
  function _pixelProbeIsDescendant(object, ancestor) {
    if (!ancestor) return false;
    let node = object; // Walk the selected 3D object toward the creature's avatar group.
    while (node) { if (node === ancestor) return true; node = node.parent; }
    return false;
  }

  // Mobile tap diagnostics for the real ground companion head rig.
  function _pixelProbeCompanionYawLines(hits) {
    const objects = hits.map(hit => hit.object); // Use the probe's existing raycast, never a new scene scan.
    for (const companion of deps.companionObjects || []) {
      if (companion?.stableRole !== 'companion' || !companion.avatarRef?.group
        || !objects.some(object => _pixelProbeIsDescendant(object, companion.avatarRef.group))) continue;
      const avatar = companion.avatarRef; // Runtime rendered Nelk/animal rather than a species preview.
      const head = avatar.headRig; // Current yaw and pitch state.
      const geometry = avatar.frontPlane?.geometry?.userData || {}; // Existing neck hinge diagnostic.
      const material = avatar.headMaterialResponse?.dump?.(); // Existing paint-independent yaw flag.
      const hinge = geometry.hobunjiAnimalYawFoldPivotX; // Rendered X for baby and adult variants.
      return [
        '', '=== Animal companion head yaw ===',
        `Companion: ${companion.creatureKey || 'unknown'} id=${companion.id || '-'} headRig=${head ? 'active' : 'missing'}`,
        `Head: pitch=${Number(head?.appliedDeg || 0).toFixed(2)}° yaw=${Number(head?.currentYawDeg || 0).toFixed(2)}° target=${Number(head?.targetYawDeg || 0).toFixed(2)}°`,
        `Yaw: mode=${head?.yawMode || 'legacy'} mask=${geometry.hobunjiAnimalYawMask || head?.yawMask || 'unknown'} neckX=${Number.isFinite(hinge) ? (hinge*100).toFixed(1)+'%' : '-'} materialYaw=${material?.maps?.yawUsesMaterialMaps === false ? 'off' : 'unknown'}`,
      ];
    }
    return null;
  }

  function _pixelProbeShoulderPetLines() {
    const liveActivePet = _pixelProbeLocalShoulderPet(); // Inspect the local player's currently attached pet.
    const _petLayeringPet = deps.getPetLayeringPet();
    const _petLayeringActive = deps.getPetLayeringActive();
    const lines = ['', '=== Shoulder-pet diagnostics ==='];
    const compositor = window.HeldObjectRenderOrder?.snapshot?.() || {};
    const petPolicy = compositor.shoulderPetCompositor || {};
    const expectedDepth = !liveActivePet; // Attached pet cards and the owner's portrait share one depth-write-free stack.
    lines.push(`Live active shoulder pet this frame: ${liveActivePet ? `${liveActivePet.creatureKey} (id ${liveActivePet.id})` : '(none)'}`);
    lines.push(`Gameplay attachment state: active=${_petLayeringActive} pet=${_petLayeringPet ? `${_petLayeringPet.creatureKey} (id ${_petLayeringPet.id})` : '(none)'}`);
    lines.push(`Compositor: mode=${petPolicy.mode || '(not available)'} active=${!!petPolicy.active} petFromFront=${petPolicy.frontForeground ? 'ABOVE' : 'behind'} petFromRear=${petPolicy.backForeground ? 'ABOVE' : 'behind'} frontMask=${compositor.frontPortraitMaskedGear ?? '-'}/${compositor.frontPortraitGearCandidates ?? '-'} reason=${compositor.frontPortraitMaskReason || '-'} stencilBits=${compositor.stencilBits ?? '-'}`);
    if (!!liveActivePet !== _petLayeringActive || liveActivePet !== _petLayeringPet || !!liveActivePet !== !!petPolicy.active) {
      lines.push('>>> MISMATCH — gameplay and shared compositor have different active shoulder pets; inspect the game render/attachment frame.');
    }

    const checks = [];
    const frontMaterial = deps.getPlayerAvatarFrontMaterial();
    if (frontMaterial) checks.push(['player front plane', 'depthWrite', expectedDepth, frontMaterial.depthWrite]);
    if (liveActivePet) {
      for (const [label, mesh] of [['active pet front plane', liveActivePet.avatarRef?.frontPlane], ['active pet back plane', liveActivePet.avatarRef?.backPlane]]) {
        if (!mesh?.material) continue;
        checks.push([label, 'depthWrite', false, mesh.material.depthWrite]);
        const expectedOrder = petPolicy.petFrontOrder; // Both pet cards occupy the same stage regardless of which faces the camera.
        if (expectedOrder !== undefined) checks.push([label, 'renderOrder', expectedOrder, mesh.renderOrder]);
      }
    }
    const mismatches = checks.filter(([, , expected, actual]) => expected !== actual);
    if (mismatches.length) mismatches.forEach(([label, prop, expected, actual]) => lines.push(`>>> "${label}" ${prop}=${actual}, expected ${expected} under the paired portrait compositor.`));
    else if (checks.length) lines.push('Player and pet materials match the selected compositor policy.');

    if (liveActivePet) {
      const sizeClass = liveActivePet.genotype?.sizeClass || liveActivePet.def?.defaultSizeClass || 'medium'; // Used in the mobile report to identify the stable role's authored size class.
      const expectedScaleY = (Number(liveActivePet.visualScaleY) || 1) * (Number(liveActivePet.scaleY) || 1); // Used below to detect a real renderer scale overwrite rather than apparent foreshortening.
      const expectedScaleZ = Number(liveActivePet.visualScaleX) || 1; // Used below because animal billboard width is carried on group Z.
      const actualScale = liveActivePet.avatarRef.group.scale; // Used below to compare the live Three.js transform with the genotype-derived scale.
      const curiosity = liveActivePet.shoulderCuriosity; // Used below to report the sustained shoulder pose, remaining hold, and unbiased pose chance.
      lines.push(`Size class: ${sizeClass}   expected group scale=(1.0000, ${expectedScaleY.toFixed(4)}, ${expectedScaleZ.toFixed(4)})   actual=(${actualScale.x.toFixed(4)}, ${actualScale.y.toFixed(4)}, ${actualScale.z.toFixed(4)})`);
      lines.push(`Shoulder pose: ${curiosity?.phase || 'not-started'} hold=${Math.max(0, Number(curiosity?.timer) || 0).toFixed(1)}s inwardChance=${Math.round((Number(curiosity?.inwardChance) || 0) * 100)}% bodyLean=${Number(curiosity?.currentLeanDeg || 0).toFixed(2)}° headPitch=${Number(curiosity?.currentPitchDeg || 0).toFixed(2)}° headYaw=${Number(curiosity?.currentYawDeg || 0).toFixed(2)}°`);
      const headRig = liveActivePet.avatarRef.headRig; // Mobile Pixel Probe identifies the live head yaw solver without devtools.
      if (headRig) {
        const hinge = liveActivePet.avatarRef.frontPlane?.geometry?.userData?.hobunjiAnimalYawFoldPivotX; // Current vertical neck hinge, including baby head warp.
        const response = liveActivePet.avatarRef.headMaterialResponse?.dump?.(); // Shared material diagnostic exposes whether yaw is independent of paint.
        lines.push(`Head yaw rig: ${headRig.yawMode || 'legacy'} mask=${headRig.yawMask || 'legacy'} hinge=${Number.isFinite(hinge) ? (hinge * 100).toFixed(1) + '% from sprite left' : '-'} materialYaw=${response?.maps?.yawUsesMaterialMaps === false ? 'off' : 'unknown'}`);
      }
      const layerDecision = liveActivePet.avatarRef.group.userData?.hobunjiShoulderPetLayering;
      if (layerDecision) lines.push(`Shoulder occlusion: ${layerDecision.depthMode || 'ordinary-depth'} pairedOnly=${!!layerDecision.pairedOnly} xray=${layerDecision.xrayEnabled === true ? 'ON' : 'off'} frontForeground=${!!layerDecision.frontForeground} backForeground=${!!layerDecision.backForeground}`);
      if (Math.abs(actualScale.x - 1) > 0.001 || Math.abs(actualScale.y - expectedScaleY) > 0.001 || Math.abs(actualScale.z - expectedScaleZ) > 0.001) {
        lines.push('>>> MISMATCH — the live shoulder-pet group scale no longer matches its genotype-derived scale.');
      }
      const planeDeadzone = liveActivePet.avatarRef.group.userData?.hobunjiShoulderPlaneDeadzone;
      lines.push(`Shoulder plane deadzone: ${planeDeadzone?.bypassed ? 'BYPASSED' : 'active'} mode=${planeDeadzone?.mode || window.PerpRotation?.CREATURE_PLANE_ROT_MODE || '-'} reason=${planeDeadzone?.reason || '-'}`);
      const billboardYaw = Number.isFinite(liveActivePet.pngRot) ? liveActivePet.pngRot : liveActivePet.groupRot; // Used below to verify final bodyYaw did not leak into the flat pet planes.
      const groupYaw = liveActivePet.avatarRef.group.rotation.y; // Used below to reconstruct each plane's final world yaw from its local transform.
      const frontWorldYaw = groupYaw + (liveActivePet.avatarRef.frontPlane?.rotation.y || 0); // Used below to compare the front card against the billboard yaw selected by updateCreatureMesh.
      const backWorldYaw = groupYaw + (liveActivePet.avatarRef.backPlane?.rotation.y || 0); // Used below to compare the mirrored back card against the same billboard yaw.
      const wrapAngle = radians => Math.atan2(Math.sin(radians), Math.cos(radians));
      const frontYawError = Number.isFinite(billboardYaw) ? Math.abs(wrapAngle(frontWorldYaw - (billboardYaw + Math.PI / 2))) : NaN; // Used below to expose bodyYaw leakage on mobile.
      const backYawError = Number.isFinite(billboardYaw) ? Math.abs(wrapAngle(backWorldYaw - (billboardYaw - Math.PI / 2))) : NaN; // Used below to expose the mirrored plane's equivalent leakage.
      lines.push(`Billboard yaw: selected=${Number.isFinite(billboardYaw) ? (billboardYaw * 180 / Math.PI).toFixed(2) + '°' : '-'} group=${(groupYaw * 180 / Math.PI).toFixed(2)}° frontWorld=${(frontWorldYaw * 180 / Math.PI).toFixed(2)}° backWorld=${(backWorldYaw * 180 / Math.PI).toFixed(2)}° error=${Number.isFinite(frontYawError) ? Math.max(frontYawError, backYawError).toFixed(4) : '-'} rad`);
      if (Number.isFinite(frontYawError) && Math.max(frontYawError, backYawError) > 0.001) {
        lines.push('>>> MISMATCH — final player body yaw leaked into the shoulder-pet billboard planes, so their projected width can change without any scale change.');
      }
      // Compare the two actual rendered cards, not only their shared parent.
      // This catches child-scale, geometry-size, skinning, and coplanar-depth
      // problems that can all look like one side suddenly became huge.
      const planeDetails = [];
      for (const [label, plane] of [['front', liveActivePet.avatarRef?.frontPlane], ['back', liveActivePet.avatarRef?.backPlane]]) {
        if (!plane) continue;
        plane.updateMatrixWorld?.(true);
        const localScale = plane.scale;
        const worldScale = plane.getWorldScale ? plane.getWorldScale(new THREE.Vector3()) : null;
        const params = plane.geometry?.parameters || {};
        const bounds = plane.geometry?.boundingBox;
        const size = bounds ? bounds.getSize(new THREE.Vector3()) : null;
        const worldPos = plane.getWorldPosition ? plane.getWorldPosition(new THREE.Vector3()) : plane.position;
        planeDetails.push({ label, plane, localScale, worldScale, params, size, worldPos });
        lines.push('Plane ' + label + ': localScale=(' + [localScale.x, localScale.y, localScale.z].map(v => v.toFixed(4)).join(',') + ') worldScale=(' + (worldScale ? [worldScale.x, worldScale.y, worldScale.z].map(v => v.toFixed(4)).join(',') : '-') + ') geometry=' + (Number.isFinite(params.width) ? params.width.toFixed(4) : '-') + '×' + (Number.isFinite(params.height) ? params.height.toFixed(4) : '-') + ' bounds=' + (size ? [size.x, size.y, size.z].map(v => v.toFixed(4)).join('×') : '-') + ' worldPos=(' + [worldPos.x, worldPos.y, worldPos.z].map(v => v.toFixed(4)).join(',') + ')');
      }
      if (planeDetails.length === 2) {
        const [frontInfo, backInfo] = planeDetails;
        const scaleDelta = Math.max(Math.abs(frontInfo.localScale.x - backInfo.localScale.x), Math.abs(frontInfo.localScale.y - backInfo.localScale.y), Math.abs(frontInfo.localScale.z - backInfo.localScale.z));
        const geometryWidthDelta = Math.abs((frontInfo.params.width || frontInfo.size?.x || 0) - (backInfo.params.width || backInfo.size?.x || 0));
        const geometryHeightDelta = Math.abs((frontInfo.params.height || frontInfo.size?.y || 0) - (backInfo.params.height || backInfo.size?.y || 0));
        const separation = frontInfo.worldPos.distanceTo(backInfo.worldPos);
        lines.push('Plane comparison: localScaleΔ=' + scaleDelta.toFixed(6) + ' geometryΔ=' + geometryWidthDelta.toFixed(6) + '×' + geometryHeightDelta.toFixed(6) + ' worldSeparation=' + separation.toFixed(6));
        if (scaleDelta > 0.001 || geometryWidthDelta > 0.001 || geometryHeightDelta > 0.001) lines.push('>>> MISMATCH — the two rendered shoulder-pet planes do not have identical authored dimensions.');
        if (separation < 0.0001) lines.push('>>> WARNING — the two rendered shoulder-pet planes are effectively coplanar; camera-angle flicker can alternate their pixels and mimic a scale jump.');
      }
      const perch = deps.playerAttachmentAnchor('shoulderPerch');
      const grip = deps.creatureAttachmentAnchor(liveActivePet.creatureKey, 'shoulderGrip', liveActivePet.genotype);
      if (perch && grip) {
        const attachmentDebug = liveActivePet.avatarRef.group.userData?.hobunjiShoulderPetAttachment; // Final face-relative transform recorded by updateShoulderPetMeshPin for mobile diagnosis.
        const expected = attachmentDebug?.expectedWorldPosition; // Avoids comparing the new quaternion alignment against the obsolete yaw-only probe formula.
        const expectedX = Number(expected?.[0]), expectedY = Number(expected?.[1]), expectedZ = Number(expected?.[2]);
        const actual = liveActivePet.avatarRef.group.getWorldPosition(new THREE.Vector3()); // Compares world-to-world even if an area scene later gains its own transform.
        const drift = Number.isFinite(expectedX) && Number.isFinite(expectedY) && Number.isFinite(expectedZ)
          ? Math.hypot(actual.x - expectedX, actual.y - expectedY, actual.z - expectedZ)
          : NaN; // Only reports positional drift once the final pin has produced a complete transform snapshot.
        lines.push(`Pet shoulder grip: ${attachmentDebug?.gripSource || grip.source || 'authored-shoulder-grip'}; native-grip height=${Number(grip.y).toFixed(5)}u (foot socket to live player perch).`);
        lines.push(`Attachment rotation source: ${attachmentDebug?.rotationSource || '(awaiting final pin)'} — authored shoulderPerch rotation is relative to the live face.`);
        lines.push(`Shoulder local facing transform: facing=${attachmentDebug?.facingTowardPlayerCenter ? 'inward' : 'outward'} xrayForeground=${petPolicy.active ? (petPolicy.frontForeground ? 'front' : petPolicy.backForeground ? 'back' : 'none') : 'unavailable'} localYTurn=${Number(attachmentDebug?.shoulderFacingTurnDeg) || 0}° localXLean=${Number(attachmentDebug?.shoulderLeanDeg) || 0}° spriteMirrored=${attachmentDebug?.spriteMirrored === true}`);
        const renderPin = attachmentDebug?.renderPin; // Report the actual composed heading and grip before rollback.
        if (renderPin) lines.push(`Rendered shoulder pin: ${renderPin.source}; before=${renderPin.beforeError.toFixed(6)}u after=${renderPin.afterError.toFixed(6)}u corrected=${renderPin.corrected}; follow=${renderPin.finalFollowSource || '-'} heading=${renderPin.finalFollowYawDeg.toFixed(2)}°; PERCH=(${renderPin.perch.map(v => v.toFixed(5)).join(', ')}) GRIP=(${renderPin.grip.map(v => v.toFixed(5)).join(', ')})`);
        const perchWorld = attachmentDebug?.authoredPerchWorldPosition;
        const gripWorld = attachmentDebug?.alignedGripWorldPosition;
        const perchWorldValid = Array.isArray(perchWorld) && perchWorld.length >= 3 && perchWorld.slice(0, 3).every(Number.isFinite);
        const gripWorldValid = Array.isArray(gripWorld) && gripWorld.length >= 3 && gripWorld.slice(0, 3).every(Number.isFinite);
        if (perchWorldValid && gripWorldValid) {
          const pointError = Number.isFinite(Number(attachmentDebug?.gripPerchError))
            ? Number(attachmentDebug.gripPerchError)
            : Math.hypot(perchWorld[0] - gripWorld[0], perchWorld[1] - gripWorld[1], perchWorld[2] - gripWorld[2]);
          lines.push(`Attachment points world: PERCH=(${perchWorld.slice(0, 3).map(value => Number(value).toFixed(5)).join(', ')}) GRIP=(${gripWorld.slice(0, 3).map(value => Number(value).toFixed(5)).join(', ')}) error=${pointError.toFixed(6)}u`);
          const sourceAttachment = window.__hitboxDebug?.shoulderPetAttachment;
          if (sourceAttachment?.sourceWorld) {
            const source = sourceAttachment.sourceWorld;
            const sourcePixel = sourceAttachment.sourcePixel;
            const renderedPixel = sourceAttachment.renderedPixel;
            const sourceAgeMs = Number.isFinite(Number(sourceAttachment.sourceCapturedAt))
              ? Math.max(0, performance.now() - Number(sourceAttachment.sourceCapturedAt))
              : null;
            lines.push(`Rendered source pixel world: SOURCE=(${[source.x, source.y, source.z].map(value => Number(value).toFixed(5)).join(', ')}) source→perch=${Number(sourceAttachment.sourcePerchError || 0).toFixed(6)}u sourcePixel=(${Number(sourcePixel?.x).toFixed(2)}, ${Number(sourcePixel?.y).toFixed(2)}) renderedPixel=(${Number(renderedPixel?.x).toFixed(2)}, ${Number(renderedPixel?.y).toFixed(2)}) cell=${sourceAttachment.sourceCell?.column ?? '-'},${sourceAttachment.sourceCell?.row ?? '-'} tri=${sourceAttachment.sourceTriangle ?? '-'} capture=${sourceAttachment.sourceCaptureMode || '-'}${sourceAgeMs == null ? '' : ` age=${sourceAgeMs.toFixed(1)}ms`}`);
          } else {
            lines.push('Rendered source pixel world: awaiting one visible SkinnedMesh draw');
          }
        } else {
          lines.push('Attachment points world: awaiting final perch/grip solve');
        }
        const perchLocal = [Number(perch.x) || 0, Number(perch.y) || 0, Number(perch.z) || 0];
        const perchPixel = perch.sourcePixel;
        lines.push(`Authored shoulderPerch local: (${perchLocal.map(value => value.toFixed(5)).join(', ')})${perchPixel ? ` sourcePixel=(${Number(perchPixel.x).toFixed(2)}, ${Number(perchPixel.y).toFixed(2)})` : ''}`);
        if (Number.isFinite(drift)) {
          lines.push(`Rig-anchor expected position: (${expectedX.toFixed(4)}, ${expectedY.toFixed(4)}, ${expectedZ.toFixed(4)})   actual mesh position: (${actual.x.toFixed(4)}, ${actual.y.toFixed(4)}, ${actual.z.toFixed(4)})   drift=${drift.toFixed(4)}`);
          if (drift > 0.01) lines.push(`>>> MISMATCH — the pet's mesh isn't where the final face-relative rig-anchor transform says it should be (drift ${drift.toFixed(4)} world units).`);
        }
        if (attachmentDebug?.recentChange) lines.push(`Most recent shoulder-pet change: ${attachmentDebug.recentChange}`);
      } else {
        lines.push(`Rig anchors unavailable for this species/creature pairing (perch=${!!perch} grip=${!!grip}) — falls back to the flat CHAR_SHOULDER_PERCENT_FALLBACK/PET_GRIP_PERCENT_FALLBACK offset instead of authored rig data.`);
      }
    }
    return lines;
  }

  // Makes a broken/erroring per-frame subscriber (or a duplicate/missing
  // browser RAF, or a frame driver that stopped being invoked) visible in
  // a copyable mobile report instead of requiring desktop console access
  // (see docs/architecture/runtime-frame-scheduler.md's ownership audit —
  // record.lastError is captured there specifically for this). Unlike the
  // hit-specific diagnostics below, this is general engine health, so it
  // reports every probe click rather than being gated on what was hit.
  function _pixelProbeSchedulerLines() {
    const debug = window.RuntimeFrameScheduler?.getDebug?.();
    if (!debug) return null;
    const entries = debug.entries || [];
    const lines = [`Frame scheduler: registered=${debug.registered} enabled=${debug.enabled} scheduled=${debug.scheduled ? 1 : 0} frameDriver=${debug.hasFrameDriver ? 'attached' : 'MISSING'}${debug.frameDriverErrorCount ? ` driverErrors=${debug.frameDriverErrorCount} lastDriverError=${String(debug.frameDriverLastError || '').split('\n')[0]}` : ''}`];
    if (debug.frameDriverLastError) lines.push(`Gameplay error trace: ${String(debug.frameDriverLastError).split('\n').slice(0, 6).join(' | ')}`);
    const portraitLife = window.WorldPortraitLife?.snapshot?.(); // On-demand mobile report verifies the nearby expression radius, live uploads and stale async guards.
    if (portraitLife) {
      lines.push(`World breathing: player + NPCs within ${portraitLife.config.farTiles} tiles (full speed to ${portraitLife.config.nearTiles}); NPC composites=${portraitLife.npcRefreshes} uploads=${portraitLife.npcUploads} stale skips=${portraitLife.npcStaleSkips} distance skips=${portraitLife.npcDistanceSkips} busy skips=${portraitLife.npcBudgetSkips} queued=${portraitLife.npcQueueLength} pending=${portraitLife.npcLifePending ? 1 : 0}`);
      lines.push('Latest breathing change: nearby NPC expression sprites update their own live portrait plane; farther NPCs use a slower cadence, and only one NPC composite runs at once.');
    }
    for (const walker of window._npcWalkers || []) {
      if (walker._npcUpdateError) lines.push(`NPC update error (${walker.rec?.id || 'npc'}): ${walker._npcUpdateError.stack.split('\n').slice(0, 6).join(' | ')}`);
    }
    const tables = window.FurnitureTableSystem?.snapshot?.(); // On-demand, so table diagnostics never add per-frame serialization.
    if (tables) lines.push(`Furniture tables: ${JSON.stringify(tables)}`);
    const rugPlacement = window.__hobunjiFurnitureDebug?.furniturePlacementSnapshot?.(); // Mobile Pixel Probe exposes every current rug's size, stack level and pending move corner.
    if (rugPlacement?.rugs?.length || rugPlacement?.rugFirstCorner) lines.push(`Rug placement: ${JSON.stringify({ firstCorner: rugPlacement.rugFirstCorner, movedId: rugPlacement.moveId, rugs: rugPlacement.rugs })}`);
    if (window.CalendarSystem?.isTimePassageActive?.()) lines.push(`Time passage: ${JSON.stringify(window.CalendarSystem.timeDebugSnapshot?.())}`); // Report the authoritative player Sleep/Wait state.
    const npcBedPoses = window.BedLiePose?.npcDebug?.(window._npcWalkers || []) || []; // Real NPC mattress height, full-body blend and x-ray are inspectable on mobile.
    if (npcBedPoses.length) lines.push(`NPC bed poses: ${JSON.stringify(npcBedPoses)}`);
    const npcYawns = window.NpcYawnRest?.debugSnapshot?.(); // Copyable yawns, voice fallback and daily Koma status for mobile.
    if (npcYawns) lines.push(`NPC yawns: ${JSON.stringify(npcYawns)}`);
    const pairedDance = window.FestivalWheelDanceRuntime?.diagnostics?.(); // On-demand mobile report includes the latest repair, rig failures, camera mode and garment depth.
    if (pairedDance) lines.push(`Paired dance: ${JSON.stringify(pairedDance)}`);
    const spouseKiss = window.SpouseKissMotion?.diagnostics?.(); // Mobile-visible contact, reach, cancellation and height-solver readout.
    if (spouseKiss) lines.push(`Spouse kiss: ${JSON.stringify(spouseKiss)}`);
    const belovedHours = window.RomanceSystem?.remainingKissHours?.(); // Confirms in-game time remaining without a dev console.
    if (Number.isFinite(belovedHours)) lines.push(`Beloved buff: ${belovedHours.toFixed(2)} in-game hours remaining`);
    const npcPathing = window.NpcPathfinding?.debugSnapshot?.(); // Search/blocked-move counters help distinguish a stuck sleeper from a scheduling issue.
    if (npcPathing) lines.push(`NPC pathfinding: ${JSON.stringify(npcPathing)}`);
    const creatureCliffs = window.CreatureCliffClimb?.debug; // Includes failed entry searches and skipped retries for mobile reports.
    if (creatureCliffs) lines.push(`Creature cliff navigation: ${JSON.stringify(creatureCliffs)}`);
    const following = window.NpcFollowing?.snapshot?.(); // On-demand diagnostics keep mobile reports useful without adding per-frame serialization.
    if (following) lines.push(`NPC company: ${JSON.stringify(following)}`);
    const music = window.MusicMinigame?.diagnostics?.();
    if (music) lines.push(`NPC music: ${JSON.stringify(music)}`);
    const stoneAudio=window.RuinInteractionAudio?.debugSnapshot?.(); // The Debug tab exposes the latest recorded cue/pitch on mobile without a console.
    if(stoneAudio)lines.push(`Ruin stone/fire audio: ${JSON.stringify(stoneAudio)}`);
    const ruinMusic = window.GameFeel?.debugSnapshot?.(); // Inspect the actual sample/fallback backend from a phone after a Zelda-style cue.
    if (ruinMusic) lines.push(`Ruin Kurraya cues: ${JSON.stringify({
      status: ruinMusic.ruinPluckStatus || 'not-requested', lastSource: ruinMusic.lastRuinNoteSource || null,
      error: ruinMusic.ruinPluckError || ruinMusic.ruinAudioError || null,
      chimes: ruinMusic.chimes || 0, progressNotes: ruinMusic.progressNotes || 0, fanfares: ruinMusic.fanfares || 0,
    })}`);
    const stoneBeatTransport=window.AudioSystem?.stoneBeatDebugSnapshot?.(); // Mobile-readable Web Audio vs native fallback, decoded buffers, queued voices, and decode failures.
    if(stoneBeatTransport) lines.push(`Stonebeat transport: ${JSON.stringify(stoneBeatTransport)}`);
    const cachedFlails=window.HobunjiWeaponSpriteAssemblies?.debugSnapshot?.().filter(entry=>entry.connector); // Only flails matter for detached rope/head ownership; omit ordinary weapons.
    if(cachedFlails?.length) lines.push(`Flail retained roots: ${JSON.stringify(cachedFlails.slice(0,6).map(entry=>({
      itemKey:entry.itemKey,attached:entry.attached,loaded:entry.loaded,cachedPlayerOwned:entry.cachedPlayerOwned,
      detachedForMs:entry.detachedForMs,connector:entry.connector,performance:entry.performance,poseLength:entry.scale?.poseLength ?? 1, // Mobile Debug tab shows the actual sampled connector multiplier (0.6 = 40% shorter).
    })))}`);
    const portraitCpu=window.__portraitPixelCacheDebug?.()?.beardHood; // On-demand CPU-readback counters.
    if(portraitCpu) lines.push(`Beard/hood CPU cache: ${JSON.stringify(portraitCpu)}`);
    const pixelJobs=window.PixelWorkYield?.getDebug?.();
    if(pixelJobs) lines.push(`Pixel asset jobs: ${JSON.stringify(pixelJobs)}`);
    { // States which opt-in/gated performance features were active for this recording, so a report is self-explaining.
      const off=window.OffAreaNpcTick?.getDebug?.();
      if(off?.lazyBatch) { const b=off.lazyBatch; lines.push(`Lazy NPC batches: area=${b.area??'none'} minute=${b.minute??'none'} | batches=${b.batches} decisions=${b.decisions} parked=${b.parked} skipped ticks=${b.skippedTicks} covered placements=${b.coveredPlacements} door arrivals=${b.arrivals} fallbacks=${b.fallbacks}`); }
      if(off) lines.push(`Logical off-map NPC scheduling: ${off.logicalEnabled&&!off.enabled?'ON':'off'} | skipped movement=${off.skippedMovement||0} decisions=${off.decisions||0} logical relocations=${off.relocated||0} fallbacks=${off.fallback||0}`);
      const gated=(window.RuntimeFrameScheduler?.getDebug?.()?.entries||[]).filter(e=>e.everyMs>0||e.skippedCalls>0).map(e=>`${e.id}(every ${e.everyMs||0}ms, skipped ${e.skippedCalls}/${e.callCount+e.skippedCalls})`);
      if(off||gated.length) lines.push(`Opt-in performance features: offAreaNpcTick=${off?(off.enabled?'ON':'off')+` (coarse updates=${off.coarseUpdates}, skipped=${off.skippedUpdates})`:'module missing'} | gated scheduler subscribers=${gated.length?gated.join(', '):'none'} | enable with ?offAreaNpcTick=1 or OffAreaNpcTick.setEnabled(true)`);
    }
    const fishProfiles=window.FishCatalog?.getPixelDebug?.();
    if(fishProfiles) lines.push(`Fish pixel profiles (local): ${JSON.stringify(fishProfiles)}`);
    const lodCpu=window.GeometryAutoLOD?.snapshot?.();
    if(lodCpu) lines.push(`Geometry AutoLOD CPU: ${JSON.stringify({visits:lodCpu.candidateVisits,hiddenSkips:lodCpu.hiddenAncestorSkips,geometryChecks:lodCpu.renderGeometryChecks})}`);
    const keyHudCpu=window.__keyHudWriteDebug?.();
    if(keyHudCpu) lines.push(`Key HUD writes: ${JSON.stringify(keyHudCpu)}`);
    const erroring = entries.filter(entry => entry.errorCount > 0);
    if (erroring.length) {
      lines.push(`>>> Frame scheduler subscriber errors: ${erroring.map(entry => `${entry.id}(${entry.owner}) x${entry.errorCount}: ${String(entry.lastError || '').split('\n')[0]}`).join(' | ')}`);
    }
    if (debug.profilingEnabled) {
      const phases = { input: 0, 'pre-game': 0, 'pre-render': 0, 'post-game': 0 };
      const profiled = [];
      for (const entry of entries) {
        const avg = Number(entry.averageDurationMs);
        if (!entry.enabled || !Number.isFinite(avg)) continue;
        if (Object.prototype.hasOwnProperty.call(phases, entry.phase)) phases[entry.phase] += avg;
        profiled.push({ id: entry.id, phase: entry.phase, avg, last: Number(entry.lastDurationMs) || 0 });
      }
      const outside = phases.input + phases['pre-game'] + phases['post-game'];
      lines.push(`Frame scheduler profiled avg: outside-gameLoop=${outside.toFixed(2)}ms | input=${phases.input.toFixed(2)} pre-game=${phases['pre-game'].toFixed(2)} pre-render*=${phases['pre-render'].toFixed(2)} post-game=${phases['post-game'].toFixed(2)}ms (*inside gameLoop)`);
      const top = profiled.sort((a, b) => b.avg - a.avg).filter(entry => entry.avg >= 0.1).slice(0, 8);
      if (top.length) lines.push(`Frame scheduler top: ${top.map(entry => `${entry.id}[${entry.phase}]=${entry.avg.toFixed(2)}ms(avg)/${entry.last.toFixed(2)}ms(last)`).join(' | ')}`);
    }
    return lines;
  }

  // Animal sleep used to hide expensive hierarchy scans inside every
  // WebGLRenderer.render() call. Keep its replacement cadence/cost visible in
  // the same copyable mobile report as the scheduler that now owns it.
  function _pixelProbeRenderScene(renderer, scene, camera) {
    let sleepRenderScope = false;
    try {
      sleepRenderScope = window.AnimalSleepPresentation?.beginExternalRenderScope?.('pixel-probe') === true; // Probe rerenders the live world outside gameLoop; opt in explicitly instead of relying on a global renderer hook.
      return renderer.render(scene, camera);
    } finally {
      if (sleepRenderScope) window.AnimalSleepPresentation?.endExternalRenderScope?.();
    }
  }

  function _pixelProbeAnimalSleepLines() {
    const debug = window.AnimalSleepPresentation?.getDebug?.();
    if (!debug) return null;
    const prepared = Number(debug.preparedFrames) || 0;
    const restored = Number(debug.restoredFrames) || 0;
    const activeTemporaryTransforms = Number(debug.activeTemporaryTransforms) || 0;
    const lines = [`Animal sleep presentation: scheduler=${debug.schedulerRegistered ? 'attached' : 'MISSING'} cadence=${debug.schedulerCadence || '-'} frames=${prepared}/${restored} lastFrame=${debug.lastPreparedFrameId || 0}/${debug.lastRestoredFrameId || 0} boundsLast=${Number(debug.lastPreparedBoundsScans) || 0} boundsTotal=${Number(debug.boundsScans) || 0} activeTemp=${activeTemporaryTransforms} static=${Number(debug.staticSleepers) || 0} cachedFrames=${Number(debug.cachedSleepFrames) || 0}`];
    if (!debug.schedulerRegistered || prepared !== restored || activeTemporaryTransforms !== 0) {
      lines.push(`>>> Animal sleep scheduler mismatch: scheduler=${debug.schedulerRegistered ? 'attached' : 'MISSING'} prepared=${prepared} restored=${restored} activeTemp=${activeTemporaryTransforms} lastContext=${debug.lastContext || 'none'}`);
    }
    return lines;
  }

  // A scheduled NPC behaving visibly wrong — wandering somewhere they
  // shouldn't, or standing still without ever picking up their instrument
  // — is a state-machine question, not a rendering one, but it's exactly
  // the kind of "something is obviously off, why" report this tool exists
  // to answer for pixels. Two real bugs have lived in this exact system
  // (see js/npc-scheduling.js's own header comment): a positionRedirect
  // silently dropping a station's toolKey/label metadata, and toolKey
  // stations failing to opt out of station-wander, both invisible from a
  // screenshot alone but immediate from the walker's own live state and
  // resolved schedule target. Gated the same way seated-leg/shoulder-pet
  // diagnostics are — only when the probe actually landed on an NPC's own
  // avatar — so an unrelated click doesn't pad the report.
  function _pixelProbeNpcSchedulingLines(hits) {
    const owner = hits.map(h => _pixelProbeOwnerInfo(h.object)).find(o => o?.kind === 'npc' && o.walker);
    if (!owner) return null;
    const walker = owner.walker;
    const target = walker.currentScheduleTarget;
    const lines = ['', '=== NPC scheduling diagnostics ==='];
    if(target?.weekendClique) lines.push(`Weekend clique: ${target.weekendClique} venue=${target.weekendVenue} day=${target.weekendDay} afternoon block=${target.weekendSlot+1} floorSeat=${!!target.floorSeat} table=${target.tableId||'-'}`);
    if(walker.rec?.personality) lines.push(`Personality: sociability=${walker.rec.personality.sociability??'-'} shyness=${walker.rec.personality.shyness??'-'} inhibition=${walker.rec.personality.inhibition??'-'}`);
    lines.push(`NPC: ${walker.rec?.name || walker.rec?.id || '?'} (id ${walker.rec?.id || '?'})   area=${walker.area}   walker.state=${walker.state}`);
    if (target) {
      lines.push(`Schedule target: "${target.label || target.stationId || '(unlabeled)'}" area=${target.area} c=${target.c} r=${target.r} pose=${target.pose || '-'} toolKey=${target.toolKey || '(none)'}`);
      lines.push(`Wander config: mode=${target.wanderMode || '-'} radiusTiles=${target.wanderRadiusTiles ?? 0} shapeTiles=${target.wanderShapeTiles?.length ?? 0}`);
      if (Number.isFinite(target.c) && Number.isFinite(target.r)) {
        const dist = Math.hypot(walker.root.position.x - (target.c + 0.5), walker.root.position.z - (target.r + 0.5));
        lines.push(`Distance to target center: ${dist.toFixed(3)} tiles`);
      }
    } else {
      lines.push('Schedule target: (none resolved this tick — see console for [schedule] warnings)');
    }
    lines.push(`Currently equipped station tool: ${walker.stationToolKey || '(none)'}`);
    const ambientFacing = window.AmbientDialogue?.getDebug?.()?.lastFacing; // Most recent ambient facing decision makes head-only greeting behavior inspectable without desktop devtools.
    if (ambientFacing?.speakerId === String(walker.rec?.id || '')) {
      lines.push(`Ambient greeting facing: mode=${ambientFacing.mode || '-'} seated=${ambientFacing.seated ? 'yes' : 'no'} requestedYaw=${Number(ambientFacing.requestedYawDeg || 0).toFixed(1)}° renderedYaw=${Number(ambientFacing.renderedYawDeg || 0).toFixed(1)}° max=${Number(ambientFacing.maxYawDeg || 0).toFixed(1)}° bodyYaw=${Number(ambientFacing.bodyYawDeg || 0).toFixed(1)}°`);
    }
    const onDuty = target?.label ? !!window.NpcScheduling?.isNpcOnDutyAtStation?.(walker, target.label) : null;
    if (onDuty != null) lines.push(`isNpcOnDutyAtStation(this NPC, "${target.label}"): ${onDuty ? 'YES' : 'no'}`);
    if (target?.toolKey && walker.state === 'station-wander') {
      lines.push(`>>> MISMATCH — this station has a toolKey ("${target.toolKey}") but the walker is in 'station-wander' state. toolKey stations should opt out of wandering entirely — worth a closer look.`);
    } else if (target?.toolKey && !walker.stationToolKey && walker.state === 'idle') {
      lines.push(`>>> MISMATCH — walker is idle at a toolKey station ("${target.toolKey}") but hasn't equipped it (stationToolKey is empty).`);
    }
    // NPC Agenda + Activity Planner diagnostics (design doc §49) — what the
    // planner actually decided and why, straight from its own bookkeeping
    // rather than re-derived here, so this can never disagree with the
    // walker's real currentScheduleTarget.
    const snap = window.NpcActivityPlanner?.debugSnapshot?.(walker.rec?.id);
    if (snap) {
      lines.push('', '=== Agenda / Activity Planner ===');
      lines.push(`Agenda: ${snap.hasAgenda ? 'authored agenda[]' : 'legacy scheduleHooks (compatibility bridge)'}`);
      lines.push(`Current activity: "${snap.currentActivity}"   source=${snap.source}   status=${snap.status}`);
      if (snap.failureReason) lines.push(`Last failure/reason: ${snap.failureReason}`);
      lines.push(`Intended beat: ${snap.intendedBeatId || '(none eligible right now)'}${snap.intendedActivityLabel ? ` — "${snap.intendedActivityLabel}"` : ''}`);
      if (snap.intendedWindow) lines.push(`Intended window: ${window.NpcAgenda.minutesToClock(snap.intendedWindow.startMin)}–${window.NpcAgenda.minutesToClock(snap.intendedWindow.endMin)}`);
      lines.push(`Suspended activity: ${snap.suspendedBeatId || 'none'}`);
      if (snap.opportunityScores?.length) lines.push(`Nearby opportunities: ${snap.opportunityScores.map(o => `${o.key}=${o.score}`).join('  ')}`);
      if (snap.recentStationIds?.length) lines.push(`Recently visited: ${snap.recentStationIds.join(', ')}`);
      lines.push(`Last replan: ${Number.isFinite(snap.lastReplanAtMin) ? window.NpcAgenda.minutesToClock(snap.lastReplanAtMin) : '-'}   daily seed: ${snap.dailySeed.toFixed(4)}`);
    }
    return lines;
  }

  function _setDebugView(view) {
    const logBtn = document.getElementById('debugViewLogBtn'), probeBtn = document.getElementById('debugViewProbeBtn');
    const logEl = document.getElementById('debugLog'), probeEl = document.getElementById('debugProbeView');
    const filterTabs = document.getElementById('debugFilterTabs');
    if (!logBtn || !probeBtn || !logEl || !probeEl) return;
    const isLog = view === 'log';
    const style = (btn, active) => {
      btn.classList.toggle('active', active);
      btn.style.background = active ? 'rgba(106,167,255,.22)' : 'rgba(255,255,255,.08)';
      btn.style.borderColor = active ? 'rgba(106,167,255,.5)' : 'rgba(255,255,255,.2)';
      btn.style.color = active ? '#6aa7ff' : '#d1d5db';
    };
    style(logBtn, isLog); style(probeBtn, !isLog);
    logEl.style.display = isLog ? '' : 'none';
    probeEl.style.display = isLog ? 'none' : '';
    if (filterTabs) filterTabs.style.display = isLog ? '' : 'none';
  }

  // Keep the existing hint controls alive across recordings and reports.
  function setProbeHint(text, controls = true) {
    const hint = document.getElementById('pixelProbeHint');
    if (!hint) return;
    const label = hint.querySelector('span');
    if (label) label.textContent = text;
    const action = document.getElementById('pixelProbeRecordBtn');
    if (action) {
      action.textContent = _pixelProbeRecording ? 'Finish recording' : 'Free controls';
      action.style.display = controls ? '' : 'none';
    }
    const cancel = document.getElementById('pixelProbeCancelBtn');
    if (cancel) cancel.style.display = controls ? '' : 'none';
    hint.style.display = 'flex';
    const menuButton = document.getElementById('debugProbeRecordBtn');
    if (menuButton) menuButton.textContent = _pixelProbeRecording ? '⏱ Finish recording' : '⏱ Record performance';
  }

  function toggleFreeRecording() {
    if (_pixelProbeRecording) {
      _pixelProbeRecording = false;
      deps.closeMenu(); // Also supports finishing through the Debug menu if reopened.
      void _pixelProbeHandler(null).catch(() => {}); // Explicit finish samples the center of the canvas, not the HUD button.
      return;
    }
    if (!deps || _pixelProbeReading) return;
    deps.renderer.domElement.removeEventListener('pointerdown', _pixelProbeHandler, { capture: true });
    _pixelProbeArmed = false; // The normal gameplay pointer guard must no longer suppress camera drags or combat.
    _pixelProbeRecording = true;
    deps.closeMenu();
    _pixelProbePreviousRenderCapture = window.WorldRenderPipeline?.lastCapture?.() || null;
    window.WorldRenderPipeline?.captureFrame?.();
    window.ProbePerformanceCapture?.start?.(deps.getCurrentArea()); // Fresh full capture window after the mode switch.
    setProbeHint('Recording performance: play normally for 15 seconds, then Finish recording.');
  }

  function disarmPixelProbe() {
    _pixelProbeArmed = false;
    _pixelProbeRecording = false;
    _pixelProbePreviousRenderCapture = null;
    window.ProbePerformanceCapture?.cancel?.();
    const menuButton = document.getElementById('debugProbeRecordBtn');
    if (menuButton) menuButton.textContent = '⏱ Record performance';
    const hint = document.getElementById('pixelProbeHint');
    if (hint) hint.style.display = 'none';
    deps.renderer.domElement.removeEventListener('pointerdown', _pixelProbeHandler, { capture: true });
  }

  function armPixelProbe() {
    if (_pixelProbeReading) return;
    if (_pixelProbeArmed || _pixelProbeRecording) { disarmPixelProbe(); return; }
    _pixelProbeArmed = true;
    _pixelProbePreviousRenderCapture = window.WorldRenderPipeline?.lastCapture?.() || null;
    window.WorldRenderPipeline?.captureFrame?.(); // One draw-state census; separate from the timing window.
    deps.closeMenu();
    if (window.PerfProfiler) window.ProbePerformanceCapture?.start?.(deps.getCurrentArea());
    setProbeHint('Pixel Probe: tap a world pixel, or select Free controls to record normal gameplay.');
    deps.renderer.domElement.addEventListener('pointerdown', _pixelProbeHandler, { capture: true, once: true });
  }

  // A throwing optional diagnostic used to leave the hint on "Reading pixel..." forever with no clue why; surface the error instead.
  async function _pixelProbeHandler(ev) {
    if (_pixelProbeReading) return;
    _pixelProbeReading = true;
    try { return await _pixelProbeHandlerInner(ev); }
    catch (error) {
      console.error('[PixelProbe] report failed', error);
      const hint = document.getElementById('pixelProbeHint');
      if (hint) {
        setProbeHint('Pixel Probe failed: ' + String(error?.message || error).slice(0, 200) + ' (details in the console)', false);
        const cancel = document.getElementById('pixelProbeCancelBtn');
        if (cancel) cancel.style.display = '';
      }
      throw error;
    } finally { _pixelProbeReading = false; }
  }

  async function _pixelProbeHandlerInner(ev) {
    if (ev) { ev.preventDefault(); ev.stopImmediatePropagation?.(); ev.stopPropagation(); }
    setTimeout(() => { _pixelProbeArmed = false; }, 0); // Keep the armed input guard alive through this event so the parent gameplay pointer handler cannot attack.
    const hint = document.getElementById('pixelProbeHint');
    setProbeHint('🎯 Reading pixel...', false);

    const renderer = deps.renderer, camera = deps.camera, playerMesh = deps.playerMesh;
    const currentArea = deps.getCurrentArea();
    const performanceWindow = window.ProbePerformanceCapture?.finish?.('tap') || null; // Stop before readPixels, raycasts, screenshots, and forced renders.
    const wallAtClick = window.DenseForestWallBatches?.staticMatrixSnapshot?.() || null;
    const latestWorldCapture = window.WorldRenderPipeline?.lastCapture?.(); // Snapshot before probe-only re-renders.
    const worldCaptureAtClick = latestWorldCapture && latestWorldCapture !== _pixelProbePreviousRenderCapture
      && latestWorldCapture.area === currentArea ? latestWorldCapture : null;
    _pixelProbePreviousRenderCapture = null;
    const facingAtClick = _pixelProbeCurrentFacingDebug(); // Preserves the state of the visibly bad frame before probe re-renders run.
    const drunkAtClick = window.HobunjiDrunkWalk?.getDebug?.() || null; // Captures the gait contribution at the clicked frame.
    const composerAtClick = window.PlayerBodyTransformComposer?.getDebug?.() || null; // Captures the last normal render's temporary transform choice.
    const impactAtClick = window.ImpactRagdollPlayback?.getDebug?.() || null; // Makes player/creature impact-bank activity copyable on mobile without console access.

    const canvas = renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    const clientX = ev?.clientX ?? ev?.touches?.[0]?.clientX ?? (rect.left + rect.width / 2);
    const clientY = ev?.clientY ?? ev?.touches?.[0]?.clientY ?? (rect.top + rect.height / 2);
    const cssX = clientX - rect.left, cssY = clientY - rect.top;
    const ndcX = (cssX / rect.width) * 2 - 1;
    const ndcY = -(cssY / rect.height) * 2 + 1;

    // Raw pixel color, read straight off the framebuffer at this exact
    // spot — WebGL readPixels origin is bottom-left, unlike DOM CSS Y.
    const scaleX = canvas.width / rect.width, scaleY = canvas.height / rect.height;
    const fbX = Math.round(cssX * scaleX), fbY = Math.round(canvas.height - cssY * scaleY);
    // fbX/fbY (bottom-left origin) -> Promise of RGBA bytes. Issued right
    // after the render it samples. HobunjiRenderer.readPixels also covers
    // WebGPURenderer, which has no gl.readPixels (js/renderer-backend.js).
    const backend = window.HobunjiRenderer;
    const readFramebufferPixel = (px, py) => {
      if (backend?.readPixels) return backend.readPixels(renderer, px, canvas.height - 1 - py, 1, 1);
      const gl = renderer.getContext(), b = new Uint8Array(4);
      gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, b);
      return Promise.resolve(b);
    };
    // WebGPU cannot read a frame after it is presented: sample the next frame
    // instead, from inside it. The screenshot below comes from that same frame.
    if (renderer.isWebGPURenderer && backend?.afterNextFrame) await backend.afterNextFrame();
    const pxRead = readFramebufferPixel(fbX, fbY).catch(() => null);
    const screenshotSource = backend?.captureCanvas ? backend.captureCanvas(renderer).catch(() => canvas) : Promise.resolve(canvas);
    let pxBuf = await pxRead; // null: readback can fail on some GPUs/contexts — still report the raycast hits below

    // Every mesh along this screen ray, nearest first — not just the winner.
    _pixelProbeRaycaster.setFromCamera({ x: ndcX, y: ndcY }, camera);
    const activeScene = deps.getActiveScene();
    const hits = _pixelProbeRaycaster.intersectObjects(activeScene.children, true);
    const rigDiagnostics = window.HobunjiCharacterRigPixelProbe; // One owner for hit ownership and transform text.
    const rigOwner = rigDiagnostics?.selectOwnedHit(hits, deps)?.owner; // Select before probe-only renders or any asynchronous work.
    const finishDomainReports = window.PixelProbeReports?.begin({
      ray: _pixelProbeRaycaster.ray.clone(),
      hits, area: currentArea, // Identify the tapped floor even if publication follows an area transition.
    }); // Sample collision on this exact click before any probe-only renders.

    // Screenshot of the exact moment of the click/tap, BEFORE any of the
    // isolation checks below mutate visibility — lets a probe that finds
    // "nothing wrong" numerically still be cross-checked against what
    // was actually on screen (e.g. something visibly there that the
    // raycast/material dump doesn't explain). Deliberately does NOT
    // force its own renderer.render() call first — reads back whatever
    // the browser's own normal frame loop actually last drew and
    // displayed (relies on preserveDrawingBuffer:true on the renderer
    // for this to be reliable; see its own comment). A manually-forced
    // extra render here would capture a DIFFERENT render of the "same"
    // frame instead of the one the user actually saw — confirmed live:
    // a real OS/device screenshot showed the bug, this capture (when it
    // forced its own render) consistently did not.
    let screenshotDataUrl = null;
    try {
      const rawDataUrl = (await screenshotSource).toDataURL('image/png');
      // Mark exactly where the click/tap landed — canvas.toDataURL's
      // pixel space is top-left-origin like any normal image (unlike
      // WebGL readPixels' bottom-left fbX/fbY above), so the marker
      // uses the plain CSS->canvas pixel scale, not the flipped coords.
      const markerX = cssX * scaleX, markerY = cssY * scaleY;
      const img = new Image();
      await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = rawDataUrl; });
      const markCanvas = document.createElement('canvas');
      markCanvas.width = img.naturalWidth; markCanvas.height = img.naturalHeight;
      const mctx = markCanvas.getContext('2d');
      mctx.drawImage(img, 0, 0);
      mctx.beginPath();
      mctx.arc(markerX, markerY, 6, 0, Math.PI * 2);
      mctx.fillStyle = 'red';
      mctx.fill();
      mctx.lineWidth = 2;
      mctx.strokeStyle = 'white';
      mctx.stroke();
      screenshotDataUrl = markCanvas.toDataURL('image/png');
    } catch (e) { /* toDataURL/marker drawing can fail on some contexts — numeric probe below still stands */ }

    // Isolate the player's own avatar and each active creature avatar
    // independently, and compare the NORMAL (everything shown) pixel
    // against each isolated candidate. A flattened screenshot alone
    // can't distinguish a legitimate single opaque color from a real
    // 50/50 blend of two layers — they look identical once already
    // composited into one frame — so this settles it directly: if the
    // normal pixel doesn't cleanly match any single isolated layer, the
    // pixel is a genuine blend, live, on this exact device.
    let blendCheck = null;
    if (pxBuf) {
      try {
        const savedVis2 = [];
        activeScene.traverse(o => { if (o.visible !== undefined) savedVis2.push([o, o.visible]); });
        // Each read is issued right after its isolated render; all are awaited
        // only once the scene is restored, so the game never draws a frame with
        // the isolation visibility applied.
        const sample2 = (px, py) => readFramebufferPixel(px, py).then(b => Array.from(b || [0, 0, 0, 0]), () => [0, 0, 0, 0]);
        const hideAll = () => { for (const [obj] of savedVis2) obj.visible = false; };
        const restoreAll = () => { for (const [obj, vis] of savedVis2) obj.visible = vis; };

        let playerAvatarGroup = null;
        for (const child of playerMesh.children) if (child.name === 'player_avatar') { playerAvatarGroup = child; break; }
        const activeCreatures = [...deps.companionObjects].filter(c => c.health > 0 && c.areaId === currentArea && c.avatarRef?.group);

        hideAll(); _pixelProbeRenderScene(renderer, activeScene, camera);
        const bg = sample2(fbX, fbY);

        const candidates = [{ label: 'background/world only', color: bg }];
        if (playerAvatarGroup) {
          hideAll(); playerAvatarGroup.visible = true;
          _pixelProbeRenderScene(renderer, activeScene, camera);
          candidates.push({ label: 'player alone', color: sample2(fbX, fbY) });
        }
        for (const c of activeCreatures) {
          hideAll(); c.avatarRef.group.visible = true;
          _pixelProbeRenderScene(renderer, activeScene, camera);
          candidates.push({ label: `${c.creatureKey} (${c.stableRole || 'creature'}) alone`, color: sample2(fbX, fbY) });
        }

        hideAll();
        if (playerAvatarGroup) playerAvatarGroup.visible = true;
        for (const c of activeCreatures) c.avatarRef.group.visible = true;
        _pixelProbeRenderScene(renderer, activeScene, camera);
        const normalRead = sample2(fbX, fbY);

        restoreAll(); _pixelProbeRenderScene(renderer, activeScene, camera);
        const normal = await normalRead;
        for (const cand of candidates) cand.color = await cand.color;

        const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        let bestMatch = null, bestDist = Infinity;
        for (const cand of candidates) { const d = dist(normal, cand.color); if (d < bestDist) { bestDist = d; bestMatch = cand; } }
        blendCheck = { normal, candidates, bestMatchLabel: bestMatch?.label, bestDist, isCleanMatch: bestDist < 8 };
      } catch (e) { /* best-effort — the rest of the report still stands without it */ }
    }

    const lines = [];
    lines.push('Pixel Probe report');
    const liveLoadingState = window.HobunjiLiveLoadingStatus?.snapshot?.(); // Reports outstanding assets/requests without DevTools.
    if (liveLoadingState) lines.push('Background loading: ' + JSON.stringify(liveLoadingState));
    const caveOverlayState = window.PuzzleCaveEntrances?.debugSnapshot?.().areas?.find(zone => zone.area === currentArea); // One-shot mobile check for the active cliff-score glyph compositor, never a per-frame scan.
    if (caveOverlayState?.portals?.length) {
      const visibleScores = caveOverlayState.portals.filter(portal => portal.scoreVisible); // Plate-gated inscriptions whose note planes should appear after the cliff/outline composite.
      const readyScores = visibleScores.filter(portal => portal.scoreOverlayReady); // Identifies missing CanvasTexture/depth options from a phone Pixel Probe report.
      const scoreActorMask = window.OutlineRenderPerformance?.snapshot?.(); // Mobile-only check that final note rendering reconstructed character silhouettes (not a permanent on-screen diagnostic).
      lines.push(`Puzzle Cave note overlay: portals=${caveOverlayState.portals.length} active=${visibleScores.length} finalPassReady=${readyScores.length}/${visibleScores.length} outlineOverlay=${window.OutlineRenderPerformance?.worldTextAboveShell === true ? 'installed' : 'missing'} characterMask=${scoreActorMask?.scoreActorDepthReady ? 'ready' : 'missing'} actorDepthPasses=${scoreActorMask?.scoreActorDepthPasses ?? 0} lastActorMeshes=${scoreActorMask?.scoreActorDepthMeshes ?? 0} scoreMask=${scoreActorMask?.lastScoreMaskStatus || 'unknown'} maskedScoreFrames=${scoreActorMask?.scoreFramesWithActorMask ?? 0} hiddenNoMask=${scoreActorMask?.scoreFramesWithMissingActorMask ?? 0} auxBasePreserved=${scoreActorMask?.auxiliaryWorldBasePassesPreserved ?? 0} abandonedOverlays=${scoreActorMask?.abandonedWorldTextOverlays ?? 0}; modes=${visibleScores.map(portal => portal.scoreOcclusion || '-').join(',') || '-'}; ${scoreActorMask?.latestScoreChange || ''}`);
    }
    const skyLightingDebug = window.HobunjiSkyDome?.getDebugState?.(); // On-demand mobile report confirms active rain darkness without sampling or allocating during every frame.
    if (skyLightingDebug) lines.push(`Weather lighting: rain=${window.WeatherFX?.getPrecipitationStrength?.() ?? 0} overcast=${Number(skyLightingDebug.overcast || 0).toFixed(2)} darkness=${Number(skyLightingDebug.overcastDarkness || 0).toFixed(2)} addedAlpha=${Number(skyLightingDebug.weatherDarknessAddedAlpha || 0).toFixed(2)} overlayAlpha=${Number(skyLightingDebug.ambientOverlayAlpha || 0).toFixed(2)} cloudBucket=${skyLightingDebug.cloudBucket ?? 'none'}`); // Enables phone-only comparisons across rain windows and confirms heavy weather did not rebuild the atlas.
    const interiorLightingDebug = window.CloudForestFog?.getDebugState?.(); // Copies darkness and light-profile changes into the existing mobile report.
    if (interiorLightingDebug) lines.push(`Interior lighting: darkness=${interiorLightingDebug.undergroundDarknessOverlayAlpha} lastMask=${interiorLightingDebug.lastInteriorDarknessDraw?.alpha ?? 'none'} activeFarmhouse=${interiorLightingDebug.lastInteriorDarknessDraw?.farmhouseSceneActive === true} radius=x${interiorLightingDebug.interiorLightRadiusMultiplier} falloff=${interiorLightingDebug.interiorLightFalloff} windows=${interiorLightingDebug.daylightWindowMasks?.sources || 0} cave mouth=${window.DaylightWindowRuntime?.getCavernEntrance?.(activeScene) ? 'mesh' : 'none'} daylight=${(interiorLightingDebug.daylightWindowMasks?.daylight ?? 0).toFixed(2)} stained-glass auras=${interiorLightingDebug.daylightWindowMasks?.colorAuras || 0}; outdoor lights=${interiorLightingDebug.outdoorLightVisibility?.drawn ?? 0}/${interiorLightingDebug.outdoorLightVisibility?.considered ?? 0} culled=${interiorLightingDebug.outdoorLightVisibility?.culled ?? 0} fading=${interiorLightingDebug.outdoorLightVisibility?.fading ?? 0}; ${interiorLightingDebug.latestChange}`); // Existing mobile Pixel Probe now reports real outdoor distance culling alongside interior mask diagnostics.
    if(interiorLightingDebug?.dungeonMistProfile)lines.push(`Dungeon mist: profile=${JSON.stringify(interiorLightingDebug.dungeonMistProfile)}; redraw=${interiorLightingDebug.outlineMistRedrawLayers}; layers=${JSON.stringify(interiorLightingDebug.effectiveMistLayers)}; glyphs=${JSON.stringify(interiorLightingDebug.ruinEngravingGlowMasks)}`);
    if (interiorLightingDebug?.kanthicMistMode) lines.push(`Kanthic mist: ${interiorLightingDebug.kanthicMistMode}; redraw=${interiorLightingDebug.outlineMistRedrawLayers}; layers=${JSON.stringify(interiorLightingDebug.effectiveMistLayers)}; camera=${JSON.stringify(interiorLightingDebug.kanthicCameraAtmosphere)}`); // Report actual radius, color and opacity without devtools.
    const portraitSpeciesDebug = window.portraitSpeciesLoadSnapshot?.(); // Identifies incomplete data loads directly in copied mobile reports.
    if (portraitSpeciesDebug) lines.push('Portrait species loading: ' + JSON.stringify(portraitSpeciesDebug));
    const playerAppearanceDebug = window.__playerAvatarRefreshDebug?.(); // Shows saved versus rendered identity and the latest rebuild failure.
    if (playerAppearanceDebug) lines.push('Player appearance: ' + JSON.stringify(playerAppearanceDebug));
    const wornPants = window.PantsGarmentRenderer?.liveHandles?.() || []; // Probe-only inventory; never iterate every garment in the game loop.
    const playerPants = wornPants.find(handle => { // A garment may be nested under the player's portrait or body-scale pivots.
      for (let node = handle?.model; node; node = node.parent) if (node === playerMesh) return true;
      return false;
    });
    const pantsDepth = playerPants?.getFootDepthBiasDebug?.(); // Owner mask counters, per-foot view decisions and paired-animation scopes.
    if (window.PantsGarmentRenderer) lines.push(`Pants/feet depth: physicalOffset=0 player=${playerPants ? 'attached' : 'none'} live=${wornPants.length} camera=${camera?.isPerspectiveCamera ? 'perspective' : 'other'} base=${Number(pantsDepth?.base || 0).toFixed(4)}u legacyBias=${Number(pantsDepth?.applied || 0).toFixed(4)}u anatomyRevision=${pantsDepth?.anatomyRevision ?? '-'} scopes=${pantsDepth?.scopes?.join(',') || 'none'} mask=${pantsDepth?.footOcclusion?.lastMode || '-'} draws=${pantsDepth?.footOcclusion?.maskedDraws || 0} releases=${pantsDepth?.footOcclusion?.releases || 0} fallback=${pantsDepth?.footOcclusion?.fallbacks || 0} errors=${pantsDepth?.footOcclusion?.failures || 0}`);
    if (window.PantsGarmentRenderer) {
      const footMaskReport = side => { // Probe-only formatting; each foot's actual draw-time decision is retained.
        const foot = pantsDepth?.footOcclusion?.[side];
        return foot ? `color=${foot.colorMode || '-'} dot=${Number.isFinite(foot.colorDot) ? foot.colorDot.toFixed(3) : '-'} latest=${foot.pass || '-'}:${foot.mode} skips=${foot.angleSkips}` : 'not drawn';
      };
      lines.push(`Pants/feet angle: left=[${footMaskReport('left')}] right=[${footMaskReport('right')}]`);
    }
    // Probe-only scan: include affected enemies even when they are not the player or among the first twelve garments.
    const rejectedPants = wornPants.filter(h => h.invalidPoseFrames || h.invalidRestSamples || h.invalidWaistSamples || h.invalidCuffSamples);
    if (rejectedPants.length) lines.push('Pants rejected deformation samples: ' + JSON.stringify({ affected: rejectedPants.length, garments: rejectedPants.slice(0, 20).map(h => ({ name: h.name, pose: h.invalidPoseFrames, rest: h.invalidRestSamples, waist: h.invalidWaistSamples, cuff: h.invalidCuffSamples })) }));
    if (pantsDepth?.measuredFit) lines.push('Pants seam fit (neutral local units): ' + JSON.stringify(pantsDepth.measuredFit)); // On-demand actual vs target widths, no animation overhead.
    const nuhonganDebug = window.HobunjiNuhonganSpecies?.debugSnapshot?.(); // Verifies the Tletingan anatomy inheritance used by this player's saved species.
    if (nuhonganDebug) lines.push('Nuhongan: ' + JSON.stringify(nuhonganDebug));
    const shingleSurfaces = window.HousePieceGen?.shingleSurfaceSnapshot?.(); // Copies roof-side UV recognition and the latest change for mobile debugging.
    if (shingleSurfaces) lines.push('Shingle surfaces: ' + JSON.stringify(shingleSurfaces));
    const rigOwners = window.ActorRigCompositor?.getDebug?.(); // Shared pose diagnostics show unknown transform writes and expired layers on mobile.
    if (rigOwners) lines.push('Rig transform ownership: ' + JSON.stringify(rigOwners));
    const wildlifeThreatDebug = window.WildlifeThreatResponse?.getDebug?.(); // On-demand counters reveal nest alarms, predator sprints and herd reactions in the mobile Pixel Probe.
    if (wildlifeThreatDebug) lines.push('Wildlife threat reactions: ' + JSON.stringify(wildlifeThreatDebug));
    const honeyfuzzleAudio = window.HoneyfuzzleAudio?.debugSnapshot?.(); // On-demand voice budget and automation counters; no frame sampling.
    if (honeyfuzzleAudio) lines.push('Honeyfuzzle audio: ' + JSON.stringify(honeyfuzzleAudio));
    const attachRescue = window.Combat?.attach; // Existing attach owner provides rescue evidence without sampling companions on every frame.
    if (attachRescue) lines.push('Honeyfuzzle ally rescues: ' + attachRescue.rescueCount +
      '  current player swarmers: ' + (attachRescue.attachersOf?.(window.Combat?.deps?.player)?.length || 0));
    lines.push('Performance cleanup v1: unchanged frame cadence/targeting; reticle writes deduplicated; hand diagnostics on demand.');
    try {
      const nestDebug = window.DenNestSystem?.debugSnapshot?.(); // Makes missing records, empty saved clutches and baby build failures visible in the user's copied report.
      lines.push('Den nests: ' + JSON.stringify(nestDebug || { missingRuntime: true }));
      const lineage = window.LivestockItemGenotypePersistence?.getDebug?.(); // Read-only saved-offspring audit; never restores animals automatically.
      if (lineage) lines.push('Carried animal lineage custody: ' + JSON.stringify({
        installed: lineage.installed, queuedNow: lineage.queuedNow, lastItemKey: lineage.lastItemKey,
        lastAction: lineage.lastAction, lastNestOwner: lineage.lastNestOwner, unbackedLineages: lineage.unbackedLineages,
        queueCounts: Object.fromEntries(Object.entries(lineage.queues || {}).map(([key, genes]) => [key, genes.length])),
        recentErrors: (lineage.errors || []).slice(-3),
      })); // Counts and shortfalls are copyable on mobile without dumping every genotype.

      lines.push('Den locale: ' + JSON.stringify(window.DenLocaleRuntime?.debugSnapshot?.() || { missingRuntime: true }));
      const denCollision = window.ZoneDenTotemFeatures?.denCollisionDebugSnapshot?.(); // Read cache hits/rebuilds only during a Pixel Probe; no gameplay-frame string work.
      if (denCollision) lines.push(`Den collision cache: hits=${denCollision.hits} builds=${denCollision.builds} invalidations=${denCollision.invalidations}`);
    } catch (error) {
      lines.push('Den nest diagnostics failed: ' + String(error?.message || error));
    }
    const metalArmorDiagnostics = window.MetalArmorSystem?.diagnosticsText?.(); // Copyable on-phone proof of every equipped metal article's slot, alloy, Temper, verdigris, weight, and XP-hook readiness.
    if (metalArmorDiagnostics) lines.push(metalArmorDiagnostics);
    if (window.OreRockTextures?.debugSnapshot) lines.push('Ore rock materials: ' + JSON.stringify(window.OreRockTextures.debugSnapshot())); // Copyable mobile proof of ore texture loading and fallback status.
    const mammakhbuurDebug = window.HobunjiMammakhbuurSpecies?.debugSnapshot?.(); // Copies the new species' size/placement and fallback contract on mobile.
    if (mammakhbuurDebug) lines.push('Mammakhbuur: ' + JSON.stringify(mammakhbuurDebug));
    const cutsceneDebug = window.AuthoredCutsceneRuntime?.debugSnapshot?.(); // Copies the active stage and latest runner fixes while a live scene is paused.
    if (cutsceneDebug) lines.push('Cutscene: ' + JSON.stringify(cutsceneDebug));
    const openingDebug = window.OpeningStoryCutscene?.debugSnapshot?.(); // Story phase and wilderness-gate status remain visible without a console.
    if (openingDebug) lines.push('Opening: ' + JSON.stringify(openingDebug));
    const guildDebug = window.DelversGuild?.debugSnapshot?.(); // Mobile Pixel Probe exposes the membership gate, cutscene phase and key quest without DevTools.
    if (guildDebug) lines.push('Delver\'s Guild: ' + JSON.stringify(guildDebug));
    const harlyaoSkeletonDebugLine = window.HobunjiHarlyaoSkeletonSpecies?.formatDebug?.(); // Keeps the NPC-only skeleton bridge's rig/extremity/cosmetic status copyable from the mobile Pixel Probe without DevTools.
    if (harlyaoSkeletonDebugLine) lines.push(harlyaoSkeletonDebugLine);
    const maoAoSkeletonDebugLine = window.HobunjiMaoAoSkeletonSpecies?.formatDebug?.(); // Same diagnostics for the catacomb Mao'ao Skeleton bridge.
    if (maoAoSkeletonDebugLine) lines.push(maoAoSkeletonDebugLine);
    const harlyaoLichDebugLine = window.HarlyaoLichCombat?.formatDebug?.(); // Keeps live lich type/projectile/puddle/summon/Entranced state copyable on mobile without DevTools.
    if (harlyaoLichDebugLine) lines.push(harlyaoLichDebugLine);
    const inkDebug = window.WorldRenderPipeline?.snapshot?.(); // On-demand, not per-frame, mobile-readable experiment state.
    if (inkDebug?.lastFrame) {
      const ink = inkDebug.lastFrame;
      lines.push(`Depth outlines: mode=${ink.generatedOutlineMode}; taper=${ink.depthOutlineDistanceTaper ? 'active' : inkDebug.depthOutlineDistanceTaper ? 'requested/inactive' : 'off'}; wobble=${ink.depthOutlineWobble ? 'active' : inkDebug.depthOutlineWobble ? 'requested/inactive' : 'off'}; beforeAtmosphere=${!!ink.screenInkBeforeAtmosphere}`);
    }
    const painterlyDebug = window.PainterlyPostprocess?.snapshot?.(); // Makes the live painterly stage/tier state copyable from mobile without a console.
    if (painterlyDebug) lines.push(`Paint filter: mode=${painterlyDebug.mode} effectiveSamples≈${painterlyDebug.sampleCount} internal=${painterlyDebug.internalSize || 'waiting'} pipeline=${painterlyDebug.pipelineMode || 'off'}/${painterlyDebug.pipelineFrames || 0}f order=${painterlyDebug.outlineFirst == null ? '?' : painterlyDebug.outlineFirst ? 'outline-first' : 'paint-first'} outlinedFrames=${painterlyDebug.outlinedFrames ?? 0} renderer=${painterlyDebug.rendererAttached ? 'attached' : 'MISSING'} composite=${painterlyDebug.compositePatched ? 'patched' : 'waiting'} outlines=${painterlyDebug.outlinesEnabled == null ? '?' : (painterlyDebug.outlinesEnabled ? 'on' : 'OFF')} error=${painterlyDebug.lastError || 'none'} latest="${painterlyDebug.latestChange || 'n/a'}"`);
    if (painterlyDebug?.gpuTiming) { // Real GPU cost of the three full-screen painterly passes (not CPU submission time).
      const g = painterlyDebug.gpuTiming, f = n => (Number(n) || 0).toFixed(2);
      lines.push(g.supported
        ? `Paint filter GPU ms (avg/max over ${g.samples} samples${g.disjoint ? `, ${g.disjoint} discarded` : ''}): oil=${f(g.emaMs.oil)}/${f(g.maxMs.oil)} washH=${f(g.emaMs.washH)}/${f(g.maxMs.washH)} washV+tone=${f(g.emaMs.tone)}/${f(g.maxMs.tone)} sum=${f(g.emaMs.oil + g.emaMs.washH + g.emaMs.tone)}`
        : g.supported === null ? 'Paint filter GPU ms: not sampled yet (filter off or no frames rendered)' : 'Paint filter GPU ms: unavailable (browser does not expose EXT_disjoint_timer_query_webgl2)');
    }
    lines.push(`Livestock caller stack tracing: ${window.PerfProfiler?.traceLivestockCallers === true ? 'ON (expensive)' : 'off'}`);
    const feyIllusionDebug = window.FeyIllusions?.debugSnapshot?.(); // Copyable mobile proof for player perception, panic impacts and Hyped follow-ups.
    if (feyIllusionDebug && (feyIllusionDebug.lastEffect || feyIllusionDebug.hype?.lastPlayerPayment || feyIllusionDebug.hype?.lastEcho || feyIllusionDebug.hype?.lastNpcEcho || feyIllusionDebug.hype?.lastCreatureEcho || feyIllusionDebug.activePanicRoll || feyIllusionDebug.playerTurnRadiansRemaining || feyIllusionDebug.cameraMovementYawDeg)) {
      lines.push('Fey illusions: ' + JSON.stringify(feyIllusionDebug));
    }
    const playerVitalsDebug = window.PlayerVitals?.getDebug?.(); // Confirms lethal resource ticks reached the shared death handler on mobile.
    if (playerVitalsDebug) lines.push(`Player vitals: hp=${playerVitalsDebug.health}/${playerVitalsDebug.maxHealth} deathHandled=${playerVitalsDebug.deathHandled ? 1 : 0}`);
    const targetVitalsDebug = playerVitalsDebug?.targetHud; // Copyable mobile report for the selected enemy's actual resources.
    if (targetVitalsDebug) lines.push(targetVitalsDebug.visible
      ? 'Locked enemy vitals: ' + (targetVitalsDebug.name || targetVitalsDebug.target || 'unknown') + ' | debuffs=' + (targetVitalsDebug.debuffs || []).map(effect => `${effect.label}×${effect.stacks}${effect.remainingS == null ? '' : ' '+Number(effect.remainingS).toFixed(1)+'s'}`).join(', ') + ' | ' + Object.values(targetVitalsDebug.rows).map(row => row.replace(/\n/g, '; ')).join(' | ')
      : 'Locked enemy vitals: hidden');
    const dialogueCameraDebug = window.CinematicCameraRuntime?.debugSnapshot?.(); // Mobile-verifiable live camera/face target after removing the screen-space portrait.
    if (dialogueCameraDebug?.activeCameraId) {
      const cp = dialogueCameraDebug.cameraPosition || {};
      const tp = dialogueCameraDebug.resolvedTarget || {};
      const targetPoint = dialogueCameraDebug.targetNpcPoint || (dialogueCameraDebug.targetNpcId ? 'face' : 'world'); // Mobile-readable anchor type for checking root-targeted VFX shots without devtools.
      lines.push(`Dialogue camera: id=${dialogueCameraDebug.activeCameraId} reason=${dialogueCameraDebug.activeReason || '-'} npc=${dialogueCameraDebug.targetNpcId || '-'} camera=(${Number(cp.x).toFixed(2)},${Number(cp.y).toFixed(2)},${Number(cp.z).toFixed(2)}) target=${targetPoint}:(${Number(tp.x).toFixed(2)},${Number(tp.y).toFixed(2)},${Number(tp.z).toFixed(2)}) latest="${dialogueCameraDebug.latestChange || '-'}"`);
    }
    const banubuSnoreDebug = window.BanubuSnore?.debugSnapshot?.(); // Exposes entrance-origin, chunk gate, and elevation attenuation for phone testing without devtools.
    if (banubuSnoreDebug) {
      const hDist = Number(banubuSnoreDebug.horizontalDistanceTiles); // Used only to format the current horizontal component in the copyable report.
      const eDist = Number(banubuSnoreDebug.elevationDistanceTiles); // Used only to format the current elevation component in the copyable report.
      const aDist = Number(banubuSnoreDebug.acousticDistanceTiles); // Used only to format the combined acoustic distance in the copyable report.
      const gain = Number(banubuSnoreDebug.acousticGain); // Used only to show the current post-distance gain before the master SFX slider.
      lines.push(`Banubu snore: status=${banubuSnoreDebug.status || '-'} phase=${banubuSnoreDebug.phase || '-'} night=${banubuSnoreDebug.night ? 1 : 0} playing=${banubuSnoreDebug.playing ? 1 : 0} origin=${banubuSnoreDebug.originSource || '-'}@${banubuSnoreDebug.entranceCol ?? '?'},${banubuSnoreDebug.entranceRow ?? '?'} chunkDist=${banubuSnoreDebug.chunkDistance ?? '-'} horizontal=${Number.isFinite(hDist) ? hDist.toFixed(2) : '-'}t elevation=${Number.isFinite(eDist) ? eDist.toFixed(2) : '-'}t acoustic=${Number.isFinite(aDist) ? aDist.toFixed(2) : '-'}t gain=${Number.isFinite(gain) ? gain.toFixed(2) : '-'} tempo=${Number(banubuSnoreDebug.tempo || 0).toFixed(3)} lastLong=${banubuSnoreDebug.lastLongDurationMs == null ? '-' : Math.round(banubuSnoreDebug.lastLongDurationMs) + 'ms'} lastShort=${banubuSnoreDebug.lastShortDurationMs == null ? '-' : Math.round(banubuSnoreDebug.lastShortDurationMs) + 'ms'} lastPause=${banubuSnoreDebug.lastPauseMs == null ? '-' : Math.round(banubuSnoreDebug.lastPauseMs) + 'ms'}`);
    }
    const banubuClouds = window.BanubuCaveClouds?.debugSnapshot?.(); // On-demand cave height check for a Pixel Probe captured while standing beneath the clouds.
    if (banubuClouds?.length && window.Combat?.deps?.getCurrentArea?.() === 'map_i_den_banubu') {
      lines.push(`Banubu clouds: ${banubuClouds.map(cloud => `${cloud.name} floorY=${cloud.floorY.toFixed(3)} cloudY=${cloud.y.toFixed(3)}`).join(' | ')}`);
    }
    const tacticDebug=window.BattleTactics?.debugSnapshot?.(); // Mobile-safe tactic state and last collision outcome.
    if(tacticDebug)lines.push('Battle tactic: '+JSON.stringify(tacticDebug));
    const knockbackImpactDebug = window.KnockbackCollisionImpact?.debugSnapshot?.(); // Latest forced-movement collision so mobile testing can verify collider type, scaling, and lethal suppression without a console.
    const creditedKnockback = window.KnockbackCollisionImpact?.debugCreditSnapshot?.(); // Last local shove/impact, independent of unrelated world combat.
    if (creditedKnockback) {
      const hit = creditedKnockback.lastImpact;
      lines.push(`Player/pet knockback: begun=${creditedKnockback.begun} ended/replaced=${creditedKnockback.cancelled} resolved=${creditedKnockback.resolved}${hit ? ` last=${hit.target} / ${hit.label} (${hit.mode}) age=${Math.max(0, Date.now() - hit.at)}ms deficit=${hit.deficitTiles.toFixed(2)}t popups=${hit.popupCount} applied=[${Object.entries(hit.appliedEffects).map(([id, amount]) => `${id}=${amount}`).join(', ') || 'none'}]` : ' no credited collision yet'}`);
    }
    if (knockbackImpactDebug) {
      const effectText = Object.entries(knockbackImpactDebug.effects || {}).map(([key, value]) => `${key}=${value}`).join(', '); // Full scaled profile before caps/lethality.
      const appliedText = Object.entries(knockbackImpactDebug.appliedEffects || {}).map(([key, value]) => `${key}=${value}`).join(', '); // Effects that actually landed before any lethal cutoff.
      lines.push(`Knockback collision: ${knockbackImpactDebug.label} mode=${knockbackImpactDebug.mode || 'horizontal'} kind=${knockbackImpactDebug.kind} deficit=${Number(knockbackImpactDebug.deficitTiles || 0).toFixed(2)}t strength=${Number(knockbackImpactDebug.strengthPercent || 0).toFixed(0)}% travel=${Number(knockbackImpactDebug.traveledTiles || 0).toFixed(2)}/${Number(knockbackImpactDebug.intendedTiles || 0).toFixed(2)}t drop=${Number(knockbackImpactDebug.dropTiers || 0).toFixed(2)}tier/${Number(knockbackImpactDebug.dropWorld || 0).toFixed(2)}y lethal=${knockbackImpactDebug.lethal ? 1 : 0} hazards=blade:${knockbackImpactDebug.bladedHazard ? 1 : 0},fire:${knockbackImpactDebug.fireHazard ? 1 : 0} audio=${knockbackImpactDebug.impactSfx || 'none'} profile=[${effectText || 'none'}] applied=[${appliedText || 'none'}]`);
    }
    const knockbackLedgeDebug = window.__knockbackLedgeDebug; // Latest cliff-edge decision/fall state written by game.js for mobile-only validation.
    if (knockbackLedgeDebug) {
      lines.push(`Knockback ledge: entity=${knockbackLedgeDebug.entity || '-'} phase=${knockbackLedgeDebug.phase || '-'} originY=${Number(knockbackLedgeDebug.originSurfaceY || 0).toFixed(2)} landingY=${Number(knockbackLedgeDebug.landingSurfaceY || 0).toFixed(2)} drop=${Number(knockbackLedgeDebug.dropTiers || 0).toFixed(2)}tier reason=${knockbackLedgeDebug.reason || '-'}`);
    }
    const resourceRingsDebug = window.ResourceRings?.debugSnapshot?.(); // Shows dashed ring batching during combat on mobile.
    if (resourceRingsDebug) lines.push(`Resource rings: ${resourceRingsDebug.dashedArcsBuilt} dash batches, ${resourceRingsDebug.dashMeshesAvoided} dash meshes avoided; outline draws avoided=${resourceRingsDebug.outlineMeshesAvoided || 0}, idle HUD skips=${resourceRingsDebug.idleHudSkips || 0}; shared GPU arc buffers=${resourceRingsDebug.liveSharedGeometries || 0}, shared reuse=${resourceRingsDebug.sharedGeometryHits || 0}, arcs rebuilt=${resourceRingsDebug.resourceArcRebuilds || 0}, reused=${resourceRingsDebug.resourceArcReuses || 0}, target halos=${resourceRingsDebug.targetHaloRebuilds || 0}, cap checks=${resourceRingsDebug.capacityChecks || 0}, cap changes=${resourceRingsDebug.capacityInvalidations || 0}; parametric draws created/reused=${resourceRingsDebug.gpuArcBatchesCreated || 0}/${resourceRingsDebug.gpuArcBatchesReused || 0}, range writes=${resourceRingsDebug.gpuArcRecordWrites || 0}, CPU arc vertex writes avoided=${resourceRingsDebug.gpuArcVertexWritesAvoided || 0}`);
    const statusVfxDebug = window.StatusVfx?.debugSnapshot?.(); // Report cold/missing/rejected VFX even before the compositor has registered its own probe.
    if (statusVfxDebug) lines.push('Status VFX: ' + JSON.stringify(statusVfxDebug));
    const impactRefractionDebug = window.ImpactRefraction?.debugSnapshot?.();
    if (impactRefractionDebug) lines.push('Impact refraction: ' + JSON.stringify({...impactRefractionDebug,outlinesEnabled:window.WorldRenderPipeline?.outlinesEnabled}));
    const outcomeFeedback = window.WorldPopupText?.debugSnapshot?.()?.outcomeCallouts;
    if (outcomeFeedback) lines.push('Attack outcome callouts: ' + JSON.stringify(outcomeFeedback));
    const dodgeFeedback = window.EnemyDodge?.debugSnapshot?.();
    if (dodgeFeedback) lines.push('Enemy dodge: ' + JSON.stringify({count:dodgeFeedback.dodgeCount,last:dodgeFeedback.lastEvent}));
    const burningVfxDebug = window.BurningAfflictionVfx?.debugSnapshot?.(); // Confirms authored furniture fire emitters are attached without requiring a console.
    if (burningVfxDebug) {
      lines.push(`Burning VFX: active=${burningVfxDebug.activeEntities || 0} template=${burningVfxDebug.templateReady ? 'ready' : (burningVfxDebug.loading ? 'loading' : 'missing')} last=${burningVfxDebug.lastEvent?.phase || '-'} entity=${burningVfxDebug.lastEvent?.entity || '-'}`);
      for (const fire of burningVfxDebug.entities || []) lines.push(`  Fire ${fire.entity}: Burning=${fire.burning} Kindling=${fire.kindling} particles=${fire.visible == null ? '?' : (fire.visible ? 'visible' : 'hidden')}`);
      if (burningVfxDebug.latestChange) lines.push(`  Latest change: ${burningVfxDebug.latestChange}`);
    }
    const burningHazardDebug = window.BurningEntityHazards?.debugSnapshot?.(); // Mobile-only snapshot of temporary corpse fire and actual torch/knockback contact.
    if (burningHazardDebug) lines.push('Burning hazards: ' + JSON.stringify(burningHazardDebug));
    const adventuringDebug = window.AdventuringTools?.debug; // On-demand mobile inspection: torch lit, held, unlocks and last action.
    if (adventuringDebug) lines.push('Adventuring Tools: ' + JSON.stringify(adventuringDebug));
    const dungeonFireDebug = window.DungeonFire?.debugSnapshot?.(); // Mobile-readable status for player-held charges and live world-upright projectile particles.
    if (dungeonFireDebug) {
      lines.push(`Dungeon Fire: armed=${dungeonFireDebug.armed ? 'yes' : 'no'} held=${dungeonFireDebug.heldFire ? dungeonFireDebug.heldWeaponKey : 'none'} source=${dungeonFireDebug.heldAnchorKind || '-'} projectiles=${dungeonFireDebug.activeVisuals} targets=${dungeonFireDebug.reactiveTargets}`);
      if (dungeonFireDebug.armed || dungeonFireDebug.activeVisuals) {
        lines.push(`  Palette: ${(dungeonFireDebug.fireStreams || []).map(stream => stream.color + ':' + stream.rate).join(', ')} | Last: ${dungeonFireDebug.lastEvent || '-'}`);
      }
    }
    const shaftRide=window.DevRandomRuinSimplePuzzles?.debugShaftRide?.(); // On-demand stick, pendulum and release diagnostics.
    if(shaftRide)lines.push('Shaft rope: '+JSON.stringify(shaftRide));
    const ruinNetwork=window.DevRandomRuin?.getShaftNetworkState?.(); // On-demand census, even when the reticle is nowhere near a hidden nest.
    if(Array.isArray(ruinNetwork?.hiddenDiscoveries)){
      const broods=ruinNetwork.hiddenDiscoveries.filter(entry=>entry.babies>0);
      const nativeBroods=(window.RuinHiddenSecretsNative?.snapshot?.()?.rooms||[]).filter(entry=>entry?.babies>0);
      const concise=entry=>({room:entry.roomId,y:entry.floorY,position:entry.nestPosition,babies:entry.babies,loaded:entry.nestLoaded,eggs:entry.eggsRemaining,palette:entry.nestPalette,guaranteed:entry.guaranteedBrood,course:entry.broodReservation,blocks:entry.broodBlocks});
      lines.push('Skeeri broods: '+JSON.stringify({seed:window.DevRandomRuin?.getSeed?.(),count:broods.length+nativeBroods.length,wingBroods:broods.map(concise),nativeBroods:nativeBroods.map(concise),adultPalette:window.SkeeriRuins?.active?.palette||null}));
    }
    const checkpointPlacement=window.DevRandomRuin?.getCheckpointState?.()?.checkpointPlacement; // On-demand fixture placement audit, not an extra gameplay loop.
    if(checkpointPlacement?.length)lines.push('Ruin checkpoint placement: '+JSON.stringify(checkpointPlacement));
    const shaftTravel=window.DevRandomRuin?.getCheckpointState?.()?.shaftTravel; // Read only on probe capture.
    if(shaftTravel)lines.push('Ruin shaft travel: '+JSON.stringify(shaftTravel));
    if(window.PlayerJump?.debug)lines.push('Player jump: '+JSON.stringify(window.PlayerJump.debug));
    for(const hit of hits){
      let owner=hit.object; // Resolve the clicked brazier, partition, or chest to its optional puzzle.
      while(owner&&!owner.userData?.ruinSecretSnapshot)owner=owner.parent;
      if(!owner)continue;
      lines.push('Hidden ruin alcove: '+JSON.stringify(owner.userData.ruinSecretSnapshot()));
      break;
    }
    const shattercaskDebug = window.Shattercasks?.debugSnapshot?.(); // One on-demand snapshot for both particle colors and pickup timing.
    const rubblePickupPerf = shattercaskDebug?.performance;
    const flameCharges = shattercaskDebug?.vases?.filter(vase=>vase.kind==='flameShattercask'); // Include only current-area fire charges in the copyable mobile probe.
    if(flameCharges?.length)lines.push('Flame Shattercask bubbles: '+JSON.stringify(flameCharges.map(vase=>({id:vase.id,colors:vase.flameBubbleColors,carried:vase.carried,flying:vase.flying}))));
    const junkPickupPerf = window.CratePiles?.debugSnapshot?.(); // Mobile-only loot hitch timing and save diagnostics.
    if (rubblePickupPerf || junkPickupPerf || window.BanditCamps) {
      lines.push(`Loot pickup CPU (last): rubble=${rubblePickupPerf?.lastPilePickupMs ?? '-'}ms junk=${junkPickupPerf?.lastJunkPickupMs ?? '-'}ms enemy=${window.BanditCamps?.lastEnemyLootMs ?? '-'}ms; queued saves rubble=${!!rubblePickupPerf?.pileSaveQueued} junk=${!!junkPickupPerf?.supplySaveQueued}`);
    }
    const tentDebug = window.BanditCamps?.tentInteractionDebug; // Identifies missing ray/focus/nearby state without requiring a console.
    if (tentDebug?.focus) lines.push(`Bandit tent focus: ${tentDebug.focus.result} nearby=${tentDebug.focus.nearby} ray=${tentDebug.focus.hasRay ? 1 : 0} api=${tentDebug.focus.hasFocusApi ? 1 : 0}`);
    // GPU/context capabilities — a mobile WebGL context commonly only
    // grants a 16-bit depth buffer where desktop gets 24, which is a
    // classic source of z-fighting between close, overlapping geometry
    // that never reproduces on a desktop/software-renderer test.
    try {
      const described = window.HobunjiRenderer?.describeContext?.(renderer);
      if (described) {
        lines.push(`GPU: ${described.gpu}`);
        lines.push(`Context: ${described.context}  devicePixelRatio=${window.devicePixelRatio}`);
      } else {
        const gl3 = renderer.getContext();
        const dbg = gl3.getExtension('WEBGL_debug_renderer_info');
        const gpu = dbg ? gl3.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '(unavailable — extension not exposed)';
        lines.push(`GPU: ${gpu}`);
        lines.push(`Context: ${gl3 instanceof WebGL2RenderingContext ? 'WebGL2' : 'WebGL1'}  DEPTH_BITS=${gl3.getParameter(gl3.DEPTH_BITS)}  STENCIL_BITS=${gl3.getParameter(gl3.STENCIL_BITS)}  devicePixelRatio=${window.devicePixelRatio}`);
      }
    } catch (e) { lines.push('GPU/context info: (read failed)'); }
    lines.push(`Area: ${currentArea}   CSS(${cssX.toFixed(0)},${cssY.toFixed(0)}) framebuffer(${fbX},${fbY})`);
    const feetY = window.DevRandomRuin?.getPlayerGroundSupportY?.() ?? deps.player?.physicalFeetY ?? playerMesh.position.y; // Inspect the physical surface during a tap, outside the render loop.
    const footSupport = window.DynamicSurfaces?.sampleSupport?.(playerMesh.position.x, playerMesh.position.z, {
      area:currentArea, minY:feetY-.25, maxY:feetY+.25,
    });
    if (footSupport?.record.walkableElevation) lines.push(`Pressure plate support: ${footSupport.id} top=${footSupport.y.toFixed(3)} feet=${feetY.toFixed(3)}`);
    const renderRecovery = window.WeatherFX?.getRenderRecoveryState?.(); // Makes WebGL context loss and CSS/backing-buffer desync diagnosable from the in-game report without desktop devtools.
    if (renderRecovery) {
      const lastRepair = renderRecovery.lastRepair;
      lines.push(`Render surface recovery: contextLost=${renderRecovery.contextLost ? 1 : 0} events=${renderRecovery.contextLosses}/${renderRecovery.contextRestores} repairs=${renderRecovery.repairs} sourceRebuilds=${renderRecovery.sourceTextureRebuilds || 0} sourceFailures=${renderRecovery.sourceTextureFailures || 0} css=${renderRecovery.css} fb=${renderRecovery.framebuffer} rendererBuffer=${renderRecovery.rendererBuffer} expected=${renderRecovery.expectedFramebuffer} overlayExpected=${renderRecovery.expectedOverlay} lighting=${renderRecovery.lightingCanvas} overlay=${renderRecovery.overlayCanvas} last=${lastRepair ? `${lastRepair.reason}@${lastRepair.css}->${lastRepair.framebuffer} rendererBuffer=${lastRepair.rendererBuffer} gpuRefresh=${lastRepair.refreshedMaterials}/${lastRepair.refreshedTextures}` : renderRecovery.lastContextEvent}`);
    }
    const cacheAudit = window.HobunjiCacheAudit?.snapshot?.(); // Gives mobile reports the same resource-pressure evidence previously available only through the desktop console.
    if (cacheAudit?.gpu) {
      lines.push(`Render resources: geometries=${cacheAudit.gpu.geometries} textures=${cacheAudit.gpu.textures} drawsPerFrame=${cacheAudit.gpu.calls} renderCallsPerFrame=${cacheAudit.gpu.renderCalls ?? '-'} trianglesPerFrame=${cacheAudit.gpu.triangles}`);
      const interiorCache = cacheAudit.caches?.find(entry => entry.name === 'game.buildingScenes (loaded interiors)'); // Used to compare before/inside/after-store reports directly.
      if (interiorCache) lines.push(`Loaded interior scenes: ${interiorCache.size}`);
    }
    const schedulerLines = _pixelProbeSchedulerLines();
    if (schedulerLines) lines.push(...schedulerLines);
    const animalSleepLines = _pixelProbeAnimalSleepLines();
    if (animalSleepLines) lines.push(...animalSleepLines);
    const controllerUiDebug = window.ControllerUI?.debugState?.(); // Confirms that ordinary gameplay reads the cached closed-panel state instead of forcing layout.
    if (controllerUiDebug) lines.push(`Controller UI cache: panels=${controllerUiDebug.knownPanels} active=${controllerUiDebug.stackDepth} top=${controllerUiDebug.panelId || 'none'} nest=${controllerUiDebug.groupDepth || 0}:${controllerUiDebug.groupId || 'root'} target=${controllerUiDebug.targetId || controllerUiDebug.targetText || 'none'}`);
    const farmExpansion = window.FarmExpansion?.debugSnapshot?.(); // Mobile-readable world deadline and work tiles.
    if (farmExpansion) lines.push('Farm expansion: ' + JSON.stringify(farmExpansion));
    const gridDebug = window.GridTileAccessors?.debugSnapshot?.(); // Makes building-footprint cache effectiveness visible during movement without a console.
    if (gridDebug) lines.push(`Building footprint cache: builds=${gridDebug.buildingFootprintCacheBuilds} hits=${gridDebug.buildingFootprintCacheHits}`);
    const farmhouseLightingDebug = window.FarmhouseFlatLighting?.debugSnapshot?.(); // Player farmhouse scene tagging and flat-overlay installation diagnostics for mobile testers.
    if (farmhouseLightingDebug) lines.push(`Farmhouse lighting: installed=${farmhouseLightingDebug.installed} playerScenes=${farmhouseLightingDebug.playerFarmhouseSceneCount} overlay=${farmhouseLightingDebug.overlayLightingAuthority} activePlayerHouse=${activeScene?.userData?.hobunjiPlayerFarmhouseInterior === true}`);
    const heldRenderDebug = window.HeldObjectRenderOrder?.snapshot?.(); // Exposes the retained selective-x-ray render mode and pass counters on mobile.
    if (heldRenderDebug) lines.push(`Held replay: mode=${heldRenderDebug.mode} ground=${heldRenderDebug.groundMeshes} interiorFloor=${heldRenderDebug.interiorFloorMeshes ?? 0} cavernShell=${heldRenderDebug.topFaceGroundMeshes ?? 0} farmhouseFloor=${heldRenderDebug.farmhouseFloorMeshes ?? 0} held=${heldRenderDebug.heldMeshes} footWater=${heldRenderDebug.waterOccludedMeshes ?? '-'}/${heldRenderDebug.waterReplayMeshes ?? '-'}/${heldRenderDebug.waterReplays ?? '-'} stencil=${heldRenderDebug.stencilBits ?? '-'} skips=${heldRenderDebug.missingStencilFootReplaySkips ?? '-'} passes=${heldRenderDebug.baseWorldRenders}/${heldRenderDebug.selectiveOverlays}/${heldRenderDebug.nonGroundDepthReplays}/${heldRenderDebug.groundDepthRestores} surfaceComposer=${heldRenderDebug.surfaceOcclusionComposer?.version ?? '-'}:${heldRenderDebug.surfaceOcclusionComposer?.consumers?.join(',') ?? '-'} waterDepthAlpha=${heldRenderDebug.surfaceOcclusionComposer?.waterDepthAlphaThreshold ?? '-'}`);
    if (heldRenderDebug) lines.push(`Opaque water/slush (no replays): ${heldRenderDebug.opaqueWaterNoReplays ? 'ON' : 'off'} | bypass frames=${heldRenderDebug.opaqueNoReplayFrames ?? 0} | changed materials=${heldRenderDebug.opaqueSurfaceMaterials ?? 0} | clear water=${heldRenderDebug.clearWaterNoReplays ? (heldRenderDebug.clearWaterVisible ? 'ON (visible)' : 'ON') : 'off'}`);
    if (heldRenderDebug) lines.push(`Actor x-ray: ${heldRenderDebug.allActorXrayDisabled ? 'ALL OFF (fast path)' : 'enabled categories'} | bypass frames=${heldRenderDebug.actorXrayBypassFrames ?? 0} | wet portrait-only frames=${heldRenderDebug.actorXrayWaterOnlyFrames ?? 0}`); // Distinguishes genuine disabled mode from the ordinary presentation work.
    if (heldRenderDebug?.slushSinglePassEnabled) lines.push(`Flat slush tint + depth: combined draws=${heldRenderDebug.slushSinglePassDraws} | fallback wet frames=${heldRenderDebug.slushSinglePassFallbacks} | last=${heldRenderDebug.slushSinglePassLastResult}`);
    if (heldRenderDebug) lines.push(`Water-only traversal pruning: ${heldRenderDebug.waterOnlyBranchPruneEnabled ? 'on' : 'off'} | frames=${heldRenderDebug.waterOnlyPrunedFrames ?? 0} | branches=${heldRenderDebug.waterOnlyPrunedBranches ?? 0} | conservative fallbacks=${heldRenderDebug.waterOnlyPruneFallbacks ?? 0}`);
    if (heldRenderDebug) lines.push(`Mixed water traversal: ${heldRenderDebug.mixedWaterBranchPruneEnabled ? 'on' : 'off'} frames=${heldRenderDebug.mixedWaterPrunedFrames ?? 0} branches=${heldRenderDebug.mixedWaterPrunedBranches ?? 0} visited=${heldRenderDebug.mixedWaterVisited ?? 0} fallbacks=${heldRenderDebug.mixedWaterPruneFallbacks ?? 0}; shared registry ancestry: ${heldRenderDebug.replayRegistryMemoEnabled ? 'on' : 'off'} reads=${heldRenderDebug.registryAncestorReads ?? 0} hits=${heldRenderDebug.registryAncestorHits ?? 0} front lists reused=${heldRenderDebug.frontRegistryReuses ?? 0}`);
    if (heldRenderDebug) lines.push(`Held classification fallback: ${heldRenderDebug.slowClassificationFallbackEnabled ? '3s pilot' : '750ms'} scans=${heldRenderDebug.classificationFullScans ?? 0} forced=${heldRenderDebug.classificationForcedScans ?? 0} explicit invalidations=${heldRenderDebug.classificationExplicitInvalidations ?? 0} auxiliary scene bypasses=${heldRenderDebug.auxiliarySceneBypassRenders ?? 0}`);
    if (heldRenderDebug) lines.push(`Local X-ray ring: ${heldRenderDebug.localReplayRingEnabled ? `${2 * (heldRenderDebug.localReplayTileRadius ?? 1) + 1}x${2 * (heldRenderDebug.localReplayTileRadius ?? 1) + 1} player tiles` : 'legacy camera range'} | distant parts kept in ordinary depth=${heldRenderDebug.localReplayRingSkips ?? 0}`);
    const shadowPolicy = window.ShadowMapRefreshThrottle?.snapshot?.(); // Mobile report distinguishes requested policy from the actual renderer flag.
    if (shadowPolicy) lines.push(`Real-time shadows: ${shadowPolicy.shadowRenderingEnabled ? 'on' : 'off'} | active map=${shadowPolicy.activeShadowMap} | refreshes=${shadowPolicy.refreshes}`);
    if (heldRenderDebug) lines.push(`Conditional replay savings: empty replay transactions=${heldRenderDebug.emptyHeldReplayTransactionsAvoided ?? 0} | empty depth=${heldRenderDebug.emptyOrdinaryDepthPassesAvoided ?? 0} | shared scene walks=${heldRenderDebug.ordinaryDepthSceneWalksAvoided ?? 0}`); // Lifetime counts, no per-frame logging.
    if (heldRenderDebug) lines.push(`Held replay budget: offscreen=${heldRenderDebug.baseOffscreenFiltered ?? '-'}/${heldRenderDebug.baseReplayCandidates ?? '-'} groupScissors=${heldRenderDebug.groupScissors ?? '-'} replays scissored/fullscreen=${heldRenderDebug.scissoredReplays ?? '-'}/${heldRenderDebug.fullscreenReplays ?? '-'} lastReplay=${heldRenderDebug.lastReplayDecision ?? '-'} fullscreenReasons=${Object.entries(heldRenderDebug.fullscreenReasons || {}).map(([k, v]) => k + ':' + v).join(',') || 'none'} fullscreenMeshes=${Object.entries(heldRenderDebug.fullscreenMeshes || {}).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => k + ':' + v).join(',') || 'none'} lastPassReason=${heldRenderDebug.lastHeldFullscreenReason ?? '-'} nearPlaneClipped=${heldRenderDebug.nearPlaneClippedBoxes ?? '-'} scissorCoverage=${heldRenderDebug.lastReplayScissorCoverage ?? '-'}`); // Mobile A/B proof that the ordinary-depth replay is filtered and individually bounded.
    if (heldRenderDebug) lines.push(`Held shell depth mask: draws=${heldRenderDebug.shellMaskedDepthDraws ?? 0} opaqueMaterialWritesAvoided=${heldRenderDebug.shellOpaqueMaterialWritesAvoided ?? 0}`); // Mobile counters distinguish the fast GPU-masked shell path from the fallback material transaction.
    if (heldRenderDebug) lines.push(`Ordinary held depth: clears avoided=${heldRenderDebug.ordinaryDepthClearsAvoided ?? 0} redundant leaves skipped=${heldRenderDebug.ordinaryDepthLeavesSkipped ?? 0}; floor x-ray scope=holder tile + 8 neighbors`); // Explains the bounded floor exception and actual saved replay work.
    const sightWork = window.EnemySearchAI?.debugSnapshot?.(); // Copyable hostile-perception cadence and query counts.
    const hitboxWork = window.__rangedDebug?.hitboxWork; // Counts reticle/AI reuse against the same game frame.
    const projectileBroadphase = window.CombatProjectileBroadphase?.debugSnapshot?.(); // Candidate counts, not inferred FPS.
    if (sightWork || hitboxWork || projectileBroadphase) lines.push(`Combat CPU work: sight=${JSON.stringify(sightWork || null)} hitboxes=${JSON.stringify(hitboxWork || null)} projectileBroadphase=${JSON.stringify(projectileBroadphase || null)}`);
    const slots = window.BanditCombat?.slotWork?.(); // Read the tactical reservation counters only when reporting.
    const lungeStamps = window.CombatLungeTrails?.debugSnapshot?.();
    const projectileTrails = window.CombatProjectileTrails?.debugSnapshot?.(); // One centerline upload, no CPU extrusion.
    if (slots || lungeStamps || projectileTrails) lines.push('Combat crowd and VFX: ' + JSON.stringify({slots, lungeStamps, projectileTrails}));
    const rangedSight = window.RangedHudReticle; // Explicit report only; never adds work to ordinary gameplay frames.
    lines.push('Ranged HUD reticle: ' + JSON.stringify(rangedSight ? { ...rangedSight.snapshot?.(), ...rangedSight.diagnostics?.() } : { moduleLoaded: false }));
    // Capture on demand so the melee orbit comparison can be diagnosed on mobile without console access.
    try {
      const attackOrbit = window.HobunjiAttackArmReachDebug?.snapshot?.(); // Current authored tool orbit, including the experimental melee setting.
      if (attackOrbit) lines.push('Attack pose orbit: ' + JSON.stringify(attackOrbit));
    } catch (error) { lines.push('Attack pose orbit: unavailable (' + String(error?.message || error) + ')'); }
    const comboPursuit = window.Combat?.comboData?.lastPursuit; // Explicit capture only; no extra combat-frame work.
    const comboImpact = window.Combat?.comboData?.lastManeuver;
    if (comboPursuit || comboImpact) lines.push(`Combo pursuit: ${JSON.stringify({lastCompleted:comboPursuit || null,lastImpact:comboImpact || null})}`);
    const lungeSweepDebug = window.HobunjiCombatCameraAlignment?.debugSnapshot?.(); // Capture on request, not in the combat hot path.
    if (lungeSweepDebug) lines.push('Melee lunge sweep: ' + JSON.stringify({ version: lungeSweepDebug.version, earlyStops: lungeSweepDebug.lungeEarlyStopCount, latestWork: lungeSweepDebug.lastLungeSweepWork, lastStop: lungeSweepDebug.lastLungeSweep, lastLunge: lungeSweepDebug.lastLunge, attackReach: lungeSweepDebug.attackReach, error: lungeSweepDebug.lastError }));
    const projectilePool = window.__rangedDebug?.projectilePool; // Inspect resource reuse without devtools.
    const matrixCensus = window.WorldRenderPipeline?.sceneMatrixCensus?.(activeScene); // Explicit user capture only; no diagnostic traversal during gameplay.
    if (matrixCensus) lines.push(`Scene matrix census (outside render scopes): ${JSON.stringify(matrixCensus)}`);
    if (performanceWindow) {
      const p = performanceWindow; // Human-readable summary plus machine-readable timing buckets.
      lines.push(`Performance window: ${p.completeFrames} frames, ${p.fps ?? '-'} FPS, driver mean/p90 ${p.gameLoop?.meanMs ?? '-'}/${p.gameLoop?.p90Ms ?? '-'}ms, frame interval mean/p90 ${p.frameIntervals?.meanMs ?? '-'}/${p.frameIntervals?.p90Ms ?? '-'}ms, ${p.reason}`);
      lines.push(`Gameplay performance window (before probe renders): ${JSON.stringify(p)}`);
    }
    else lines.push('Gameplay performance window: unavailable; re-arm after the performance runtime loads.');
    if (worldCaptureAtClick) lines.push(`World frame capture (one-shot, before probe renders): ${JSON.stringify(worldCaptureAtClick)}`);
    else lines.push('World frame capture: unavailable for this arm/area; allow a gameplay frame after arming Pixel Probe before tapping.');
    const propBatches = window.ZonePropRenderBatches?.snapshot?.(); // Inspect draw savings and alpha-proof backlog.
    if (projectilePool) lines.push(`Projectile pools: ${JSON.stringify(projectilePool)}`);
    if (propBatches) lines.push(`Wilderness prop batches: ${JSON.stringify(propBatches)}`);
    const engravings = window.EngravingRenderBatches?.snapshot?.();
    if (engravings) lines.push(`Engraving batches: ${JSON.stringify(engravings)}`);
    const treeMatrices = window.FoliageGenerator?.identityTreeMatrixStats?.(); // Counts actual matrix shortcut executions, not just visible draws.
    if (treeMatrices) lines.push(`Static tree matrices: ${JSON.stringify(treeMatrices)}`);
    const treeBatches = window.WildernessTreeInstancer?.snapshot?.(); // On-demand mobile A/B: spatial cells, key hits, uploads and retired buffers.
    if (treeBatches) lines.push(`Wilderness tree instances: ${JSON.stringify(treeBatches)}`);
    const instanceRegistry = window.InstancedMeshBounds?.snapshot?.(); // On-demand stats for active-map index and fallback behavior.
    if (instanceRegistry) lines.push(`Instanced scene registry: ${JSON.stringify(instanceRegistry)}`);
    const actionCoins = window.ActionArchIcons?.debugSnapshot?.(); // Only explicit diagnostic capture reads the combat UI.
    if (actionCoins) lines.push(`Combat coins: builds=${actionCoins.coinBuilds ?? 0} reuses=${actionCoins.coinReuses ?? 0}`);
    const brickLod = window.InstancedBrickLod?.snapshot?.(); // Far brick meshes drawn with the octant hull and triangles avoided.
    if (brickLod?.frames) lines.push(`Brick LOD: ${JSON.stringify(brickLod)}`);
    if (wallAtClick?.enrolled) {
      lines.push(`Static wall matrix subtrees (at click): ${JSON.stringify({ ...wallAtClick, audit: worldCaptureAtClick?.mainStaticWallAudit?.audit ?? null })}`);
    }
    const wallBatches = window.DenseForestWallBatches?.snapshot?.(); // Cloud Forest wall merge + distance LOD split (far/near trees, triangles avoided).
    if (wallBatches?.frames) lines.push(`Dense wall batches: ${JSON.stringify({ ...wallBatches, liteTwins: window.FoliageGenerator?.liteTreeStats?.() || null })}`);

    const waterFootLines = _pixelProbeWaterFootContactLines(activeScene, currentArea, playerMesh); // Used to distinguish real foot/water intersection from camera-perspective illusions on mobile.
    if (waterFootLines) lines.push(...waterFootLines);
    const controllerDebug = window.HOBUNJI_CONTROLLER_STATUS; // Published by game.js so controller ownership and raw browser mapping are copyable on mobile.
    if (controllerDebug) {
      const axis = stick => `${Number(stick?.x || 0).toFixed(2)},${Number(stick?.y || 0).toFixed(2)}`;
      lines.push(controllerDebug.connected
        ? `Controller: #${controllerDebug.index} ${controllerDebug.id} mapping=${controllerDebug.mapping} owner=${controllerDebug.owner} LS=${axis(controllerDebug.move)} RS=${axis(controllerDebug.look)}`
        : 'Controller: not detected');
    }
    const controllerAuthority=window.ControllerInput?.getDebug?.(); // On-demand mobile diagnostics; never polls hardware.
    if(controllerAuthority)lines.push(`Controller authority: cadence=${controllerAuthority.cadenceOwner} pads=${controllerAuthority.padCount}/${controllerAuthority.rawPadCount??controllerAuthority.padCount} filters=${controllerAuthority.padFilters?.map(f=>f.name+':'+f.errors).join(',')||'none'}`);
    lines.push(...(window.SceneReadyPoller?.debugReportLines?.()||[])); // Shared readiness owner formats its own report.
    const inputClaimDebug=window.WorldActionInputClaims?.snapshot?.(); // Makes contextual suppression of weapon/tool inputs visible in mobile Pixel Probe reports.
    if(inputClaimDebug){
      const claims=inputClaimDebug.claims?.map?.(claim=>`${claim.actionId}→${claim.label}@${claim.ownerId}`).join(', ')||'none';
      const pressed=inputClaimDebug.pressed?.map?.(claim=>`${claim.actionId}@${claim.ownerId}`).join(', ')||'none';
      lines.push(`World input claims: ${claims} · pressed=${pressed} · rev=${inputClaimDebug.revision}`);
      const physical = inputClaimDebug.lastPhysical; // Shows the chosen world or equipment binding after collision arbitration.
      if (physical) lines.push(`Last physical input: ${physical.source} → ${physical.actionId} (${physical.phase})`);
      const route = inputClaimDebug.lastRoute; // Latest device-neutral owner decision is included in the copyable mobile diagnostic report.
      const contextualPresses = inputClaimDebug.contextPresses?.map?.(press => `${press.pressId}:${press.actionId}→${press.label}`).join(', ') || 'none'; // Physical device owners remain visible even after their prompt disappears.
      lines.push(`Gameplay input: attackBlocked=${!!inputClaimDebug.attackBlocked} · contextPresses=${contextualPresses} · interruptedHolds=${inputClaimDebug.interruptedHolds?.join(', ') || 'none'} · last=${route ? `${route.actionId}/${route.phase}→${route.ownerId} (${route.source})` : 'none'}`);
    }
    const boulderShellDebug = window.ZoneTerrainFeatures?.boulderShellSnapshot?.(); // Copyable proof that streamed chunks reuse one map-wide boulder index instead of rescanning the map.
    if (boulderShellDebug) {
      lines.push(`Boulder shells: indexBuilds=${boulderShellDebug.indexBuilds} cacheHits=${boulderShellDebug.indexHits} gridTilesScanned=${boulderShellDebug.gridTilesScanned} chunkBuilds=${boulderShellDebug.shellBuilds}`);
    }
    const objectSfxDebug = window.AudioSystem?.objectSfxDebugSnapshot?.(); // Makes tool-cue preload/lookup state visible without requiring a mobile console.
    if (objectSfxDebug) {
      const lastCue = objectSfxDebug.last;
      const ready = objectSfxDebug.preloads.filter(entry => entry.readyState >= 2).length;
      const lastCueAgeMs = lastCue ? Math.max(0, Math.round(performance.now() - lastCue.atMs)) : null; // Distinguishes a recent tool cue from unrelated companion footsteps.
      lines.push(`Tool SFX: preload ready=${ready}/${objectSfxDebug.preloads.length} last=${lastCue ? `${lastCue.key}/${lastCueAgeMs}ms ago found=${lastCue.found} preloaded=${lastCue.preloaded} readyState=${lastCue.readyState}` : 'none'}`);
    }
    const wagonDebug = window.WagonPrototype?.debugSnapshot?.(); // One snapshot of the live wagon's audio and saved cargo.
    if (wagonDebug?.audio) lines.push('Wagon SFX: ' + JSON.stringify(wagonDebug.audio));
    if (wagonDebug?.cargo) lines.push('Wagon cargo: live=' + JSON.stringify(wagonDebug.cargo)
      + ' saved=' + JSON.stringify(wagonDebug.savedCargo) + ' restoring=' + wagonDebug.cargoRestoring
      + ' unsaved=' + wagonDebug.cargoSaving);
    const wingflapDebug = window.AudioSystem?.wingflapSfxDebugSnapshot?.(); // Low-cost flight-footstep readout in the mobile copyable Pixel Probe.
    if (wingflapDebug) {
      const last = wingflapDebug.last;
      const ageMs = last ? Math.max(0, Math.round(performance.now() - last.atMs)) : null;
      const rejected = wingflapDebug.lastRejection; // Exposes silent attempts and their range even if no sample could start.
      lines.push(`Flying wing SFX: attempts=${wingflapDebug.attempts ?? '-'} played=${wingflapDebug.requests} active=${wingflapDebug.active ?? '-'} suppressed=${wingflapDebug.suppressed} last=${last ? `${last.actor}/${last.size} ${last.url.split('/').pop()} pitch=+${last.pitchSemitones}st rate=${last.playbackRate}x gain=${last.volume} distance=${last.distanceTiles ?? '-'}/${last.earshotTiles ?? '-'}tiles falloff=${last.attenuationPower === 1 ? 'linear' : last.attenuationPower ?? '-'} route=${last.backend ?? '-'} echo=${last.wetRoute ?? '-'}:${last.wetPreset ?? '-'} wet=${last.wetGain ?? '-'} age=${ageMs}ms` : 'none'}`);
      if (rejected) lines.push(`Flying wing SFX rejected: ${rejected.actor} ${rejected.reason} distance=${rejected.distanceTiles ?? '-'}/${rejected.earshotTiles ?? '-'}tiles age=${Math.max(0, Math.round(performance.now() - rejected.atMs))}ms`);
    }
    const combatSfxDebug = window.AudioSystem?.combatSfxDebugSnapshot?.(); // Copyable proof of the chosen swing/impact/block cue on mobile.
    if (combatSfxDebug) {
      const lastCue = combatSfxDebug.last;
      const ready = combatSfxDebug.preloads.filter(entry => entry.readyState >= 2).length;
      const ageMs = lastCue ? Math.max(0, Math.round(performance.now() - lastCue.atMs)) : null;
      lines.push(`Combat SFX: preload ready=${ready}/${combatSfxDebug.preloads.length} last=${lastCue ? `${lastCue.key}/${ageMs}ms ago detail=${JSON.stringify(lastCue.detail)} preloaded=${lastCue.preloaded} readyState=${lastCue.readyState}` : 'none'}`);
      const impact = combatSfxDebug.lastWeaponImpact; // Preserve the last impact even when a subsequent swing overwrites the ordinary cue report.
      if (impact) lines.push(`Weapon impact: ${impact.key} ${impact.status} area=${impact.areaId || '-'} listener=${impact.listenerArea || '-'} height=${impact.worldY ?? '-'} vertical=${impact.verticalTiles ?? '-'} gain=${impact.gain ?? '-'} age=${Math.max(0, Math.round(performance.now() - impact.atMs))}ms`);
      const spatial = combatSfxDebug.spatial; // Copyable world-origin evidence for mobile testing at cliffs/ravines.
      if (spatial) lines.push(`Combat origin: ${spatial.source} area=${spatial.area || '-'} horizontal=${Number(spatial.horizontalTiles).toFixed(1)} tiles vertical=${Number(spatial.verticalTiles).toFixed(1)} tiles 3D=${Number(spatial.distanceTiles).toFixed(1)} tiles gain=${spatial.gain} pan=${spatial.panX} HRTFxyz=${spatial.position3d ? `(${Object.values(spatial.position3d).map(v => Number(v).toFixed(2)).join(',')})` : 'none'}`);
      lines.push(`Combat direction: backend=${combatSfxDebug.backend || 'unknown'} HRTF starts=${combatSfxDebug.spatialStarts || 0} native fallbacks=${combatSfxDebug.nativeFallbacks || 0} active HRTF=${combatSfxDebug.activeRoutes || 0} decoded=${combatSfxDebug.decoded || 0} decoding=${combatSfxDebug.decoding || 0} queued=${combatSfxDebug.queued || 0} decode errors=${combatSfxDebug.decodeFailures || 0} lastError=${combatSfxDebug.spatialError || '-'}`);
    }
    const chargedBreakerDebug = window.Combat?.chargedBreakerDebug?.snapshot?.(); // Used to verify visible pose charge and its derived lunge/control stats on mobile.
    if (chargedBreakerDebug) {
      const release = chargedBreakerDebug.lastRelease;
      lines.push(`Charged Breaker: active=${chargedBreakerDebug.active ? 1 : 0} regenLock=${chargedBreakerDebug.staminaRegenBlocked ? 1 : 0} cost=${Number(chargedBreakerDebug.staminaCostCommitted || 0).toFixed(2)}/${Number(chargedBreakerDebug.staminaCostTarget || 0).toFixed(2)} actual=${Number(chargedBreakerDebug.staminaCostActual || 0).toFixed(2)} held=${Number(chargedBreakerDebug.heldSeconds || 0).toFixed(2)}s pose=${Math.round(Number(chargedBreakerDebug.poseCharge || 0) * 100)}% glowTier=${Number(chargedBreakerDebug.glowOverlayLevel || 0)} flare=${Number(chargedBreakerDebug.glowFlareTier || 0)}:${Math.round(Number(chargedBreakerDebug.glowFlare || 0) * 100)}%${release ? ` last=[pose ${Math.round(Number(release.poseCharge || 0) * 100)}% lunge ${(Number(release.lungePx || 0) / Math.max(1, Number(deps.TILE) || 1)).toFixed(2)}t cone ${Number(release.halfConeDeg || 0).toFixed(1)}° knockback ${Number(release.knockbackPxS || 0).toFixed(0)}px/s gravityResist ${Math.round(Number(release.pitchDistanceResistance || 0) * 100)}% directFlight ${Math.round(Number(release.directFlightStrength || 0) * 100)}%]` : ''}`);
    }
    const flurryDebug = window.Combat?.flurryDebug?.snapshot?.(); // Used to verify the held Flurry glow ramp and strike count without developer tools.
    if (flurryDebug) {
      lines.push(`Accelerating Flurry: active=${flurryDebug.active ? 1 : 0} held=${Number(flurryDebug.heldSeconds || 0).toFixed(2)}s glow=${Math.round(Number(flurryDebug.glowIntensity || 0) * 100)}% strikes=${Number(flurryDebug.strikes || 0)}`);
    }
    const weaponGlowDebug = window.Combat?.weaponChargeGlow?.snapshot?.(); // Used to show which held technique currently owns the shared Counter-Shield-style silhouette glow.
    if (weaponGlowDebug?.requests?.length) {
      lines.push(`Weapon charge glow: ${weaponGlowDebug.requests.map(request => `${request.label || request.owner} ${Math.round(Number(request.intensity || 0) * 100)}% / ${Math.round(Number(request.expansion || 0) * 100)}% expansion`).join(', ')}`);
    }
    const chargeRenderDebug = window.AnimalVoiceIndependentPlayback?.debugSnapshot?.().chargeRendering; // On-demand mobile evidence for cooperative DSP and cache reuse.
    if (chargeRenderDebug) lines.push(`Charge audio: cached=${chargeRenderDebug.cachedVariants} hits=${chargeRenderDebug.cacheHits} yields=${chargeRenderDebug.yields} maxSlice=${Number(chargeRenderDebug.maxSliceMs || 0).toFixed(1)}ms · ${chargeRenderDebug.latestChange}`);
    const furnitureCraftingDebug = window.CraftingPanel?.debugSnapshot?.(); // Copyable mobile evidence for material requirements and the world mastery gate.
    if (furnitureCraftingDebug) lines.push(`Furniture crafting: ${JSON.stringify({ latestChange: furnitureCraftingDebug.latestChange, recipes: furnitureCraftingDebug.recipes.length, advancedLoom: furnitureCraftingDebug.recipes.find(recipe => recipe.key === 'advancedLoomFurnitureBlueprint') })}`);
    const attackTiming = window.Combat?.attackTimingSnapshot?.(); // On-demand report independent of voice startup or mute state.
    if (attackTiming) {
      const controller = attackTiming.controller;
      lines.push(`Attack timing: ${JSON.stringify({ ...attackTiming, controller: controller ? { cadenceOwner: controller.cadenceOwner, lastPollGapMs: controller.lastPollGapMs, maxPollGapMs: controller.maxPollGapMs, longPollGaps: controller.longPollGaps } : null })}`);
    }
    const combatVoiceDebug = window.CombatVocalizations?.debugSnapshot?.(); // Reports retained winded NPCs after leaving an area.
    if (combatVoiceDebug) {
      lines.push(`Combat voices: tracked NPC breathers=${combatVoiceDebug.trackedNpcBreathers}; attack delay=${Number(combatVoiceDebug.attackStartDelayS || 0).toFixed(3)}s; queued inputs=${(combatVoiceDebug.queuedAttacks || []).join(',') || 'none'}`);
      lines.push(`Combat voice modulation: ${JSON.stringify({ latestChange: combatVoiceDebug.latestChange, modulation: combatVoiceDebug.modulation, breath: combatVoiceDebug.lastBreath, dodge: combatVoiceDebug.lastDodge, failure: combatVoiceDebug.failedPlayback })}`);
      const vocalRenderer = window.AnimalVoiceIndependentPlayback?.debugSnapshot?.(); // Captures the real browser backend and last requested pitch without desktop devtools.
      if (vocalRenderer) lines.push(`Vocal pitch renderer (last clip): ${JSON.stringify({ backend: vocalRenderer.backend, lastUrl: vocalRenderer.lastUrl, lastPitchSemitones: vocalRenderer.lastPitchSemitones, contextState: vocalRenderer.contextState })}`);
    }
    const animalVoiceDebug = window.AnimalVocalizations?.debugSnapshot?.(); // Copyable proof of semantic intent routing on mobile.
    if (animalVoiceDebug) {
      const last = animalVoiceDebug.last;
      lines.push(`Animal voices: requested=${animalVoiceDebug.requested} rendered=${animalVoiceDebug.rendered} nods=${animalVoiceDebug.pulsed} nodding=${animalVoiceDebug.pulsing} maxNod=${animalVoiceDebug.maxHeadNodDeg}° startLag=${animalVoiceDebug.lastStartLatencyMs ?? 'none'}ms suppressed=${animalVoiceDebug.suppressed} active=${animalVoiceDebug.active} last=${last ? `${last.kind}/${last.reason || 'none'}/${last.species}` : 'none'}`);
    }
    // The collision owner formats its own mobile report; the probe is the shell.
    lines.push(...(window.WorldCollision?.debugReportLines?.(currentArea, performanceWindow?.worldCollision)||[]));
    const volumeDebug = window.NearbyVolumeCollision?.debugSnapshot?.(); // Makes local precise-cover state copyable on mobile without developer tools.
    if (volumeDebug) {
      const blocked = volumeDebug.lastBlock ? `${volumeDebug.lastBlock.kind}:${volumeDebug.lastBlock.object}@${volumeDebug.lastBlock.distanceWorld}u/${volumeDebug.lastBlock.ageMs}ms` : 'none';
      const flags = volumeDebug.options || {};
      lines.push(`Nearby cover: enabled=${flags.enabled} projectiles=${flags.projectiles} alpha=${flags.textureAlpha} mode=${volumeDebug.mode} radius=${volumeDebug.radiusTiles}t cached=${volumeDebug.candidates} segment=${volumeDebug.lastSegmentCandidateCount}/${volumeDebug.maxSegmentCandidateCount} refreshes=${volumeDebug.refreshCount} rebuild=${volumeDebug.lastRebuildMs}ms rays=${volumeDebug.testedRayCount} rayWork=${volumeDebug.lastSegmentMs}/${volumeDebug.maxSegmentMs}ms tileTrees=${volumeDebug.skippedTileCoverCount} leafCards=${volumeDebug.skippedLeafCardCount} lastBlock=${blocked}`);
    }
    const obstacleRoutes = window.GroundObstacleAvoidance?.debugSnapshot?.(); // Bounded route status is copyable on mobile, including failed or stale plans.
    if (obstacleRoutes) {
      const footRoute = obstacleRoutes.foot || {};
      const mountRoute = obstacleRoutes.mounted || {};
      const shared = obstacleRoutes.shared; // Copyable counters distinguish cache amortization from local search spikes.
      if (shared) lines.push(`Shared ground navigation: chunks=${shared.cachedChunks} builds=${shared.fieldBuilds} cells=${shared.fieldCellsScanned ?? '-'} hits=${shared.fieldHits} rayProbesSaved=${shared.rayProbesSaved} nativeRaySamples=${shared.nativeRaySamples} nativeSegmentChecks=${shared.nativeSegmentChecks ?? '-'} searches=${shared.searches} nodes=${shared.nodes} npcSearches=${shared.npcSearches} npcBudgetSkips=${shared.npcBudgetSkips} gradientRoutes=${shared.gradientRoutes}; ${shared.latestChange}`);
      const footSide = footRoute.side > 0 ? 'right' : footRoute.side < 0 ? 'left' : 'none'; // Exposes the contact slide direction on phones.
      lines.push(`Ground steering: foot=${footRoute.status || '-'} blocked=${!!footRoute.blocked} side=${footSide} contact=${Number(footRoute.contactTiles || 0).toFixed(3)}t plans=${footRoute.plans ?? 0} mount=${mountRoute.status || '-'} blocked=${!!mountRoute.blocked} waypoint=${mountRoute.waypoint ? mountRoute.waypoint.col + ',' + mountRoute.waypoint.row : '-'} plans=${mountRoute.plans ?? 0}`);
    }
    const mountedRide = window.Mounts?.ridingDebug; // Mount speed, wheat, jump state and voice cadence are copyable on phones.
    if (mountedRide && window.Mounts?.rideState !== 'none') {
      lines.push(`Mount riding: state=${window.Mounts.rideState} cruise=${mountedRide.cruise} speed=${Number(mountedRide.speedPxS || 0).toFixed(1)}px/s coasting=${!!mountedRide.coasting} brake=${!!mountedRide.braking} throttle=${!!mountedRide.throttle} vaultBodyPitch=${Number(mountedRide.vaultBodyPitchDeg || 0).toFixed(1)}deg wheat=${mountedRide.wheatRemaining}/6 boost=${Number(mountedRide.boostSeconds || 0).toFixed(2)}s momentum=${Math.round((mountedRide.wheatBoostStrength || 0)*100)}% grace=${Number(mountedRide.wheatBoostHoldSeconds || 0).toFixed(2)}s cap=${Number(mountedRide.wheatPeakPxS || 0).toFixed(1)} crawl=${Number(mountedRide.minimumSpeedPxS || 0).toFixed(1)} target=${Number(mountedRide.wheatTargetPxS || 0).toFixed(1)} combatBurst=${Number(mountedRide.combatBoostSeconds || 0).toFixed(2)}s/x${Number(mountedRide.combatBoostMultiplier || 1).toFixed(2)} windup=${mountedRide.windupOwner || '-'} paid=${Math.round((mountedRide.windupSpentFraction || 0)*100)}% x${Number(mountedRide.windupMultiplier || 1).toFixed(2)} momentumDamage=x${Number(mountedRide.meleeDamageMultiplier || 1).toFixed(2)} orbit=${mountedRide.orbitActive ? (mountedRide.orbitTarget || '-') : '-'} radius=${Number(mountedRide.orbitRadiusPx || 0).toFixed(0)}px recharge=${Number(mountedRide.rechargeSeconds || 0).toFixed(1)}s hops=${mountedRide.autoRockJumps}/${mountedRide.manualJumps} jumping=${mountedRide.jumping} boosts=${mountedRide.boosts} whistle=${mountedRide.lastWhistle || '-'} breath=${mountedRide.lastBreath ?? '-'} input=${mountedRide.claimed}`);
    }
    if (mountedRide && window.Mounts?.rideState !== 'none') {
      const mountActor = window.Mounts.rideEntity; // Distinguish physical heading from camera-relative sprite rotation.
      const mountDeg = value => Number.isFinite(value) ? (value * 180 / Math.PI).toFixed(1) : '-';
      lines.push(`Mount steering: owner=${mountedRide.steeringOwner || '-'} cameraAlign=${!!mountedRide.cameraAlignForward} reinsHeld=${!!mountedRide.reinsHeld} cruiseEnabled=${!!mountedRide.cruiseEnabled} intended=${Number(mountedRide.cruiseHeadingDeg || 0).toFixed(1)}deg heading=${mountDeg(window.Mounts.heading)}deg facing=${mountDeg(mountActor?.facing)}deg rootYaw=${mountDeg(mountActor?.groupRot)}deg spriteYaw=${mountDeg(mountActor?.pngRot)}deg correction=${mountActor?.perpState?.pixelProbeDebug?.correctiveSource || '-'}`);
      if (mountedRide.lastVault) lines.push(`Mount vault: ${JSON.stringify(mountedRide.lastVault)}`); // Phone-readable committed pitch, earned speed, travel and actual landing elevation.
      lines.push(`Mount speed sources: playerRun=${Number(mountedRide.playerRunSpeedPxS || 0).toFixed(1)}px/s unboostedRiding=${Number(mountedRide.topSpeedPxS || 0).toFixed(1)}px/s wheatPeak=${Number(mountedRide.wheatPeakPxS || 0).toFixed(1)}px/s (live player run x1.1 x training x1.42 for wheat)`); // Phone-visible proof of current speed inheritance independent of actual coasting velocity.
    }
    const lastEnemyPursuit = window.__enemyPursuitSpeedDebug; // Shared hostile mover publishes the latest ordinary chase, without a frame-level console.
    if (lastEnemyPursuit?.lastEnemyId) {
      lines.push(`Enemy pursuit: last=${lastEnemyPursuit.lastEnemyId} requested=${Number(lastEnemyPursuit.lastRequestedPxS || 0).toFixed(1)}px/s resolved=${Number(lastEnemyPursuit.lastResolvedPxS || 0).toFixed(1)}px/s floor=${Number(lastEnemyPursuit.targetPxS || 0).toFixed(1)}px/s`);
    }
    const mountedMelee = window.Combat?.mountedCombat?.debug; // Mobile diagnostics for fixed one-off strikes and their combo-mastery momentum.
    if (mountedMelee && window.Mounts?.rideState === 'mounted') {
      lines.push(`Mounted melee: attempted=${mountedMelee.attempts} strikes=${mountedMelee.strikes} last=${JSON.stringify(mountedMelee.lastHit || null)}`);
    }
    const mountSync = window.Mounts?.renderSync; // Used to make rider/carrier drift inspectable from the mobile Debug tab.
    if (mountSync?.active) {
      lines.push(`Mount render sync: pre-pin XZ drift=${mountSync.beforeXzDriftTiles.toFixed(4)} tiles post-pin=${mountSync.afterXzDriftTiles.toFixed(4)} vertical correction=${mountSync.verticalCorrectionTiles.toFixed(4)} tiles; physical support Y=${Number.isFinite(mountSync.surfaceGroundY) ? mountSync.surfaceGroundY.toFixed(4) : 'none'}; late animal render lift=${Number(mountSync.visualLiftY || 0).toFixed(4)}`); // Mobile snapshot distinguishes a bridge's true physical deck from animal-only render offset.
    }
    const climbSafety = window.ClimbSystem?.debug; // Used to diagnose mounted-climb rejection without desktop developer tools.
    if (climbSafety) {
      lines.push(`Climb safety: active=${climbSafety.playerClimbing} mount=${climbSafety.mountRideState} lastBlock=${climbSafety.lastBlockReason || 'none'}${climbSafety.lastBlockReason ? `/${climbSafety.lastBlockRideState}` : ''}${Number.isFinite(climbSafety.lastWallFacingAngle) ? ` wallFacing=${climbSafety.lastWallFacingSource || 'unknown'}:${(climbSafety.lastWallFacingAngle * 180 / Math.PI).toFixed(1)}°/${climbSafety.lastWallFacingCardinal || '?'}` : ''}`);
    }
    const crawl = window.CliffCrawlPresentation?.getDebug?.(); // Report live grip contact and hidden held-object count without desktop devtools.
    if (crawl?.active || crawl?.error) lines.push(`Cliff crawl: route=${crawl.routeId ?? '-'} moving=${!!crawl.moving} handIK=${!!crawl.handRigOwned} footIK=${!!crawl.feetPosed} hiddenHeld=${crawl.hiddenHeldVisuals ?? 0} hook=${!!crawl.hookInstalled}${crawl.error ? ' error=' + crawl.error : ''}`);
    const cliffRegistry = window.CliffElevatedSurfaces?.debugSnapshot?.(); // Scoped CellGrid3D + DynamicSurfaces status for mobile, no console required.
    const cliffGraph = window.CliffRouteNetwork?.debugSnapshot?.(); // Surfaces and route proof must agree after terrain regeneration.
    if (cliffRegistry?.areas?.length || cliffGraph?.areas?.length) {
      const support = cliffRegistry?.areas?.[cliffRegistry.areas.length - 1];
      const route = cliffGraph?.areas?.find?.(item => item.area === support?.area)
        || cliffGraph?.areas?.[cliffGraph.areas.length - 1];
      lines.push(`Cliff navigation: area=${support?.area || route?.area || '-'} handholds=${route?.routes ?? '?'} raised=${support?.balconies ?? route?.balconies ?? '?'} supports=${support?.supportRectangles ?? '?'} unreachablePlateaus=${route?.unreachablePlateaus ?? '?'} unreachableBalconies=${route?.unreachableBalconies ?? '?'} invalidHops=${route?.invalidHops ?? '?'} rejectedRoutes=${route?.rejectedRoutes ?? '?'} error=${cliffRegistry?.lastError || 'none'}`);
      if (climbSafety?.balcony) lines.push(`Cliff player: shelf=${climbSafety.balcony} route=${climbSafety.handholdRoute ?? '-'} node=${climbSafety.handholdNode ?? '-'}`);
    }
    const creatureDeathDebug = window.CreatureDeath?.getDebug?.(); // Used to make interrupted lethal-hit recovery visible in copyable mobile probe reports.
    if (creatureDeathDebug?.lastRecovery) {
      const recovery = creatureDeathDebug.lastRecovery;
      lines.push(`Creature death: RECOVERED ${recovery.creature} at ${recovery.areaId}:${recovery.col},${recovery.row} reason=${String(recovery.reason || 'unknown').split('\n')[0]}`);
    } else if (creatureDeathDebug?.lastBegin) {
      lines.push(`Creature death: last began ${creatureDeathDebug.lastBegin.creature} in ${creatureDeathDebug.lastBegin.areaId || 'unknown area'}; no recovery needed`);
    }
    const buffDom = window.EffectBuffBar?.getDebug?.(); // Mobile report of real writes versus identical-value skips in buff icons.
    const promptDom = window.ActionPromptUI?.getDebug?.(); // Mobile report of real writes versus identical-value skips in contextual action prompts.
    if (buffDom || promptDom) {
      lines.push(`HUD DOM styles: buffs=${buffDom?.appliedWrites ?? 0} writes/${buffDom?.skippedWrites ?? 0} skips, ${buffDom?.rebuilds ?? 0} rebuilds/${buffDom?.refreshes ?? 0} refreshes; prompts=${promptDom?.appliedWrites ?? 0} writes/${promptDom?.skippedWrites ?? 0} skips over ${promptDom?.refreshes ?? 0} refreshes (${promptDom?.visible ? 'visible' : 'hidden'})`);
    }
    const compassDebug = window.NavigationCompass?.getDebug?.(); // Used to verify quest/threat marker bearings and distance scaling on mobile.
    if (compassDebug) {
      const markerText = compassDebug.markers.map(marker => `${marker.source}:${marker.label}@${marker.distanceTiles}t/${marker.sizePx}px/${marker.bearingDeg}°`).join(' ');
      const offAreaWaypoint = compassDebug.offAreaWaypoint ? ` offAreaWaypoint=${compassDebug.offAreaWaypoint.label}@${compassDebug.offAreaWaypoint.zoneId}` : '';
      lines.push(`Compass: ${compassDebug.visible ? 'visible' : 'hidden'} heading=${compassDebug.headingDeg}° markers=${compassDebug.markers.length} offAreaQuests=${compassDebug.offAreaQuestTargets}${offAreaWaypoint}${markerText ? ' ' + markerText : ''}`);
    }
    const questCompassDebug = window.ProceduralTasks?.compassDebugSnapshot?.(); // Confirms marker candidates were rebuilt after a quest status change on mobile.
    if (questCompassDebug) {
      const pending = questCompassDebug.pending.map(candidate => `${candidate.npcId}/${candidate.id}`).join(',') || 'none';
      lines.push(`Quest compass cache: hour=${questCompassDebug.hourKey ?? 'invalid'} invalidations=${questCompassDebug.invalidations} active=${questCompassDebug.active.length} pending=${pending}`);
    }
    const wildernessMapDebug = window.WildernessMap?.getDebug?.(); // Exposes the saved waypoint and active Map-tab region without requiring desktop devtools.
    if (wildernessMapDebug) {
      const waypoint = wildernessMapDebug.waypoint;
      if (wildernessMapDebug.localeCompassReads != null) {
        lines.push(`Compass locale metadata: ${wildernessMapDebug.localeCompassReads} storage reads, ${wildernessMapDebug.localeCompassHits} cache hits`);
      }
      lines.push(`Map: zone=${wildernessMapDebug.activeZone || 'none'} landmarks=${wildernessMapDebug.visibleLandmarks} rememberedThreats=${wildernessMapDebug.rememberedThreats || 0} waypoint=${waypoint ? `${waypoint.label}@${waypoint.zoneId}:${Number(waypoint.col).toFixed(1)},${Number(waypoint.row).toFixed(1)}` : 'none'}`);
    }
    const chunkSnapshot = window.WildernessChunks?.snapshot?.(); // Reused for mobile chunk-rebuild budget diagnostics and residency reporting.
    const chunkAudit = chunkSnapshot?.lastResidencyAudit;
    if (chunkAudit) lines.push(`Chunk residency audit: ${chunkAudit.ok ? 'PASS' : `FAIL ${chunkAudit.issues.length}`} active=${chunkAudit.activeArea || '(none)'}`);
    const activeChunk = chunkSnapshot?.zones?.find(zone => zone.mapId === currentArea); // Read only the active area, not every unloaded wilderness scene.
    if (activeChunk) lines.push(`Wilderness edit rebuilds: chunks=${activeChunk.rebuilds ?? '-'} neighborChunksAvoided=${activeChunk.neighborRebuildsAvoided ?? '-'} seamMargin=${activeChunk.editSeamMarginTiles ?? '-'} tiles`);
    const texturePool = window.TerrainTileMaterials?.debugSnapshot?.(); // Exposes shared PNG source and GPU sampler reuse on mobile.
    if (texturePool) lines.push(`Terrain texture pool: unique=${texturePool.sharedTextures} savedLoads=${texturePool.savedLoads} sourceLoads=${texturePool.sourceLoadsStarted} pending=${texturePool.pending} failed=${texturePool.failed} mapMaterials=${texturePool.mapMaterials}`);
    const hitboxDebug = window.__hitboxDebug?.snapshot?.(); // Mobile-readable elevation proof for the Show Hitboxes overlay.
    if (hitboxDebug?.actors?.length) {
      // AI-state suffixes (state/passive/territorial/cfMode/...) — see
      // debug-hitboxes.js's _actorAiDebug — added so "why isn't this
      // creature reacting" is answerable straight from a copied probe
      // report instead of a follow-up round trip for a separate console
      // dump of the same creature's schedule-AI markers.
      const aiSuffix = actor => {
        let s = '';
        if (actor.state) s += `/st:${actor.state}`;
        if (actor.passive) s += '/passive';
        if (actor.territorial) s += `/terr:${actor.territorial.phase}${actor.territorial.phase === 'warning' ? `@${actor.territorial.elapsedS}s` : ''}`;
        if (actor.cfMode) s += `/cf:${actor.cfMode}`;
        if (actor.garWolfOffShift) s += '/offshift';
        if (actor.grehlrMode) s += `/gf:${actor.grehlrMode}`;
        if (actor.denHidden) s += '/denhidden';
        if (actor.nestTreeKey) s += `/nest:${actor.nestTreeKey}`;
        if (actor.denKey) s += `/den:${actor.denKey}`;
        return s;
      };
      const actorState = hitboxDebug.actors.map(actor => actor.missing
        ? `${actor.label}=missing${aiSuffix(actor)}`
        : `${actor.label}=Y${Number(actor.min.y).toFixed(2)}..${Number(actor.max.y).toFixed(2)}${actor.onBranch ? '/branch' : ''}${actor.climbing ? '/climbing' : ''}${aiSuffix(actor)}`).join(' ');
      lines.push(`3D hitboxes: ${actorState}`);
      try { const sceneLoadLine = window.SceneLoadSummary?.format?.(); if (sceneLoadLine) lines.push(sceneLoadLine); } catch (_) { /* Never block a probe report on an optional summary. */ }
      try { const glTrap = window.GlErrorTrap?.format?.(); if (glTrap) lines.push(glTrap); } catch (_) { /* Optional GL error trap (?glErrorTrap=1). */ }
    }
    const interactionRay = hitboxDebug?.interactionRay;
    if (interactionRay) {
      lines.push(interactionRay.hit
        ? `Interaction ray: ${interactionRay.targetType || 'target'}${interactionRay.targetId ? ':' + interactionRay.targetId : ''} at ${Number(interactionRay.distanceWorld).toFixed(2)}u${interactionRay.hostile ? ' (attack precedence)' : ''}`
        : `Interaction ray: no 3D hit in ${Number(interactionRay.distanceWorld).toFixed(0)}u`);
    }
    const targeting = window.InteractionTargeting?.snapshot?.(); // Copyable on-demand diagnostics, never a frame-loop report.
    if (targeting) lines.push(`Interaction targeting: geometry=${targeting.geometryReady?'ready':'missing'} camera samples=${targeting.cameraSamples} reused=${targeting.cameraCacheHits} box queries=${targeting.boxQueries} mesh queries=${targeting.meshQueries} sight queries=${targeting.sightQueries}`);
    const movementAlignment = hitboxDebug?.movementAlignment; // Toggle-gated camera/body/head ray snapshot rendered as copyable mobile text below.
    if (movementAlignment) {
      if (movementAlignment.error) {
        lines.push(`Movement rays: debug error=${movementAlignment.error}`);
      } else {
        const point = movementAlignment.perspectivePoint; // Displays the one camera-ray point every current player aim consumer shares.
        lines.push(`Perspective point: (${Number(point?.x || 0).toFixed(2)}, ${Number(point?.y || 0).toFixed(2)}, ${Number(point?.z || 0).toFixed(2)}) cameraRay=${Number(movementAlignment.perspectiveRayDistance || 0).toFixed(2)}u beyondPlayer=${Number(movementAlignment.perspectiveDistanceBeyondPlayer || 0).toFixed(2)}u freeRotate=${movementAlignment.cameraFreeRotate ? 'yes' : 'NO'} bodyRoot=${movementAlignment.bodyPerspectiveAuthority || '-'}`);
        lines.push(`Point convergence errors: head=${Number(movementAlignment.headPointErrorDeg || 0).toFixed(2)}° bodyYaw=${Number(movementAlignment.bodyPointErrorDeg || 0).toFixed(2)}° melee=${Number(movementAlignment.meleePointErrorDeg || 0).toFixed(2)}° lastLunge=${Number(movementAlignment.lastLungePointErrorDeg || 0).toFixed(2)}° lastRanged=${Number(movementAlignment.lastRangedPointErrorDeg || 0).toFixed(2)}° speed=${Number(movementAlignment.velocitySpeedPxS || 0).toFixed(1)}px/s`);
      }
    }
    const meleeDebug = window.__melee3DDebug?.snapshot?.(); // Exposes pitched melee acceptance and trail state without desktop developer tools.
    if (meleeDebug) {
      const result = meleeDebug.lastResult;
      lines.push(result
        ? `3D melee ${result.shape || 'collider'}: hit=${result.hit ? 'YES' : 'no'} range=${Number(result.bestDistanceWorld).toFixed(2)}/${Number(result.rangeWorld).toFixed(2)} angle=${Number(result.bestAngleDeg).toFixed(1)}°/${Number(result.halfConeDeg).toFixed(1)}° pitch=${Number(result.pitchDeg).toFixed(1)}° height=${Number(result.halfHeightWorld || 0).toFixed(2)} trails=${meleeDebug.activeTrailCount}`
        : `3D melee: no resolved swing yet; trails=${meleeDebug.activeTrailCount}`);
      lines.push(`Melee trail pool: free=${meleeDebug.pooledTrailCount || 0} created=${meleeDebug.trailMeshesCreated || 0} reused=${meleeDebug.trailMeshesReused || 0} freed=${meleeDebug.trailMeshesDisposed || 0}`); // Mobile-visible proof that successive strikes reuse GPU buffers.
      const swipeUploads = window.__climbDebug?.coneTrailUploads?.();
      if (swipeUploads) lines.push(`Swing work: ribbon position writes=${swipeUploads.positions} highlight writes=${swipeUploads.colors} melee grids skipped=${meleeDebug.meleeGridRejects || 0}`);
      const strikeTimes = meleeDebug.strikeCpuMs; // Combat's small snapshot avoids collecting all profiler buckets during live debugging.
      if ((strikeTimes?.enemy?.samples || 0) + (strikeTimes?.player?.samples || 0) > 0)
        lines.push(`Strike CPU peak/last: enemy=${Number(strikeTimes.enemy.max).toFixed(1)}/${Number(strikeTimes.enemy.last).toFixed(1)}ms player=${Number(strikeTimes.player.max).toFixed(1)}/${Number(strikeTimes.player.last).toFixed(1)}ms (Performance Profiler)`);
      const swingPose = window.BanditCombat?.swingPoseCpuMs; // Per-enemy animation cost, also captured on completely missed attacks.
      if (swingPose?.samples) lines.push(`Bandit swing pose CPU peak/last: ${Number(swingPose.peakMs).toFixed(1)}/${Number(swingPose.lastMs).toFixed(1)}ms per bandit (Profiler)`);
    }
    const combatAfterimageDebug = window.HobunjiDodgeFeedback?.getDebug?.()?.blink?.afterimages; // Manual Pixel Probe only; no diagnostic allocations on combat frames.
    if (combatAfterimageDebug)
      lines.push(`Combat afterimages: ${combatAfterimageDebug.enabled ? 'ON' : 'off (default)'} active=${combatAfterimageDebug.active || 0} cached=${combatAfterimageDebug.pooled || 0} created=${combatAfterimageDebug.entriesCreated || 0} reused=${combatAfterimageDebug.entriesReused || 0}; GPU poses=${combatAfterimageDebug.gpuPoseSamples || 0}, bone matrices=${combatAfterimageDebug.gpuBoneMatrices || 0}, CPU skin vertices avoided=${combatAfterimageDebug.cpuSkinVerticesAvoided || 0}, geometry reuses=${combatAfterimageDebug.frozenGeometryReuses || 0}, texture copies skipped=${combatAfterimageDebug.textureCopiesAvoided || 0}`);
    const held = deps.getHeldObjectDebug?.();
    if (held) lines.push(`Held objects: mode=${held.mode} tool=${held.toolVisible ? 'visible' : 'hidden'}/${held.toolParent} item=${held.heldItemVisible ? 'visible' : 'hidden'}/${held.heldItemParent} key=${held.heldItemKey || '-'} drink=${held.drinkAnimating ? `${held.drinkPhase}@${Math.round(held.drinkProgress * 100)}%` : 'idle'}`);
    if (held?.heldItemActionInput?.active) {
      const hold = held.heldItemActionInput;
      lines.push(`Held-item hold input: key=${hold.key || '-'} armed=${hold.armed ? 'yes' : 'no'} downFor=${hold.downForS.toFixed(2)}s/${hold.holdThresholdS.toFixed(2)}s`);
    }
    if (held?.actionArch?.length) {
      const archState = held.actionArch.map(button => `${button.id}=${button.hidden ? 'hidden' : (button.action || 'empty')}${button.blocked ? '/blocked' : ''}`).join(' ');
      lines.push(`Mobile action arch: ${archState}`);
      const markupWrites = held.actionArch.map(button => `${button.id}=${button.markupWrites ?? 0}`).join(' '); // Per-slot totals distinguish stable controls from buttons repeatedly rebuilt while aiming.
      lines.push(`Action arch markup writes: ${markupWrites}`);
    }
    if (held?.characterActionLocks?.length) {
      const lockState = held.characterActionLocks.map(lock => `${lock.owner}[${lock.participants.map(participant => `${participant.id}:${participant.channels.join('+')}`).join(',')}]`).join(' ');
      lines.push(`Character action locks: ${lockState}`);
    }
    const bandageDebug = window.BandageSystem?.debugSnapshot?.(); // Mobile-readable state for the interruptible tap-to-bandage mechanic.
    if (bandageDebug) {
      const healthNow = bandageDebug.currentHealth == null ? '-' : Number(bandageDebug.currentHealth).toFixed(1); // Used only in the copyable Bandage status line below.
      const healthMax = bandageDebug.currentMaxHealth == null ? '-' : Number(bandageDebug.currentMaxHealth).toFixed(1); // Paired with healthNow so effective max-health changes are visible.
      if (bandageDebug.latestChange) lines.push(`Bandage update: ${bandageDebug.latestChange}`);
      const bandageEnd = bandageDebug.lastEnd?.reason || '-'; // Shows whether the prior attempt completed, was hit-cancelled, or stopped for another reason.
      lines.push(`Bandage: ${bandageDebug.active ? 'ACTIVE' : 'idle'} elapsed=${(Number(bandageDebug.elapsedMs || 0) / 1000).toFixed(2)}s/${(Number(bandageDebug.durationMs || 8000) / 1000).toFixed(2)}s hp=${healthNow}/${healthMax} curve=${Math.round(Number(bandageDebug.curveProgress || 0) * 100)}% hands=${bandageDebug.playerHandCaptured ? 'yes' : 'no'} lock=${bandageDebug.actionLocked ? 'yes' : 'no'} last=${bandageEnd} error=${bandageDebug.lastError || '-'}`);
    }
    const selectorDebug = window.ContextualPotionSelector?.diagnostics?.(); // Lets a phone report prove whether the quick Potion Select gesture was classified as a bandage tap.
    lines.push(`Selector recall: flask=${selectorDebug?.lastFlaskRecipeId || '-'} adventuring=${window.ActionArcUI?.rememberedAdventuringTool?.() || '-'} recentChange=last confirmed selection restored on reopen`);
    const quickDrink = selectorDebug?.lastSelection; // Existing selector diagnostics expose the exact key and completed outcome.
    if (quickDrink?.commitPath === 'quick-flask') {
      const result = selectorDebug.lastRestore;
      lines.push(`Quick flask: key=${quickDrink.itemKey} active=${window.AlchemyFlasks?.isQuickFlaskActive?.() ? 'yes' : 'no'} prior=${quickDrink.priorSlot || '-'} result=${result ? result.reason : 'readied'} restored=${result?.restored === true ? 'yes' : 'no'} error=${selectorDebug.lastError || '-'}`);
    }
    if (quickDrink?.commitPath === 'animated-quick-drink') {
      const result = selectorDebug.lastRestore;
      lines.push(`Quick potion: key=${quickDrink.itemKey} active=${window.HobunjiDrunkGameplayBridge?.isQuickPotionActive?.() ? 'yes' : 'no'} prior=${quickDrink.priorSlot || '-'} result=${result ? (result.ok ? 'consumed' : 'not-consumed') + '/' + result.reason : 'pending'} returned=${result?.restoredSlot || '-'} error=${selectorDebug.lastError || '-'}`);
    }
    const tapBandage = selectorDebug?.lastTapBandage; // Most recent tap-routing result, separate from the longer-lived bandage runtime state.
    if (tapBandage) lines.push(`Potion Select bandage tap: started=${tapBandage.started ? 'yes' : 'no'} downFor=${(Number(tapBandage.elapsedMs || 0) / 1000).toFixed(3)}s prior=${tapBandage.priorSlot || '-'} reason=${tapBandage.reason || '-'}`);
    if (held?.npcDrinkInteractions?.length) {
      const drinkState = held.npcDrinkInteractions.map(interaction => `${interaction.npcId}:${interaction.itemKey}/${interaction.phase}/${Math.round(interaction.progress * 100)}%`).join(' ');
      lines.push(`NPC drink interactions: ${drinkState}`);
    }
    const iconEncodes = window.SpriteRecolor?.iconEncodeStats?.(); // Main-thread PNG encode avoidance, shared between Pack and HUD.
    if (iconEncodes) lines.push(`Icon PNG encodes: started=${iconEncodes.started} reused=${iconEncodes.shared} async=${iconEncodes.async} fallback=${iconEncodes.fallback} failed=${iconEncodes.failed}`);
    const itemIcon = deps.getItemSpriteIconDebug?.();
    if (itemIcon) {
      const iconState = entry => entry ? `${entry.state}/${entry.hasBackground ? 'image' : 'none'}` : 'missing';
      const target = itemIcon.targetColor == null ? '-' : `#${Number(itemIcon.targetColor).toString(16).padStart(6, '0')}`;
      lines.push(`Item sprite icon: key=${itemIcon.key || '-'} sprite=${itemIcon.spriteIcon || '-'} target=${target} strip=${iconState(itemIcon.strip)} button=${iconState(itemIcon.button)} keyboard=${iconState(itemIcon.keyboard)}`);
      if (itemIcon.swigs) lines.push(`Alcohol swigs: ${itemIcon.swigs.remaining}/${itemIcon.swigs.total} in open bottle; bottles in stack=${itemIcon.swigs.bottleCount}`);
      if (itemIcon.nearbyNpcAlcohol) lines.push(`Nearby NPC alcohol: id=${itemIcon.nearbyNpcAlcohol.id} sobriety=${Number(itemIcon.nearbyNpcAlcohol.sobriety).toFixed(2)} blackoutUntilMinute=${Number(itemIcon.nearbyNpcAlcohol.blackoutUntilMinute || 0).toFixed(2)}`);
      // Deduplicate failures shared by several HUD copies so mobile reports stay compact.
      const iconErrors = [...new Set([itemIcon.strip?.error, itemIcon.button?.error, itemIcon.keyboard?.error].filter(Boolean))];
      if (iconErrors.length) lines.push(`Item sprite recolor error: ${iconErrors.join(' | ')}`);
    }
    const colorFillDebug = window.ColorFill?.debugSnapshot?.(); // Mobile-visible proof that shared shade/value fills are using the intended source/sample masks.
    if (colorFillDebug?.lastShadeFill || colorFillDebug?.lastHsvValueFill) {
      const shade = colorFillDebug.lastShadeFill;
      const hsv = colorFillDebug.lastHsvValueFill;
      const shadeText = shade
        ? `shade#${shade.sequence || '-'}${shade.label ? `[${shade.label}]` : ''} sample=${shade.sampledCount} apply=${shade.appliedCount} peak=${shade.peak} splitMask=${shade.separateSampleMask ? 'yes' : 'no'} source=${shade.externalSource ? 'original' : 'current'}`
        : 'shade=none';
      const hsvText = hsv
        ? `hsv apply=${hsv.appliedCount} mode=${hsv.saturationMode} source=${hsv.externalSource ? 'original' : 'current'}`
        : 'hsv=none';
      lines.push(`Color fill: ${shadeText}; ${hsvText}`);
      const woven = colorFillDebug.shadeFillsByLabel?.['woven-motif']; // Clothing-only pass survives unrelated portrait/base/animal fills that run afterward.
      if (woven) lines.push(`Color fill woven: shade#${woven.sequence || '-'} sample=${woven.sampledCount} apply=${woven.appliedCount} peak=${woven.peak} splitMask=${woven.separateSampleMask ? 'yes' : 'no'} source=${woven.externalSource ? 'original' : 'current'}`);
      const animalSurface = colorFillDebug.shadeFillsByLabel?.['animal-surface-pattern']; // Same compositor, named separately so a Color Pools refresh cannot impersonate clothing weaving.
      if (animalSurface) lines.push(`Color fill animal pattern: shade#${animalSurface.sequence || '-'} sample=${animalSurface.sampledCount} apply=${animalSurface.appliedCount} peak=${animalSurface.peak} splitMask=${animalSurface.separateSampleMask ? 'yes' : 'no'} source=${animalSurface.externalSource ? 'original' : 'current'}`);
    }
    lines.push(pxBuf ? `Raw color under cursor: rgba(${pxBuf[0]},${pxBuf[1]},${pxBuf[2]},${pxBuf[3]})` : 'Raw color under cursor: (readback failed)');
    const furniturePatterns = window.FurniturePatternSurfaces?.debug?.(deps.getActiveScene?.()) || []; // Surface IDs/palettes/scales remain inspectable from mobile.
    if (furniturePatterns.length) lines.push('Furniture patterns: ' + JSON.stringify(furniturePatterns));
    const furniturePuzzles = window.FurniturePuzzleRuntime?.debug?.() || []; // Mobile-visible OFF/ON transform and dynamic-collision diagnostics.
    if (furniturePuzzles.length) {
      const puzzleSummary = furniturePuzzles.map(map => `${map.mapId}:${map.nodes.map(node => `${node.id}[${node.role}/${node.behavior} ${Math.round(node.progress * 100)}% ${node.blocked ? 'blocked' : 'open'}]`).join(',') || 'none'} wires=${map.wires}`).join(' | ');
      lines.push(`Furniture mechanisms: ${puzzleSummary}`);
    }
    const characterView = window.HOBUNJI_CHARACTER_VIEW_STATUS; // Published by game.js so mobile reports can verify the private camera/body lock state.
    if (characterView) {
      lines.push(`Character View: ${characterView.enabled ? 'ON' : 'off'} reason=${characterView.lastChangeReason || '-'} facing=${Number(characterView.facingAngleDeg || 0).toFixed(2)}° body=${Number(characterView.bodyYawDeg || 0).toFixed(2)}° neck=${Number(characterView.neckYawDeg || 0).toFixed(2)}°`);
    }
    const shoulderAttachment = window.__hitboxDebug?.shoulderPetAttachment;
    if (shoulderAttachment) {
      const fmtPoint = point => point
        ? `(${[point.x, point.y, point.z].map(value => Number(value).toFixed(5)).join(', ')})`
        : '-';
      const sourceAgeMs = Number.isFinite(Number(shoulderAttachment.sourceCapturedAt))
        ? Math.max(0, performance.now() - Number(shoulderAttachment.sourceCapturedAt))
        : null;
      const petRootAgeMs = Number.isFinite(Number(shoulderAttachment.petRootCapturedAt))
        ? Math.max(0, performance.now() - Number(shoulderAttachment.petRootCapturedAt))
        : null;
      lines.push(`Shoulder attachment: SOURCE=${fmtPoint(shoulderAttachment.sourceWorld)} PERCH=${fmtPoint(shoulderAttachment.perch)} GRIP=${fmtPoint(shoulderAttachment.grip)} PET_ROOT=${fmtPoint(shoulderAttachment.petRootWorld)} source→perch=${Number.isFinite(Number(shoulderAttachment.sourcePerchError)) ? Number(shoulderAttachment.sourcePerchError).toFixed(6) + 'u' : '-'} perch→grip=${Number(shoulderAttachment.error || 0).toFixed(6)}u root→grip=${Number.isFinite(Number(shoulderAttachment.petRootGripDistance)) ? Number(shoulderAttachment.petRootGripDistance).toFixed(6) + 'u' : '-'} sourceCapture=${shoulderAttachment.sourceCaptureMode || '-'}${sourceAgeMs == null ? '' : ` age=${sourceAgeMs.toFixed(1)}ms`} petRootCapture=${shoulderAttachment.petRootCaptureMode || '-'}${petRootAgeMs == null ? '' : ` age=${petRootAgeMs.toFixed(1)}ms`}`);
    }
    if (facingAtClick) {
      lines.push('');
      lines.push('=== Player facing state at the clicked frame (captured before probe-forced renders) ===');
      lines.push(_pixelProbeFacingTraceLine({
        color: pxBuf ? Array.from(pxBuf) : [0, 0, 0, 0],
        facing: facingAtClick,
        drunk: drunkAtClick,
        composer: composerAtClick,
      }, 0));
    }
    if (impactAtClick) {
      lines.push(`Impact playback: active=${!!impactAtClick.active} bank=${impactAtClick.bank || '-'} direction=${impactAtClick.direction || '-'} creatureReactions=${impactAtClick.activeCreatureReactions || 0} composerChannels=${(composerAtClick?.channels || []).map?.(entry => entry.name || entry)?.join?.(',') || '-'}`);
    }
    lines.push(`${hits.length} mesh(es) along this ray, nearest first:`);
    hits.slice(0, 25).forEach((hit, i) => {
      const o = hit.object;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const hitPointText = hit.point ? ` world=(${hit.point.x.toFixed(3)},${hit.point.y.toFixed(3)},${hit.point.z.toFixed(3)})` : ''; // Used to compare exact foot and water intersections along this screen ray.
      lines.push(`${i}. "${o.name || '(unnamed)'}" dist=${hit.distance.toFixed(3)}${hitPointText} visible=${o.visible} renderOrder=${o.renderOrder}`);
      if (o.userData?.retainNaturalSurfaceShellOutline || o.userData?.facetedSurfaceTextureOutline) {
        lines.push(`     natural surface outline: shell=${(o.layers.mask & (1 << 1)) !== 0} policy=${o.userData.retainNaturalSurfaceShellOutline ? 'rounded stone' : 'faceted texture'}`);
      }
      if (o.userData?.hobunjiGroundXray) {
        const xray = window.HeldObjectRenderOrder?.classify?.(o); // Diagnostic uses the same semantic classification as the actual replay.
        lines.push(`     mesa ground: batched=${!!o.userData?.plateauMesaRenderBatch} xray=${xray?.ground === true} registered=${o.userData?.hobunjiHeldGroundReplay === true} materialSlots=${mats.length}`);
      }
      if (o.userData?.mapEditorTerrain) {
        const terrainMaterial = mats.find(m => m?.userData?.terrainKey) || mats[0]; // Exact material bucket from TerrainTileMaterials, not a guessed color.
        const xray = window.HeldObjectRenderOrder?.classify?.(o); // The same ground predicate used by actual held-object replay.
        lines.push(`     terrain floor: bucket=${terrainMaterial?.userData?.terrainKey || '-'} PNG=${!!terrainMaterial?.map} texture=${terrainMaterial?.userData?.hobunjiTerrainTextureStatus || 'default'} xray=${xray?.ground === true} registered=${o.userData?.hobunjiHeldGroundReplay === true}`);
      }
      if (hit.point && (o.userData?.terrainRenderChunk || o.userData?.wildernessGlobalPathGround || o.userData?.cameraObstacle || o.userData?.plateauMesaRenderBatch)) {
        const tileC = Math.floor(hit.point.x), tileR = Math.floor(hit.point.z); // Used to correlate a mobile terrain hit with its live tile metadata.
        const tileDebug = o.userData?.terrainTileDebug?.(tileC, tileR); // Used to expose route exclusion state without requiring desktop devtools.
        lines.push(`     terrain hit: world=(${hit.point.x.toFixed(3)},${hit.point.y.toFixed(3)},${hit.point.z.toFixed(3)}) tile=(${tileC},${tileR}) face=${hit.faceIndex ?? '-'} materialSlot=${hit.face?.materialIndex ?? '-'}${tileDebug ? ` tileState=${JSON.stringify(tileDebug)}` : ''}`);
      }
      mats.forEach(m => {
        if (!m) return;
        lines.push(`     material: ${_pixelProbeMatSummary(m)}`);
        const sample = _pixelProbeTextureSampleAtUv(m, hit.uv);
        if (sample) lines.push(`     texture sample at this mesh's own UV (${sample.uv[0].toFixed(3)},${sample.uv[1].toFixed(3)}) — occlusion-independent: rgba(${sample.rgba.join(',')})`);
        else if (m.map) lines.push(`     texture sample: unavailable (no UV on this hit)`);
        const texMeta = _pixelProbeTextureMeta(m);
        if (texMeta) lines.push(`     texture meta: image=${texMeta.size} repeat=${texMeta.repeat} flipY=${texMeta.flipY} state=${texMeta.state} source=${texMeta.path} sourceImage=${texMeta.sourceSize}${texMeta.error ? ` error=${texMeta.error}` : ''}`);
        const neighborhood = _pixelProbeTextureNeighborhood(m, hit.uv);
        if (neighborhood) lines.push(`     texture neighborhood: ${neighborhood.samples} samples unique=${neighborhood.unique} rgbRange=R${neighborhood.mins[0]}-${neighborhood.maxs[0]} G${neighborhood.mins[1]}-${neighborhood.maxs[1]} B${neighborhood.mins[2]}-${neighborhood.maxs[2]}`);
      });
      let groundingNode = o; // Used to walk from a hit furniture child mesh to the building-interior furniture root that owns grounding diagnostics.
      while (groundingNode && !groundingNode.userData?.buildingFurnitureGrounding) groundingNode = groundingNode.parent;
      const grounding = groundingNode?.userData?.buildingFurnitureGrounding; // Used to expose floor-vs-root Y in the copyable mobile Pixel Probe report.
      if (grounding) {
        lines.push(`     building furniture grounding: map=${grounding.mapId || '-'} id=${grounding.furnitureId || '-'} item=${grounding.itemKey || '-'} floorY=${Number(grounding.floorSurfaceY || 0).toFixed(5)} postY=${Number(grounding.authoredPostY || 0).toFixed(5)} rootY=${Number(grounding.placedRootY || 0).toFixed(5)} collisionTile=${grounding.collisionTileType || '-'}`);
      }
      const owner = _pixelProbeOwnerInfo(o);
      if (owner) {
        const facingDecision = owner.perpState?.pixelProbeDebug; // Tap-to-copy diagnostic exposes the live animal/NPC corrective priority on mobile.
        if (facingDecision) lines.push(`     Facing priority: ${facingDecision.correctiveSource} side=${facingDecision.selectedSide} locked=${facingDecision.isLocked}; latest change: animals hold a priority-selected edge instead of timed flips.`);
        lines.push(`     owner: ${owner.kind} "${owner.label}" species=${owner.speciesId || '?'} gender=${owner.gender || '-'} bodyColors: ${_pixelProbeBodyColorSummary(owner.bodyColors, owner.speciesId)}`);
      }
    });
    // Diagnose the exact failure case from the flooding report: raycast
    // finds opaque raised grass BEFORE the flood mesh. That geometry cannot
    // legitimately receive ordinary water-surface color while depthTest=true.
    // Do not infer pixel ownership from material UV sampling alone; a
    // postprocess spatial filter can bleed neighboring flood colors across
    // this depth discontinuity even while the world pass is correct.
    const firstOpaqueDepthHit = hits.find(hit => hit.object?.visible !== false
      && (Array.isArray(hit.object.material) ? hit.object.material : [hit.object.material])
        .some(mat => mat && mat.depthTest !== false && mat.depthWrite !== false
          && mat.transparent !== true && mat.opacity >= 1));
    const firstWaterDepthHit = hits.find(hit => hit.object?.visible !== false
      && (hit.object?.userData?.waterSurfaceRole || hit.object?.userData?.mergedWaterStatKey));
    if (firstOpaqueDepthHit && firstWaterDepthHit) {
      const waterBehind = firstWaterDepthHit.distance > firstOpaqueDepthHit.distance + 0.001;
      lines.push('Water depth at probed pixel: '
        + (waterBehind ? 'BEHIND OPAQUE SURFACE' : 'in front of or coincident with opaque surface')
        + ' opaque=' + (firstOpaqueDepthHit.object.name || '(unnamed)')
        + '@' + firstOpaqueDepthHit.distance.toFixed(3)
        + ' water=' + (firstWaterDepthHit.object.name || '(unnamed)')
        + '@' + firstWaterDepthHit.distance.toFixed(3)
        + (waterBehind ? ' — any remaining flood-colored blotch is not the ordinary depth-tested water fragment; check postprocessing/compositing.' : ''));
    }
    if (!hits.length) lines.push('(nothing hit — probably clicked empty sky/background)');

    // Only when this probe actually landed on the player's own avatar
    // AND the player is currently sitting — see
    // _pixelProbeSeatedLegReadoutLines's own comment.
    const sitInteraction = deps.getSitInteraction();
    const probedPlayerSitting = sitInteraction && sitInteraction.phase !== 'out'
      && hits.some(h => _pixelProbeOwnerInfo(h.object)?.kind === 'player');
    if (probedPlayerSitting) {
      const cameraSolve = deps.getSeatedCameraDebug?.();
      if (cameraSolve) {
        const hit = cameraSolve.directHitDistance == null ? 'none' : cameraSolve.directHitDistance.toFixed(3);
        lines.push('');
        lines.push(`Seated camera solve: ideal=${cameraSolve.idealDistance.toFixed(3)} directWallHit=${hit} desired=${cameraSolve.desiredDistance.toFixed(3)} actual=${cameraSolve.solvedDistance.toFixed(3)} sideSlide=${cameraSolve.sideOffsetDeg}deg targetY=${Number(cameraSolve.targetY || 0).toFixed(3)} floorY=${Number(cameraSolve.floorY || 0).toFixed(3)}`);
      }
      const seatedLines = _pixelProbeSeatedLegReadoutLines();
      if (seatedLines) { lines.push(''); lines.push(...seatedLines); }
    }

    const boom = deps.getCameraBoomDebug?.(); // Copyable shoulder pitch/clearance report for diagnosing short-character camera limits.
    if (boom) {
      const wall = boom.directHitDistance == null ? 'none' : boom.directHitDistance.toFixed(3); // Formats the nearest wall separately from terrain shortening.
      lines.push('');
      lines.push(`Shoulder camera boom: ideal=${boom.idealDistance.toFixed(3)} actual=${boom.solvedDistance.toFixed(3)} wallHit=${wall} corridorReframe=${boom.corridorReframe ? 'yes' : 'no'} groundSlide=${boom.groundLimited ? 'yes' : 'no'} pitch=${boom.requestedPitchDeg.toFixed(2)}deg solvedPitch=${boom.solvedPitchDeg.toFixed(2)}deg clearance=${boom.floorClearance.toFixed(3)} targetY=${boom.targetY.toFixed(3)} floorY=${boom.floorY.toFixed(3)}`);
      lines.push(`Camera collision framing: minSetback=${Number(boom.minimumSetbackTiles || 0).toFixed(3)} fadeStart=${Number(boom.offsetFadeStartTiles || 0).toFixed(3)} manualOffset=${Number(boom.manualShoulderOffsetTiles || 0).toFixed(3)} offsetTarget=${Number(boom.minimumShoulderOffsetTiles || 0).toFixed(3)} appliedOffset=${Number(boom.appliedShoulderOffsetTiles || 0).toFixed(3)} spatialCompression=${(Number(boom.shoulderOffsetBlend || 0) * 100).toFixed(1)}% smoothedCorrection=${(Number(boom.appliedShoulderOffsetBlend || 0) * 100).toFixed(1)}% bodyLimit=${boom.bodyLimited ? 'yes' : 'no'}`);
      if (boom.radialCamera) lines.push(`Indoor camera radial zoom: radius=${Number(boom.radialCamera.distance || 0).toFixed(3)} nearestWall=${boom.radialCamera.hitDistance == null ? 'none' : boom.radialCamera.hitDistance.toFixed(3)} spokes=${boom.radialCamera.rays} (independent of turning)`);
      lines.push(`Latest camera change: ${boom.latestChange}`);
      const framing = window.HobunjiShoulderCameraCharacterFraming?.snapshot?.(); // Reads the event-time framing report so mobile users can verify head-centered targeting.
      if (framing) lines.push(`Shoulder framing: species=${framing.speciesId || '-'} center=${framing.targetSource || '-'} headY=${Number(framing.headHeightTiles || 0).toFixed(3)} neckY=${Number(framing.neckHeightTiles || 0).toFixed(3)} targetOffset=${Number(framing.resolvedTargetYOffsetTiles || 0).toFixed(3)}; ${framing.latestChange || ''}`);
    }

    const melodyCamera=window.MelodyCameraFraming?.debugSnapshot?.(); // Mobile-only readout; gameplay samples only the active plate's owned glyphs.
    if(melodyCamera?.registered){
      const f=melodyCamera.framing||{};
      lines.push('Melody camera: '+(melodyCamera.active?'found note '+(melodyCamera.triggerNote+1):'searching')
        +' groups='+melodyCamera.registered+' shown='+melodyCamera.notes
        +' zoom='+Number(f.distanceScale||1).toFixed(2)+' fov+'+Number(f.fovExtra||0).toFixed(1)
        +' lift='+Number(f.offsetY||0).toFixed(2)+' fitLimited='+(melodyCamera.fitLimited?'yes':'no')
        +' status='+melodyCamera.reason);
    }

    const companionYawLines = _pixelProbeCompanionYawLines(hits); // Tap a ground Nelk to inspect its actual paper-fold state on mobile.
    if (companionYawLines) lines.push(...companionYawLines);

    const npcSchedulingLines = _pixelProbeNpcSchedulingLines(hits);
    if (npcSchedulingLines) lines.push(...npcSchedulingLines);

    try {
      const rigLines = await rigDiagnostics?.captureTransformLines(rigOwner, {
        toolHolder: deps.toolHolder,
        readLegLine: () => _pixelProbeLegFacingLine(_pixelProbeLegFacingDebug()),
      });
      if (rigLines) lines.push(...rigLines);
    } catch (error) {
      lines.push('Character rig diagnostics unavailable: ' + String(error?.message || error));
    }

    if (blendCheck) {
      lines.push('');
      lines.push('=== Blend check (isolates the player + each active creature avatar independently, live, on this device) ===');
      lines.push(`Normal pixel (everything shown): rgba(${blendCheck.normal.join(',')})`);
      for (const c of blendCheck.candidates) lines.push(`  ${c.label}: rgba(${c.color.join(',')})`);
      lines.push(blendCheck.isCleanMatch
        ? `>>> CLEAN MATCH to "${blendCheck.bestMatchLabel}" (distance ${blendCheck.bestDist.toFixed(1)}) — this pixel is a single opaque layer, NOT a blend.`
        : `>>> NO CLEAN MATCH to any single layer (closest is "${blendCheck.bestMatchLabel}" at distance ${blendCheck.bestDist.toFixed(1)}) — this pixel does not match any one avatar alone, consistent with genuine blending between layers.`);
    }

    // Temporal flicker check — every isolation test above forces its OWN
    // synchronous re-render, which by definition produces one clean,
    // un-blended still frame. If the real bug is two valid renders
    // alternating faster than the eye can resolve them individually
    // (read by a human as translucent blending, even though no single
    // frame actually blends anything), no still capture — a screenshot
    // included — can ever show it; only sampling a run of REAL,
    // untouched animation frames over time can. Critically this has to
    // run BEFORE openMenu('debug') below: opening the menu sets
    // paused=true, which freezes updateCompanions (so the pet's
    // position, and this whole depth-priority system, simply stops
    // recomputing) — capturing after that would only ever see a static
    // scene by construction, guaranteeing a false "no flicker" result.
    const flickerSamples = [];
    const facingSamples = []; // Parallel 45-frame transform trace correlated one-to-one with flickerSamples.
    try {

      // Races requestAnimationFrame against a plain timer so a tab where
      // rAF is throttled or never fires (some headless/backgrounded
      // contexts) can't hang this diagnostic indefinitely — it just
      // falls back to a slower tick instead.
      const nextTick = () => new Promise(resolve => {
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        requestAnimationFrame(finish);
        setTimeout(finish, 200);
      });
      const captureStart = Date.now();
      for (let i = 0; i < 45 && (Date.now() - captureStart) < 8000; i++) {
        await nextTick();
        const bufF = (await readFramebufferPixel(fbX, fbY).catch(() => null)) || [0, 0, 0, 0];
        const color = [bufF[0], bufF[1], bufF[2], bufF[3]];
        flickerSamples.push(color);
        facingSamples.push({
          color,
          paused: !!deps.getPaused?.(),
          facing: _pixelProbeCurrentFacingDebug(),
          drunk: window.HobunjiDrunkWalk?.getDebug?.() || null,
          composer: window.PlayerBodyTransformComposer?.getDebug?.() || null,
        });
      }
    } catch (e) { /* best-effort — the rest of the report still stands without it */ }

    if (flickerSamples.length) {
      const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      const clusters = [];
      for (const s of flickerSamples) {
        let c = clusters.find(c => dist(c.color, s) < 10);
        if (c) c.count++; else clusters.push({ color: s, count: 1 });
      }
      clusters.sort((a, b) => b.count - a.count);
      lines.push('');
      lines.push(`=== Temporal flicker check (${flickerSamples.length} real animation frames sampled at this exact pixel, game running normally) ===`);
      if (clusters.length <= 1) {
        lines.push(`>>> STABLE — every sampled frame matched the same color (rgba(${clusters[0].color.join(',')})). No flicker at this pixel over this window.`);
      } else {
        lines.push(`>>> FLICKERING — ${clusters.length} distinct colors alternated across ${flickerSamples.length} frames:`);
        for (const c of clusters) lines.push(`  rgba(${c.color.join(',')}) — ${c.count}/${flickerSamples.length} frames`);
        lines.push('This is consistent with two valid renders alternating faster than a single screenshot can show, read by the eye as translucent blending.');
      }
    } else {
      lines.push('');
      lines.push('=== Temporal flicker check: skipped (game was already paused when the probe fired) ===');
    }

    if (facingSamples.length) {
      let maxRenderStep = 0; // Largest shortest-arc jump in the final game-owned playerMesh yaw.
      let maxLogicalStep = 0; // Largest shortest-arc jump in authoritative aiming/facing.
      let hardSnapFrames = 0; // Counts clamp calls that explicitly requested a dead-zone edge snap.
      let portraitSideChanges = 0; // Counts composer front/back selections changing across sampled renders.
      for (let i = 1; i < facingSamples.length; i++) {
        const current = facingSamples[i]; // Compared against previous frame for all transition counts below.
        const previous = facingSamples[i - 1]; // Baseline for this frame's deltas.
        maxRenderStep = Math.max(maxRenderStep, Math.abs(_pixelProbeAngleStepDeg(current.facing?.renderYawRad, previous.facing?.renderYawRad)));
        maxLogicalStep = Math.max(maxLogicalStep, Math.abs(_pixelProbeAngleStepDeg(current.facing?.logicalFacingRad, previous.facing?.logicalFacingRad)));
        if (current.facing?.snapToRotY != null) hardSnapFrames++;
        const currentSide = current.composer?.lastRender?.portraitSelections?.[0]?.side || null; // Compared with the preceding sampled render.
        const previousSide = previous.composer?.lastRender?.portraitSelections?.[0]?.side || null; // Previous composer-selected portrait side.
        if (currentSide !== previousSide) portraitSideChanges++;
      }
      if (facingSamples[0].facing?.snapToRotY != null) hardSnapFrames++;
      lines.push('');
      lines.push(`=== Player facing/render trace (${facingSamples.length} frames; ! marks a color, yaw, clamp, or portrait transition) ===`);
      lines.push(`Summary: maxLogicalStep=${maxLogicalStep.toFixed(2)}° maxRenderStep=${maxRenderStep.toFixed(2)}° hardSnapFrames=${hardSnapFrames} portraitSideChanges=${portraitSideChanges}`);
      for (let i = 0; i < facingSamples.length; i++) {
        lines.push(_pixelProbeFacingTraceLine(facingSamples[i], i, i ? facingSamples[i - 1] : null));
      }
    }

    // The hand domain owns formatting; Pixel Probe owns the only report publication.
    try {
      const handLines = window.HobunjiHandPixelProbeDiagnostics?.formatReportLines?.();
      if (Array.isArray(handLines)) lines.push(...handLines);
    } catch (error) {
      lines.push('Procedural hand diagnostics unavailable: ' + String(error?.message || error));
    }
    try {
      const terrainLines = window.NaturalSurfaceStretchPostJigsaw?.formatReportLines?.(); // Terrain owns formatting for the copyable report.
      if (Array.isArray(terrainLines)) lines.push(...terrainLines);
    } catch (error) {
      lines.push('Terrain surface diagnostics unavailable: ' + String(error?.message || error));
    }
    try {
      const ruinLines = window.DevRandomRuinCollisionPrecision?.formatReportLines?.(); // Ruin collision owns the occupancy report.
      if (Array.isArray(ruinLines)) lines.push(...ruinLines);
    } catch (error) {
      lines.push('Ruin occupancy diagnostics unavailable: ' + String(error?.message || error));
    }
    if (finishDomainReports) lines.push(...finishDomainReports());
    const resultEl = document.getElementById('debugProbeResult');
    if (resultEl) resultEl.textContent = lines.join('\n');
    const screenshotEl = document.getElementById('debugProbeScreenshot');
    if (screenshotEl) {
      if (screenshotDataUrl) { screenshotEl.src = screenshotDataUrl; screenshotEl.style.display = ''; }
      else screenshotEl.style.display = 'none';
    }
    if (hint) hint.style.display = 'none';
    deps.openMenu('debug');
    _setDebugView('probe');
    deps.showToast('🎯 Probe captured — see Debug tab', true);
  }

  async function copyPixelProbeResult() {
    const text = document.getElementById('debugProbeResult')?.textContent || '';
    try { await navigator.clipboard.writeText(text); deps.showToast('Pixel probe report copied.', true); }
    catch (e) { console.log(text); deps.showToast('Clipboard blocked — report printed to console instead.', false); }
  }

  document.getElementById('debugProbeArmBtn')?.addEventListener('click', () => armPixelProbe());
  document.getElementById('debugProbeRecordBtn')?.addEventListener('click', () => toggleFreeRecording());
  document.getElementById('debugRigTransformDumpBtn')?.addEventListener('click', () => dumpRuntimeRigTransforms());
  // Full root-relative rig dump (js/rig-transform-dump.js): text for reading plus a JSON block the Attack Animation Editor's diff box accepts.
  document.getElementById('debugFullRigDumpBtn')?.addEventListener('click', async () => {
    const api = window.HobunjiRigDump;
    if (!api) { deps.showToast?.('Rig dump module not loaded.', false); return; }
    const { dumps, text } = await api.dumpGame(2);
    const ownership = window.ActorRigCompositor?.getDebug?.() || null; // Snapshot shared pose owners at the same visible rig-dump boundary.
    const report = `${text}\n\n--- Rig transform ownership / possible leaks ---\n${JSON.stringify(ownership)}\n\n--- JSON (paste into the Attack Animation Editor "Compare with game dump" box) ---\n${JSON.stringify(dumps)}`;
    const resultEl = document.getElementById('debugProbeResult');
    if (resultEl) resultEl.textContent = report;
    const screenshotEl = document.getElementById('debugProbeScreenshot');
    if (screenshotEl) screenshotEl.style.display = 'none';
    _setDebugView('probe');
    deps.showToast?.(`Full rig dumped for ${dumps.length} character(s) — Copy exports it.`, true);
  });
  const probeCancel = document.getElementById('pixelProbeCancelBtn'); // Reuse the existing HUD button styling and placement.
  if (probeCancel) {
    const recordButton = probeCancel.cloneNode(false);
    recordButton.id = 'pixelProbeRecordBtn';
    recordButton.type = 'button';
    recordButton.textContent = 'Free controls';
    recordButton.style.color = '#a3e635';
    recordButton.style.background = 'rgba(163,230,53,.15)';
    recordButton.style.borderColor = 'rgba(163,230,53,.4)';
    probeCancel.before(recordButton);
    for (const button of [recordButton, probeCancel]) {
      for (const type of ['pointerdown', 'pointerup', 'touchstart', 'touchend']) {
        button.addEventListener(type, event => event.stopPropagation());
      }
    }
    recordButton.addEventListener('click', event => { event.stopPropagation(); toggleFreeRecording(); });
    probeCancel.addEventListener('click', event => { event.stopPropagation(); disarmPixelProbe(); });
  }
  document.getElementById('debugViewLogBtn')?.addEventListener('click', () => _setDebugView('log'));
  document.getElementById('debugViewProbeBtn')?.addEventListener('click', () => _setDebugView('probe'));

  window.PixelProbe = {
    init,
    copyPixelProbeResult,
    dumpRuntimeRigTransforms,
    get armed() { return _pixelProbeArmed; },
    get recording() { return _pixelProbeRecording; }, // Quality governors stand down without blocking gameplay input.
  };
})();
