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
  const portraitPts = saved.portraitPts || {}; // { L:{x,y}, R:{x,y} } in the portrait's 200x200 logical coords (y down), same space as the cut edges.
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
  // Depth outlines come from the game's own WorldRenderPipeline (hands/feet inverted-hull shells, PNG depth occluder, composite),
  // driven here as a one-scene "area". Without it the page falls back to a plain render.
  let outlinesOn = saved.outlines !== false, pipeline = null;
  try {
    const P = window.WorldRenderPipeline;
    if (P && window.OutlineCompositeMaterial && window.HobunjiRenderLayers) {
      P.init({ THREE, renderer, camera, farmScene: scene, getActiveScene: () => scene, getCurrentArea: () => 'parrot-wing-shaper', isZoneArea: () => false, getPlayerTile: out => { out.x = 0; out.z = 0; return out; }, npcWalkers: [], hostileObjects: [], isPaused: () => false, settings: { outlines: () => outlinesOn, seamOutlines: () => false, cloudForestFog: () => false } });
      window.PngPlaneOutlineOccluder?.init?.({ renderer, camera });
      pipeline = P;
    }
  } catch (error) { console.warn('Outline pipeline unavailable:', error); pipeline = null; }
  function resize() { const w = Math.max(1, E.host.clientWidth), h = Math.max(1, E.host.clientHeight); renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); try { pipeline?.resize?.(renderer.domElement.width, renderer.domElement.height); } catch {} }
  new ResizeObserver(resize).observe(E.host); resize();
  const canvas = renderer.domElement;
  canvas.addEventListener('pointerdown', e => { three.drag = { x: e.clientX, y: e.clientY, rotX: three.rotX, rotY: three.rotY }; canvas.setPointerCapture(e.pointerId); e.preventDefault(); });
  canvas.addEventListener('pointermove', e => {
    if (!three.drag) return;
    three.rotY = three.drag.rotY + (e.clientX - three.drag.x) * .008;
    three.rotX = Math.max(-1, Math.min(1, three.drag.rotX + (e.clientY - three.drag.y) * .008)); e.preventDefault();
  });
  const endDrag = e => { const d = three.drag; if (d && e?.type === 'pointerup' && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4 && $('markMode').checked) pickMark(e); three.drag = null; if (e?.pointerId != null && canvas.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture(e.pointerId); };
  canvas.addEventListener('pointerup', endDrag); canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('wheel', e => { three.zoom = Math.max(.35, Math.min(8, three.zoom + Math.sign(e.deltaY) * .15)); placeCamera(); e.preventDefault(); }, { passive: false });
  // The game's frame order: the pre-render checkpoint (the hand driver's one pose solve) then the draw.
  let tickHook = null; // Set once the overlay code below exists (frames start during the async setup).
  const scheduler = window.RuntimeFrameScheduler;
  const draw = () => { group.rotation.set(three.rotX, three.rotY, 0); if (pipeline) pipeline.renderFrame(performance.now()); else renderer.render(scene, camera); }, checkpoint = () => scheduler.checkpoint('pre-render');
  if (scheduler?.setFrameDriver) scheduler.setFrameDriver(() => { group.rotation.set(three.rotX, three.rotY, 0); checkpoint(); tickHook?.(); draw(); });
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
    for (const m of parrotMeshes()) box.expandByObject(m);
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
      applyAnimation();
      rig.updateMatrixWorld(true); frameAvatar(); loadCutEdges();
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

  const S = { ...Wing.DEFAULTS, ...(saved.shape || {}), attach: saved.shape?.attach || null };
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
  function persist() { try { localStorage.setItem(STORE, JSON.stringify({ species: E.species.value, gender: E.gender.value, overwear: E.overwear.value, pauldron: E.pauldron.value, torso: E.torso.value, shape: { ...S }, useShaped: $('useShaped').checked, liveDrag: $('liveDrag').checked, animate: $('animate').checked, portraitPts, attachOn: $('attachOn').checked, outlines: outlinesOn })); } catch {} }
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


  // ---------- attachment area: mark on the wing, highlight, portrait cut edges ----------
  const isParrotHandPart = o => { for (let p = o.parent, n = 0; p && n < 8; p = p.parent, n++) if (p.userData?.handModelKey === 'parrot') return true; return false; };
  const parrotMeshes = () => { const out = []; three.rigRoot?.traverse(o => { if (o.isMesh && !o.userData.wingShaperOverlay && o.geometry?.attributes?.position?.count > 1500 && isParrotHandPart(o)) out.push(o); }); return out; };
  const highlightMat = () => new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    vertexShader: 'attribute float aw; varying float vw; void main(){ vw = aw; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'varying float vw; void main(){ if (vw <= 0.002) discard; gl_FragColor = vec4(mix(vec3(1.0,0.85,0.1), vec3(1.0,0.25,0.1), vw), 0.35 + 0.5 * vw); }',
  });
  function updateOverlay(mesh) { // One translucent twin per hand mesh; its weights are recomputed from that mesh's own local vertices.
    let ov = mesh.children.find(c => c.userData.wingShaperOverlay);
    const area = S.attach && $('showMark').checked ? S.attach : null;
    if (!area) { if (ov) ov.visible = false; return; }
    const pos = mesh.geometry.attributes.position;
    if (!ov || ov.userData.count !== pos.count) {
      if (ov) { ov.geometry.dispose(); mesh.remove(ov); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', pos); g.setAttribute('aw', new THREE.BufferAttribute(new Float32Array(pos.count), 1));
      if (mesh.geometry.index) g.setIndex(mesh.geometry.index);
      ov = new THREE.Mesh(g, highlightMat()); ov.name = 'ParrotWingAttachHighlight'; ov.userData = { wingShaperOverlay: true, count: pos.count, key: '' };
      ov.raycast = () => {}; ov.frustumCulled = false; ov.renderOrder = 5; mesh.add(ov);
      ov.onBeforeRender = () => window.ParrotWingAttach?.applyTo(mesh); ov.onAfterRender = () => window.ParrotWingAttach?.restoreFor(mesh); // The twin follows the shrinkwrapped wing.
    }
    const key = area.c.join(',') + '|' + area.r + '|' + pos.version;
    ov.visible = true;
    if (ov.userData.key === key) return;
    ov.userData.key = key;
    const arr = ov.geometry.attributes.aw.array, c = area.c, r = area.r;
    for (let i = 0; i < pos.count; i++) {
      const d = Math.hypot(pos.getX(i) - c[0], pos.getY(i) - c[1], pos.getZ(i) - c[2]);
      const u = d >= r ? 0 : 1 - d / r; arr[i] = u * u * u * (u * (u * 6 - 15) + 10);
    }
    ov.geometry.attributes.aw.needsUpdate = true;
  }
  // Shrinkwrap (js/parrot-wing-attach.js): pins the wing mark to the same-side portrait point; the rest keeps following the hand.
  const handSide = o => { for (let p = o; p; p = p.parent) { if (/^left_hand/.test(p.name)) return 'left'; if (/^right_hand/.test(p.name)) return 'right'; } return null; };
  const attachOpts = {
    config: () => {
      if (!$('attachOn').checked || !S.attach) return null;
      const cap = [Wing.CAP[0], Wing.CAP[1], Wing.CAP[2] * S.zscale], l = Math.hypot(...cap), body = cap.map(x => -x / l); // The wing extends from its shoulder end (the cap) back toward the palm.
      const side = S.axis === 'x' ? [0, 0, 1] : [1, 0, 0], d = side[0] * body[0] + side[1] * body[1] + side[2] * body[2], width = side.map((x, i) => x - d * body[i]); // Wide axis, made perpendicular to the body.
      return { enabled: true, center: S.attach.c, r: S.attach.r, frame: { body, width } };
    },
    target: (side, centreWorld, T) => {
      const p = portraitPts[side === 'left' ? 'L' : side === 'right' ? 'R' : ''], rig = three.rigRoot; if (!p || !rig) return null;
      const { W, H, ratio } = portraitDims(), z = $('pinDepth').checked ? .02 : rig.worldToLocal(centreWorld.clone()).z;
      const point = rig.localToWorld(new T.Vector3(-W / 2 + (p.x / 200) * W, H * (0.5 + ratio - p.y / 200), z));
      const edge = $('alignEdge').checked ? cutInfo.edges.find(e => e.side === (side === 'left' ? 'L' : 'R')) : null; if (!edge) return point;
      const dir = q => new T.Vector3(q.x * W / 200, -q.y * H / 200, 0).normalize().transformDirection(rig.matrixWorld); // Portrait px (y down) -> rig plane -> world.
      return { point, normal: dir(edge.normal), axis: dir(edge.axis) };
    },
  };
  function installAttach(mesh) { if (window.ParrotWingAttach) window.ParrotWingAttach.install(THREE, mesh, handSide(mesh), attachOpts); }
  let overlayTick = 0; tickHook = () => tickOverlays();
  function tickOverlays(force) { if (!force && ++overlayTick % 10) return; for (const m of parrotMeshes()) { installAttach(m); updateOverlay(m); } updateCutEdges(); }
  const raycaster = new THREE.Raycaster();
  const portraitDims = () => { const m = three.avatarModel, W = Number(m?.userData.portraitModelWidth) || .9; return { W, H: Number(m?.userData.portraitModelHeight) || W, ratio: Number(m?.userData.portraitVerticalPlacementRatio) || 0 }; };
  function pickPortrait(e, side) {
    const model = three.avatarModel; if (!model) return;
    const rect = canvas.getBoundingClientRect();
    raycaster.setFromCamera(new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), camera);
    group.updateMatrixWorld(true);
    const hit = raycaster.intersectObject(model, true).find(h => h.object.isMesh);
    if (!hit) { status('Mark mode: that click missed the portrait.'); return; }
    const { W, H, ratio } = portraitDims(), local = three.rigRoot.worldToLocal(hit.point.clone());
    portraitPts[side] = { x: +(((local.x + W / 2) / W) * 200).toFixed(2), y: +((0.5 + ratio - local.y / H) * 200).toFixed(2), r: +$('portR').value };
    persist(); updateCutEdges(true); updateAttachReadout();
  }
  function pickMark(e) {
    const target = $('markTarget').value; if (target !== 'wing') return pickPortrait(e, target);
    const rect = canvas.getBoundingClientRect();
    raycaster.setFromCamera(new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), camera);
    group.updateMatrixWorld(true);
    const hit = raycaster.intersectObjects(parrotMeshes(), false)[0];
    if (!hit) { status('Mark mode: that click missed the wing.'); return; }
    const local = hit.object.worldToLocal(hit.point.clone()); // Hand-local = GLB space, whichever (mirrored) hand was clicked.
    S.attach = { c: [+local.x.toFixed(4), +local.y.toFixed(4), +local.z.toFixed(4)], r: +$('attachR').value };
    persist(); tickOverlays(true); updateAttachReadout(); scheduleApply(true);
  }
  function updateAttachReadout() {
    const pp = ['L', 'R'].filter(k => portraitPts[k]).map(k => `portrait ${k}: ${portraitPts[k].x}, ${portraitPts[k].y}  r ${portraitPts[k].r} px`).join('\n');
    if (!S.attach) { $('attachReadout').textContent = (pp ? pp + '\n' : '') + 'No wing area marked.\n' + cutInfo.text; return; }
    const r = Wing.deform(prep, S), a = Wing.attachArea(r.positions, Wing.computeNormals(r.positions, prep.prims), S.attach).summary;
    let text = `marked at ${S.attach.c.join(', ')}  r ${S.attach.r}\n`;
    if (a) text += `weighted centre ${a.center.x.toFixed(3)}, ${a.center.y.toFixed(3)}, ${a.center.z.toFixed(3)}\noutward normal ${a.normal.x.toFixed(2)}, ${a.normal.y.toFixed(2)}, ${a.normal.z.toFixed(2)}\n`; else text += 'no wing vertices inside the radius.\n';
    text += (pp ? pp + '\n' : '') + cutInfo.text; $('attachReadout').textContent = text;
  }
  // Portrait cut edges: PortraitArmCloudMask exposes the black cap along each arm's cutoff in 200x200 portrait coords; map
  // them onto the portrait plane (X = -W/2 + px/200*W, Y = H*(0.5 + placement - py/200)) and draw them just in front of it.
  const cutInfo = { edges: [], key: '', text: 'portrait cut edges: none yet.' };
  const cutGroup = new THREE.Group(); cutGroup.name = 'ParrotWingCutEdges';
  async function loadCutEdges() {
    const model = three.avatarModel, profile = model?.userData?.rigAvatarProfile;
    cutInfo.edges = []; cutInfo.key = '';
    if (!profile || !window.PortraitArmCloudMask?.cutEdgesFor) { cutInfo.text = 'portrait cut edges: unavailable.'; return; }
    try { cutInfo.edges = await window.PortraitArmCloudMask.cutEdgesFor(profile); } catch (error) { console.warn(error); }
    cutInfo.text = cutInfo.edges.length ? 'portrait cut edges: ' + cutInfo.edges.map(x => `${x.side || x.layerId} ${x.pixels}px len ${x.length.toFixed(1)} @ ${x.centroid.x.toFixed(0)},${x.centroid.y.toFixed(0)}`).join(' | ') : 'portrait cut edges: this outfit has no arm cut (try an overwear).';
    updateCutEdges(true); updateAttachReadout();
  }
  function updateCutEdges(force) {
    const model = three.avatarModel, show = $('showCut').checked && model && (cutInfo.edges.length || portraitPts.L || portraitPts.R);
    const key = show ? [model.uuid, cutInfo.edges.length, JSON.stringify(portraitPts)].join() : 'off';
    if (!force && key === cutInfo.key) return;
    cutInfo.key = key;
    for (const c of [...cutGroup.children]) { cutGroup.remove(c); c.geometry?.dispose?.(); c.material?.dispose?.(); }
    cutGroup.parent?.remove(cutGroup);
    if (!show) return;
    const W = Number(model.userData.portraitModelWidth) || .9, H = Number(model.userData.portraitModelHeight) || W, ratio = Number(model.userData.portraitVerticalPlacementRatio) || 0;
    const toLocal = p => new THREE.Vector3(-W / 2 + (p.x / 200) * W, H * (0.5 + ratio - p.y / 200), .02); // Rig-local (the model sits at y = H/2 in the rig).
    for (const e of cutInfo.edges) {
      const color = e.side === 'L' ? 0x40e0ff : 0xff40d0;
      const pts = e.samples.map(toLocal);
      if (pts.length > 1) { const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true })); line.renderOrder = 9000; cutGroup.add(line); }
      const c = toLocal(e.centroid), n = new THREE.Vector3(e.normal.x * W / 200, -e.normal.y * H / 200, 0).normalize().multiplyScalar(.06);
      const arrow = new THREE.Line(new THREE.BufferGeometry().setFromPoints([c, c.clone().add(n)]), new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, depthWrite: false, transparent: true })); arrow.renderOrder = 9001; cutGroup.add(arrow);
      const dot = new THREE.Mesh(new THREE.SphereGeometry(.014, 10, 8), new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true })); dot.position.copy(c); dot.renderOrder = 9001; cutGroup.add(dot);
    }
    for (const c of cutGroup.children) c.userData.hobunjiNoOutline = true;
    for (const k of ['L', 'R']) { // The user-placed portrait attach points: a smooth-falloff disc (same falloff as the wing area) + a centre dot.
      const q = portraitPts[k]; if (!q) continue;
      const c = toLocal(q), color = k === 'L' ? 0x40e0ff : 0xff40d0;
      const disc = new THREE.Mesh(new THREE.CircleGeometry(Math.max(.004, (q.r || 12) * W / 200), 40), new THREE.ShaderMaterial({ transparent: true, depthTest: false, depthWrite: false,
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'varying vec2 vUv; void main(){ float u = clamp(1.0 - length(vUv - 0.5) * 2.0, 0.0, 1.0); float w = u*u*u*(u*(u*6.0-15.0)+10.0); gl_FragColor = vec4(mix(vec3(1.0,0.85,0.1), vec3(1.0,0.25,0.1), w), 0.2 + 0.6 * w); }' })); // Same smooth falloff as the wing's marked area.
      disc.position.copy(c); disc.renderOrder = 9002; cutGroup.add(disc);
      const dot = new THREE.Mesh(new THREE.SphereGeometry(.01, 10, 8), new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true })); dot.position.copy(c); dot.renderOrder = 9003; cutGroup.add(dot);
    }
    for (const c of cutGroup.children) c.frustumCulled = false;
    (model.parent || model).add(cutGroup);
  }
  $('attachR').addEventListener('input', () => { $('attachROut').textContent = $('attachR').value; if (S.attach) { S.attach.r = +$('attachR').value; tickOverlays(true); updateAttachReadout(); scheduleApply(false); } });
  $('attachR').addEventListener('change', () => { persist(); scheduleApply(true); });
  $('portR').addEventListener('input', () => { $('portROut').textContent = $('portR').value; for (const k of ['L', 'R']) if (portraitPts[k]) portraitPts[k].r = +$('portR').value; persist(); updateCutEdges(true); updateAttachReadout(); });
  $('showMark').addEventListener('change', () => tickOverlays(true));
  $('showCut').addEventListener('change', () => tickOverlays(true));
  $('clearMark').addEventListener('click', () => { S.attach = null; persist(); tickOverlays(true); updateAttachReadout(); scheduleApply(true); });
  $('snapCut').addEventListener('click', () => { const k = $('markTarget').value, e = cutInfo.edges.find(x => x.side === k); if (!e) { status('No cut edge for that side (pick arm L or R, with an overwear that has an arm cut).'); return; } portraitPts[k] = { x: +e.centroid.x.toFixed(2), y: +e.centroid.y.toFixed(2), r: +$('portR').value }; persist(); updateCutEdges(true); updateAttachReadout(); });
  $('clearPortrait').addEventListener('click', () => { delete portraitPts.L; delete portraitPts.R; persist(); updateCutEdges(true); updateAttachReadout(); });
  $('attachOn').checked = saved.attachOn === true; $('attachOn').addEventListener('change', persist); $('pinDepth').addEventListener('change', persist); $('alignEdge').addEventListener('change', persist);
  $('markMode').addEventListener('change', () => { canvas.style.cursor = $('markMode').checked ? 'crosshair' : ''; });

  // ---------- hand animation: off = a zero free-hand pose from the game's own override registry ----------
  const POSE_ID = 'parrot-wing-shaper-static';
  function applyAnimation() {
    const registry = (window.HobunjiFreeHandPose ||= { providers: new Map() });
    if ($('animate').checked) registry.providers.delete(POSE_ID);
    else registry.providers.set(POSE_ID, () => ({ position: { x: 0, y: 0, z: 0 }, rotationDeg: { pitch: 0, yaw: 0, roll: 0 } }));
    window.ProceduralHandFrameDriver?.syncNow?.(); persist();
  }
  $('animate').checked = saved.animate === true;
  $('animate').addEventListener('change', applyAnimation);
  $('outlines').checked = outlinesOn;
  $('outlines').addEventListener('change', () => { outlinesOn = $('outlines').checked; persist(); });
  if (!pipeline) { $('outlines').disabled = true; $('outlines').parentElement.append(' (pipeline unavailable)'); }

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
  $('cpAttach').addEventListener('click', () => { const r = Wing.deform(prep, S); copy(JSON.stringify({ wingAttach: S.attach, portraitAttach: portraitPts, hand: Wing.attachArea(r.positions, Wing.computeNormals(r.positions, prep.prims), S.attach).summary, portraitCutEdges: cutInfo.edges.map(({ layerId, side, centroid, axis, normal, length, pixels }) => ({ layerId, side, centroid, axis, normal, length, pixels })) }, null, 1), 'Attach data'); });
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
  window.ParrotWingShaperTool = { S, attachOpts, portraitPts, pickPortrait, tickOverlays, pickMark, cutInfo, parrotMeshes, get pipeline() { return pipeline; }, three, applyNow, frameWing, frameAvatar, get blobUrl() { return blobUrl; } }; // Handle for headless checks.
})();
