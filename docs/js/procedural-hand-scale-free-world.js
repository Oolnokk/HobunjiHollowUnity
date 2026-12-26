// Scale-aware world/local quaternion bridge for procedural hands plus the shared
// character portrait-anchor coordinate space.
//
// Character attachment points are authored against the UNROTATED portrait, not
// against the outer character/world rig. A point therefore follows the same
// portrait-scale and portrait-Y changes as the pixel it was placed over, before
// camera/deadzone facing rotation is applied. Hand/foot size multipliers remain
// independent; only body-location anchors use this coordinate space.
(function (global) {
  'use strict';

  const hands = global.ProceduralHandAttachments;
  if (!hands?.attach || hands.attach.__hobunjiScaleFreeWorldWrapped) return;

  const originalAttach = hands.attach.bind(hands);
  const PORTRAIT_BINDING_VERSION = 1;
  const CHARACTER_ANCHORS = Object.freeze(['posterior', 'shoulderPerch', 'leftHandShoulder', 'rightHandShoulder']);
  const HAND_SHOULDERS = Object.freeze(['leftHandShoulder', 'rightHandShoulder']);

  function finite(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function positive(value, fallback = 1) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : fallback;
  }

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function positionOf(value) {
    const source = value?.position || value || {};
    return { x: finite(source.x), y: finite(source.y), z: finite(source.z) };
  }

  function normalizeKey(value) {
    return String(value || '').trim().toLowerCase().replace(/[’']/g, '').replace(/_/g, '-').replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  }

  function normalizeGender(value) {
    const gender = String(value || '').trim().toLowerCase();
    return gender === 'female' || gender === 'f' ? 'female' : 'male';
  }

  function transformSpeciesId(value) {
    if (typeof global.hobunjiTransformSpeciesId === 'function') return global.hobunjiTransformSpeciesId(value);
    const species = normalizeKey(value);
    if (species === 'rakakoan') return 'kenkari';
    if (species === 'ghoul') return 'mao-ao';
    return species;
  }

  function characterProfileForRig(rig) {
    const speciesId = transformSpeciesId(rig?.speciesId);
    const gender = normalizeGender(rig?.gender);
    const characters = global.HOBUNJI_ATTACHMENT_RIG_PROFILES?.characters || {};
    return characters[`${speciesId}::${gender}`] || characters[`${normalizeKey(rig?.speciesId)}::${gender}`] || null;
  }

  function profileAnatomy(profile) {
    const anatomy = profile?.anatomy || {};
    return {
      portraitScale: positive(anatomy.portraitScale, 1),
      placementRatio: finite(anatomy.portraitVerticalPlacementRatio, .5),
    };
  }

  // Children are authored with independent width and height, and portraitScaleMultiplier carries only the HEIGHT. Sideways
  // anchor coordinates must follow the width the portrait (and so the waistband) is drawn at, or a child's arm targets
  // close in on a waist that stayed wide. 1 for adults, whose portraits scale uniformly.
  function widthPerHeightFor(userData) {
    const axes = userData?.childBodyAxes;
    return positive(axes?.width, 1) / positive(axes?.height, positive(axes?.width, 1));
  }

  function metricsForAvatarRoot(avatarRoot, profile) {
    const anatomy = profileAnatomy(profile);
    const userData = avatarRoot?.userData || {};
    const modelWidth = positive(userData.portraitModelWidth, .9 * anatomy.portraitScale);
    const modelHeight = positive(userData.portraitModelHeight, modelWidth);
    const currentScale = positive(userData.portraitScaleMultiplier, anatomy.portraitScale);
    const placementRatio = finite(userData.portraitVerticalPlacementRatio, anatomy.placementRatio);
    return { modelWidth, modelHeight, currentScale, widthPerHeight: widthPerHeightFor(userData), adultScale: anatomy.portraitScale, placementRatio };
  }

  function actorScaleFactor(metrics) {
    return positive(metrics?.currentScale, 1) / positive(metrics?.adultScale, 1);
  }

  function adultMetrics(metrics) {
    const factor = actorScaleFactor(metrics);
    return {
      modelWidth: positive(metrics?.modelWidth, .9) / (factor * positive(metrics?.widthPerHeight, 1)),
      modelHeight: positive(metrics?.modelHeight, .9) / factor,
      currentScale: positive(metrics?.adultScale, 1),
      widthPerHeight: 1,
      adultScale: positive(metrics?.adultScale, 1),
      placementRatio: finite(metrics?.placementRatio, .5),
    };
  }

  function makeBinding(profile, referencePosition, metrics = null) {
    const anatomy = profileAnatomy(profile);
    const referenceAdultMetrics = metrics ? adultMetrics(metrics) : null;
    return {
      version: PORTRAIT_BINDING_VERSION,
      coordinateSpace: 'character-portrait-pre-deadzone',
      referencePortraitScale: anatomy.portraitScale,
      referencePlacementRatio: anatomy.placementRatio,
      referenceModelHeight: positive(referenceAdultMetrics?.modelHeight, .9 * anatomy.portraitScale),
      referencePosition: positionOf(referencePosition),
    };
  }

  function validBinding(binding) {
    return !!binding
      && positive(binding.referencePortraitScale, 0) > 0
      && positive(binding.referenceModelHeight, 0) > 0
      && ['x', 'y', 'z'].every(axis => Number.isFinite(Number(binding.referencePosition?.[axis])));
  }

  function zeroPosteriorPlaceholder(position) { return ['x', 'y', 'z'].every(axis => Math.abs(finite(position?.[axis])) < 1e-12); } // Master/export zero anchors mean derive the anatomical hip, not floor-level hands.

  function ensureStoredBinding(profile, anchorName, metrics = null) {
    const anchor = profile?.anchors?.[anchorName];
    if (!anchor) return null;
    const binding = anchor.portraitBinding; // Repair old debug/export-created posterior bindings as well as fresh placeholders.
    if (anchorName === 'posterior' && zeroPosteriorPlaceholder(binding?.referencePosition || anchor.position)) {
      const referenceHeight = positive(binding?.referenceModelHeight, metrics ? adultMetrics(metrics).modelHeight : .9 * profileAnatomy(profile).portraitScale); // Derived posterior stays in the binding's adult reference frame.
      const derivedY = priorRigMath?.characterPosteriorY?.(profile.posteriorRule, referenceHeight, referenceHeight / 2); // Use the original anatomical rule so a poisoned portrait binding cannot feed itself back into the hip.
      // Floor-relative posteriors may be negative when the portrait itself extends below the procedural floor.
      if (Number.isFinite(derivedY) && Math.abs(derivedY) > 1e-12) {
        anchor.portraitBinding = validBinding(binding) ? { ...binding, referencePosition: { x:0, y:derivedY, z:0 } } : makeBinding(profile, { x:0, y:derivedY, z:0 }, metrics);
        return anchor.portraitBinding;
      }
    }
    if (validBinding(binding)) return binding;
    anchor.portraitBinding = makeBinding(profile, anchor.position, metrics);
    return anchor.portraitBinding;
  }

  function resolveBinding(binding, metrics) {
    if (!validBinding(binding) || !metrics) return null;
    const factor = positive(metrics.currentScale, 1) / positive(binding.referencePortraitScale, 1);
    const placementDelta = finite(metrics.placementRatio, .5) - finite(binding.referencePlacementRatio, .5);
    const reference = positionOf(binding.referencePosition);
    return {
      x: reference.x * factor * positive(metrics.widthPerHeight, 1),
      y: reference.y * factor + positive(metrics.modelHeight, .9) * placementDelta,
      z: reference.z * factor,
    };
  }

  function resolveAnchor(profile, anchorName, metrics) {
    const binding = ensureStoredBinding(profile, anchorName, metrics);
    return resolveBinding(binding, metrics) || positionOf(profile?.anchors?.[anchorName]?.position);
  }

  function captureBindingFromDisplayed(profile, anchorName, displayedPosition, metrics) {
    const anchor = profile?.anchors?.[anchorName];
    if (!anchor || !metrics) return null;
    const existing = validBinding(anchor.portraitBinding)
      ? anchor.portraitBinding
      : makeBinding(profile, anchor.position, metrics);
    const factor = positive(metrics.currentScale, 1) / positive(existing.referencePortraitScale, 1);
    const placementDelta = finite(metrics.placementRatio, .5) - finite(existing.referencePlacementRatio, .5);
    const displayed = positionOf(displayedPosition);
    existing.referencePosition = {
      x: displayed.x / (factor * positive(metrics.widthPerHeight, 1)),
      y: (displayed.y - positive(metrics.modelHeight, .9) * placementDelta) / factor,
      z: displayed.z / factor,
    };
    existing.version = PORTRAIT_BINDING_VERSION;
    existing.coordinateSpace = 'character-portrait-pre-deadzone';
    anchor.portraitBinding = existing;
    return existing;
  }

  function bindPosteriorFromDisplayed(profile, displayedPosition, metrics) {
    const anchor = profile?.anchors?.posterior;
    if (!anchor) return null;
    if (!validBinding(anchor.portraitBinding)) {
      const anatomy = profileAnatomy(profile);
      const factor = actorScaleFactor(metrics);
      const displayed = positionOf(displayedPosition);
      anchor.portraitBinding = {
        version: PORTRAIT_BINDING_VERSION,
        coordinateSpace: 'character-portrait-pre-deadzone',
        referencePortraitScale: anatomy.portraitScale,
        referencePlacementRatio: anatomy.placementRatio,
        referenceModelHeight: positive(metrics?.modelHeight, .9) / factor,
        referencePosition: {
          x: displayed.x / (factor * positive(metrics?.widthPerHeight, 1)),
          y: displayed.y / factor,
          z: displayed.z / factor,
        },
      };
    }
    return anchor.portraitBinding;
  }

  function syncCompatibilityPosition(profile, anchorName, metrics) {
    if (!profile?.anchors?.[anchorName] || anchorName === 'posterior') return null;
    const position = resolveAnchor(profile, anchorName, adultMetrics(metrics));
    Object.assign(profile.anchors[anchorName].position, position);
    return position;
  }

  // withResolvedCharacterProfile calls this on every hand-rig solve (several
  // times per rig per frame). The mirrored rule binding is only rebuilt when
  // the source binding or placement ratio actually changed, or when something
  // else replaced the rule's binding; otherwise the deep clone was identical.
  const mirroredPosteriorBindings = new WeakMap(); // profile -> { json, ratio, written }
  function mirrorPosteriorBindingToRule(profile) {
    const binding = profile?.anchors?.posterior?.portraitBinding;
    if (!validBinding(binding)) return;
    profile.posteriorRule ||= {};
    const json = JSON.stringify(binding);
    const ratio = profileAnatomy(profile).placementRatio;
    const last = mirroredPosteriorBindings.get(profile);
    if (last && last.json === json && Object.is(last.ratio, ratio) && profile.posteriorRule.portraitBinding === last.written) return;
    const written = {
      ...JSON.parse(json),
      currentPlacementRatio: ratio,
    };
    profile.posteriorRule.portraitBinding = written;
    mirroredPosteriorBindings.set(profile, { json, ratio, written });
  }

  // Relative X scale of the head bone, for this character as an adult and as the child it is now. Null for adults.
  // The Full Character Scale editor previews ages on an adult portrait and publishes the same pair itself.
  function childHeadScaleX(userData) {
    if (userData?.hobunjiPreviewChildHeadX) return userData.hobunjiPreviewChildHeadX;
    const runtime = userData?.childBodyAxes ? userData.hobunjiCharacterRigHeadRuntime : null;
    if (!runtime) return null;
    const adult = positive(runtime.headScale, 1) / positive(runtime.bodyScaleX, 1);
    return { adult, child: adult * positive(runtime.childHeadFactorX, 1) };
  }

  // Cheap change signature for consumers caching childArmSpanFactor; 0 for adults.
  function childArmSpanSignature(avatarRoot) {
    const head = childHeadScaleX(avatarRoot?.userData);
    return head && Math.abs(head.child - head.adult) > 1e-9 ? head.child / head.adult : 0;
  }

  // How much wider (or narrower) a child's arm-target to arm-target span is than the adult's, measured against portrait
  // width. The shoulders are painted partly inside the head-scale falloff, and a child's head bone scales differently from
  // its body, so the drawn shoulders and the arm targets riding them do not shrink in step with the body. Anything that must
  // keep an adult proportion to the arms (the pants waistband) multiplies its width by this. 1 for adults.
  const armSpanSamples = { left: new Float64Array(8), right: new Float64Array(8) };
  function childArmSpanFactor(avatarRoot, speciesId, gender) {
    const userData = avatarRoot?.userData, head = childHeadScaleX(userData);
    if (!childArmSpanSignature(avatarRoot)) return 1;
    const compile = global.PNGPlaneAvatar?.compilePortraitNeckTurnSample;
    const layered = !!userData.neckRig?.portraitLayers; // Head on its own planes: this child's shoulders no longer spread, only the adult's did.
    const neckX = Number(userData.neckRig?.neckLocal?.x), profile = characterProfileForRig({ speciesId, gender });
    if (!compile || !Number.isFinite(neckX)) return 1;
    const metrics = metricsForAvatarRoot(avatarRoot, profile);
    const mirror = global.PNGPlaneAvatar.getPortraitsFlipped?.() === true ? -1 : 1;
    const span = { rest: 0, scaled: 0 }; // Rest width, and the head-weighted part of it that grows with the head bone.
    for (const side of ['left', 'right']) {
      const name = `${side}HandShoulder`, sign = side === 'left' ? 1 : -1;
      let x, y; // Portrait-plane local, before skinning.
      if (profile?.anchors?.[name]?.position) {
        const anchor = resolveAnchor(profile, name, metrics);
        x = anchor.x * mirror; y = anchor.y - metrics.placementRatio * metrics.modelHeight;
      } else {
        const point = global.HobunjiHandShoulderPoints?.pointFor?.(speciesId, gender, side); // Legacy 200px authoring, as in procedural-hand-shoulder-aim.js.
        if (!global.HobunjiHandShoulderPoints?.isAuthored?.(point)) return 1;
        x = (point.x / 200 - .5) * metrics.modelWidth; y = (.5 - point.y / 200) * metrics.modelHeight;
      }
      const sample = armSpanSamples[side];
      span.rest += sign * x;
      if (layered) {
        global.PNGPlaneAvatar.adultHeadScaleSample(avatarRoot, { x, y }, sample);
        span.scaled += sign * (sample[0] - neckX * sample[1]);
        continue;
      }
      compile(avatarRoot, { x, y, z: 0 }, sample); // [4] weighted x and [7] weight belong to the head-scale bone.
      span.scaled += sign * (sample[4] - neckX * sample[7]);
    }
    const adultSpan = span.rest + (head.adult - 1) * span.scaled, childSpan = span.rest + (layered ? 0 : (head.child - 1) * span.scaled);
    const factor = childSpan / adultSpan;
    return Number.isFinite(factor) && factor > 0 ? factor : 1;
  }

  const portraitAnchorSpace = {
    version: PORTRAIT_BINDING_VERSION,
    coordinateSpace: 'character-portrait-pre-deadzone',
    characterAnchors: CHARACTER_ANCHORS,
    metricsForAvatarRoot,
    actorScaleFactor,
    adultMetrics,
    childArmSpanFactor,
    childArmSpanSignature,
    ensureStoredBinding,
    bindPosteriorFromDisplayed,
    captureBindingFromDisplayed,
    resolveAnchor,
    resolveBinding,
    syncCompatibilityPosition,
    mirrorPosteriorBindingToRule,
  };
  global.HobunjiCharacterPortraitAnchorSpace = portraitAnchorSpace;

  // Preserve the old characterPosteriorY API for mount consumers, but let new
  // exported posterior bindings win when present.
  const priorRigMath = global.HOBUNJI_ATTACHMENT_RIG_MATH;
  if (priorRigMath?.characterPosteriorY && !priorRigMath.characterPosteriorY.__hobunjiPortraitBound) {
    const priorPosteriorY = priorRigMath.characterPosteriorY.bind(priorRigMath);
    const portraitBoundPosteriorY = function portraitBoundPosteriorY(rule, modelHeight, legacyHandAttachY) {
      const binding = rule?.portraitBinding;
      if (validBinding(binding) && !zeroPosteriorPlaceholder(binding.referencePosition)) {
        const currentHeight = positive(modelHeight, binding.referenceModelHeight);
        const factor = currentHeight / positive(binding.referenceModelHeight, currentHeight);
        const currentPlacement = finite(binding.currentPlacementRatio, binding.referencePlacementRatio);
        return finite(binding.referencePosition?.y) * factor
          + currentHeight * (currentPlacement - finite(binding.referencePlacementRatio, currentPlacement));
      }
      return priorPosteriorY(rule, modelHeight, legacyHandAttachY);
    };
    portraitBoundPosteriorY.__hobunjiPortraitBound = true;
    global.HOBUNJI_ATTACHMENT_RIG_MATH = Object.freeze({ ...priorRigMath, characterPosteriorY: portraitBoundPosteriorY });
  }

  function hierarchyWorldQuaternion(THREE, node, target = new THREE.Quaternion()) {
    const chain = [];
    for (let cursor = node; cursor?.isObject3D; cursor = cursor.parent) chain.push(cursor);
    target.identity();
    for (let i = chain.length - 1; i >= 0; i -= 1) target.multiply(chain[i].quaternion);
    return target.normalize();
  }

  // Hand sockets are built once per rig and never re-parented; a recursive getObjectByName per call
  // (several per rig per frame) showed up in large-fight profiles. Cache per rig group, re-validated.
  const handSocketCache = new WeakMap();
  function cachedHandSocket(group, side) {
    if (!group) return null;
    let sides = handSocketCache.get(group);
    const hit = sides?.[side];
    if (hit) {
      let node = hit.parent;
      while (node && node !== group) node = node.parent;
      if (node === group) return hit;
    }
    const found = group.getObjectByName?.(`${side}_hand_socket`) || null;
    if (found) { if (!sides) handSocketCache.set(group, sides = {}); sides[side] = found; }
    return found;
  }

  function installScaleFreePlacement(THREE, rig) {
    const parent = rig?.parent;
    if (!parent?.isObject3D || rig.__hobunjiScaleFreeWorldPlacement) return rig;
    const parentWorldQuaternion = new THREE.Quaternion();
    const localQuaternion = new THREE.Quaternion();

    rig.placeHandWorld = function scaleFreePlaceHandWorld(side, worldPosition, worldQuaternion, modelCalibration = null) {
      const socket = cachedHandSocket(rig.group, side);
      if (!socket || !worldPosition || !worldQuaternion) return false;
      rig.applyToolCalibration?.(side, modelCalibration); // Preserve the frame driver's fourth calibration argument while this wrapper owns only world→local socket conversion.
      parent.updateWorldMatrix?.(true, false);
      const localPosition = worldPosition.clone();
      parent.worldToLocal(localPosition);
      hierarchyWorldQuaternion(THREE, parent, parentWorldQuaternion);
      localQuaternion.copy(parentWorldQuaternion).invert().multiply(worldQuaternion).normalize();
      socket.position.copy(localPosition);
      socket.quaternion.copy(localQuaternion);
      socket.visible = true;
      socket.updateMatrix?.();
      socket.updateMatrixWorld?.(true);
      return true;
    };

    const originalDebug = rig.getDebug?.bind(rig);
    rig.getDebug = function scaleFreeHandDebug() {
      return { ...(originalDebug?.() || {}), worldQuaternionBasis: 'scale-free-hierarchy' };
    };
    Object.defineProperty(rig, '__hobunjiScaleFreeWorldPlacement', { value: true, configurable: true });
    return rig;
  }

  const scaleFreeAttach = function scaleFreeHandAttach(THREE, parent, options = {}) {
    return installScaleFreePlacement(THREE, originalAttach(THREE, parent, options));
  };
  scaleFreeAttach.__hobunjiScaleFreeWorldWrapped = true;

  // Shoulder aim loads immediately after this file. Catch that assignment and
  // wrap the finished solver so it sees portrait-transformed actor positions.
  let activeAttach = scaleFreeAttach;

  function withResolvedCharacterProfile(rig, callback) {
    const profile = characterProfileForRig(rig);
    const metrics = metricsForAvatarRoot(rig?.avatarRoot, profile);
    if (!profile || !metrics) return callback();
    const originals = [];
    const originalResolvedPosterior = profile.resolvedPosteriorPosition;
    const hadResolvedPosterior = Object.prototype.hasOwnProperty.call(profile, 'resolvedPosteriorPosition');
    try {
      for (const name of HAND_SHOULDERS) {
        const anchor = profile?.anchors?.[name];
        if (!anchor?.position) continue;
        const original = positionOf(anchor.position);
        originals.push([anchor.position, original]);
        Object.assign(anchor.position, resolveAnchor(profile, name, metrics));
      }

      const posteriorAnchor = profile?.anchors?.posterior;
      if (posteriorAnchor) {
        const liveResolvedPosterior = profile.resolvedPosteriorPosition;
        const hasLiveResolvedPosterior = Number.isFinite(Number(liveResolvedPosterior?.y));
        // Animation Author already publishes the displayed posterior gizmo position.
        // That live value must win during the hand solve; replacing it with an older
        // persisted portraitBinding is what made posterior edits stop moving hands
        // and allowed stale zero-valued bindings to pin a hand to the floor.
        if (!hasLiveResolvedPosterior) {
          if (!validBinding(posteriorAnchor.portraitBinding)) {
            const oldY = priorRigMath?.characterPosteriorY?.(
              profile.posteriorRule,
              metrics.modelHeight,
              rig?.avatarRoot?.userData?.handAttachY,
            );
            const displayed = {
              x: finite(posteriorAnchor.position?.x),
              y: finite(oldY),
              z: finite(posteriorAnchor.position?.z),
            };
            bindPosteriorFromDisplayed(profile, displayed, metrics);
          }
          profile.resolvedPosteriorPosition = resolveAnchor(profile, 'posterior', metrics);
          mirrorPosteriorBindingToRule(profile);
        }
      }
      return callback();
    } finally {
      for (const [position, original] of originals) Object.assign(position, original);
      if (hadResolvedPosterior) profile.resolvedPosteriorPosition = originalResolvedPosterior;
      else delete profile.resolvedPosteriorPosition;
    }
  }

  function effectiveAnchorDebug(rig) {
    const profile = characterProfileForRig(rig);
    const metrics = metricsForAvatarRoot(rig?.avatarRoot, profile);
    if (!profile || !metrics) return null;
    const liveResolvedPosterior = profile?.resolvedPosteriorPosition;
    return {
      coordinateSpace: 'character-portrait-pre-deadzone -> actor visual-local',
      actorScaleFactor: actorScaleFactor(metrics),
      currentPortraitScale: metrics.currentScale,
      authoredAdultScale: metrics.adultScale,
      placementRatio: metrics.placementRatio,
      leftHandShoulder: resolveAnchor(profile, 'leftHandShoulder', metrics),
      rightHandShoulder: resolveAnchor(profile, 'rightHandShoulder', metrics),
      posterior: Number.isFinite(Number(liveResolvedPosterior?.y))
        ? positionOf(liveResolvedPosterior)
        : profile?.anchors?.posterior ? resolveAnchor(profile, 'posterior', metrics) : null,
    };
  }

  function installPortraitBoundHandSolver(nextAttach) {
    if (typeof nextAttach !== 'function' || nextAttach.__hobunjiPortraitAnchorSpaceWrapped) return nextAttach;
    if (!nextAttach.__hobunjiShoulderAimWrapped) return nextAttach;
    const adapted = function portraitBoundShoulderAttach(THREE, parent, options = {}) {
      const rig = nextAttach.call(this, THREE, parent, options);
      if (!rig || rig.__hobunjiPortraitAnchorSpaceRigWrapped) return rig;
      for (const name of ['setSideIdle', 'useIdlePose', 'placeHandWorld']) {
        const original = rig[name]?.bind(rig);
        if (!original) continue;
        rig[name] = function portraitBoundShoulderSolve() {
          const args = arguments;
          return withResolvedCharacterProfile(rig, () => original(...args));
        };
      }
      // Read the same effective species/age/portrait-placement anchor without
      // temporarily editing the global rig profile. Used only when binding a
      // weapon's fixed shoulder source pixel, never for each live skin sample.
      rig.resolvePortraitBoundShoulder = (side, out) => {
        const profile=characterProfileForRig(rig);
        const mirror=global.PNGPlaneAvatar?.getPortraitsFlipped?.()===true?-1:1; // Hand shoulder targets are authored on the unmirrored art. Flipped art puts the authored RIGHT arm on the left hand's side (and vice versa), so each hand reads the opposite anchor with X mirrored; hand geometry keeps its handedness.
        const name=(side==='left')===(mirror===1)?'leftHandShoulder':'rightHandShoulder';
        if(!profile?.anchors?.[name])return null;
        const p=resolveAnchor(profile,name,metricsForAvatarRoot(rig.avatarRoot,profile));
        return out.set(p.x*mirror,p.y,p.z);
      };
      const originalDebug = rig.getDebug?.bind(rig);
      rig.getDebug = function portraitBoundShoulderDebug() {
        return { ...(originalDebug?.() || {}), characterPortraitAnchorSpace: effectiveAnchorDebug(rig) };
      };
      Object.defineProperty(rig, '__hobunjiPortraitAnchorSpaceRigWrapped', { value: true, configurable: true });
      return rig;
    };
    adapted.__hobunjiShoulderAimWrapped = true;
    adapted.__hobunjiScaleFreeWorldWrapped = true;
    adapted.__hobunjiPortraitAnchorSpaceWrapped = true;
    return adapted;
  }

  try {
    Object.defineProperty(hands, 'attach', {
      configurable: true,
      enumerable: true,
      get() { return activeAttach; },
      set(nextAttach) { activeAttach = installPortraitBoundHandSolver(nextAttach); },
    });
  } catch (_) {
    hands.attach = scaleFreeAttach;
  }

  // Animation Author integration. Its stored profile remains adult species/gender
  // data while each preview actor can additionally be a child.
  function installAnimationAuthorPortraitAnchorBridge() {
    if (!/\/tools\/animation-author\/(?:index\.html)?$/.test(global.location?.pathname || '')) return true;
    const PATCH_ID = 'animation-author-character-portrait-anchor-space-v1';
    if (global.__HobunjiAnimationAuthorPortraitAnchorBridge === PATCH_ID) return true;
    const required = [
      'applyAttachmentRigProfileToActor', 'handleAnimationTransformChanged', 'attachmentRigProfileForActor',
      'selectedAnimationActor', 'selectedRigAnchorName', 'portraitModelMetrics', 'normalizedRigProfileLibrary',
    ];
    if (!required.every(name => typeof global[name] === 'function')) return false;

    function metricsForActor(actor, profile) {
      const modelMetrics = global.portraitModelMetrics(actor) || {};
      const anatomy = profileAnatomy(profile);
      const currentScale = positive(
        actor?.model?.userData?.portraitScaleMultiplier,
        positive(actor?.rigBuiltAvatarScaleV1533, anatomy.portraitScale),
      );
      return {
        modelWidth: positive(modelMetrics.modelWidth, actor?.model?.userData?.portraitModelWidth || .9),
        modelHeight: positive(modelMetrics.modelHeight, actor?.model?.userData?.portraitModelHeight || .9),
        currentScale,
        widthPerHeight: widthPerHeightFor(actor?.model?.userData),
        adultScale: anatomy.portraitScale,
        placementRatio: finite(actor?.model?.userData?.portraitVerticalPlacementRatio, anatomy.placementRatio),
      };
    }

    function publishActorProfile(actor, profile) {
      try { global.publishCharacterHandShouldersV1525?.(actor, profile); } catch (_) {}
      try { global.updateActorAttachmentAlignment?.(actor); } catch (_) {}
    }

    function applyBindingsToActor(actor, profile = global.attachmentRigProfileForActor(actor)) {
      if (actor?.source?.type !== 'npc' || !profile || !actor.rigAnchors) return;
      const metrics = metricsForActor(actor, profile);
      for (const name of CHARACTER_ANCHORS) {
        const group = actor.rigAnchors[name];
        const anchor = profile.anchors?.[name];
        if (!group || !anchor) continue;
        if (name === 'posterior' && !validBinding(anchor.portraitBinding)) {
          // Preserve the already-fixed displayed posterior as the migration point.
          bindPosteriorFromDisplayed(profile, group.position, metrics);
        } else {
          ensureStoredBinding(profile, name, metrics);
        }
        const effective = resolveAnchor(profile, name, metrics);
        group.position.set(effective.x, effective.y, effective.z);
        if (name !== 'posterior') syncCompatibilityPosition(profile, name, metrics);
      }
      mirrorPosteriorBindingToRule(profile);
      publishActorProfile(actor, profile);
      global.HOBUNJI_ATTACHMENT_RIG_PROFILE_STATUS ||= {};
      global.HOBUNJI_ATTACHMENT_RIG_PROFILE_STATUS.characterPortraitAnchorSpace = {
        mode: 'portrait-bound-pre-deadzone',
        actor: actor.label || actor.id || null,
        actorScaleFactor: actorScaleFactor(metrics),
        placementRatio: metrics.placementRatio,
      };
    }

    const baseNormalize = global.normalizedRigProfileLibrary;
    global.normalizedRigProfileLibrary = function portraitBindingPreservingNormalizer(value = {}) {
      const output = baseNormalize.apply(this, arguments);
      for (const [key, targetProfile] of Object.entries(output.characters || {})) {
        const sourceProfile = value?.characters?.[key] || {};
        for (const name of CHARACTER_ANCHORS) {
          const binding = sourceProfile?.anchors?.[name]?.portraitBinding;
          if (binding && targetProfile?.anchors?.[name]) targetProfile.anchors[name].portraitBinding = clone(binding);
        }
        if (sourceProfile?.posteriorRule?.portraitBinding) {
          targetProfile.posteriorRule ||= {};
          targetProfile.posteriorRule.portraitBinding = clone(sourceProfile.posteriorRule.portraitBinding);
        }
      }
      return output;
    };

    const baseApplyProfile = global.applyAttachmentRigProfileToActor;
    global.applyAttachmentRigProfileToActor = function portraitBoundApplyAttachmentRigProfile(actor) {
      const result = baseApplyProfile.apply(this, arguments);
      if (actor?.source?.type === 'npc') applyBindingsToActor(actor);
      return result;
    };

    const baseHandleTransform = global.handleAnimationTransformChanged;
    global.handleAnimationTransformChanged = function portraitBoundHandleAnimationTransformChanged(source, changedTarget) {
      const actor = global.selectedAnimationActor?.();
      const rigMode = global.document?.body?.dataset?.animationAuthorMode === 'rig';
      const isRigEdit = actor?.source?.type === 'npc' && rigMode && (changedTarget === 'rigAnchor' || changedTarget == null);
      const name = isRigEdit ? global.selectedRigAnchorName?.(actor) : null;
      const group = name ? actor?.rigAnchors?.[name] : null;
      const profile = isRigEdit ? global.attachmentRigProfileForActor?.(actor) : null;
      if (!profile || !group || !CHARACTER_ANCHORS.includes(name)) return baseHandleTransform.apply(this, arguments);

      const metrics = metricsForActor(actor, profile);
      if (name === 'posterior') {
        captureBindingFromDisplayed(profile, name, group.position, metrics);
        mirrorPosteriorBindingToRule(profile);
        const result = baseHandleTransform.apply(this, arguments);
        mirrorPosteriorBindingToRule(profile);
        applyBindingsToActor(actor, profile);
        return result;
      }

      const binding = captureBindingFromDisplayed(profile, name, group.position, metrics);
      const displayed = { x: group.position.x, y: group.position.y, z: group.position.z };
      const compatibilityPosition = resolveAnchor(profile, name, adultMetrics(metrics));
      group.position.set(compatibilityPosition.x, compatibilityPosition.y, compatibilityPosition.z);
      const result = baseHandleTransform.apply(this, arguments);
      if (profile.anchors?.[name]) profile.anchors[name].portraitBinding = clone(binding);
      group.position.set(displayed.x, displayed.y, displayed.z);
      applyBindingsToActor(actor, profile);
      return result;
    };

    if (typeof global.applyCharacterPortraitPlacementV1530 === 'function') {
      const basePortraitPlacement = global.applyCharacterPortraitPlacementV1530;
      global.applyCharacterPortraitPlacementV1530 = function portraitBoundCharacterPlacement(actor, ratio) {
        const result = basePortraitPlacement.apply(this, arguments);
        if (actor?.source?.type === 'npc') applyBindingsToActor(actor);
        return result;
      };
    }

    if (typeof global.serializeAttachmentRigLibrary === 'function') {
      const baseSerialize = global.serializeAttachmentRigLibrary;
      global.serializeAttachmentRigLibrary = function portraitBoundRigExport() {
        const data = baseSerialize.apply(this, arguments);
        data.coordinateSpace = 'Character posterior, shoulder perch, and hand-shoulder anchors are bound to the unrotated portrait before deadzone/facing rotation. portraitBinding stores the portrait scale/Y state used when each point was authored; effective positions follow later body-scale, child-scale, and portrait-Y changes.';
        data.portraitBindingSemantics = {
          profileField: 'characters.<species>::<gender>.anchors.<anchor>.portraitBinding',
          anchors: [...CHARACTER_ANCHORS],
          transformOrder: 'portrait binding -> body/child scale + portrait Y -> deadzone/facing rotation -> world',
          independentSizeControls: ['handScale', 'footScale'],
        };
        return data;
      };
    }

    global.__HobunjiAnimationAuthorPortraitAnchorBridge = PATCH_ID;
    global.HOBUNJI_ATTACHMENT_RIG_PROFILE_STATUS ||= {};
    global.HOBUNJI_ATTACHMENT_RIG_PROFILE_STATUS.characterPortraitAnchorBridge = 'installed after final Animation Author wrappers';
    const selected = global.selectedAnimationActor?.();
    if (selected?.source?.type === 'npc') applyBindingsToActor(selected);
    return true;
  }

  if (!installAnimationAuthorPortraitAnchorBridge()) {
    let attempts = 0;
    const timer = global.setInterval(() => {
      if (installAnimationAuthorPortraitAnchorBridge() || ++attempts >= 600) global.clearInterval(timer);
    }, 50);
  }

  global.ProceduralHandScaleFreeWorld = Object.freeze({
    mode: 'scale-free-quaternion-hierarchy + portrait-bound-character-anchors',
    latestChange: 'Derived zero posterior placeholders recover authored hip height before hands, seating or diagnostics bind them.',
  });
})(window);