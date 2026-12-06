// Attack Editor kick authoring. Owns validation, mirrored endpoint data, controls,
// and reversible preview placement; the shipped procedural leg rig samples the motion.
(() => {
  'use strict';
  const AXES = ['pitch', 'yaw', 'roll']; // The six authored windup/strike inputs.
  const PHASES = ['windup', 'strike']; // The shared kick clock interpolates these endpoints.
  const limit = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const numeric = (v, fallback, lo, hi) => typeof v === 'number' && Number.isFinite(v) ? limit(v, lo, hi) : fallback;

  function normalize(raw) {
    if (!raw || raw.style === 'off' || (raw.side !== 'left' && raw.side !== 'right')) return null;
    const out = { style: raw.style === 'side' ? 'side' : 'forward', side: raw.side,
      height: numeric(raw.height, .78, .2, 1), reach: numeric(raw.reach, .90, 0, .98) };
    for (const phase of PHASES) {
      for (const axis of AXES) {
        const value = raw.bodyRotationDeg?.[phase]?.[axis]; // Omitted angles inherit mirrored runtime defaults; zero is a real authored value.
        if (typeof value !== 'number' || !Number.isFinite(value)) continue;
        (out.bodyRotationDeg ||= {})[phase] ||= {};
        out.bodyRotationDeg[phase][axis] = limit(value, -180, 180);
      }
    }
    return out;
  }
  function mirror(raw) {
    const out = normalize(raw); // Deep independent copy for history, import and action switching.
    if (!out) return null;
    out.side = out.side === 'left' ? 'right' : 'left';
    for (const phase of PHASES) for (const axis of ['yaw', 'roll']) {
      if (out.bodyRotationDeg?.[phase]?.[axis] != null) out.bodyRotationDeg[phase][axis] *= -1;
    }
    return out;
  }
  function defaultAngle(kick, phase, axis) {
    return window.ProceduralLegAnimation?.kickDefaultAngleDeg?.(kick.style, kick.side, phase, axis) ?? 0;
  }
  function bind({ getKick, setKick, getAvailability, focusPhase }) {
    const byId = id => document.getElementById(id);
    const style = byId('kickStyle'), side = byId('kickSide'), height = byId('kickHeight'), reach = byId('kickReach');
    const fields = Array.from(document.querySelectorAll('[data-kick-axis]')); // Numeric endpoints and paired mobile sliders.
    function sync() {
      const kick = getKick(), availability = getAvailability();
      style.disabled = !availability.allowed;
      style.value = kick?.style || 'off';
      byId('kickFields').hidden = !kick || !availability.allowed;
      byId('kickAuthoringStatus').textContent = availability.allowed
        ? availability.live ? 'Combo attack: changes are included in attack-values.json and its local override.' : 'Animation JSON draft only: this action does not yet consume kick metadata in gameplay.'
        : 'Kick poses are available for melee attack sequences.';
      if (!kick) return;
      side.value = kick.side; height.value = String(kick.height); reach.value = String(kick.reach);
      for (const field of fields) {
        const phase = field.dataset.kickPhase, axis = field.dataset.kickAxis;
        const value = kick.bodyRotationDeg?.[phase]?.[axis];
        const fallback = defaultAngle(kick, phase, axis);
        if (field.type === 'range') field.value = String(value ?? fallback);
        else { field.value = value == null ? '' : String(value); field.placeholder = String(fallback); }
      }
    }
    function commit(next, phase, resync = true) {
      if (!getAvailability().allowed) return;
      setKick(normalize(next)); // The core editor writes its JSON view and live combo record before history commits.
      if (resync) sync();
      if (phase) focusPhase(phase);
    }
    style.addEventListener('change', () => {
      if (style.value === 'off') commit(null);
      else commit({ ...(getKick() || { side: 'right' }), style: style.value }, 'strike');
    });
    side.addEventListener('change', () => { const k = getKick(); if (k) commit({ ...k, side: side.value }, 'strike'); });
    for (const [field, key] of [[height, 'height'], [reach, 'reach']]) {
      field.addEventListener('change', () => { const k = getKick(); if (k) commit({ ...k, [key]: field.value === '' ? k[key] : Number(field.value) }, 'strike'); });
    }
    for (const field of fields) {
      const edit = () => {
        const k = normalize(getKick());
        if (!k) return;
        const phase = field.dataset.kickPhase, axis = field.dataset.kickAxis;
        const blank = field.value.trim() === '';
        const value = Number(field.value);
        if (!blank && !Number.isFinite(value)) return;
        const endpoints = (k.bodyRotationDeg ||= {});
        const endpoint = (endpoints[phase] ||= {});
        if (blank) delete endpoint[axis]; else endpoint[axis] = value;
        commit(k, phase, field.type === 'range' || blank);
      };
      field.addEventListener(field.type === 'range' ? 'input' : 'change', edit);
      if (field.type !== 'range') field.addEventListener('change', sync);
    }
    for (const button of document.querySelectorAll('[data-kick-preview]')) {
      button.addEventListener('click', () => focusPhase(button.dataset.kickPreview));
    }
    byId('kickResetRotation').addEventListener('click', () => {
      const k = normalize(getKick()); if (k) { delete k.bodyRotationDeg; commit(k, 'strike'); }
    });
    return { sync };
  }

  // Reset every Euler axis, not just Y: restoring a quaternion beyond ±90°
  // can choose the equivalent XYZ representation with nonzero X/Z.
  function setBaseYaw(rig, yaw) {
    rig.rotation.set(0, Number.isFinite(yaw) ? yaw : 0, 0, 'YXZ');
  }

  function createPreview(THREE) {
    let saved = null; // Only active portrait rotations claim transforms; restore before the next solve/rebuild.
    const snapshot = { rig: null, legRoot: null, legParent: null, position: new THREE.Vector3(), quaternion: new THREE.Quaternion(),
      legPosition: new THREE.Vector3(), legQuaternion: new THREE.Quaternion() }; // Reused on every preview sample.
    const pivot = new THREE.Vector3(), localPivot = new THREE.Vector3(), oldOffset = new THREE.Vector3(), newOffset = new THREE.Vector3();
    const legWorldPos = new THREE.Vector3(), legWorldQ = new THREE.Quaternion(), parentQ = new THREE.Quaternion();
    const delta = new THREE.Quaternion(), euler = new THREE.Euler(0, 0, 0, 'YXZ');
    function restore() {
      if (!saved) return;
      const { rig, legRoot, legParent, position, quaternion, legPosition, legQuaternion } = saved;
      saved = null;
      rig.position.copy(position); rig.quaternion.copy(quaternion);
      if (legRoot.parent === legParent) { legRoot.position.copy(legPosition); legRoot.quaternion.copy(legQuaternion); }
      rig.updateWorldMatrix(true, true);
    }
    function apply(rig, legs) {
      restore(); // Reapplying the same sample cannot compound the previous temporary transform.
      const rotation = legs?.getKickBodyRotation?.(), legRoot = legs?.group;
      const worldQ = window.ProceduralLegAnimation?.worldQuaternionWithoutScale;
      if (!rotation || !legRoot?.parent || !worldQ) return false;
      rig.updateWorldMatrix(true, true);
      snapshot.rig = rig; snapshot.legRoot = legRoot; snapshot.legParent = legRoot.parent;
      snapshot.position.copy(rig.position); snapshot.quaternion.copy(rig.quaternion);
      snapshot.legPosition.copy(legRoot.position); snapshot.legQuaternion.copy(legRoot.quaternion);
      saved = snapshot;
      try {
        legRoot.localToWorld(pivot.set(0, legs.standingPosteriorY - (legs.getStanceDrop?.() || 0), 0));
        rig.worldToLocal(localPivot.copy(pivot)); // Pivot is measured from the actual preview anatomy, including species scale.
        legRoot.getWorldPosition(legWorldPos); worldQ(legRoot, legWorldQ);
        delta.setFromEuler(euler.set(rotation.pitch, rotation.yaw, rotation.roll, 'YXZ'));
        oldOffset.copy(localPivot).multiply(rig.scale).applyQuaternion(rig.quaternion);
        rig.quaternion.multiply(delta);
        newOffset.copy(localPivot).multiply(rig.scale).applyQuaternion(rig.quaternion);
        rig.position.add(oldOffset).sub(newOffset);
        rig.updateWorldMatrix(true, true);
        legRoot.position.copy(legRoot.parent.worldToLocal(legWorldPos));
        legRoot.quaternion.copy(worldQ(legRoot.parent, parentQ).invert().multiply(legWorldQ));
        rig.updateWorldMatrix(true, true);
        legs.pants?.update?.(true); // Pants are parented to the rotated portrait, but their bones keep the solved foot pose.
        return true;
      } catch (error) { restore(); throw error; }
    }
    return { restore, apply, basePosition: rig => saved?.rig === rig ? saved.position : rig.position };
  }
  window.AttackEditorKickControls = Object.freeze({ normalize, mirror, bind, createPreview, setBaseYaw });
})();
