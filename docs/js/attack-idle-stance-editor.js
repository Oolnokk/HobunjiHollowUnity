(() => {
  'use strict';

  const CONFIG_URL = '../../config/combat/weapon-idle-stances.json?v=20261216heavyIdle1';
  const LOCAL_STORAGE_KEY = 'hobunji.weaponIdleStances.v1';
  const STANCE_ORDER = ['tool', 'hoeTool', 'torchHold', 'topHeavyTool', 'longHaftedTool', 'heavyWeapon', 'lightWeapon', 'dualWieldMain', 'dualWieldOffhand'];
  const STANCE_LABELS = Object.freeze({
    tool: 'Tool / Shovel-style',
    hoeTool: 'Hoe Tool (unused — Top-heavy Tool replaced it)',
    torchHold: 'Adventuring Torch — World Upright Hold', // Editable, separate idle stance.
    topHeavyTool: 'Top-heavy Tool (hoe / hatchet / fishing mace)',
    longHaftedTool: 'Long-hafted Tool (fishing spear / pick-shovel)',
    heavyWeapon: 'Heavy Weapon',
    lightWeapon: 'Light Weapon',
    dualWieldMain: 'Dual Wield — Main hand',
    dualWieldOffhand: 'Dual Wield — Offhand',
  });
  const FIELD_DEFS = Object.freeze([
    { key: 'x', label: 'Grip X (side)', min: -100, max: 100, step: 0.1, angle: false, translation: true },
    { key: 'y', label: 'Grip Y (height)', min: -100, max: 100, step: 0.1, angle: false, translation: true },
    { key: 'z', label: 'Grip Z (forward)', min: -100, max: 100, step: 0.1, angle: false, translation: true },
    { key: 'pitch', label: 'Tool X rotation°', min: -180, max: 180, step: 1, angle: true },
    { key: 'yaw', label: 'Tool Y rotation°', min: -180, max: 180, step: 1, angle: true },
    { key: 'roll', label: 'Tool Z rotation°', min: -180, max: 180, step: 1, angle: true },
    { key: 'bodyYaw', label: 'Character Y rotation°', min: -180, max: 180, step: 1, angle: true },
    { key: 'flailLengthScale', label: 'Flail connector length (1 = normal; flails only)', min: 0.1, max: 3, step: 0.01, angle: false }, // Saved per stance; ordinary weapons ignore it.
  ]);

  const FALLBACK_CONFIG = Object.freeze({
    version: 2,
    kind: 'hobunji_weapon_idle_stances',
    stances: Object.freeze({
      tool: Object.freeze({ x: 0, y: 0, z: 0, pitch: 10.31, yaw: 0, bodyYaw: 0, roll: 0 }),
      hoeTool: Object.freeze({ x: 0, y: 0, z: 0, pitch: 10.31, yaw: 0, bodyYaw: 0, roll: -95 }),
      torchHold: Object.freeze({"x":-0.056076000891290334,"y":0.08662068313648924,"z":0.20097787335814782,"pitch":-89.9999982924527,"yaw":-14.999999999999993,"roll":0,"bodyYaw":0,"flailLengthScale":1,"worldUpright":true,"scale":0.68,"bodySink":0,"headRelative":false,"shoulderAim":{"grip":true,"palmNormal":true},"secondaryGrip":{"enabled":false,"percent":50,"primaryPercent":50},"dualWield":{"enabled":false},"elbows":{"left":{"x":0,"y":-0.10531282069027048,"z":0.04110563392716065},"right":{"x":0.002670316618150828,"y":-0.06015679313571905,"z":0.03473534109483975}},"offhandIdle":{"enabled":false}}), // Same as committed torch idle pose.
      topHeavyTool: Object.freeze({"x":0.04092372096648504,"y":-0.11596849165861423,"z":-0.05650586669047616,"pitch":17,"yaw":-49,"roll":-96,"bodyYaw":-8,"flailLengthScale":1}),
      longHaftedTool: Object.freeze({"x":-0.00201901507619898,"y":-0.12,"z":-0.08,"pitch":17,"yaw":-49,"roll":-96,"bodyYaw":-8,"flailLengthScale":1}),
      heavyWeapon: Object.freeze({"x":-0.1160092339655024,"y":0.22071249523860237,"z":-0.02479959374124781,"pitch":-23,"yaw":104,"roll":89,"bodyYaw":-15,"scale":1,"headRelative":false,"shoulderRested":true,"shoulderLeadDeg":5,"shoulderPivotPercent":75,"flailLengthScale":1,"shoulderAim":{"grip":true,"palmNormal":true},"secondaryGrip":{"enabled":false,"percent":50,"primaryPercent":50},"dualWield":{"enabled":false}}),
      lightWeapon: Object.freeze({"x":-0.09,"y":-0.3274569678039015,"gripYPercent":-100,"z":-0.04,"pitch":37,"yaw":-68,"roll":-114,"bodyYaw":-40,"flailLengthScale":0.6}),
      dualWieldMain: Object.freeze({ x: -0.09, y: 0, z: -0.04, pitch: 37, yaw: -68, bodyYaw: -40, roll: -114, flailLengthScale: 0.6 }),
      dualWieldOffhand: Object.freeze({ x: 0.13, y: -0.04, z: 0.1, pitch: 37, yaw: 68, bodyYaw: -40, roll: 114 }),
    }),
  });

  const PREVIOUS_HEAVY_WEAPON_STANCE = Object.freeze({ x: -0.03, y: 0.27, z: 0.02, pitch: -23, yaw: 104, bodyYaw: -15, roll: 89 }); // Only the old untouched Heavy Neutral is obsolete.
  const PREVIOUS_TOP_HEAVY_TOOL_STANCE = Object.freeze({ x: -0.14, y: -0.07, z: -0.18, pitch: -22, yaw: -21, bodyYaw: -8, roll: -99 }); // Recognizes untouched pre-copy browser overrides.
  const PREVIOUS_TORCH_HOLD_STANCES = Object.freeze([0.16, 0].map(y => Object.freeze({ x: 0.13, y, z: 0.03, pitch: 10.31, yaw: 0, bodyYaw: 0, roll: 0 })).concat([Object.freeze({ x: -0.03, y: 0.08, z: 0.17, pitch: 10, yaw: 0, bodyYaw: 0, roll: 0 })])); // Both shipped torch defaults are obsolete; customized stances remain untouched.
  const PREVIOUS_LIGHT_WEAPON_STANCE = Object.freeze({ x: -0.09, y: -0.08, z: -0.04, pitch: 37, yaw: -68, bodyYaw: -40, roll: -114 });
  const clone = value => JSON.parse(JSON.stringify(value));
  const numberOr = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;

  function normalizePose(raw, fallback) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const out = {};
    for (const field of FIELD_DEFS) {
      const fallbackValue = field.key === 'flailLengthScale' ? (fallback[field.key] ?? 1) : fallback[field.key]; // Older saved stance JSONs inherit natural reach, except Light's new 0.6 default.
      const value = numberOr(source[field.key], fallbackValue);
      out[field.key] = field.key === 'flailLengthScale' ? Math.max(0.1, Math.min(3, value)) : value;
    }
    if(Number.isFinite(source.gripYPercent))out.gripYPercent=source.gripYPercent;
    else if(out.y===fallback.y && Number.isFinite(fallback.gripYPercent))out.gripYPercent=fallback.gripYPercent;
    if (typeof source.worldUpright === 'boolean' || typeof fallback.worldUpright === 'boolean')
      out.worldUpright = typeof source.worldUpright === 'boolean' ? source.worldUpright : fallback.worldUpright; // Preserve authored world-space rotation in saved JSON.
    for (const key of ['scale', 'bodySink']) {
      if (source[key] != null || fallback[key] != null) out[key] = key === 'scale' ? Math.max(0.1, numberOr(source[key], fallback[key] ?? 1)) : numberOr(source[key], fallback[key] ?? 0); // Preserve authored Neutral size/sink through Local Override and export.
    }
    if (source.headRelative != null || fallback.headRelative != null) out.headRelative = source.headRelative === true;
    if (source.shoulderRested != null || fallback.shoulderRested != null) {
      out.shoulderRested = (source.shoulderRested ?? fallback.shoulderRested) === true;
      out.shoulderLeadDeg = window.SharedAttackPose?.shoulderLeadDeg?.(source.shoulderLeadDeg ?? fallback.shoulderLeadDeg) ?? 5;
      out.shoulderPivotPercent = window.SharedAttackPose?.shoulderPivotPercent?.(source.shoulderPivotPercent ?? fallback.shoulderPivotPercent) ?? 75;
    }
    for (const key of ['shoulderAim', 'secondaryGrip', 'dualWield', 'offhandIdle', 'elbows']) {
      const value = source[key] ?? fallback[key]; // Existing attack-pose metadata is not represented by the seven stance sliders.
      if (value && typeof value === 'object') out[key] = clone(value);
    }
    return out;
  }

  function normalizeConfig(raw, fallback = FALLBACK_CONFIG) {
    const out = { version: 2, kind: 'hobunji_weapon_idle_stances', stances: {} };
    for (const key of STANCE_ORDER) {
      out.stances[key] = normalizePose(raw?.stances?.[key], fallback.stances[key]);
    }
    const incomingLight = raw?.stances?.lightWeapon;
    const wasPreviousDefault = incomingLight && FIELD_DEFS.filter(field => field.key !== 'flailLengthScale').every(field =>
      Math.abs(numberOr(incomingLight[field.key]) - PREVIOUS_LIGHT_WEAPON_STANCE[field.key]) < 1e-9
    );
    if (wasPreviousDefault) out.stances.lightWeapon.y = fallback.stances.lightWeapon.y;
    const oldTorch = raw?.stances?.torchHold; // Preserve custom heights, but migrate an untouched old browser override.
    if (oldTorch && PREVIOUS_TORCH_HOLD_STANCES.some(old => ['x', 'y', 'z', 'pitch', 'yaw', 'bodyYaw', 'roll'].every(key =>
      Math.abs(numberOr(oldTorch[key]) - old[key]) < 1e-9))) out.stances.torchHold = clone(fallback.stances.torchHold); // The new complete Neutral replaces only an untouched old default.
    const oldHeavy = raw?.stances?.heavyWeapon; // Preserve user-custom Heavy poses while migrating the previous built-in default.
    if (oldHeavy && ['x','y','z','pitch','yaw','roll','bodyYaw'].every(key =>
      Math.abs(numberOr(oldHeavy[key]) - PREVIOUS_HEAVY_WEAPON_STANCE[key]) < 1e-9)) {
      out.stances.heavyWeapon = clone(fallback.stances.heavyWeapon);
    }
    const incomingTopHeavy = raw?.stances?.topHeavyTool; // An older browser's unedited Top-heavy saved pose should inherit the new Pick-Shovel copy.
    if (incomingTopHeavy && FIELD_DEFS.filter(field => field.key !== 'flailLengthScale').every(field =>
      Math.abs(numberOr(incomingTopHeavy[field.key]) - PREVIOUS_TOP_HEAVY_TOOL_STANCE[field.key]) < 1e-9)) {
      out.stances.topHeavyTool = { ...fallback.stances.topHeavyTool }; // Preserve any user-customized pose instead of overwriting it.
    }
    out.stances.dualWieldOffhand.bodyYaw = out.stances.dualWieldMain.bodyYaw; // Body yaw is shared; only the offhand weapon transform is independently authored.
    return out;
  }

  function whenReady(callback) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', callback, { once: true });
    else callback();
  }

  whenReady(() => {
    const sidebar = document.getElementById('sidebar');
    if (!sidebar || document.getElementById('idleStanceCard')) return;

    let fileConfig = clone(FALLBACK_CONFIG);
    let workingConfig = clone(FALLBACK_CONFIG);
    let selectedKey = 'lightWeapon';
    let editingNeutral = false;
    let savedLocalOverride = null; // Kept so a later committed-config retry cannot overwrite the local user's chosen poses.
    let lastAutoAppliedConfig = JSON.stringify(workingConfig); // Tracks only automatic loads; user edits remain untouched after delayed fetches.
    let configRequest = null; // Coalesces concurrent editor config retries.
    let configRetryTimer = null; // Retries a temporary failure without asking the user to reload the editor.
    let configFailures = 0; // Backoff grows to a 30-second ceiling during network outages.
    const dualPairPreviewActive = () => window.HobunjiHandToolGrips?.getEditorIdlePreview?.() === true;
    let lastNeutralSignature = '';

    const card = document.createElement('div');
    card.id = 'idleStanceCard';
    card.className = 'card section';
    card.style.cssText = '--sec:#22d3ee;--secBg:rgba(34,211,238,.10)';
    card.innerHTML = `
      <div class="sectionTitle"><b>Idle stances</b></div>
      <div class="row" id="weaponStanceQuickButtons">
        <button type="button" class="secondary" data-idle-stance="lightWeapon">Light</button>
        <button type="button" class="secondary" data-idle-stance="heavyWeapon">Heavy</button>
      </div>
      <div class="field" style="margin-top:7px"><label>Stance preset</label><select id="idleStanceSelect"></select></div>
      <div class="row stanceActions" style="margin-bottom:7px">
        <button id="idleEditNeutralBtn" class="good">Edit Selected in Neutral</button>
        <button id="idlePreviewBtn" class="secondary">Preview Once</button>
      </div>
      <div class="help" id="idleGripPercentStatus" role="status" style="margin-bottom:6px">Waiting for grip geometry.</div>
      <div id="idleStanceFields"></div>
      <div class="row" style="margin-top:6px">
        <button id="idleCaptureBtn" class="secondary">Capture Neutral</button>
        <button id="idleResetBtn" class="secondary">Reset Selected</button>
      </div>
      <details class="advancedDetails"><summary>Dual wield pair</summary>
      <div class="row" style="margin-top:6px">
        <button id="idleMirrorDualOffhandBtn" class="secondary">Mirror Main → Offhand</button>
        <button id="idlePreviewDualPairBtn" class="secondary">Preview Dual Wield Pair</button>
      </div>
      <div class="row" style="margin-top:6px">
        <button id="idleStopDualPairBtn" class="secondary">Stop Pair Preview</button>
      </div>
      </details>
      <details class="advancedDetails" id="idleStanceFileDetails"><summary>Stance files & overrides</summary>
      <div class="row">
        <button id="idleDownloadBtn" class="secondary">⭳ Download idle-stances.json</button>
        <button id="idleCopyBtn" class="secondary">Copy JSON</button>
      </div>
      <div class="row" style="margin-top:6px">
        <button id="idleSaveOverrideBtn" class="secondary">💾 Save as Local Override</button>
        <button id="idleClearOverrideBtn" class="secondary">🗑 Clear Local Override</button>
        <button id="idleReloadConfigBtn" class="secondary">↻ Retry Committed Config</button>
      </div>
      </details>
      <div class="help" id="idleStanceStatus" style="margin-top:7px"></div>
      <details class="advancedDetails"><summary>Stance editing help</summary><div class="help" style="margin-top:7px">Use <b>Edit Selected in Neutral</b> to route the existing Neutral sliders and 3D gizmo into any idle preset, including <b>Dual Wield — Offhand</b>. <b>Mirror Main → Offhand</b> performs the same stance mirror as the editor's <b>Mirror Animation</b> operation—X/Yaw/Roll mirror, Y/Z/Pitch stay—but intentionally leaves Body Yaw unchanged and assigns the result to the other hand. The runtime also mirrors the hand-side anchor and grip direction. Afterward the offhand x/y/z and pitch/yaw/roll remain fully custom and saved explicitly. <b>Preview Dual Wield Pair</b> shows both saved poses together.</div></details>
    `;

    const poseCard = document.getElementById('editorPoseCard');
    if (poseCard) poseCard.insertAdjacentElement('afterend',card);
    else sidebar.appendChild(card);

    const $ = id => document.getElementById(id);
    const select = $('idleStanceSelect');
    const fieldsHost = $('idleStanceFields');
    const status = $('idleStanceStatus');
    const torchSpritePicker = document.getElementById('toolSpriteSelect'); // Shared sprite selection determines quick torch idle control visibility.
    const torchQuick = document.createElement('div'); // Same stance data as the full editor; no independent torch offset is stored.
    torchQuick.id = 'torchIdleQuickControls';
    torchQuick.className = 'field';
    torchQuick.innerHTML = `
      <label for="torchIdleYDirect">Torch idle grip Y (%)</label>
      <div class="fieldRow">
        <input id="torchIdleYDirect" type="range" min="-100" max="100" step="0.1" value="0">
        <span id="torchIdleYDirectVal" class="val">0.00</span>
        <button id="torchIdleEditPoseBtn" type="button" class="secondary">Edit full idle pose</button>
      </div>
      <div class="help">Uses the shared torch idle stance. Save as Local Override below to use it in the game, or download the stance JSON.</div>`;
    torchSpritePicker?.parentElement?.insertAdjacentElement('afterend', torchQuick);
    const torchQuickInput = torchQuick.querySelector('#torchIdleYDirect'); // Height slider writes workingConfig.stances.torchHold.y.
    const torchQuickValue = torchQuick.querySelector('#torchIdleYDirectVal'); // Mirrors the exported value without rounding it in storage.
    function gripCalibration(key) {
      return window.HobunjiAttackEditorPoseState?.stanceGripCalibration?.(key) || null;
    }
    function gripPercent(pose,key,calibration=gripCalibration(key)) {
      return calibration && window.HobunjiSpeciesPoseScale?.clampAuthoredGripPose?.(pose,calibration)?.percent;
    }
    function gripChannelEdit(pose,key,channel,value,calibration=gripCalibration(key)) {
      return calibration && window.HobunjiSpeciesPoseScale?.editGripPercentChannel?.(pose,calibration,channel,value);
    }
    function setPercentReadout(input,readout,value) {
      input.disabled = !Number.isFinite(value); // Never present raw distances as valid grip percentages while loading.
      if (input.disabled) { readout.textContent='—'; return; }
      input.min=-100;input.max=100;
      input.value=String(value);readout.textContent=value.toFixed(1)+'%';
    }
    function syncTorchQuickHeight() {
      const percent=gripPercent(workingConfig.stances.torchHold,'torchHold');
      setPercentReadout(torchQuickInput,torchQuickValue,percent?.y);
      torchQuick.hidden = torchSpritePicker?.value !== 'torch';
    }
    select.innerHTML = STANCE_ORDER.map(key => `<option value="${key}">${STANCE_LABELS[key]}</option>`).join('');
    select.value = selectedKey;

    fieldsHost.innerHTML = FIELD_DEFS.map(field => `
      <div class="field">
        <label>${field.label}</label>
        <div class="fieldRow">
          <input type="range" id="idle_${field.key}" min="${field.min}" max="${field.max}" step="${field.step}">
          <span class="val" id="idle_${field.key}_val"></span>
        </div>
      </div>`).join('');

    fieldsHost.insertAdjacentHTML('beforeend', '<label class="fieldRow"><input id="idle_worldUpright" type="checkbox" style="width:auto">World-up rotation (held sprite points vertically)</label>');
    fieldsHost.insertAdjacentHTML('beforeend', '<label class="fieldRow" id="idle_shoulderRestedRow"><input id="idle_shoulderRested" type="checkbox" style="width:auto">Shoulder rested (head-plane limit)</label>');
    const shoulderCheckbox = $('idle_shoulderRested'); // Heavy stance metadata, not an animation channel.
    const uprightCheckbox = $('idle_worldUpright'); // Authorable world-space pose mode, persisted by normalizePose.

    function setStatus(message) {
      status.textContent = message;
    }

    function currentPose() {
      return workingConfig.stances[selectedKey];
    }

    function setDualPairPreview(active) {
      window.HobunjiDualWieldWeaponVisuals?.setEditorIdlePreview?.(active);
      window.HobunjiDualWieldWeaponVisuals?.syncNow?.();
      window.ProceduralHandFrameDriver?.syncNow?.();
      return dualPairPreviewActive();
    }

    function mirrorDualWieldMainToOffhand() {
      const main = workingConfig.stances.dualWieldMain;
      if (!main) return false;
      workingConfig.stances.dualWieldOffhand = normalizePose({
        ...main,
        x: -(Number(main.x) || 0),
        yaw: -(Number(main.yaw) || 0),
        roll: -(Number(main.roll) || 0),
        bodyYaw: Number(main.bodyYaw) || 0, // Deliberately NOT mirrored: both weapons share the normal body yaw.
      }, FALLBACK_CONFIG.stances.dualWieldOffhand);
      selectedKey = 'dualWieldOffhand';
      select.value = selectedKey;
      syncFieldsFromPose();
      updateEditButton();
      previewDualWieldMain();
      setStatus('Mirrored Dual Wield Main into Offhand using Mirror Animation rules, with Body Yaw preserved. Offhand transforms are now independently editable.');
      return true;
    }

    function previewDualWieldMain() {
      const main = workingConfig.stances.dualWieldMain;
      if (!main) return false;
      stopEditingNeutral(); // Pair preview must not capture the main pose into a selected offhand preset.
      const shown = writeNeutralPose(main);
      if (shown) {
        setDualPairPreview(true);
        setStatus('Previewing the authored Dual Wield main + offhand idle pair.');
      }
      return shown;
    }

    function syncFieldsFromPose() {
      const pose = currentPose();
      if (selectedKey === 'dualWieldOffhand') pose.bodyYaw = workingConfig.stances.dualWieldMain.bodyYaw;
      uprightCheckbox.checked = pose.worldUpright === true;
      $('idle_shoulderRestedRow').style.display = selectedKey === 'heavyWeapon' ? '' : 'none';
      shoulderCheckbox.checked = pose.shoulderRested === true;
      const calibration=gripCalibration(selectedKey), percent=gripPercent(pose,selectedKey,calibration);
      for (const field of FIELD_DEFS) {
        const input = $(`idle_${field.key}`), readout=$(`idle_${field.key}_val`);
        if(field.translation){setPercentReadout(input,readout,percent?.[field.key]);continue;}
        const value = numberOr(pose[field.key],field.key==='flailLengthScale'?1:0);
        input.value = value;
        input.disabled = selectedKey === 'dualWieldOffhand' && field.key === 'bodyYaw';
        readout.textContent = field.angle ? `${value.toFixed(0)}°` : value.toFixed(2);
      }
      $('idleGripPercentStatus').textContent=percent?'Grip XYZ · 0% at shoulder midpoint, ±100% = one reach radius.':'Waiting for preview grip/rig; XYZ controls are temporarily disabled.';
      syncTorchQuickHeight();
    }

    function focusNeutralEditorPose() {
      const neutralTab = document.getElementById('poseTabNeutral'); // Current editor has one pose panel; selecting Neutral materializes pose_* controls.
      if (neutralTab && !neutralTab.classList.contains('active')) neutralTab.click();
    }

    function neutralControl(fieldKey) {
      return document.getElementById(`pose_${fieldKey}`);
    }

    function neutralControlsReady() {
      focusNeutralEditorPose();
      return FIELD_DEFS.every(field => neutralControl(field.key));
    }

    function readNeutralPose() {
      const authored = window.HobunjiAttackEditorPoseState?.getPose?.('neutral');
      if (!authored || !['x','y','z','pitch','yaw','roll','bodyYaw'].every(key=>Number.isFinite(authored[key]))) return null;
      const pose = {}; // Read the actual authored channels; polling must never select another phase or change playback.
      for (const field of FIELD_DEFS) pose[field.key] = numberOr(authored[field.key],field.key==='flailLengthScale'?1:0);
      if(Number.isFinite(authored.gripYPercent))pose.gripYPercent=authored.gripYPercent;
      return pose;
    }

    function writeNeutralPose(pose) {
      const heavyPreview = pose === workingConfig.stances.heavyWeapon; // The actual Heavy stance owns the shoulder-rest solver.
      if (heavyPreview) window.HobunjiAttackEditorToolContext?.activateHeavyIdlePreview?.();
      focusNeutralEditorPose();
      if (!neutralControlsReady()) {
        setStatus('Neutral pose controls are not ready yet.');
        return false;
      }
      const bridge = window.HobunjiAttackEditorPoseState;
      const channels = Object.fromEntries(FIELD_DEFS.map(field => [field.key,numberOr(pose[field.key],field.key==='flailLengthScale'?1:0)]));
      channels.gripYPercent=pose.gripYPercent;
      if (!bridge?.writeLegacyPoseChannels?.('neutral',channels)) {
        setStatus('Waiting for the core pose editor to initialize.');
        return false; // Never feed raw XYZ distances into percentage sliders.
      }
      if (heavyPreview) {
        window.HobunjiAttackEditorToolContext?.setShoulderRested?.(pose.shoulderRested === true);
        window.HobunjiAttackEditorToolContext?.setShoulderLead?.(pose.shoulderLeadDeg);
        window.HobunjiAttackEditorToolContext?.setShoulderPivot?.(pose.shoulderPivotPercent);
      }
      lastNeutralSignature = JSON.stringify(readNeutralPose());
      syncFieldsFromPose();
      return true;
    }

    // The saved stance belongs to the hidden source weapon, which sits a little off the visible offhand copy, so turning only
    // the rotation would swing the copy around that point. Re-aim X/Y/Z so the copy turns in place; both rotation frames use
    // the editor's YXZ order (yaw, pitch, roll).
    let pivotOffsetCache = null;
    function pivotCompensated(prev, next) {
      const ctx = window.HobunjiAttackEditorToolContext;
      if (!(editingNeutral && selectedKey === 'dualWieldOffhand') || !ctx?.offhandPivotPoseOffset || !ctx.THREE) return next;
      const rotated = ['pitch', 'yaw', 'roll'].some(key => Math.abs(numberOr(next[key]) - numberOr(prev[key])) > 1e-9);
      const moved = ['x', 'y', 'z'].some(key => Math.abs(numberOr(next[key]) - numberOr(prev[key])) > 0.0075); // Neutral's 0.01-step sliders hand back rounded X/Y/Z; that rounding is not a position edit.
      if (!rotated || moved) return next; // Position edits (e.g. a gizmo drag, which already pivots on the copy) are left as authored.
      if (!pivotOffsetCache || pivotOffsetCache.key !== ctx.toolKey) { // Constant for a given weapon sprite, so measure it once rather than mid-update.
        const measured = ctx.offhandPivotPoseOffset();
        pivotOffsetCache = measured ? { key: ctx.toolKey, ...measured } : null;
      }
      const offset = pivotOffsetCache;
      if (!offset) return next;
      const T = ctx.THREE;
      const quat = pose => new T.Quaternion().setFromEuler(new T.Euler(
        numberOr(pose.pitch) * Math.PI / 180, numberOr(pose.yaw) * Math.PI / 180, numberOr(pose.roll) * Math.PI / 180, 'YXZ'));
      const before = new T.Vector3(offset.x, offset.y, offset.z).applyQuaternion(quat(prev));
      const after = new T.Vector3(offset.x, offset.y, offset.z).applyQuaternion(quat(next));
      return { ...next, x: numberOr(next.x) + before.x - after.x, y: numberOr(next.y) + before.y - after.y, z: numberOr(next.z) + before.z - after.z };
    }

    function captureNeutralPose({ quiet = false } = {}) {
      if(!quiet)focusNeutralEditorPose(); // Explicit Capture may select Neutral; passive synchronization never does.
      let pose = readNeutralPose();
      if (!pose) return false;
      // The core grip editor already compensates rotation; avoid applying the
      // legacy offhand copy-pivot correction a second time.
      if (!gripCalibration(selectedKey)) {
        const compensated = pivotCompensated(currentPose(), pose);
        if (compensated !== pose) { pose = compensated; writeNeutralPose(pose); }
      }
      workingConfig.stances[selectedKey] = normalizePose(pose, currentPose());
      syncFieldsFromPose();
      lastNeutralSignature = JSON.stringify(pose);
      if (!quiet) setStatus(`Captured Neutral as ${STANCE_LABELS[selectedKey]}.`);
      return true;
    }

    function updateEditButton() {
      const button = $('idleEditNeutralBtn');
      button.classList.toggle('active', editingNeutral);
      button.textContent = editingNeutral
        ? `✓ Editing ${STANCE_LABELS[selectedKey]} in Neutral`
        : 'Edit Selected in Neutral';
    }

    function dualToolActive() {
      return window.HobunjiHandToolGrips?.isDualWieldWeapon?.(window.HobunjiAttackEditorToolContext?.toolKey || '') === true;
    }

    // Decides what the Neutral gizmo drags. Offhand: the visible offhand weapon itself (anchor on its side, main copy
    // placed from its saved stance), not the hidden main-hand parent the attack copies follow. Everything else: one weapon.
    function applyEditPreviewMode() {
      pivotOffsetCache = null;
      const offhand = editingNeutral && selectedKey === 'dualWieldOffhand';
      const pair = offhand && dualToolActive();
      window.HobunjiDualWieldWeaponVisuals?.setEditorOffhandAuthoring?.(pair);
      if (pair) setDualPairPreview(true);
      else window.HobunjiHandToolGrips?.setEditorSingleHandPreview?.(editingNeutral);
      window.HobunjiDualWieldWeaponVisuals?.syncNow?.();
      window.ProceduralHandFrameDriver?.syncNow?.();
      window.HobunjiAttackEditorToolContext?.setOffhandAuthoringBase?.(offhand); // Last: it re-targets the gizmo, which needs the offhand copy to exist already.
      syncFieldsFromPose();
    }

    function stopEditingNeutral(message = '') {
      const wasEditing = editingNeutral;
      editingNeutral = false;
      if (wasEditing) applyEditPreviewMode();
      updateEditButton();
      if (message) setStatus(message);
    }

    function exportPayload() {
      return normalizeConfig(workingConfig, fileConfig);
    }

    function jsonText() {
      return JSON.stringify(exportPayload(), null, 2) + '\n';
    }

    function downloadJson() {
      const blob = new Blob([jsonText()], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'weapon-idle-stances.json';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      setStatus('Downloaded weapon-idle-stances.json.');
    }

    async function copyJson() {
      try {
        await navigator.clipboard.writeText(jsonText());
        setStatus('Copied idle stance JSON.');
      } catch (error) {
        setStatus(`Copy failed: ${error?.message || error}`);
      }
    }

    function saveLocalOverride() {
      try {
        savedLocalOverride = exportPayload();
        localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(savedLocalOverride));
        lastAutoAppliedConfig = JSON.stringify(workingConfig);
        setStatus('Saved Local Override. Reload the game on this origin to use it.');
      } catch (error) {
        setStatus(`Local Override save failed: ${error?.message || error}`);
      }
    }

    function clearLocalOverride() {
      try { localStorage.removeItem(LOCAL_STORAGE_KEY); } catch (_) {}
      savedLocalOverride = null;
      workingConfig = clone(fileConfig);
      lastAutoAppliedConfig = JSON.stringify(workingConfig);
      syncFieldsFromPose();
      if (editingNeutral) writeNeutralPose(currentPose());
      setStatus('Cleared Local Override and restored committed idle stances.');
    }

    for (const field of FIELD_DEFS) {
      const input = $(`idle_${field.key}`);
      input.addEventListener('input', () => {
        const value = numberOr(input.value);
        if (selectedKey === 'dualWieldOffhand' && field.key === 'bodyYaw') return;
        const previous = { ...currentPose() };
        const calibration=(field.translation||['pitch','yaw','roll'].includes(field.key))?gripCalibration(selectedKey):null;
        if(calibration) {
          const edited=gripChannelEdit(previous,selectedKey,field.key,value,calibration);
          if(!edited){syncFieldsFromPose();return;}
          Object.assign(currentPose(),edited);
        } else {
          if(field.translation){syncFieldsFromPose();return;}
          currentPose()[field.key] = value;
          const compensated = pivotCompensated(previous, currentPose());
          if(compensated!==currentPose())Object.assign(currentPose(),compensated);
        }
        if (selectedKey === 'dualWieldMain' && field.key === 'bodyYaw') workingConfig.stances.dualWieldOffhand.bodyYaw = value;
        syncFieldsFromPose();
        if (editingNeutral) writeNeutralPose(currentPose());
        if (selectedKey === 'dualWieldMain' || selectedKey === 'dualWieldOffhand') window.HobunjiDualWieldWeaponVisuals?.syncNow?.();
      });
    }

    torchQuickInput.addEventListener('input', () => {
      const value=numberOr(torchQuickInput.value);
      const edited=gripChannelEdit(workingConfig.stances.torchHold,'torchHold','y',value);
      if(!edited){syncTorchQuickHeight();return;}
      Object.assign(workingConfig.stances.torchHold,edited); // Change the same saved stance as the full editor.
      syncTorchQuickHeight();
      if (selectedKey === 'torchHold') {
        syncFieldsFromPose();
        if (editingNeutral) writeNeutralPose(currentPose());
      }
      if (!editingNeutral || selectedKey === 'torchHold')
        window.HobunjiAttackEditorToolContext?.previewTorchIdlePose?.(workingConfig.stances.torchHold); // All idle phases update together; the swing action is never touched.
      setStatus(`Torch idle grip Y = ${value.toFixed(1)}%. Save a Local Override or export the JSON to keep it.`);
    });
    torchQuick.querySelector('#torchIdleEditPoseBtn').addEventListener('click', () => {
      const actionSelect = document.getElementById('actionSelect'); // The visible still-action must own these edits, not a previously selected melee attack.
      if (actionSelect && Array.from(actionSelect.options).some(option => option.value === 'torch_idle')
          && actionSelect.value !== 'torch_idle') {
        actionSelect.value = 'torch_idle';
        actionSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
      select.value = 'torchHold';
      select.dispatchEvent(new Event('change', { bubbles: true })); // Reuse the full neutral gizmo and undo-aware stance editor.
      if (!editingNeutral) $('idleEditNeutralBtn').click();
      else writeNeutralPose(currentPose());
      window.HobunjiAttackEditorToolContext?.previewTorchIdlePose?.(currentPose()); // Restore locally edited height after loading the still-action template.
      card.scrollIntoView?.({ block: 'start', behavior: 'smooth' }); // Direct navigation for touch/mobile users.
    });
    torchSpritePicker?.addEventListener('change', syncFieldsFromPose);
    for(const id of ['avatarSpecies','avatarGender','handGripContextSelect']) document.getElementById(id)?.addEventListener('change',syncFieldsFromPose);
    window.addEventListener('hobunji-attack-editor-tool-context-ready',syncFieldsFromPose);
    window.HobunjiHandToolGrips?.subscribe?.(syncFieldsFromPose);
    document.getElementById('actionSelect')?.addEventListener('change', () => setTimeout(syncTorchQuickHeight, 0));

    shoulderCheckbox.addEventListener('change', () => {
      if (selectedKey !== 'heavyWeapon') return;
      workingConfig.stances.heavyWeapon.shoulderRested = shoulderCheckbox.checked;
      const ctx = window.HobunjiAttackEditorToolContext;
      if (ctx?.setShoulderRested?.(shoulderCheckbox.checked) === false) writeNeutralPose(currentPose());
      setStatus('Shoulder-rested Heavy Neutral ' + (shoulderCheckbox.checked ? 'enabled.' : 'disabled.'));
    });
    uprightCheckbox.addEventListener('change', () => {
      currentPose().worldUpright = uprightCheckbox.checked; // Same JSON field the runtime uses to orient the torch vertically.
      setStatus('World-up rotation ' + (uprightCheckbox.checked ? 'enabled' : 'disabled') + ' for ' + STANCE_LABELS[selectedKey] + '.');
    });

    select.addEventListener('change', () => {
      selectedKey = select.value;
      syncFieldsFromPose();
      window.HobunjiDualWieldWeaponVisuals?.syncNow?.();
      updateEditButton();
      if (editingNeutral) { writeNeutralPose(currentPose()); applyEditPreviewMode(); }
      setStatus(`${STANCE_LABELS[selectedKey]} selected.`);
    });

    $('idleEditNeutralBtn').addEventListener('click', () => {
      if (dualPairPreviewActive()) setDualPairPreview(false); // Any earlier pair preview is rebuilt below for the mode actually being edited.
      editingNeutral = !editingNeutral;
      updateEditButton();
      if (editingNeutral) {
        if (writeNeutralPose(currentPose())) {
          applyEditPreviewMode();
          setStatus(selectedKey === 'dualWieldOffhand' && dualToolActive()
            ? 'Neutral sliders + gizmo now move the offhand weapon itself; the main-hand copy stays at its saved stance.'
            : `Neutral sliders + gizmo now edit ${STANCE_LABELS[selectedKey]}.`);
        } else stopEditingNeutral();
      } else {
        applyEditPreviewMode();
        setStatus('Stopped routing Neutral edits into idle stances.');
      }
    });

    // Every stance owns Neutral only while its explicit edit mode is active.
    // Leave before the core loads another action, otherwise the passive capture
    // could copy that unrelated attack's Neutral into the selected saved stance.
    const leaveStanceAuthoring = () => {
      if (editingNeutral) stopEditingNeutral('Stopped idle stance editing: moved on to attack authoring.');
    };
    document.getElementById('actionSelect')?.addEventListener('change',leaveStanceAuthoring,true);
    document.querySelectorAll('[data-edit-phase]').forEach(button => {
      button.addEventListener('click', () => { if (button.dataset.editPhase !== 'neutral') leaveStanceAuthoring(); },true);
    });
    document.getElementById('loadFile')?.addEventListener('change',leaveStanceAuthoring,true);
    document.getElementById('playPauseBtn')?.addEventListener('click',leaveStanceAuthoring,true);
    document.getElementById('scrub')?.addEventListener('input',leaveStanceAuthoring,true);

    $('idleMirrorDualOffhandBtn').addEventListener('click', mirrorDualWieldMainToOffhand);

    $('idlePreviewBtn').addEventListener('click', () => {
      if (writeNeutralPose(currentPose())) setStatus(`Previewing ${STANCE_LABELS[selectedKey]} in Neutral.`);
    });
    $('idleCaptureBtn').addEventListener('click', () => captureNeutralPose());
    $('idlePreviewDualPairBtn').addEventListener('click', previewDualWieldMain);
    $('idleStopDualPairBtn').addEventListener('click', () => {
      setDualPairPreview(false);
      setStatus('Stopped Dual Wield pair preview.');
    });
    $('idleResetBtn').addEventListener('click', () => {
      workingConfig.stances[selectedKey] = clone(fileConfig.stances[selectedKey] || FALLBACK_CONFIG.stances[selectedKey]);
      syncFieldsFromPose();
      if (editingNeutral) writeNeutralPose(currentPose());
      setStatus(`Reset ${STANCE_LABELS[selectedKey]} to the committed value.`);
    });
    $('idleDownloadBtn').addEventListener('click', downloadJson);
    $('idleCopyBtn').addEventListener('click', copyJson);
    $('idleSaveOverrideBtn').addEventListener('click', saveLocalOverride);
    $('idleClearOverrideBtn').addEventListener('click', clearLocalOverride);

    function pollNeutralGizmoEdits() {
      if (editingNeutral && $('poseTabNeutral')?.classList.contains('active')) {
        const pose = readNeutralPose();
        const signature = pose ? JSON.stringify(pose) : '';
        if (signature && signature !== lastNeutralSignature) captureNeutralPose({ quiet: true });
      }
      requestAnimationFrame(pollNeutralGizmoEdits);
    }
    requestAnimationFrame(pollNeutralGizmoEdits);

    // Apply the locally-authored stance immediately: remote JSON may be slow or unavailable.
    try {
      const localRaw = localStorage.getItem(LOCAL_STORAGE_KEY); // Cached override for this browser origin, separate from the committed JSON.
      if (localRaw) {
        savedLocalOverride = JSON.parse(localRaw);
        if (savedLocalOverride?.kind !== 'hobunji_weapon_idle_stances' || !savedLocalOverride.stances) throw new Error('schema mismatch');
        workingConfig = normalizeConfig(savedLocalOverride, fileConfig);
        setStatus('Loaded Local Override; checking committed stance config.');
      }
    } catch (error) {
      savedLocalOverride = null;
      setStatus(`Ignored invalid Local Override: ${error?.message || error}`);
    }
    lastAutoAppliedConfig = JSON.stringify(workingConfig);

    function refreshCommittedConfig() {
      if (configRequest) return configRequest;
      if (configRetryTimer !== null) {
        clearTimeout(configRetryTimer);
        configRetryTimer = null;
      }
      configRequest = (async () => {
        const controller = typeof AbortController === 'function' ? new AbortController() : null; // Stops a hung editor fetch from locking fallback stances forever.
        const deadline = controller ? setTimeout(() => controller.abort(), 10000) : null; // Ten-second cap per request before backing off.
        try {
          const response = await fetch(CONFIG_URL, { cache: 'no-store', ...(controller ? { signal: controller.signal } : {}) });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const parsed = await response.json();
          const complete = parsed?.kind === 'hobunji_weapon_idle_stances'
            && parsed.stances && STANCE_ORDER.every(key => FIELD_DEFS.filter(field => field.key !== 'flailLengthScale').every(field =>
              typeof parsed.stances[key]?.[field.key] === 'number' && Number.isFinite(parsed.stances[key][field.key]))
              && (parsed.stances[key]?.flailLengthScale == null || Number.isFinite(parsed.stances[key].flailLengthScale))); // Connector reach is optional for existing non-flail/older stance records. // Missing committed poses must retry, not silently fall back for this session.
          if (!complete) throw new Error('incomplete stance config');
          fileConfig = normalizeConfig(parsed, FALLBACK_CONFIG);
          if (JSON.stringify(workingConfig) === lastAutoAppliedConfig) {
            workingConfig = savedLocalOverride ? normalizeConfig(savedLocalOverride, fileConfig) : clone(fileConfig);
            lastAutoAppliedConfig = JSON.stringify(workingConfig);
            syncFieldsFromPose();
            if (editingNeutral) writeNeutralPose(currentPose());
          }
          configFailures = 0;
          setStatus(savedLocalOverride
            ? 'Loaded committed stance config; Local Override retained.'
            : 'Loaded committed stance config (existing unsaved edits preserved).');
          return true;
        } catch (error) {
          configFailures += 1;
          const retryMs = Math.min(30000, 1000 * (2 ** Math.min(configFailures - 1, 5))); // A persistent outage no longer locks the editor for a full session.
          setStatus(`Using local/built-in stance defaults (${error?.message || error}); retrying in ${Math.round(retryMs / 1000)}s.`);
          configRetryTimer = setTimeout(() => {
            configRetryTimer = null;
            void refreshCommittedConfig();
          }, retryMs);
          return false;
        } finally {
          if (deadline !== null) clearTimeout(deadline);
        }
      })().finally(() => { configRequest = null; });
      return configRequest;
    }

    $('idleReloadConfigBtn').addEventListener('click', () => { void refreshCommittedConfig(); });

    syncFieldsFromPose();
    updateEditButton();

    window.AttackIdleStanceEditor = {
      getConfig: () => clone(exportPayload()),
      refreshGripReadouts: syncFieldsFromPose,
      lightPoseForPreview: () => workingConfig.stances.lightWeapon, // Read-only hot-path view; avoids cloning the full stance export every preview frame.
      reloadCommittedConfig: refreshCommittedConfig,
      getSelected: () => selectedKey,
      setShoulderRested(active) {
        workingConfig.stances.heavyWeapon.shoulderRested = !!active;
        if (selectedKey === 'heavyWeapon') syncFieldsFromPose();
      },
      setShoulderPivot(value) {
        workingConfig.stances.heavyWeapon.shoulderPivotPercent=window.SharedAttackPose?.shoulderPivotPercent?.(value) ?? 75;
      },
      setShoulderLead(value) {
        workingConfig.stances.heavyWeapon.shoulderLeadDeg=window.SharedAttackPose?.shoulderLeadDeg?.(value) ?? 5;
      },
      previewSelected: () => writeNeutralPose(currentPose()),
      captureSelected: () => captureNeutralPose(),
      previewDualWieldMain,
      mirrorDualWieldMainToOffhand,
      setDualPairPreview,
      dualWieldPreviewActive: dualPairPreviewActive,
      stopEditing: () => stopEditingNeutral('Stopped idle stance editing.'),
      snapshot() {
        return { workingConfig: clone(exportPayload()), selectedKey, editingNeutral, dualPairPreview: dualPairPreviewActive() }; // Undo/Redo must preserve hidden stances, not only the selected sliders.
      },
      restore(snapshot) {
        if (!snapshot?.workingConfig) return false;
        workingConfig = normalizeConfig(clone(snapshot.workingConfig), fileConfig);
        selectedKey = STANCE_ORDER.includes(snapshot.selectedKey) ? snapshot.selectedKey : selectedKey;
        editingNeutral = snapshot.editingNeutral === true;
        const dualPairPreview = snapshot.dualPairPreview === true;
        select.value = selectedKey;
        syncFieldsFromPose();
        updateEditButton();
        if (editingNeutral) writeNeutralPose(currentPose());
        setDualPairPreview(dualPairPreview);
        if (editingNeutral) applyEditPreviewMode();
        else {
          window.HobunjiDualWieldWeaponVisuals?.setEditorOffhandAuthoring?.(false);
          window.HobunjiAttackEditorToolContext?.setOffhandAuthoringBase?.(false);
        }
        setStatus(`History restored ${STANCE_LABELS[selectedKey]}.`);
        return true;
      },
      refresh() {
        syncFieldsFromPose();
        updateEditButton();
        if (editingNeutral) writeNeutralPose(currentPose());
      },
    };
    void refreshCommittedConfig();
  });
})();
