// Attack Editor kick authoring. Owns validation, mirrored endpoint data, controls,
// and reversible preview placement; the shipped procedural leg rig samples the motion.
(() => {
  'use strict';
  const AXES = ['pitch', 'yaw', 'roll']; // The six authored windup/strike inputs.
  const PHASES = ['windup', 'strike']; // The shared kick clock interpolates these endpoints.
  const limit = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const numeric = (v, fallback, lo, hi) => typeof v === 'number' && Number.isFinite(v) ? limit(v, lo, hi) : fallback;

  // Independent authored attacks. Each factory creates fresh pose objects so switching,
  // mirroring, resetting or exporting a kick cannot change any weapon template.
  const STANDALONE_KICKS = [
    { id: 'kick_front_snap', label: 'Front Snap Kick', durationS: .62, timing: [.32,.47,.56], side: 'right', style: 'forward', height: .68, reach: .88,
      windup: [-7,0,6], strike: [-13,0,10], hands: [[-.19,.04,.16],[-.17,.12,.19],[-.22,.06,.15]] },
    { id: 'kick_front_push', label: 'Front Push Kick', durationS: .94, timing: [.36,.55,.70], side: 'left', style: 'forward', height: .53, reach: .95,
      windup: [-10,0,-7], strike: [-24,0,-14], hands: [[-.20,.03,.15],[-.19,.10,.14],[-.26,-.01,.06]] },
    { id: 'kick_side_low', label: 'Low Side Kick', durationS: .82, timing: [.38,.53,.64], side: 'right', style: 'side', height: .35, reach: .92,
      windup: [-4,-38,10], strike: [-7,-83,20], hands: [[-.19,.04,.15],[-.17,.10,.16],[-.25,.02,.04]] },
    { id: 'kick_side_high', label: 'High Side Kick', durationS: 1.16, timing: [.40,.56,.68], side: 'left', style: 'side', height: .94, reach: .96,
      windup: [-6,48,-17], strike: [-10,90,-42], hands: [[-.20,.05,.16],[-.18,.13,.18],[-.27,-.02,.05]] },
  ]; // Editor action registry and reset/import source; no gameplay damage or bindings.
  function standaloneActions() {
    return STANDALONE_KICKS.map(({id,label}) => ({id,label,group:'Standalone kicks', standaloneKick:true, practical:true}));
  }
  function standaloneTemplate(id) {
    const data = STANDALONE_KICKS.find(entry => entry.id === id);
    if (!data) return null;
    const rotation = ([pitch,yaw,roll]) => ({pitch,yaw,roll});
    const guard = ([x,y,z]) => ({x:0,y:0,z:0,pitch:0,yaw:0,roll:0,bodyYaw:0,bodySink:0,
      secondaryGrip:{enabled:false},dualWield:{enabled:false},offhandIdle:{enabled:false},
      rightHand:{enabled:true,x,y,z,pitch:-20,yaw:0,roll:-15}}); // Both unarmed hands use the mirrored avatar-local guard.
    return {id:data.id,label:data.label,name:data.label,style:'thrust',sequence:'attack',durationS:data.durationS,
      windupFrac:data.timing[0],strikeFrac:data.timing[1],holdFrac:data.timing[2],
      neutral:guard(data.hands[0]),windup:guard(data.hands[1]),strike:guard(data.hands[2]),
      kick:{style:data.style,side:data.side,height:data.height,reach:data.reach,
        bodyRotationDeg:{windup:rotation(data.windup),strike:rotation(data.strike)}}};
  }

  function normalize(raw) {
    if (!raw || raw.style === 'off' || (raw.side !== 'left' && raw.side !== 'right')) return null;
    const out = { style: raw.style === 'side' ? 'side' : 'forward', side: raw.side,
      height: numeric(raw.height, .78, .2, 1), reach: numeric(raw.reach, .90, 0, .98) };
    for (const phase of PHASES) {
      const point = raw.footTargets?.[phase]; // Optional complete XYZ endpoint in leg-length units.
      if (point && Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z)) {
        (out.footTargets ||= {})[phase] = { x: limit(point.x,-1,1), y: limit(point.y,0,2), z: limit(point.z,-1,1) };
      }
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
    for (const phase of PHASES) if (out.footTargets?.[phase]) out.footTargets[phase].x *= -1;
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
        ? availability.standalone ? 'Standalone unarmed attack animation: export its own JSON; no weapon attack or gameplay stats are changed.' : availability.live ? 'Combo attack: changes are included in attack-values.json and its local override.' : 'Animation JSON draft only: this action does not yet consume kick metadata in gameplay.'
        : 'Kick poses are available for melee attack sequences.';
      if (!kick) return;
      side.value = kick.side; height.value = String(kick.height); reach.value = String(kick.reach);
      for (const phase of PHASES) {
        const status = byId('kickFootStatus-' + phase), reset = byId('kickFootReset-' + phase);
        const target = kick.footTargets?.[phase];
        if (status) status.textContent = target ? 'Custom ankle · ' + ['x','y','z'].map(axis => axis.toUpperCase()+' '+target[axis].toFixed(2)).join(' · ') : 'Automatic ankle';
        if (reset) reset.disabled = !target;
      }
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
    side.addEventListener('change', () => {
      const k = normalize(getKick());
      if (!k || k.side === side.value) return;
      k.side = side.value;
      for (const phase of PHASES) if (k.footTargets?.[phase]) k.footTargets[phase].x *= -1; // Reflect authored ankle offsets when switching kicking leg.
      commit(k, 'strike');
    });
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
    for (const phase of PHASES) {
      byId('kickFootReset-' + phase)?.addEventListener('click', () => {
        const k = normalize(getKick());
        if (!k?.footTargets?.[phase]) return;
        delete k.footTargets[phase];
        commit(k, phase); // Other phase and portrait angles are untouched.
      });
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
      legPosition: new THREE.Vector3(), legQuaternion: new THREE.Quaternion(),
      neck: null, neckQuaternion: new THREE.Quaternion() }; // Reused on every preview sample.
    const pivot = new THREE.Vector3(), localPivot = new THREE.Vector3(), oldOffset = new THREE.Vector3(), newOffset = new THREE.Vector3();
    const legWorldPos = new THREE.Vector3(), legWorldQ = new THREE.Quaternion(), parentQ = new THREE.Quaternion();
    const delta = new THREE.Quaternion(), euler = new THREE.Euler(0, 0, 0, 'YXZ');
    const headWorld = new THREE.Quaternion(), headParent = new THREE.Quaternion(); // Preserve the ordinary preview's head orientation through the kick.
    function restore() {
      if (!saved) return;
      const { rig, legRoot, legParent, position, quaternion, legPosition, legQuaternion, neck, neckQuaternion } = saved;
      saved = null;
      rig.position.copy(position); rig.quaternion.copy(quaternion);
      if (neck) neck.quaternion.copy(neckQuaternion);
      if (legRoot.parent === legParent) { legRoot.position.copy(legPosition); legRoot.quaternion.copy(legQuaternion); }
      rig.updateWorldMatrix(true, true);
    }
    function apply(rig, legs, neck = null, neckStrength = 1) {
      restore(); // Reapplying the same sample cannot compound the previous temporary transform.
      const rotation = legs?.getKickBodyRotation?.(), legRoot = legs?.group;
      const api = window.ProceduralLegAnimation, worldQ = api?.worldQuaternionWithoutScale;
      if (!rotation || !legRoot?.parent || !worldQ) return false;
      rig.updateWorldMatrix(true, true);
      snapshot.rig = rig; snapshot.legRoot = legRoot; snapshot.legParent = legRoot.parent;
      snapshot.position.copy(rig.position); snapshot.quaternion.copy(rig.quaternion);
      snapshot.legPosition.copy(legRoot.position); snapshot.legQuaternion.copy(legRoot.quaternion);
      snapshot.neck = neck?.parent && neckStrength > 0 && api.counterKickHeadRotation ? neck : null;
      if (snapshot.neck) {
        snapshot.neckQuaternion.copy(neck.quaternion);
        worldQ(neck, headWorld); // Capture the same camera-facing head already shown for ordinary attacks.
      }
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
        if (snapshot.neck) {
          api.counterKickHeadRotation(neck, headWorld, headParent, neckStrength);
          neck.updateWorldMatrix(true, true); // Head, hat and beard attachments see the compensated neck in the same draw.
        }
        legs.pants?.update?.(true); // Pants are parented to the rotated portrait, but their bones keep the solved foot pose.
        return true;
      } catch (error) { restore(); throw error; }
    }
    return { restore, apply, basePosition: rig => saved?.rig === rig ? saved.position : rig.position };
  }
  window.AttackEditorKickControls = Object.freeze({ normalize, mirror, bind, createPreview, setBaseYaw, standaloneActions, standaloneTemplate });
})();
