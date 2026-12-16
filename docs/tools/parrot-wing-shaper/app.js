// Parrot Wing Shaper page: builds one Kenkari / Rako'an game character rig (portrait plane, neck rig, procedural feet and
// hands, species rig scale) with the game's own runtime modules, exactly as the Camera Geometry Lab does, then swaps the
// parrot hand GLB for one reshaped live by js/parrot-wing-shaper-core.js. The reshaped GLB is handed to the game's
// ordinary hand pipeline through the hand model profile (a blob: URL in models.parrot.glb), so what you see is the game's
// own hand (outline, wing mask, shoulder aim and arm solve included), not a preview mesh.
(async function () {
  'use strict';
  const STORE = 'hobunji_parrot_wing_shaper_v1'; // Page choices and the last slider values only; nothing is written to the game's data.
  const docs = new URL('../../', location.href);
  const $ = id => document.getElementById(id);
  const E = { species: $('species'), gender: $('gender'), overwear: $('overwear'), pauldron: $('pauldron'), torso: $('torso'), status: $('status'), host: $('threeHost') };
  const status = text => { if (E.status.textContent !== text) E.status.textContent = text; };
  const saved = (() => { try { return JSON.parse(localStorage.getItem(STORE) || '{}') || {}; } catch { return {}; } })();
  const NONE = { id: 'none', label: 'None', tintSlot: null, layers: [] };

  const THREE = window.THREE, Wing = window.ParrotWingShaper, Profiles = window.HobunjiHandModelProfiles;
  if (!THREE || !Wing || !Profiles || !window.NpcAvatarPreview || !window.PNGPlaneAvatar || !window.ProceduralHandAttachments) { status('Runtime modules failed to load. Reload the page.'); return; }

  // ---------- scene (same contract as the Camera Geometry Lab) ----------
  const three = { rotX: 0, rotY: 0, zoom: 3, drag: null, group: null, camera: null, avatarModel: null, rigRoot: null, feet: null };
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0x05080b);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x24303b, 1.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.1); sun.position.set(2.5, 4, 3); scene.add(sun);
  const camera = new THREE.PerspectiveCamera(38, 1, .01, 100); camera.position.set(0, .55, three.zoom);
  const renderer = new THREE.WebGLRenderer({ antialias: true, stencil: true, preserveDrawingBuffer: true }); // Stencil as in game (renderer-backend.js): the overwear wing mask needs it.
  renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1)); E.host.appendChild(renderer.domElement);
  const group = new THREE.Group(); group.name = 'ParrotWingShaperViewRoot'; scene.add(group);
  scene.add(new THREE.GridHelper(4, 16, 0x4b6175, 0x263440));
  three.group = group; three.camera = camera;
  function resize() { const w = Math.max(1, E.host.clientWidth), h = Math.max(1, E.host.clientHeight); renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); }
  new ResizeObserver(resize).observe(E.host); resize();
  const canvas = renderer.domElement;
  canvas.addEventListener('pointerdown', e => { three.drag = { x: e.clientX, y: e.clientY, rotX: three.rotX, rotY: three.rotY }; canvas.setPointerCapture(e.pointerId); e.preventDefault(); });
  canvas.addEventListener('pointermove', e => {
    if (!three.drag) return;
    three.rotY = three.drag.rotY + (e.clientX - three.drag.x) * .008;
    three.rotX = Math.max(-1, Math.min(1, three.drag.rotX + (e.clientY - three.drag.y) * .008)); e.preventDefault();
  });
  const endDrag = e => { three.drag = null; if (e?.pointerId != null && canvas.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture(e.pointerId); };
  canvas.addEventListener('pointerup', endDrag); canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('wheel', e => { three.zoom = Math.max(.35, Math.min(8, three.zoom + Math.sign(e.deltaY) * .15)); placeCamera(); e.preventDefault(); }, { passive: false });
  // The game's frame order: the pre-render checkpoint (the hand driver's one pose solve) then the draw.
  const scheduler = window.RuntimeFrameScheduler;
  const draw = () => { group.rotation.set(three.rotX, three.rotY, 0); renderer.render(scene, camera); }, checkpoint = () => scheduler.checkpoint('pre-render');
  if (scheduler?.setFrameDriver) scheduler.setFrameDriver(() => { group.rotation.set(three.rotX, three.rotY, 0); checkpoint(); draw(); });
  else (function loop() { requestAnimationFrame(loop); draw(); })();

  // ---------- game data ----------
  status('Loading portrait configuration…');
  let cosmetics;
  try {
    cosmetics = await window.NpcAvatarPreview.ensurePortraitCosmetics({ assetBase: new URL('assets/', docs).href, configBase: new URL('config/', docs).href });
  } catch (error) { status('Could not load game data: ' + (error?.message || error)); return; }
  if (document.readyState === 'loading') await new Promise(resolve => addEventListener('DOMContentLoaded', resolve, { once: true }));
  await window.HobunjiLatestAuthoredRigReady;
  const optionCache = cosmetics.optionCache;
  const pauldrons = [...new Set(optionCache.values())].filter(o => o?.slot === 'pauldron');
  const garmentName = o => o.id === 'none' ? 'None' : (o.label || o.id) + (o.label && o.label !== o.id ? ' (' + o.id + ')' : '');
  function fill(select, options, wanted, name = garmentName) {
    select.innerHTML = '';
    for (const o of options) { const opt = document.createElement('option'); opt.value = o.id; opt.textContent = name(o); select.append(opt); }
    if ([...select.options].some(o => o.value === wanted)) select.value = wanted;
  }
  if (saved.species) E.species.value = saved.species;
  if (saved.gender) E.gender.value = saved.gender;
  fill(E.overwear, cosmetics.armPortraitOptions || [NONE], saved.overwear ?? 'none');
  fill(E.pauldron, [NONE, ...pauldrons], saved.pauldron || 'none');
  fill(E.torso, cosmetics.torsoPortraitOptions || [NONE], saved.torso || 'none');

  // ---------- character build (the game's steps, one chosen outfit) ----------
  function seededRandom(text) { let h = 2166136261; for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return ((h ^= h >>> 16) >>> 0) / 4294967296; }; }
  async function buildProfile(speciesId, gender) {
    const npc = { name: 'Parrot wing shaper', appearance: { speciesId, gender, randomSeed: `parrot-wing-shaper:${speciesId}:${gender}` }, equippedCosmetics: [], appliedDyes: {} };
    const profile = window.NpcAvatarPreview.buildProfileFromNpcExport(npc);
    if (!profile) throw Error(`No portrait profile for ${speciesId} ${gender}`);
    for (const prop of ['hat', 'hood', 'mask']) if (profile[prop]) profile[prop] = NONE;
    profile.armCosmetic = optionCache.get(E.overwear.value) || NONE;
    profile.pauldron = optionCache.get(E.pauldron.value) || NONE;
    profile.torsoCosmetic = optionCache.get(E.torso.value) || NONE;
    window.ensurePortraitClothingPaletteColors?.(profile, seededRandom(npc.appearance.randomSeed));
    return { npc, profile };
  }
  function dispose() {
    try { three.feet?.dispose?.(); } catch {}
    if (three.avatarModel) try { window.PNGPlaneAvatar.disposeAvatarModel?.(three.avatarModel); } catch {}
    three.rigRoot?.traverse?.(o => { o.geometry?.dispose?.(); for (const m of [].concat(o.material || [])) { m?.map?.dispose?.(); m?.dispose?.(); } });
    three.rigRoot?.parent?.remove(three.rigRoot);
    three.rigRoot = three.avatarModel = three.feet = null;
  }
  let framed = null, wingFocus = null;
  function placeCamera() {
    const f = framed; if (!f) return;
    camera.position.set(f.x, f.y, f.z + three.zoom); camera.lookAt(f.x, f.y, f.z); camera.updateMatrixWorld(true);
  }
  function frameAvatar() {
    if (!three.rigRoot) return;
    group.rotation.set(0, 0, 0); three.rigRoot.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(three.avatarModel || three.rigRoot); if (box.isEmpty()) return;
    box.expandByPoint(new THREE.Vector3(box.min.x, 0, box.min.z));
    const center = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
    const fov = THREE.MathUtils.degToRad(camera.fov), hFov = 2 * Math.atan(Math.tan(fov / 2) * Math.max(.1, camera.aspect));
    three.zoom = Math.max(1.25, (size.y / 2 + .18) / Math.tan(fov / 2), (size.x / 2 + .18) / Math.tan(hFov / 2)) + size.z / 2;
    framed = { x: center.x, y: center.y, z: center.z }; wingFocus = center.clone(); placeCamera();
  }
  function frameWing() { // Zoom to the shoulder/wing area: the visible parrot hand wing meshes, else the upper avatar.
    if (!three.rigRoot) return;
    group.rotation.set(0, 0, 0); three.rigRoot.updateMatrixWorld(true);
    const box = new THREE.Box3();
    three.rigRoot.traverse(o => { if (o.isMesh && o.parent?.userData?.handModelKey === 'parrot' || o.userData?.hobunjiHandRole === 'body-wing') box.expandByObject(o); });
    if (box.isEmpty()) return frameAvatar();
    const c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
    framed = { x: c.x, y: c.y, z: c.z };
    three.zoom = Math.max(.5, Math.max(s.y, s.x) * 1.4 / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) + s.z / 2);
    placeCamera();
  }
  let generation = 0;
  async function rebuild() {
    const id = ++generation, speciesId = E.species.value, gender = E.gender.value;
    persist();
    status(`Rendering ${speciesId} ${gender} portrait…`);
    try {
      const { npc, profile } = await buildProfile(speciesId, gender);
      const size = Number(window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar?.previewPortraitCanvasSize) || 200;
      const make = () => Object.assign(document.createElement('canvas'), { width: size, height: size });
      const front = make(), back = make(), head = make();
      await window.NpcAvatarPreview.renderProfileToCanvas(front, profile, { seatId: 'parrot-wing-shaper', forceEyesOpen: true });
      await window.NpcAvatarPreview.renderProfileToCanvas(back, profile, { seatId: 'parrot-wing-shaper', portraitView: 'behind', forceEyesOpen: true });
      await window.NpcAvatarPreview.renderProfileToCanvas(head, profile, { seatId: 'parrot-wing-shaper', onlyHeadSprite: true, forceEyesOpen: true });
      if (id !== generation) return;
      dispose();
      const rig = new THREE.Group(); rig.name = `ParrotWingShaperRig_${speciesId}_${gender}`;
      const avatarCfg = window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar || {};
      const baseWidth = Number(avatarCfg.worldModelWidth) > 0 ? Number(avatarCfg.worldModelWidth) : .9;
      const model = window.PNGPlaneAvatar.buildSinglePlaneAvatarModel(THREE, front, {
        backCanvas: back, headCanvas: head, neckRig: true, profile, appearance: npc.appearance, npcRecord: npc,
        modelWidth: baseWidth, modelHeight: baseWidth, name: 'ParrotWingShaperPortrait', userData: { source: 'parrot-wing-shaper', nonInteractive: true },
      });
      model.userData.proceduralHandParent = rig; model.userData.rigAvatarProfile = profile; rig.add(model);
      const modelHeight = Number(model.userData.portraitModelHeight) || baseWidth, modelWidth = Number(model.userData.portraitModelWidth) || baseWidth;
      model.position.y = modelHeight / 2;
      const feet = window.ProceduralLegAnimation?.attach?.(THREE, rig, { speciesId, gender, bodyColors: profile.bodyColors || npc.appearance.bodyColors, modelWidth, modelHeight, handAttachY: model.userData.handAttachY, name: 'ParrotWingShaperFeet', profile, portraitSize: front.width }) || null;
      feet?.update?.(0, 0, false, null);
      group.add(rig); three.rigRoot = rig; three.avatarModel = model; three.feet = feet;
      const scale = window.HobunjiCharacterRigScale?.scaleFor?.(speciesId, gender) || null;
      window.HobunjiCharacterRigScale?.applyToParent?.(rig, speciesId, gender, scale, 0);
      window.ProceduralHandFrameDriver?.syncNow?.();
      rig.updateMatrixWorld(true); frameAvatar();
      status(`${speciesId} ${gender} ready${model.userData.proceduralHandRig ? '' : ' (hands loading…)'}.`);
      if (!model.userData.proceduralHandRig) {
        const started = performance.now();
        (function waitHands() { if (id !== generation) return; if (model.userData.proceduralHandRig) { status(`${speciesId} ${gender} ready.`); return; } if (performance.now() - started < 20000) setTimeout(waitHands, 250); else status(`${speciesId} ${gender}: hands did not load.`); })();
      }
    } catch (error) { if (id === generation) status('Build failed: ' + (error?.message || error)); console.error(error); }
  }

  // ---------- the wing ----------
  const ORIGINAL_GLB = Profiles.data?.models?.parrot?.glb || 'assets/models/hands/hand_parrot.glb';
  let source, prep;
  try {
    const response = await fetch(new URL(ORIGINAL_GLB, docs));
    if (!response.ok) throw Error('HTTP ' + response.status);
    source = Wing.parseGlb(await response.arrayBuffer()); prep = Wing.prepare(source);
  } catch (error) { status('Could not load the parrot hand GLB: ' + (error?.message || error)); return; }

  const S = { ...Wing.DEFAULTS, ...(saved.shape || {}) };
  const sliderEls = {};
  const box = $('sliders');
  for (const [key, label, min, max, step, help] of Wing.SPEC) {
    const row = document.createElement('div'); row.className = 'row'; row.title = help;
    row.innerHTML = `<label>${label}<span></span></label><input type="range" min="${min}" max="${max}" step="${step}"><output></output>`;
    const input = row.querySelector('input'), out = row.querySelector('output');
    input.value = S[key]; out.textContent = S[key];
    input.addEventListener('input', () => { S[key] = +input.value; out.textContent = input.value; scheduleApply(false); });
    input.addEventListener('change', () => scheduleApply(true));
    box.appendChild(row); sliderEls[key] = { input, out };
  }
  $('axis').value = S.axis;
  $('axis').addEventListener('change', () => { S.axis = $('axis').value; scheduleApply(true); });
  $('useShaped').checked = saved.useShaped !== false;
  $('useShaped').addEventListener('change', () => applyNow());
  $('liveDrag').checked = saved.liveDrag !== false;

  let blobUrl = null, staleUrls = [], timer = null, applying = false, again = false;
  function persist() { try { localStorage.setItem(STORE, JSON.stringify({ species: E.species.value, gender: E.gender.value, overwear: E.overwear.value, pauldron: E.pauldron.value, torso: E.torso.value, shape: { ...S }, useShaped: $('useShaped').checked, liveDrag: $('liveDrag').checked })); } catch {} }
  function scheduleApply(committed) {
    clearTimeout(timer);
    if (!committed && !$('liveDrag').checked) { updateReadout(); return; }
    timer = setTimeout(applyNow, committed ? 30 : 380); // The hand pipeline rebuilds both hands per swap, so dragging is debounced.
  }
  function setProfileGlb(url) {
    Profiles.mutate(data => { if (data.models?.parrot) data.models.parrot.glb = url; }, { kind: 'model' }); // Same notification the GLB Calibration tab uses: live rigs rebuild their hands.
  }
  function updateReadout(result) {
    const r = result || Wing.deform(prep, S);
    let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < r.positions.length; i += 3) for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], r.positions[i + c]); mx[c] = Math.max(mx[c], r.positions[i + c]); }
    $('readout').textContent = `verts ${prep.count}  size ${(mx[0] - mn[0]).toFixed(2)} x ${(mx[1] - mn[1]).toFixed(2)} x ${(mx[2] - mn[2]).toFixed(2)}\ncap landmark ${r.capLandmark.x.toFixed(5)}, ${r.capLandmark.y.toFixed(5)}, ${r.capLandmark.z.toFixed(5)}\nfit height ${r.fitHeight.toFixed(4)} (kept, so the hand keeps its game size)`;
  }
  async function applyNow() {
    persist();
    if (applying) { again = true; return; }
    applying = true;
    try {
      do {
        again = false;
        if (!$('useShaped').checked) { setProfileGlb(ORIGINAL_GLB); $('readout').textContent = 'Showing the shipped hand_parrot.glb.'; continue; }
        const result = Wing.deform(prep, S), glb = Wing.buildGlb(source, prep, result, S);
        const url = URL.createObjectURL(new Blob([glb], { type: 'model/gltf-binary' }));
        if (blobUrl) staleUrls.push(blobUrl);
        blobUrl = url; setProfileGlb(url); updateReadout(result);
        setTimeout(() => { while (staleUrls.length > 4) URL.revokeObjectURL(staleUrls.shift()); }, 15000); // The game caches the loaded scene per URL; revoke only well after a swap.
      } while (again);
    } catch (error) { status('Shaping failed: ' + (error?.message || error)); console.error(error); }
    finally { applying = false; }
  }

  // ---------- UI ----------
  for (const select of [E.species, E.gender, E.overwear, E.pauldron, E.torso]) select.addEventListener('change', rebuild);
  $('liveDrag').addEventListener('change', persist);
  for (const b of document.querySelectorAll('[data-yaw]')) b.addEventListener('click', () => { three.rotY = -Number(b.dataset.yaw) * Math.PI / 180; three.rotX = 0; });
  $('frameAvatar').addEventListener('click', frameAvatar);
  $('frameWing').addEventListener('click', frameWing);
  $('reset').addEventListener('click', () => { Object.assign(S, Wing.DEFAULTS); for (const [k, el] of Object.entries(sliderEls)) { el.input.value = S[k]; el.out.textContent = S[k]; } $('axis').value = S.axis; applyNow(); });
  const outBox = $('out');
  async function copy(text, label) {
    outBox.value = text;
    try { await navigator.clipboard.writeText(text); status(label + ' copied.'); } catch { status(label + ': clipboard blocked, select the text below.'); outBox.select(); }
  }
  $('cpSettings').addEventListener('click', () => copy(JSON.stringify(S, null, 1), 'Settings'));
  $('cpCommand').addEventListener('click', () => copy(`node scripts/bake-parrot-wing.js --out docs/assets/models/hands/hand_parrot_shaped.glb --axis ${S.axis} ` + Wing.SPEC.map(([k]) => `--${k} ${S[k]}`).join(' '), 'Bake command'));
  $('cpGlb').addEventListener('click', () => {
    const bytes = Wing.buildGlb(source, prep, Wing.deform(prep, S), S); let s = '';
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    copy(btoa(s), `GLB (${Math.round(bytes.length / 1024)} KB base64)`);
  });

  updateReadout();
  await rebuild();
  await applyNow(); // Swap the shaped wing in once the first rig exists (live rigs subscribe to the profile).
  window.ParrotWingShaperTool = { S, three, applyNow, frameWing, frameAvatar, get blobUrl() { return blobUrl; } }; // Handle for headless checks.
})();
