// Character-creator composition: exact 10° resting turn and a Mao'ao-mid-body camera eye line.
(() => {
  'use strict';

  const PATCH_ID = 'hobunjiOnboardingCharacterCreationCameraComposition'; // Prevents duplicate creator composition from cache/reloads.
  if (window[PATCH_ID]) return;

  const LIFE_PATCH_ID = 'hobunjiOnboardingCharacterCreationLifePreview'; // Exposes the current avatar model for face-view anchoring.
  const TARGET_PREVIEW_YAW_DEG = 10; // Turns the resting preview five degrees back from the earlier +15° composition.
  const MAO_AO_BASE_MODEL_HEIGHT = 0.9; // Runtime PNG-plane fallback width/height used by the creator when config is unavailable.
  const MAO_AO_MALE_RUNTIME_Y = 1.125; // Canonical Full Character Scale Y for Mao'ao male; used only as a fallback.
  const FACE_NECK_OFFSET = 0.13; // Matches the existing species-aware face-view center above the neck joint.
  const FACE_DISTANCE = 0.62; // Camera distance that fills the face view with the head.

  const yawOffsets = new WeakMap(); // Stores only the delta needed to turn each preview root from its existing default to exactly +10°.
  let active = true; // Flips false on handoff so the creator-only RAF stops.

  function deg(value) {
    return Number(value) * Math.PI / 180;
  }

  function life() {
    return window[LIFE_PATCH_ID]?.life || null;
  }

  function maoAoMidBodyY() {
    const configuredHeight = Number(window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar?.worldModelWidth);
    const baseHeight = configuredHeight > 0 ? configuredHeight : MAO_AO_BASE_MODEL_HEIGHT;
    const scale = window.HobunjiCharacterRigScale?.scaleFor?.('mao-ao', 'male')
      || window.HobunjiCharacterRigScaleDefaults?.scaleFor?.('mao-ao', 'male')
      || { y: MAO_AO_MALE_RUNTIME_Y };
    return baseHeight * (Number(scale.y) || MAO_AO_MALE_RUNTIME_Y) * 0.5;
  }

  function yawOffsetFor(root) {
    if (!root?.rotation) return 0;
    if (!yawOffsets.has(root)) {
      // Preserve drag behavior: the redesign still owns root.rotation.y; this patch
      // adds only the fixed delta required to make its first/resting view exactly +10°.
      yawOffsets.set(root, deg(TARGET_PREVIEW_YAW_DEG) - Number(root.rotation.y || 0));
    }
    return yawOffsets.get(root) || 0;
  }

  // `zoom` is the preview's +/- factor. Face view moves the camera itself to the
  // face, so the close-up is drawn at full resolution instead of scaling the canvas.
  function applyCamera(camera, zoom = 1) {
    if (!camera?.position || typeof camera.lookAt !== 'function') return;
    const view = life();
    const anchor = view?.viewMode === 'face' ? faceWorldAnchor(window.THREE, view.model) : null;
    if (anchor) {
      const distance = FACE_DISTANCE / Math.max(0.25, Number(zoom) || 1);
      const length = Math.hypot(1.55, 2.75);
      camera.position.set(anchor.x + 1.55 / length * distance, anchor.y, anchor.z + 2.75 / length * distance);
      camera.lookAt(anchor.x, anchor.y, anchor.z);
      camera.updateMatrixWorld?.(true);
      return;
    }
    const midY = maoAoMidBodyY();
    camera.position.set(1.55, midY, 2.75);
    camera.lookAt(0, midY, 0); // Eye and target share Y: no residual top-down angle.
    camera.updateMatrixWorld?.(true);
  }

  // Called directly by the creator's two-pass draw owner; no global renderer patch.
  function beginPreviewPose(root, camera, zoom) {
    if (!active || !root?.rotation || !camera?.isCamera) return null;
    const savedRootYaw = Number(root.rotation.y || 0); // Preserve the creator's drag yaw.
    const savedPosition = camera.position.clone(); // Restore native camera state after both passes.
    const savedQuaternion = camera.quaternion.clone();
    const restore = () => {
      root.rotation.y = savedRootYaw;
      root.updateMatrixWorld?.(true);
      camera.position.copy(savedPosition);
      camera.quaternion.copy(savedQuaternion);
      camera.updateMatrixWorld?.(true);
    };
    try {
      root.rotation.y = savedRootYaw + yawOffsetFor(root);
      root.updateMatrixWorld?.(true);
      applyCamera(camera, zoom);
      return restore;
    } catch (error) {
      restore();
      throw error;
    }
  }

  function faceWorldAnchor(THREE, model) {
    if (!model?.parent) return null;
    const neck = model.userData?.neckRig?.neckJoint || null;
    const modelHeight = Math.max(0.1, Number(model.userData?.portraitModelHeight) || MAO_AO_BASE_MODEL_HEIGHT);
    const avatarGroup = model.parent;
    const worldScale = avatarGroup.getWorldScale?.(new THREE.Vector3()) || new THREE.Vector3(1, 1, 1);
    if (neck?.getWorldPosition) {
      const anchor = neck.getWorldPosition(new THREE.Vector3());
      anchor.y += modelHeight * Math.abs(Number(worldScale.y) || 1) * FACE_NECK_OFFSET;
      return anchor;
    }
    return avatarGroup.localToWorld(new THREE.Vector3(0, modelHeight * 0.80, 0));
  }

  function frame() {
    if (!active) return; // Stops rescheduling once character creation has handed off — no more work, no more RAF slot.
    const status = window.HOBUNJI_ONBOARDING_REDESIGN_STATUS;
    if (status && typeof status === 'object') {
      status.previewRestYawDeg = TARGET_PREVIEW_YAW_DEG;
      status.cameraEyeBasis = "mao-ao male mid-body";
      status.cameraEyeY = maoAoMidBodyY();
      status.cameraTopDownAngle = 0;
    }
    requestAnimationFrame(frame);
  }

  // hobunjiPlayerReady fires the moment character creation (or save continue)
  // hands off to gameplay, ~420ms before the overlay actually leaves the DOM.
  // The delay lets the closing fade still repaint on its way out.
  document.addEventListener('hobunjiPlayerReady', () => {
    setTimeout(() => { active = false; }, 500);
  }, { once: true });
  // In-game creator sessions (HobunjiOnboarding.openCreator) re-arm the same
  // composition for the life of the session only.
  document.addEventListener('hobunji-creator-session', event => {
    if (event.detail?.phase === 'close') { setTimeout(() => { if (!window.HobunjiOnboarding?.creatorSessionInfo?.()) active = false; }, 500); return; }
    if (event.detail?.phase !== 'open' || active) return;
    active = true;
    requestAnimationFrame(frame);
  });

  window[PATCH_ID] = Object.freeze({
    targetYawDeg: TARGET_PREVIEW_YAW_DEG,
    maoAoMidBodyY,
    beginPreviewPose,
    get rendererWrapped() { return false; }, // Compatibility diagnostic: there is intentionally no renderer wrapper.
    get active() { return active; },
  });
  requestAnimationFrame(frame);
})();
